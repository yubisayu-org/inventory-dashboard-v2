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

test("a save of a member whose stored store has stray spaces is not refused", async () => {
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${TAG} padded`}, 'MUJI ', 70000, ${famId}, 'Padded') RETURNING id`
  const body = await bodyWithStore(p.id, "MUJI")
  await sql.begin((tx) => saveProduct(p.id, body, tx))
})

// ─── Family operations ──────────────────────────────────────────────────────

import {
  linkAsVariants, updateFamily, unlinkFromFamily, deleteFamily, setVariantLabel, FamilyError,
} from "./product-families"
import { deleteProduct } from "./catalog"

async function mk(name: string, store = "Longchamp"): Promise<number> {
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price) VALUES (${`${TAG} ${name}`}, ${store}, 1000)
    RETURNING id`
  return p.id
}
const famOf = async (id: number) =>
  (await sql`SELECT family_id, variant_label FROM products WHERE id = ${id}`)[0]
const famExists = async (id: number) =>
  (await sql`SELECT 1 FROM product_families WHERE id = ${id}`).length > 0

test("linking 5 products makes one family with their labels", async () => {
  const labels = ["Black", "Navy", "Red", "Green", "Pink"]
  const ids = await Promise.all(labels.map((l) => mk(`op5 ${l}`)))
  const fam = await sql.begin((tx) => linkAsVariants(
    { name: `${TAG} op5`, members: ids.map((id, i) => ({ id, label: labels[i] })) }, tx))
  assert.equal(fam.store, "Longchamp")
  assert.deepEqual([...fam.memberIds].sort(), [...ids].sort())
  for (let i = 0; i < ids.length; i++) {
    const r = await famOf(ids[i])
    assert.equal(r.family_id, fam.id)
    assert.equal(r.variant_label, labels[i])
  }
})

test("linking across stores is refused with the per-store count", async () => {
  const ids = [
    await mk("xs a"), await mk("xs b"), await mk("xs c"), await mk("xs d"),
    await mk("xs e", "Longchamp Paris"),
  ]
  await assert.rejects(
    sql.begin((tx) => linkAsVariants(
      { name: `${TAG} xs`, members: ids.map((id) => ({ id, label: "x" })) }, tx)),
    (e: unknown) => {
      assert.ok(e instanceof FamilyError)
      assert.equal(e.message, "Variants must share one store: Longchamp ×4, Longchamp Paris ×1.")
      return true
    },
  )
})

test("linking a new colour to an existing family joins it", async () => {
  const a = await mk("join a"), b = await mk("join b"), c = await mk("join c")
  const fam = await sql.begin((tx) => linkAsVariants(
    { name: `${TAG} join`, members: [{ id: a, label: "A" }, { id: b, label: "B" }] }, tx))
  const joined = await sql.begin((tx) => linkAsVariants(
    { name: "ignored", members: [{ id: a, label: "A" }, { id: c, label: "C" }] }, tx))
  assert.equal(joined.id, fam.id)
  assert.equal(joined.name, `${TAG} join`)
  assert.equal((await famOf(c)).family_id, fam.id)
  assert.equal((await famOf(c)).variant_label, "C")
})

test("products from two families cannot be linked", async () => {
  const ids = [await mk("two a"), await mk("two b"), await mk("two c"), await mk("two d")]
  await sql.begin(async (tx) => {
    await linkAsVariants({ name: `${TAG} two1`, members: [{ id: ids[0], label: "a" }, { id: ids[1], label: "b" }] }, tx)
    await linkAsVariants({ name: `${TAG} two2`, members: [{ id: ids[2], label: "c" }, { id: ids[3], label: "d" }] }, tx)
  })
  await assert.rejects(
    sql.begin((tx) => linkAsVariants(
      { name: "x", members: [{ id: ids[0], label: "a" }, { id: ids[2], label: "c" }] }, tx)),
    (e: unknown) => {
      assert.ok(e instanceof FamilyError)
      assert.match(e.message, /familytest two1/)
      assert.match(e.message, /familytest two2/)
      return true
    },
  )
})

test("at least two members are needed", async () => {
  const a = await mk("solo")
  await assert.rejects(
    sql.begin((tx) => linkAsVariants({ name: `${TAG} solo`, members: [{ id: a, label: "A" }] }, tx)),
    FamilyError,
  )
})

test("changing the family's store moves every variant", async () => {
  const a = await mk("mv a"), b = await mk("mv b")
  const fam = await sql.begin((tx) => linkAsVariants(
    { name: `${TAG} mv`, members: [{ id: a, label: "A" }, { id: b, label: "B" }] }, tx))
  await sql.begin((tx) => updateFamily(fam.id, { store: "Longchamp Paris" }, tx))
  const rows = await sql`SELECT store FROM products WHERE id IN ${sql([a, b])}`
  assert.deepEqual(rows.map((r) => r.store), ["Longchamp Paris", "Longchamp Paris"])
  const [f] = await sql`SELECT store FROM product_families WHERE id = ${fam.id}`
  assert.equal(f.store, "Longchamp Paris")
  await sql.begin((tx) => updateFamily(fam.id, { name: `${TAG} mv renamed` }, tx))
  const [g] = await sql`SELECT name FROM product_families WHERE id = ${fam.id}`
  assert.equal(g.name, `${TAG} mv renamed`)
})

test("the last variant leaving deletes the family, and the name can be linked again", async () => {
  const a = await mk("gone a"), b = await mk("gone b")
  const members = [{ id: a, label: "A" }, { id: b, label: "B" }]
  const fam = await sql.begin((tx) => linkAsVariants({ name: `${TAG} gone`, members }, tx))
  await sql.begin((tx) => unlinkFromFamily(a, tx))
  assert.equal(await famExists(fam.id), true)
  assert.equal((await famOf(a)).family_id, null)
  assert.equal((await famOf(a)).variant_label, null)
  await sql.begin((tx) => unlinkFromFamily(b, tx))
  assert.equal(await famExists(fam.id), false)
  const again = await sql.begin((tx) => linkAsVariants({ name: `${TAG} gone`, members }, tx))
  assert.notEqual(again.id, fam.id)
})

test("deleting the last member product deletes the family", async () => {
  const a = await mk("del a"), b = await mk("del b")
  const fam = await sql.begin((tx) => linkAsVariants(
    { name: `${TAG} del`, members: [{ id: a, label: "A" }, { id: b, label: "B" }] }, tx))
  await sql.begin((tx) => deleteProduct(a, tx))
  assert.equal(await famExists(fam.id), true)
  await sql.begin((tx) => deleteProduct(b, tx))
  assert.equal(await famExists(fam.id), false)
})

test("deleting a family unlinks its products and clears their labels", async () => {
  const a = await mk("df a"), b = await mk("df b")
  const fam = await sql.begin((tx) => linkAsVariants(
    { name: `${TAG} df`, members: [{ id: a, label: "A" }, { id: b, label: "B" }] }, tx))
  await sql.begin((tx) => deleteFamily(fam.id, tx))
  assert.equal(await famExists(fam.id), false)
  assert.equal((await famOf(a)).family_id, null)
  assert.equal((await famOf(a)).variant_label, null)
})

test("a variant label can be set and cleared", async () => {
  const a = await mk("lbl a")
  await sql.begin((tx) => setVariantLabel(a, "Teal", tx))
  assert.equal((await famOf(a)).variant_label, "Teal")
  await sql.begin((tx) => setVariantLabel(a, null, tx))
  assert.equal((await famOf(a)).variant_label, null)
})

test("moving a family to a store with a same-named product names that product", async () => {
  const a = await mk("clash a"), b = await mk("clash b")
  await mk("clash a", "Clash Store")
  const fam = await sql.begin((tx) => linkAsVariants(
    { name: `${TAG} clash`, members: [{ id: a, label: "A" }, { id: b, label: "B" }] }, tx))
  await assert.rejects(
    sql.begin((tx) => updateFamily(fam.id, { store: "Clash Store" }, tx)),
    (err: unknown) => {
      assert.ok(err instanceof FamilyError)
      assert.match(err.message, new RegExp(`A product called "${TAG} clash a" already exists in Clash Store`))
      return true
    },
  )
  const [f] = await sql`SELECT store FROM product_families WHERE id = ${fam.id}`
  assert.equal(f.store, "Longchamp")
})
