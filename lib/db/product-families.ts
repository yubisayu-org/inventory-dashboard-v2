import type { DBExecutor } from "./actor"
import { labelFromName } from "../family-labels"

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

/**
 * The family of a product, making one when it has none. Run inside a transaction.
 *
 * A product named "<plain><separator><rest>", where the plain product exists in its store,
 * joins the plain product's family labelled `rest` (a label it already has stays). Otherwise
 * the family is named after the product itself and its label is left alone, so it becomes
 * the main member. A family already carrying that name in that store is joined.
 */
export async function ensureFamilyFor(productId: number, db: DBExecutor): Promise<number> {
  // Locked so two variants added at once cannot each give the source a family.
  const [p] = await db<{ name: string; store: string; family_id: number | null }[]>`
    SELECT name, store, family_id FROM products WHERE id = ${productId} FOR UPDATE`
  if (!p) throw new FamilyError("The product this order is on no longer exists")
  if (p.family_id != null) return p.family_id

  const name = p.name.trim()
  const prefixes = await db<{ id: number; name: string }[]>`
    SELECT id, name FROM products
     WHERE btrim(store) = btrim(${p.store}) AND id <> ${productId}
       AND starts_with(lower(${name}), lower(btrim(name)))
     ORDER BY length(btrim(name)), id`
  // Shortest first: the outermost plain product, which is nobody's variant itself.
  const parent = prefixes.find((c) => labelFromName(c.name, name) !== null)
  if (parent) {
    const familyId = await ensureFamilyFor(parent.id, db)
    await db`
      UPDATE products
         SET family_id = ${familyId},
             variant_label = COALESCE(NULLIF(btrim(variant_label), ''), ${labelFromName(parent.name, name)}),
             updated_at = NOW()
       WHERE id = ${productId}`
    return familyId
  }

  await db`
    INSERT INTO product_families (name, store) VALUES (${name}, ${p.store})
    ON CONFLICT (name, store) DO NOTHING`
  const [f] = await db<{ id: number }[]>`
    SELECT id FROM product_families WHERE name = ${name} AND store = ${p.store}`
  await db`UPDATE products SET family_id = ${f.id}, updated_at = NOW() WHERE id = ${productId}`
  return f.id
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
