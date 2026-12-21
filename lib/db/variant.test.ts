import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { duplicateProductAsVariant } from "./orders"
import { addProductToFamilyOf } from "./catalog"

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

test("a variant of an unlinked product stays unlinked", async () => {
  const made = await duplicateProductAsVariant(sourceId, `${TAG} plain copy`, sql, "Navy")
  const [copy] = await sql`SELECT family_id, variant_label FROM products WHERE id = ${made.id}`
  assert.equal(copy.family_id, null)
  assert.equal(copy.variant_label, "Navy")
})

test("addProductToFamilyOf joins the named product's family, or does nothing", async () => {
  const [fam] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} family two`}, 'MUJI') RETURNING id`
  const [member] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${TAG} member two`}, 'MUJI', 1000, ${fam.id}, 'Black') RETURNING id`
  const [a] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price) VALUES (${`${TAG} joiner`}, 'MUJI', 1000) RETURNING id`
  const [b] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price) VALUES (${`${TAG} loner`}, 'MUJI', 1000) RETURNING id`
  await addProductToFamilyOf(a.id, member.id, " Red ", sql)
  await addProductToFamilyOf(b.id, sourceId, "Red", sql)
  const [ra] = await sql`SELECT family_id, variant_label FROM products WHERE id = ${a.id}`
  const [rb] = await sql`SELECT family_id, variant_label FROM products WHERE id = ${b.id}`
  assert.equal(ra.family_id, fam.id)
  assert.equal(ra.variant_label, "Red")
  assert.equal(rb.family_id, null)
})
