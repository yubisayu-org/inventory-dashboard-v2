import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { getProductsPaginated, getProductIdsMatching, buildProductWhere, PRODUCTS_TOTAL_COUNT_UNCHANGED } from "./catalog"

const TAG = "groupedtest"
const STORE = `${TAG}-store`
let famId = 0
let nameFamId = 0

async function product(name: string, price: number, family: number | null, label: string | null) {
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${name}, ${STORE}, ${price}, ${family}, ${label}) RETURNING id`
  return p.id
}

before(async () => {
  const [f] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} tote`}, ${STORE}) RETURNING id`
  famId = f.id
  // Six members; three are "yellow".
  for (const [n, price, label] of [
    ["tote yellow s", 100, "Yellow S"], ["tote yellow m", 110, "Yellow M"], ["tote yellow l", 120, "Yellow L"],
    ["tote blue s", 130, "Blue S"], ["tote blue m", 140, "Blue M"], ["tote blue l", 150, "Blue L"],
  ] as const) await product(`${TAG} ${n}`, price, famId, label)
  await product(`${TAG} loose one`, 10, null, null)
  await product(`${TAG} loose two`, 20, null, null)
  // A family whose variant names do not carry the family words.
  const [g] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} zebrabag`}, ${STORE}) RETURNING id`
  nameFamId = g.id
  await product(`${TAG}-a`, 5, nameFamId, "A")
  await product(`${TAG}-b`, 6, nameFamId, "B")
})

after(async () => {
  await sql`DELETE FROM products WHERE store = ${STORE}`
  await sql`DELETE FROM product_families WHERE store = ${STORE}`
  await sql.end()
})

test("a family is one row for paging", async () => {
  // Family of 6 + 2 loose + the zebra family = 4 top-level rows.
  const r = await getProductsPaginated({ page: 1, pageSize: 2, store: STORE, sortKey: "price", sortDir: "asc" })
  assert.equal(r.totalCount, 4)
  assert.equal(r.totalPages, 2)
  assert.equal(r.productCount, 10)
  // ASC by MIN(price): zebra family (5), loose one (10) | loose two (20), tote family (100).
  assert.deepEqual(r.rows.map((x) => x.name), [`${TAG}-a`, `${TAG}-b`, `${TAG} loose one`])
  const p2 = await getProductsPaginated({ page: 2, pageSize: 2, store: STORE, sortKey: "price", sortDir: "asc" })
  assert.equal(p2.rows.length, 7)
  assert.equal(p2.rows[0].name, `${TAG} loose two`)
})

test("page holds the whole family and its meta", async () => {
  const r = await getProductsPaginated({ page: 1, pageSize: 1, store: STORE, search: "tote", sortKey: "price", sortDir: "asc" })
  assert.equal(r.totalCount, 1)
  assert.equal(r.rows.length, 6)
  assert.equal(r.families[famId].memberIds.length, 6)
  assert.equal(r.families[famId].variantCount, 6)
  assert.equal(r.families[famId].minPrice, 100)
  assert.equal(r.families[famId].maxPrice, 150)
  assert.deepEqual(r.rows.map((x) => x.variantLabel), ["Blue L", "Blue M", "Blue S", "Yellow L", "Yellow M", "Yellow S"])
})

test("mainId names the only blank-labelled member, over all members", async () => {
  const mk = async (name: string, labels: (string | null)[]) => {
    const [f] = await sql<{ id: number }[]>`
      INSERT INTO product_families (name, store) VALUES (${`${TAG} ${name}`}, ${`${STORE}-main`}) RETURNING id`
    const ids: number[] = []
    for (const [i, label] of labels.entries()) {
      const [p] = await sql<{ id: number }[]>`
        INSERT INTO products (name, store, price, family_id, variant_label)
        VALUES (${`${TAG} ${name} ${i}`}, ${`${STORE}-main`}, 1, ${f.id}, ${label}) RETURNING id`
      ids.push(p.id)
    }
    return { id: f.id, ids }
  }
  try {
    const one = await mk("onemain", ["Red", "  ", "Blue"])
    const two = await mk("twomain", [null, "", "Blue"])
    const none = await mk("nomain", ["Red", "Blue"])
    const r = await getProductsPaginated({ page: 1, pageSize: 25, store: `${STORE}-main` })
    assert.equal(r.families[one.id].mainId, one.ids[1])
    assert.equal(r.families[two.id].mainId, null)
    assert.equal(r.families[none.id].mainId, null)
    // Still named when the search hides it.
    const s = await getProductsPaginated({ page: 1, pageSize: 25, store: `${STORE}-main`, search: "onemain 0" })
    assert.equal(s.families[one.id].mainId, one.ids[1])
  } finally {
    await sql`DELETE FROM products WHERE store = ${`${STORE}-main`}`
    await sql`DELETE FROM product_families WHERE store = ${`${STORE}-main`}`
  }
})

test("main is the member named like the family, else the one blank-labelled plain product", async () => {
  const store = `${STORE}-head`
  const family = async (name: string) => (await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} ${name}`}, ${store}) RETURNING id`)[0].id
  const mk = async (name: string, price: number, fam: number | null, label: string | null) => (await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${TAG} ${name}`}, ${store}, ${price}, ${fam}, ${label}) RETURNING id`)[0].id
  try {
    // Linked by the old dialog: the plain product has its full name as label, a colour has none.
    const x = await family("X")
    await mk("X - Ivory", 100, x, null)
    const plain = await mk("x ", 500, x, "10103 X")
    await mk("X - Brown", 200, x, "Brown")
    // A renamed family.
    const moon = await family("Moon Bag")
    const tote = await mk("Tote", 700, moon, null)
    await mk("Tote - Red", 800, moon, "Red")
    // Colours only, none of them labelled: no main.
    const y = await family("Y")
    await mk("Y - Ivory", 900, y, null)
    await mk("Y:Brown", 950, y, "Brown")
    const z = await family("Z")
    await mk("Z - Ivory", 40, z, null)
    await mk("Z \u2013 Brown", 50, z, null)
    await mk("middle", 300, null, null)

    const r = await getProductsPaginated({ page: 1, pageSize: 25, store, sortKey: "price", sortDir: "asc" })
    assert.equal(r.families[x].mainId, plain)
    assert.equal(r.families[x].memberIds[0], plain)
    assert.equal(r.rows.filter((p) => p.familyId === x)[0].id, plain)
    assert.equal(r.families[moon].mainId, tote)
    assert.equal(r.families[y].mainId, null)
    assert.equal(r.families[z].mainId, null)
    // Z by its lowest (40), middle 300, X by its main (500, not 100), Moon Bag 700, Y by lowest.
    const names = [...new Set(r.rows.map((p) => (p.familyId ? r.families[p.familyId].name : p.name)))]
    assert.deepEqual(names, ["Z", "middle", "X", "Moon Bag", "Y"].map((n) => `${TAG} ${n}`))
  } finally {
    await sql`DELETE FROM products WHERE store = ${store}`
    await sql`DELETE FROM product_families WHERE store = ${store}`
  }
})

test("a family with a main product sorts where the main's figure puts it", async () => {
  const store = `${STORE}-sort`
  const mk = async (name: string, price: number, family: number | null, label: string | null) => {
    await sql`
      INSERT INTO products (name, store, price, family_id, variant_label)
      VALUES (${`${TAG} ${name}`}, ${store}, ${price}, ${family}, ${label})`
  }
  const family = async (name: string) => (await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} ${name}`}, ${store}) RETURNING id`)[0].id
  const names = async (sortDir: "asc" | "desc", search?: string, sortKey = "price") => {
    const r = await getProductsPaginated({ page: 1, pageSize: 25, store, sortKey, sortDir, search })
    return [...new Set(r.rows.map((x) => (x.familyId ? r.families[x.familyId].name : x.name)))]
  }
  try {
    const moon = await family("moon")
    await mk("moon plain", 500, moon, null)
    await mk("moon colour", 100, moon, "Red")
    await mk("middle", 300, null, null)
    assert.deepEqual(await names("asc"), [`${TAG} middle`, `${TAG} moon`])
    assert.deepEqual(await names("desc"), [`${TAG} moon`, `${TAG} middle`])
    // Name is the family's own on screen, so the usual lowest member places it.
    assert.deepEqual(await names("asc", undefined, "name"), [`${TAG} middle`, `${TAG} moon`])
    assert.deepEqual(await names("desc", undefined, "name"), [`${TAG} moon`, `${TAG} middle`])
    // Main hidden by the filter: the matched colour places it, as before.
    await sql`UPDATE products SET gram = 1 WHERE store = ${store} AND name <> ${`${TAG} moon plain`}`
    const hidden = await getProductsPaginated({ page: 1, pageSize: 25, store, gram: "filled", sortKey: "price", sortDir: "asc" })
    assert.deepEqual(hidden.rows.map((x) => x.price), [100, 300])
    // Two blank labels are no main: the family keeps its lowest price.
    const two = await family("two")
    await mk("two a", 900, two, null)
    await mk("two b", 50, two, "")
    assert.deepEqual(await names("asc"), [`${TAG} two`, `${TAG} middle`, `${TAG} moon`])
  } finally {
    await sql`DELETE FROM products WHERE store = ${store}`
    await sql`DELETE FROM product_families WHERE store = ${store}`
  }
})

test("a newly added colour still brings a family with an old main to the top", async () => {
  const store = `${STORE}-new`
  const mk = async (name: string, at: string, family: number | null, label: string | null) => {
    await sql`
      INSERT INTO products (name, store, price, family_id, variant_label, created_at, updated_at)
      VALUES (${`${TAG} ${name}`}, ${store}, 1, ${family}, ${label}, ${at}, ${at})`
  }
  try {
    const [f] = await sql<{ id: number }[]>`
      INSERT INTO product_families (name, store) VALUES (${`${TAG} fresh`}, ${store}) RETURNING id`
    await mk("fresh plain", "2020-01-01", f.id, null)
    await mk("fresh between", "2025-01-01", null, null)
    await mk("fresh colour", "2030-01-01", f.id, "Red")
    for (const sortKey of ["id", "createdAt", "updatedAt"]) {
      const r = await getProductsPaginated({ page: 1, pageSize: 1, store, sortKey, sortDir: "desc" })
      assert.equal(r.families[f.id]?.id, f.id, sortKey)
    }
  } finally {
    await sql`DELETE FROM products WHERE store = ${store}`
    await sql`DELETE FROM product_families WHERE store = ${store}`
  }
})

test("a search returns only the matching variants but the family's full member list", async () => {
  const r = await getProductsPaginated({ page: 1, pageSize: 25, store: STORE, search: "yellow" })
  assert.equal(r.rows.length, 3)
  assert.equal(r.productCount, 3)
  assert.equal(r.totalCount, 1)
  assert.equal(r.families[famId].memberIds.length, 6)
})

test("searching by the family name finds its variants", async () => {
  const r = await getProductsPaginated({ page: 1, pageSize: 25, store: STORE, search: "zebrabag" })
  assert.equal(r.rows.length, 2)
  const n = await getProductsPaginated({ page: 1, pageSize: 25, store: STORE, name: "zebrabag" })
  assert.equal(n.rows.length, 2)
})

test("desc sort uses the family's MAX; skipCount keeps the sentinel", async () => {
  const r = await getProductsPaginated({ page: 1, pageSize: 1, store: STORE, sortKey: "price", sortDir: "desc" })
  assert.equal(r.families[famId]?.id, famId) // MAX 150 beats loose 20
  const s = await getProductsPaginated({ page: 1, pageSize: 1, store: STORE, skipCount: true })
  assert.equal(s.totalCount, PRODUCTS_TOTAL_COUNT_UNCHANGED)
  assert.equal(s.totalPages, PRODUCTS_TOTAL_COUNT_UNCHANGED)
  assert.equal(s.productCount, -1)
})

test("getProductIdsMatching returns ids and the true total past the cap", async () => {
  const r = await getProductIdsMatching({ store: STORE }, 3)
  assert.equal(r.ids.length, 3)
  assert.equal(r.total, 10)
  const all = await getProductIdsMatching({ search: "yellow", store: STORE }, 100)
  assert.equal(all.ids.length, 3)
  assert.equal(all.total, 3)
})

test("buildProductWhere numbers its params from $1", () => {
  const { where, params } = buildProductWhere({ search: "x", store: "y" })
  assert.equal(params.length, 2)
  assert.match(where, /\$1/)
  assert.match(where, /\$2/)
})

test("a sort key that is only an object property falls back to the default", async () => {
  const ids = async (sortKey?: string) =>
    (await getProductsPaginated({ page: 1, pageSize: 25, store: STORE, sortKey })).rows.map((x) => x.id)
  const byDefault = await ids()
  for (const key of ["constructor", "toString", "__proto__"]) assert.deepEqual(await ids(key), byDefault, key)
})
