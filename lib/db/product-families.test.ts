import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { getProduct } from "./catalog"
import { getProductDefaults } from "./settings"
import { buildProductSaveBody, draftFromRow } from "../product-save-body"
import { saveProduct, FamilyStoreError } from "../product-save-server"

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

/** The modal's Save for a rupiah row, with `store` swapped. */
async function bodyWithStore(id: number, store: string) {
  const row = await getProduct(id)
  assert.ok(row)
  const { profitMarginRoundTo } = await getProductDefaults()
  return buildProductSaveBody(
    { ...draftFromRow(row), store },
    { row, country: null, profitMarginRoundTo },
  )
}

test("a variant's store cannot change on its own", async () => {
  const [before] = await sql`SELECT * FROM products WHERE id = ${productId}`
  const body = await bodyWithStore(productId, "UNIQLO")
  await assert.rejects(
    sql.begin((tx) => saveProduct(productId, body, tx)),
    (err: unknown) => {
      assert.ok(err instanceof FamilyStoreError)
      assert.match(err.message, /Black belongs to the family "familytest family" \(MUJI\)/)
      return true
    },
  )
  const [after] = await sql`SELECT * FROM products WHERE id = ${productId}`
  assert.deepEqual(after, before)
})

test("a product outside a family can change store", async () => {
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price) VALUES (${`${TAG} loner`}, 'MUJI', 50000)
    RETURNING id`
  const body = await bodyWithStore(p.id, "UNIQLO")
  await sql.begin((tx) => saveProduct(p.id, body, tx))
  const [row] = await sql`SELECT store FROM products WHERE id = ${p.id}`
  assert.equal(row.store, "UNIQLO")
})

test("a save that keeps a drifted store is allowed", async () => {
  // Out of step with its family before any save: the guard must not hold that against an
  // edit that leaves the store alone.
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${TAG} drifted`}, 'MUJI', 70000, ${famId}, 'Grey') RETURNING id`
  await sql`UPDATE products SET store = 'MUJI Ginza' WHERE id = ${p.id}`
  const body = await bodyWithStore(p.id, "MUJI Ginza")
  await sql.begin((tx) => saveProduct(p.id, body, tx))
  const [row] = await sql`SELECT store, family_id FROM products WHERE id = ${p.id}`
  assert.equal(row.store, "MUJI Ginza")
  assert.equal(row.family_id, famId)
})
