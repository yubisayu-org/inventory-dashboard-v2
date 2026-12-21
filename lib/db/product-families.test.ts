import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { getProduct } from "./catalog"

const TAG = "familytest"
let famId = 0
let productId = 0

before(async () => {
  const [f] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} family`}, 'MUJI')
    RETURNING id`
  famId = f.id
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${TAG} black`}, 'MUJI', 100000, ${famId}, 'Black')
    RETURNING id`
  productId = p.id
})

after(async () => {
  await sql`DELETE FROM products WHERE name LIKE ${`${TAG}%`}`
  await sql`DELETE FROM product_families WHERE name LIKE ${`${TAG}%`}`
  await sql.end()
})

test("a product can carry a family and a label", async () => {
  const p = await getProduct(productId)
  assert.equal(p?.familyId, famId)
  assert.equal(p?.variantLabel, "Black")
})

test("deleting a family leaves its products, unlinked", async () => {
  const [f] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} doomed`}, 'MUJI')
    RETURNING id`
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${TAG} orphan`}, 'MUJI', 1, ${f.id}, 'Red') RETURNING id`
  await sql`DELETE FROM product_families WHERE id = ${f.id}`
  const [row] = await sql`SELECT family_id FROM products WHERE id = ${p.id}`
  assert.ok(row)
  assert.equal(row.family_id, null)
})

test("public roles cannot read families or the new columns", async () => {
  for (const role of ["catalogue_public", "invoice_reader"]) {
    const [t] = await sql`
      SELECT has_table_privilege(${role}, 'product_families', 'SELECT') AS ok`
    assert.equal(t.ok, false, `${role} table`)
    for (const col of ["family_id", "variant_label"]) {
      const [c] = await sql`
        SELECT has_column_privilege(${role}, 'products', ${col}, 'SELECT') AS ok`
      assert.equal(c.ok, false, `${role} ${col}`)
    }
  }
})
