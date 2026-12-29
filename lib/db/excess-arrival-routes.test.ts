import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { getExcessArrivalPending } from "./fulfillment"

// Spare stock travels in the same boxes as customer orders, so on the
// Receiving List it has to follow the same tabs. Listed on every tab, a stock
// line still at sea reads as something to find on the bench today.

const TAG = `stockroute${process.hrtime.bigint()}`
const EVENT = `${TAG}_EV`

before(async () => {
  await sql`INSERT INTO events (name, warehouse_id) SELECT ${EVENT}, id FROM warehouses ORDER BY id LIMIT 1`

  // Two units of each, all dispatched, none arrived: one flew, one went by
  // sea, one left with no tracking number at all.
  for (const [suffix, receipt] of [["air", `CJI-${TAG}`], ["sea", `MNC-${TAG}`], ["none", ""]] as const) {
    await sql`
      INSERT INTO excess_purchase (event, items, unit_buy, unit_dispatch, dispatch_receipt, dispatched_at)
      VALUES (${EVENT}, ${`${TAG}_${suffix}`}, 2, 2, ${receipt}, NOW())`
  }
})

after(async () => {
  await sql`DELETE FROM excess_purchase WHERE event = ${EVENT}`
  await sql`DELETE FROM excess_purchase WHERE items = ${`${TAG}_notrip`}`
  await sql`DELETE FROM events WHERE name = ${EVENT}`
  await sql.end()
})

test("unfiltered, every stock line in transit is listed with its box", async () => {
  const rows = await getExcessArrivalPending(EVENT)
  assert.equal(rows.length, 3)
  const air = rows.find((r) => r.items === `${TAG}_air`)!
  assert.equal(air.dispatchReceipt, `CJI-${TAG}`)
  assert.match(air.dispatchedAt, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(air.pending, 2)
})

test("the air tab lists only stock that flew", async () => {
  const rows = await getExcessArrivalPending(EVENT, "air")
  assert.deepEqual(rows.map((r) => r.items), [`${TAG}_air`])
})

test("stock sent with no tracking number is on Other and nowhere else", async () => {
  const other = await getExcessArrivalPending(EVENT, "other")
  assert.deepEqual(other.map((r) => r.items), [`${TAG}_none`])
  assert.equal(other[0].dispatchReceipt, "")
  const sea = await getExcessArrivalPending(EVENT, "sea")
  assert.deepEqual(sea.map((r) => r.items), [`${TAG}_sea`])
})

test("'all' is the same as no route", async () => {
  assert.equal((await getExcessArrivalPending(EVENT, "all")).length, 3)
})

test("stock on no trip comes back with an empty trip, never null", async () => {
  // The column is nullable; the type says string. A null here reaches screens
  // that sort, group and search by trip name.
  await sql`
    INSERT INTO excess_purchase (event, items, unit_buy, unit_dispatch, dispatch_receipt, dispatched_at)
    VALUES (NULL, ${`${TAG}_notrip`}, 1, 1, ${`CJI-${TAG}`}, NOW())`
  const row = (await getExcessArrivalPending()).find((r) => r.items === `${TAG}_notrip`)
  assert.ok(row, "listed when no trip is asked for")
  assert.equal(row.event, "")
})
