import type postgres from "postgres"
import sql from "../db-pool"
import type { DBExecutor } from "./actor"
import { labelFromName, suggestFamily } from "../family-labels"
import { isVariantNameSql } from "./family-main"
import { matchVariantGroups, type MatchInput, type VariantGroup } from "../variant-matcher"

export class FamilyError extends Error {}

export interface FamilySummary {
  id: number
  name: string
  store: string
  memberIds: number[]
}

/** Deletes the family if it has no members left. */
export async function dropFamilyIfEmpty(familyId: number | null, db: DBExecutor): Promise<void> {
  if (familyId == null) return
  await db`
    DELETE FROM product_families f
    WHERE f.id = ${familyId}
      AND NOT EXISTS (SELECT 1 FROM products p WHERE p.family_id = f.id)
  `
}

/** A "plain product" with more variant names under it than this is more likely a brand. */
const MAX_PULLED_VARIANTS = 8

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The plain product a variant-named product belongs under: the shortest (outermost) product of
 * its store that its name extends by a separator. One named like the store, or with too many
 * names under it, is taken for a brand and passed over.
 */
async function plainParentOf(
  productId: number,
  name: string,
  store: string,
  db: DBExecutor,
): Promise<{ id: number; name: string } | null> {
  const prefixes = await db<{ id: number; name: string }[]>`
    SELECT id, name FROM products
     WHERE btrim(store) = btrim(${store}) AND id <> ${productId}
       AND starts_with(lower(${name.trim()}), lower(btrim(name)))
     ORDER BY length(btrim(name)), id`
  for (const c of prefixes) {
    if (labelFromName(c.name, name) === null || sameName(c.name, store)) continue
    const [{ n }] = await db<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM products child, products parent
       WHERE parent.id = ${c.id} AND btrim(child.store) = btrim(${store})
         AND ${db.unsafe(isVariantNameSql("parent.name", "child.name"))}`
    if (n <= MAX_PULLED_VARIANTS) return c
  }
  return null
}

/**
 * The family of a product, making one when it has none. Run inside a transaction.
 *
 * A product named "<plain><separator><rest>", where the plain product exists in its store,
 * joins the plain product's family labelled `rest` (a label it already has stays). With no
 * plain product, a colour and the variant being added (`newName`) name the family by what
 * they share: "X - Brown" and "X - Ivory" make family "X". Otherwise the family is named after
 * the product itself and its label is left alone, so it becomes the main member. A family
 * already carrying the name in that store is joined.
 */
export async function ensureFamilyFor(
  productId: number,
  db: DBExecutor,
  newName?: string,
): Promise<number> {
  const [seen] = await db<{ name: string; store: string; family_id: number | null }[]>`
    SELECT name, store, family_id FROM products WHERE id = ${productId}`
  const parent = seen && seen.family_id == null
    ? await plainParentOf(productId, seen.name, seen.store, db)
    : null

  // Locked so two variants added at once cannot each give the source a family. The plain
  // product with it and in id order, as applyVariantGroups locks, so the two cannot deadlock.
  const ids = parent ? [productId, parent.id] : [productId]
  const locked = await db<{ id: number; name: string; store: string; family_id: number | null }[]>`
    SELECT id, name, store, family_id FROM products WHERE id IN ${db(ids)} ORDER BY id FOR UPDATE`
  const p = locked.find((r) => r.id === productId)
  if (!p) throw new FamilyError("The product this order is on no longer exists")
  if (p.family_id != null) return p.family_id

  const name = p.name.trim()
  if (parent) {
    const familyId = await ensureFamilyFor(parent.id, db)
    await joinFamily(productId, familyId, labelFromName(parent.name, name), db)
    return familyId
  }

  const shared = newName ? suggestFamily([name, newName]).familyName : ""
  const label = labelFromName(shared, name)
  // A shared prefix that is the store's name would be the brand again.
  const byPrefix = label !== null && labelFromName(shared, newName!) !== null && !sameName(shared, p.store)
  const familyName = byPrefix ? shared : name

  await db`
    INSERT INTO product_families (name, store) VALUES (${familyName}, ${p.store})
    ON CONFLICT (name, store) DO NOTHING`
  const [f] = await db<{ id: number }[]>`
    SELECT id FROM product_families WHERE name = ${familyName} AND store = ${p.store}`
  await joinFamily(productId, f.id, byPrefix ? label : null, db)
  return f.id
}

/** A label the product already has stays. */
async function joinFamily(
  productId: number,
  familyId: number,
  label: string | null,
  db: DBExecutor,
): Promise<void> {
  await db`
    UPDATE products
       SET family_id = ${familyId},
           variant_label = COALESCE(NULLIF(btrim(variant_label), ''), ${label}),
           updated_at = NOW()
     WHERE id = ${productId}`
}

export async function linkAsVariants(
  input: { name: string; members: { id: number; label: string }[] },
  db: DBExecutor,
): Promise<FamilySummary> {
  const { members } = input
  if (members.length < 2) throw new FamilyError("Pick at least two products to link.")
  const ids = members.map((m) => m.id)
  const rows = await db<{ id: number; store: string; family_id: number | null }[]>`
    SELECT id, store, family_id FROM products WHERE id IN ${db(ids)}
  `
  if (rows.length !== new Set(ids).size) throw new FamilyError("A product was not found.")

  const perStore = new Map<string, number>()
  for (const r of rows) perStore.set(r.store, (perStore.get(r.store) ?? 0) + 1)
  if (perStore.size > 1) {
    const list = [...perStore.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([s, n]) => `${s} ×${n}`)
      .join(", ")
    throw new FamilyError(`Variants must share one store: ${list}.`)
  }
  const store = rows[0].store

  const famIds = [...new Set(rows.map((r) => r.family_id).filter((f): f is number => f != null))]
  if (famIds.length > 1) {
    const fams = await db<{ name: string; store: string }[]>`
      SELECT name, store FROM product_families WHERE id IN ${db(famIds)} ORDER BY name`
    const names = fams.map((f) => `"${f.name}"`).join(", ")
    throw new FamilyError(`These products already belong to different families: ${names}.`)
  }

  let familyId: number
  let name: string
  if (famIds.length === 1) {
    familyId = famIds[0]
    const [f] = await db<{ name: string; store: string }[]>`
      SELECT name, store FROM product_families WHERE id = ${familyId}`
    if (f.store !== store) {
      throw new FamilyError(`The family "${f.name}" is in ${f.store}, not ${store}.`)
    }
    name = f.name
  } else {
    name = input.name.trim()
    if (!name) throw new FamilyError("Give the family a name.")
    const dup = await db`
      SELECT 1 FROM product_families WHERE name = ${name} AND store = ${store}`
    if (dup.length > 0) {
      throw new FamilyError(`A family called "${name}" already exists in ${store}.`)
    }
    const [f] = await db<{ id: number }[]>`
      INSERT INTO product_families (name, store) VALUES (${name}, ${store}) RETURNING id`
    familyId = f.id
  }

  for (const m of members) {
    await db`
      UPDATE products SET family_id = ${familyId}, variant_label = ${m.label.trim() || null}, updated_at = NOW()
      WHERE id = ${m.id}`
  }
  const all = await db<{ id: number }[]>`
    SELECT id FROM products WHERE family_id = ${familyId} ORDER BY id`
  return { id: familyId, name, store, memberIds: all.map((r) => r.id) }
}

export async function updateFamily(
  id: number,
  patch: { name?: string; store?: string },
  db: DBExecutor,
): Promise<void> {
  const [f] = await db<{ name: string; store: string }[]>`
    SELECT name, store FROM product_families WHERE id = ${id}`
  if (!f) throw new FamilyError("Family not found.")
  const name = patch.name !== undefined ? patch.name.trim() : f.name
  const store = patch.store !== undefined ? patch.store : f.store
  if (!name) throw new FamilyError("Give the family a name.")
  if (name !== f.name || store !== f.store) {
    const dup = await db`
      SELECT 1 FROM product_families WHERE name = ${name} AND store = ${store} AND id <> ${id}`
    if (dup.length > 0) throw new FamilyError(`A family called "${name}" already exists in ${store}.`)
  }
  if (store !== f.store) {
    // products are UNIQUE (name, store): say which product would collide, not "a family".
    const [clash] = await db<{ name: string }[]>`
      SELECT p.name FROM products p
      WHERE p.store = ${store}
        AND (p.family_id IS DISTINCT FROM ${id})
        AND p.name IN (SELECT name FROM products WHERE family_id = ${id})
      ORDER BY p.name LIMIT 1`
    if (clash) throw new FamilyError(`A product called "${clash.name}" already exists in ${store}.`)
  }
  await db`
    UPDATE product_families SET name = ${name}, store = ${store}, updated_at = NOW()
    WHERE id = ${id}`
  if (store !== f.store) {
    await db`
      UPDATE products SET store = ${store}, updated_at = NOW() WHERE family_id = ${id}`
  }
}

export async function unlinkFromFamily(productId: number, db: DBExecutor): Promise<void> {
  const [p] = await db<{ family_id: number | null }[]>`
    SELECT family_id FROM products WHERE id = ${productId}`
  if (!p) return
  await db`
    UPDATE products SET family_id = NULL, variant_label = NULL, updated_at = NOW()
    WHERE id = ${productId}`
  await dropFamilyIfEmpty(p.family_id, db)
}

export async function deleteFamily(id: number, db: DBExecutor): Promise<void> {
  await db`UPDATE products SET variant_label = NULL, updated_at = NOW() WHERE family_id = ${id}`
  await db`DELETE FROM product_families WHERE id = ${id}`
}

export async function setVariantLabel(
  productId: number,
  label: string | null,
  db: DBExecutor,
): Promise<void> {
  await db`UPDATE products SET variant_label = ${label?.trim() || null}, updated_at = NOW() WHERE id = ${productId}`
}

// ─── Find variants ─────────────────────────────────────────────────────────

async function loadMatchInputs(db: DBExecutor): Promise<MatchInput[]> {
  const rows = await db<{ id: number; name: string; store: string; family_id: number | null; variant_label: string | null }[]>`
    SELECT id, name, store, family_id, variant_label FROM products`
  return rows.map((r) => ({
    id: r.id, name: r.name, store: r.store, familyId: r.family_id, variantLabel: r.variant_label,
  }))
}

/** The families the product names suggest. Reads only. */
export async function getVariantSuggestions(db: DBExecutor = sql): Promise<VariantGroup[]> {
  return matchVariantGroups(await loadMatchInputs(db))
}

/**
 * Links the suggestions the owner ticked. Each group is worked out again from the products as
 * they are now, so only ids come from the caller: a child that no longer matches is ignored.
 * Each group sits under a savepoint, so one that cannot be linked is reported and the rest are.
 * Run inside a transaction.
 */
export async function applyVariantGroups(
  groups: { parentId: number; childIds: number[] }[],
  db: DBExecutor,
): Promise<{ linked: number; failed: { parentId: number; error: string }[] }> {
  const tx = db as postgres.TransactionSql
  if (typeof tx.savepoint !== "function") throw new Error("applyVariantGroups must run inside a transaction")

  const wanted = new Map(groups.map((g) => [g.parentId, new Set(g.childIds)]))
  const failed: { parentId: number; error: string }[] = []
  let linked = 0
  if (wanted.size === 0) return { linked, failed }

  // Locked first, so none of them changes family between the matching and the linking.
  const ids = [...wanted].flatMap(([parentId, childIds]) => [parentId, ...childIds])
  await db`SELECT id FROM products WHERE id IN ${db(ids)} ORDER BY id FOR UPDATE`

  const products = await loadMatchInputs(db)
  const byId = new Map(products.map((p) => [p.id, p]))
  const current = new Map(matchVariantGroups(products).map((g) => [g.parentId, g]))

  for (const [parentId, childIds] of wanted) {
    const group = current.get(parentId)
    const children = group?.children.filter((c) => childIds.has(c.id)) ?? []
    if (!group || children.length === 0) {
      failed.push({ parentId, error: "Nothing left to link: these products have changed." })
      continue
    }
    const parent = byId.get(parentId)!
    try {
      await tx.savepoint(async (sp) => {
        // Gives an unlinked parent its family, joining one already named after it.
        await ensureFamilyFor(parentId, sp)
        await linkAsVariants({
          name: parent.name,
          members: [
            { id: parentId, label: parent.familyId != null ? parent.variantLabel ?? "" : "" },
            ...children.map((c) => ({ id: c.id, label: c.label })),
          ],
        }, sp)
      })
      linked++
    } catch (err) {
      if (err instanceof FamilyError) failed.push({ parentId, error: err.message })
      else if ((err as { code?: string }).code === "23505") {
        failed.push({ parentId, error: "A family with that name already exists in this store." })
      } else throw err
    }
  }
  return { linked, failed }
}
