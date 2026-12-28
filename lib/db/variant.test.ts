import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { duplicateProductAsVariant } from "./orders"
import { addProductToFamilyOf, getProductsPaginated } from "./catalog"
import { linkAsVariants, setVariantLabel } from "./product-families"

const TAG = "varianttest"
let sourceId = 0

before(async () => {
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (
      name, store, price, gram, valas, kurs, cargo_per_kg, profit_pct,
      operational_fee, packing_fee, cost, profit_fixed, pricing_method, flat_fee_mode
    ) VALUES (
      ${`${TAG} source`}, 'MUJI', 385000, 780, 3200, 108.5, 90000, 22,
      5000, 5000, 260000, 15000, 'overseas', 'fixed'
    ) RETURNING id`
  sourceId = p.id
})

after(async () => {
  await sql`DELETE FROM products WHERE name LIKE ${`${TAG}%`}`
  await sql`DELETE FROM product_families WHERE name LIKE ${`${TAG}%`}`
  await sql.end()
})

test("the copy inherits every commercial field, and only the name differs", async () => {
  // The point of moving this server-side: these are the columns staff must not
  // be handed in order to copy them.
  const made = await duplicateProductAsVariant(sourceId, `${TAG} navy`)
  const [src] = await sql`SELECT * FROM products WHERE id = ${sourceId}`
  const [copy] = await sql`SELECT * FROM products WHERE id = ${made.id}`

  for (const col of [
    "store", "price", "gram", "country_id", "valas", "kurs", "cargo_per_kg",
    "profit_pct", "operational_fee", "packing_fee", "cost", "profit_fixed",
    "is_active", "pricing_method", "tiered_kurs", "flat_fee_mode",
  ]) {
    assert.deepEqual(copy[col], src[col], col)
  }
  assert.equal(copy.name, `${TAG} navy`)
  assert.notEqual(copy.id, src.id)
  assert.equal(made.price, src.price, "the caller is told the price it will charge")
})

test("a blank name is refused before anything is written", async () => {
  await assert.rejects(() => duplicateProductAsVariant(sourceId, "   "), /name is required/i)
})

test("copying a product that is gone says so rather than writing a nameless row", async () => {
  await assert.rejects(
    () => duplicateProductAsVariant(2_000_000_000, `${TAG} orphan`),
    /no longer exists/,
  )
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM products WHERE name = ${`${TAG} orphan`}`
  assert.equal(n, 0)
})

test("a variant of a family member joins the family with its label", async () => {
  const [fam] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} family`}, 'MUJI') RETURNING id`
  const [member] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${TAG} member`}, 'MUJI', 1000, ${fam.id}, 'Black') RETURNING id`
  const made = await duplicateProductAsVariant(member.id, `${TAG} member navy`, sql, "  Navy ")
  const [copy] = await sql`SELECT family_id, variant_label FROM products WHERE id = ${made.id}`
  assert.equal(copy.family_id, fam.id)
  assert.equal(copy.variant_label, "Navy")
})

