import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { getVariantSuggestions, applyVariantGroups } from "./product-families"

const TAG = "matchertest"

async function add(name: string, familyId: number | null = null, label: string | null = null): Promise<number> {
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${TAG} ${name}`}, 'MUJI', 100000, ${familyId}, ${label}) RETURNING id`
  return p.id
}

async function addFamily(name: string): Promise<number> {
  const [f] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} ${name}`}, 'MUJI') RETURNING id`
  return f.id
}

async function row(id: number) {
  const [r] = await sql<{ family_id: number | null; variant_label: string | null }[]>`
    SELECT family_id, variant_label FROM products WHERE id = ${id}`
  return r
}

const mine = async () => (await getVariantSuggestions()).filter((g) => g.parentName.startsWith(TAG))
const apply = (groups: { parentId: number; childIds: number[] }[]) =>
  sql.begin((tx) => applyVariantGroups(groups, tx))

async function clean() {
  await sql`DELETE FROM products WHERE name LIKE ${`${TAG}%`}`
  await sql`DELETE FROM product_families WHERE name LIKE ${`${TAG}%`}`
}

before(clean)
after(async () => {
  await clean()
  await sql.end()
})

test("apply links a group, which is then no longer suggested", async () => {
  const bag = await add("Bag")
  const brown = await add("Bag - Brown")
  const ivory = await add("Bag - Ivory")
  assert.ok((await mine()).some((g) => g.parentId === bag))

  const result = await apply([{ parentId: bag, childIds: [brown, ivory] }])
  assert.deepEqual(result, { linked: 1, failed: [] })

  const parent = await row(bag)
  assert.ok(parent.family_id)
  assert.equal(parent.variant_label, null)
  assert.deepEqual(await row(brown), { family_id: parent.family_id, variant_label: "Brown" })
  assert.deepEqual(await row(ivory), { family_id: parent.family_id, variant_label: "Ivory" })
  const [f] = await sql`SELECT name FROM product_families WHERE id = ${parent.family_id}`
  assert.equal(f.name, `${TAG} Bag`)
  assert.ok(!(await mine()).some((g) => g.parentId === bag))
})

test("a parent already in a family keeps its label and the child joins it", async () => {
  const fam = await addFamily("Existing")
  const parent = await add("Tote", fam, "Plain-ish")
  const child = await add("Tote - Red")
  assert.deepEqual(await apply([{ parentId: parent, childIds: [child] }]), { linked: 1, failed: [] })
  assert.deepEqual(await row(parent), { family_id: fam, variant_label: "Plain-ish" })
  assert.deepEqual(await row(child), { family_id: fam, variant_label: "Red" })
})

test("a family already named after the plain product is joined", async () => {
  const fam = await addFamily("Clash")
  const other = await add("Unrelated", fam, "A")
  const parent = await add("Clash")
  const child = await add("Clash - Red")

  assert.deepEqual(await apply([{ parentId: parent, childIds: [child] }]), { linked: 1, failed: [] })
  assert.deepEqual(await row(parent), { family_id: fam, variant_label: null })
  assert.deepEqual(await row(child), { family_id: fam, variant_label: "Red" })
  assert.deepEqual(await row(other), { family_id: fam, variant_label: "A" })
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM product_families WHERE name = ${`${TAG} Clash`}`
  assert.equal(n, 1)
})

test("a group that cannot be linked fails alone; another still links", async () => {
  // The parent's family sits in another store, which linkAsVariants refuses.
  const [f] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${`${TAG} Astray`}, 'UNIQLO') RETURNING id`
  const bad = await add("Belt", f.id)
  const badChild = await add("Belt - Red")
  const ok = await add("Fine")
  const okChild = await add("Fine - Red")

  const result = await apply([
    { parentId: bad, childIds: [badChild] },
    { parentId: ok, childIds: [okChild] },
  ])
  assert.equal(result.linked, 1)
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].parentId, bad)
  assert.match(result.failed[0].error, /is in UNIQLO/)
  assert.equal((await row(badChild)).family_id, null)
  assert.ok((await row(okChild)).family_id)
})

test("childIds that no longer match are ignored", async () => {
  const parent = await add("Cap")
  const child = await add("Cap - Red")
  const stranger = await add("Sock")
  const taken = await add("Cap - Blue", await addFamily("Other"), "Blue")
  const takenBefore = await row(taken)

  const result = await apply([{ parentId: parent, childIds: [child, stranger, taken, 999999999] }])
  assert.deepEqual(result, { linked: 1, failed: [] })
  assert.equal((await row(stranger)).family_id, null)
  assert.deepEqual(await row(taken), takenBefore)
  assert.equal((await row(child)).variant_label, "Red")
})

test("a group with nothing left to link is reported, and nothing is written", async () => {
  const parent = await add("Hat")
  const stranger = await add("Scarf")
  const result = await apply([{ parentId: parent, childIds: [stranger] }])
  assert.equal(result.linked, 0)
  assert.equal(result.failed[0].parentId, parent)
  assert.equal((await row(parent)).family_id, null)
})
