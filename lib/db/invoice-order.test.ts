import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { getInvoiceForCustomer, getPublicInvoiceForCustomer } from "./invoice"

// A customer's trips are listed newest first by when each trip was created.
// Not by when it was last touched: closing out old trips edits them all at
// once, and on 20 Dec 2026 that put six finished trips above the one still
// running.
const TAG = `invord${process.hrtime.bigint()}`
const OLD = `${TAG}_A_OLDEST`
const MID = `${TAG}_B_MIDDLE`
const FRESH = `${TAG}_C_NEWEST`
const WHO = `${TAG}_cust`
let productId = 0

before(async () => {
  const [p] = await sql<{ id: number }[]>`SELECT id FROM products ORDER BY id LIMIT 1`
  productId = p.id
  await sql`INSERT INTO customers (instagram_id) VALUES (${WHO})`

  // Created oldest-to-newest in the order A, B, C.
  for (const [i, name] of [OLD, MID, FRESH].entries()) {
    await sql`
      INSERT INTO events (name, warehouse_id, created_at)
      SELECT ${name}, id, NOW() - ${`${3 - i} days`}::interval FROM warehouses ORDER BY id LIMIT 1`
    await sql`
      INSERT INTO orders (event, customer, product_id, unit_price, unit)
      VALUES (${name}, ${WHO}, ${productId}, 100000, 1)`
  }
})

after(async () => {
  await sql`DELETE FROM orders WHERE customer = ${WHO}`
  await sql`DELETE FROM events WHERE name LIKE ${`${TAG}%`}`
  await sql`DELETE FROM customers WHERE instagram_id = ${WHO}`
  await sql.end()
})

const ours = (ids: string[]) => ids.filter((id) => id.startsWith(TAG))

async function dashboardOrder() {
  const result = await getInvoiceForCustomer(WHO)
  return ours(result.events.map((e) => e.eventId))
}

async function publicOrder() {
  const result = await getPublicInvoiceForCustomer(WHO, sql)
  return ours(result.events.map((e) => e.eventId))
}

test("trips are listed newest first by when they were created", async () => {
  assert.deepEqual(await dashboardOrder(), [FRESH, MID, OLD])
  assert.deepEqual(await publicOrder(), [FRESH, MID, OLD])
})

test("editing an old trip does not move it above a newer one", async () => {
  await sql`UPDATE events SET updated_at = NOW() + interval '1 minute', is_active = false WHERE name = ${OLD}`
  await sql`UPDATE events SET updated_at = NOW() + interval '2 minutes' WHERE name = ${MID}`
  assert.deepEqual(await dashboardOrder(), [FRESH, MID, OLD])
  assert.deepEqual(await publicOrder(), [FRESH, MID, OLD])
})

test("two trips created at the same moment: the later one comes first", async () => {
  // Imported trips once shared a creation time to the microsecond. The id
  // decides between them, so the order is fixed rather than left to the
  // alphabet. OLD was inserted first, so its id is the lower one.
  await sql`UPDATE events SET created_at = (SELECT created_at FROM events WHERE name = ${FRESH}) WHERE name = ${OLD}`
  assert.deepEqual(await dashboardOrder(), [FRESH, OLD, MID])
  assert.deepEqual(await publicOrder(), [FRESH, OLD, MID])
})