async function mk(name: string, store = "MUJI"): Promise<number> {
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price) VALUES (${`${TAG} ${name}`}, ${store}, 1000)
    RETURNING id`
  return p.id
}
const row = async (id: number) =>
  (await sql`SELECT family_id, variant_label FROM products WHERE id = ${id}`)[0]
const familiesNamed = (name: string) =>
  sql`SELECT id, store FROM product_families WHERE name = ${`${TAG} ${name}`}`
const dup = (from: number, name: string, label: string | null = null) =>
  sql.begin((tx) => duplicateProductAsVariant(from, `${TAG} ${name}`, tx, label))

test("duplicating an unlinked product makes a family with the source as main", async () => {
  const src = await mk("bag")
  const made = await dup(src, "bag - Brown")
  const [fam, ...more] = await familiesNamed("bag")
  assert.equal(more.length, 0)
  assert.equal(fam.store, "MUJI")
  assert.deepEqual({ ...(await row(src)) }, { family_id: fam.id, variant_label: null })
  assert.deepEqual({ ...(await row(made.id)) }, { family_id: fam.id, variant_label: "Brown" })
})

test("a typed label wins over the one in the name", async () => {
  const src = await mk("typed")
  const made = await dup(src, "typed - Brown", " Cocoa ")
  assert.equal((await row(made.id)).variant_label, "Cocoa")
})

test("a second duplicate of the same plain product joins the same family", async () => {
  const src = await mk("twice")
  const a = await dup(src, "twice - Black")
  const b = await dup(src, "twice - Ivory")
  assert.equal((await familiesNamed("twice")).length, 1)
  assert.equal((await row(b.id)).family_id, (await row(a.id)).family_id)
})

test("a family already named like the source is joined, not duplicated", async () => {
  const [fam] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} taken`}, 'MUJI') RETURNING id`
  const src = await mk("taken")
  const made = await dup(src, "taken - Red")
  assert.equal((await familiesNamed("taken")).length, 1)
  assert.equal((await row(src)).family_id, fam.id)
  assert.equal((await row(made.id)).family_id, fam.id)
})

test("a duplicate that fails leaves no family behind", async () => {
  const src = await mk("rollback")
  await mk("rollback - Red")
  await assert.rejects(() => dup(src, "rollback - Red"), /duplicate key|unique/i)
  assert.equal((await familiesNamed("rollback")).length, 0)
  assert.equal((await row(src)).family_id, null)
})

test("addProductToFamilyOf joins the source's family, making one if it has none", async () => {
  const [fam] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} family two`}, 'MUJI') RETURNING id`
  const [member] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${TAG} member two`}, 'MUJI', 1000, ${fam.id}, 'Black') RETURNING id`
  const joiner = await mk("joiner")
  await sql.begin((tx) => addProductToFamilyOf(joiner, member.id, " Red ", tx))
  assert.deepEqual({ ...(await row(joiner)) }, { family_id: fam.id, variant_label: "Red" })

  const src = await mk("plain")
  const child = await mk("plain | L")
  await sql.begin((tx) => addProductToFamilyOf(child, src, "  ", tx))
  const [made] = await familiesNamed("plain")
  assert.deepEqual({ ...(await row(src)) }, { family_id: made.id, variant_label: null })
  assert.deepEqual({ ...(await row(child)) }, { family_id: made.id, variant_label: "L" })
})

test("addProductToFamilyOf refuses a source that is gone", async () => {
  const child = await mk("no source")
  await assert.rejects(
    () => sql.begin((tx) => addProductToFamilyOf(child, 2_000_000_000, "Red", tx)),
    /no longer exists/,
  )
})

test("blank labels are stored as NULL", async () => {
  const a = await mk("blank a"), b = await mk("blank b")
  await sql.begin((tx) => linkAsVariants(
    { name: `${TAG} blank`, members: [{ id: a, label: "  " }, { id: b, label: " B " }] }, tx))
  assert.equal((await row(a)).variant_label, null)
  assert.equal((await row(b)).variant_label, "B")
  await setVariantLabel(b, "  ", sql)
  assert.equal((await row(b)).variant_label, null)
})

test("the main product is listed first in its family", async () => {
  const [fam] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} order`}, ${`${TAG}-order`}) RETURNING id`
  const add = async (name: string, label: string | null) => {
    const [p] = await sql<{ id: number }[]>`
      INSERT INTO products (name, store, price, family_id, variant_label)
      VALUES (${`${TAG} order ${name}`}, ${`${TAG}-order`}, 1000, ${fam.id}, ${label}) RETURNING id`
    return p.id
  }
  const amber = await add("a", "Amber")
  const main = await add("z", null)
  // Labels saved as '' before blanks were stored as NULL are main too.
  const blank = await add("zz", " ")
  const r = await getProductsPaginated({ page: 1, pageSize: 25, store: `${TAG}-order` })
  assert.deepEqual(r.rows.map((x) => x.id), [main, blank, amber])
  assert.deepEqual(r.families[fam.id].memberIds, [main, blank, amber])
})

test("add-variant into another store leaves both products unlinked", async () => {
  const src = await mk("elsewhere")
  const child = await mk("elsewhere - Red", "UNIQLO")
  await sql.begin((tx) => addProductToFamilyOf(child, src, "Red", tx))
  assert.deepEqual({ ...(await row(src)) }, { family_id: null, variant_label: null })
  assert.deepEqual({ ...(await row(child)) }, { family_id: null, variant_label: null })
  assert.equal((await familiesNamed("elsewhere")).length, 0)
})

test("a store that differs only by stray spaces is the same store", async () => {
  const src = await mk("spaced")
  const child = await mk("spaced - Red", "MUJI ")
  await sql.begin((tx) => addProductToFamilyOf(child, src, null, tx))
  assert.equal((await row(child)).family_id, (await row(src)).family_id)
  assert.notEqual((await row(child)).family_id, null)
})

test("a name without a separator still gets a label", async () => {
  const src = await mk("nosep")
  assert.equal((await row((await dup(src, "nosep Black")).id)).variant_label, "Black")
  assert.equal((await row((await dup(src, "holdall")).id)).variant_label, "holdall")
})

test("duplicating a colour joins it under the plain product", async () => {
  const plain = await mk("moon")
  const brown = await mk("moon - Brown")
  const made = await dup(brown, "moon - Ivory")
  const [fam, ...more] = await familiesNamed("moon")
  assert.equal(more.length, 0)
  assert.equal((await familiesNamed("moon - Brown")).length, 0)
  assert.deepEqual({ ...(await row(plain)) }, { family_id: fam.id, variant_label: null })
  assert.deepEqual({ ...(await row(brown)) }, { family_id: fam.id, variant_label: "Brown" })
  assert.deepEqual({ ...(await row(made.id)) }, { family_id: fam.id, variant_label: "Ivory" })
})

test("a colour's own label is kept when it joins the plain product", async () => {
  await mk("kept")
  const brown = await mk("KEPT - Brown")
  await setVariantLabel(brown, "Cocoa", sql)
  await dup(brown, "kept - Ivory")
  assert.equal((await row(brown)).variant_label, "Cocoa")
})

test("the outermost plain product is the parent", async () => {
  const plain = await mk("nest")
  const mid = await mk("nest - Mini")
  const leaf = await mk("nest - Mini - Red")
  await dup(leaf, "nest - Mini - Blue")
  const [fam] = await familiesNamed("nest")
  assert.deepEqual({ ...(await row(plain)) }, { family_id: fam.id, variant_label: null })
  assert.deepEqual({ ...(await row(leaf)) }, { family_id: fam.id, variant_label: "Mini - Red" })
  assert.equal((await row(mid)).family_id, null)
})

test("with no plain product in the store, the colour heads the family", async () => {
  await mk("lone", "UNIQLO")
  const brown = await mk("lone - Brown")
  const made = await dup(brown, "lone - Ivory")
  const [fam] = await familiesNamed("lone")
  assert.deepEqual({ ...(await row(brown)) }, { family_id: fam.id, variant_label: "Brown" })
  assert.deepEqual({ ...(await row(made.id)) }, { family_id: fam.id, variant_label: "Ivory" })
  const r = await getProductsPaginated({ page: 1, pageSize: 25, search: `${TAG} lone -` })
  assert.equal(r.families[fam.id].mainId, null)
})

test("adding the plain product from a colour makes the new product main", async () => {
  const brown = await mk("late - Brown")
  const plain = await mk("late")
  await sql.begin((tx) => addProductToFamilyOf(plain, brown, null, tx))
  const [fam] = await familiesNamed("late")
  assert.deepEqual({ ...(await row(plain)) }, { family_id: fam.id, variant_label: null })
  assert.deepEqual({ ...(await row(brown)) }, { family_id: fam.id, variant_label: "Brown" })
})

test("a multi-word colour is read against the family name", async () => {
  await mk("wide")
  const brown = await mk("wide - Light Brown")
  const first = await dup(brown, "wide - Light Grey")
  assert.equal((await row(first.id)).variant_label, "Light Grey")
  // And once the source is already in the family.
  const second = await dup(brown, "wide - Light Blue")
  assert.equal((await row(second.id)).variant_label, "Light Blue")
  const added = await mk("wide - Light Pink")
  await sql.begin((tx) => addProductToFamilyOf(added, brown, null, tx))
  assert.equal((await row(added)).variant_label, "Light Pink")
})

test("adding the plain product takes no label beside an unlabelled colour", async () => {
  const [fam] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} beside`}, 'MUJI') RETURNING id`
  const ivory = await mk("beside - Ivory")
  const brown = await mk("beside - Brown")
  await sql`UPDATE products SET family_id = ${fam.id} WHERE id IN ${sql([ivory, brown])}`
  await setVariantLabel(brown, "Brown", sql)
  const plain = await mk("beside")
  await sql.begin((tx) => addProductToFamilyOf(plain, brown, null, tx))
  assert.deepEqual({ ...(await row(plain)) }, { family_id: fam.id, variant_label: null })
})

test("a shared prefix without a separator does not name the family", async () => {
  const src = await mk("shared Brown")
  const made = await dup(src, "shared Ivory")
  const [fam] = await familiesNamed("shared Brown")
  assert.deepEqual({ ...(await row(src)) }, { family_id: fam.id, variant_label: null })
  assert.equal((await row(made.id)).variant_label, "Ivory")
})

// A store that is its own brand-like "parent": both named with the tag so cleanup finds them.
test("a plain product named like its store is not pulled in", async () => {
  const store = `${TAG} Brand`
  const brand = await mk("brand", store)
  const src = await mk("brand - Pen", store)
  const made = await dup(src, "brand - Pen Blue")
  assert.equal((await row(brand)).family_id, null)
  const [fam] = await familiesNamed("brand - Pen")
  assert.deepEqual({ ...(await row(src)) }, { family_id: fam.id, variant_label: null })
  assert.equal((await row(made.id)).family_id, fam.id)
  // Nor is a family named after the store made out of the shared prefix.
  const other = await mk("brand - Cap", store)
  await dup(other, "brand - Mug")
  assert.equal((await familiesNamed("brand")).length, 0)
  assert.equal((await row(brand)).family_id, null)
})

test("a plain product with more than 8 names under it is not pulled in", async () => {
  const range = await mk("range")
  const ids: number[] = []
  for (let i = 0; i < 9; i++) ids.push(await mk(`range - ${i}`))
  await dup(ids[0], "range - 0 Blue")
  assert.equal((await row(range)).family_id, null)
  assert.equal((await familiesNamed("range")).length, 0)
  const [fam] = await familiesNamed("range - 0")
  assert.equal((await row(ids[0])).family_id, fam.id)
})

test("a plain product with exactly 8 names under it is still pulled in", async () => {
  const eight = await mk("eight")
  const ids: number[] = []
  for (let i = 0; i < 8; i++) ids.push(await mk(`eight - ${i}`))
  await dup(ids[0], "eight - Blue")
  const [fam] = await familiesNamed("eight")
  assert.equal((await row(eight)).family_id, fam.id)
  assert.equal((await row(ids[0])).family_id, fam.id)
})

test("a duplicate waiting on the plain product holds nothing a linker needs", async () => {
  const plain = await mk("lock")
  const red = await mk("lock - Red")
  let release = () => {}
  const held = new Promise<void>((r) => { release = r })
  let locked = () => {}
  const isLocked = new Promise<void>((r) => { locked = r })
  // Like applyVariantGroups: rows locked in id order, the plain product first.
  const linker = sql.begin(async (tx) => {
    await tx`SELECT id FROM products WHERE id = ${plain} FOR UPDATE`
    locked()
    await held
    await tx`SELECT id FROM products WHERE id = ${red} FOR UPDATE`
  })
  await isLocked
  const duplicate = dup(red, "lock - Blue")
  await new Promise((r) => setTimeout(r, 300))
  release()
  await Promise.all([linker, duplicate])
  assert.equal((await row(red)).family_id, (await row(plain)).family_id)
})
