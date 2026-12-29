import { test } from "node:test"
import assert from "node:assert/strict"
import type { ExcessTransitItem } from "./db"
import {
  stockDispatchRow, stockArrivalRow, mergeStockRows, stockSelKey, isStockKey, splitSelection, stockLabel,
  type CustomerLine, type WithStock,
} from "./transit-rows"

const x = (over: Partial<ExcessTransitItem>): ExcessTransitItem => ({
  rowNumber: 7, event: "EV", items: "Labubu Pink", store: "Popmart", reason: "overbuy",
  unitBuy: 2, unitDispatch: 2, unitArrive: 0, pending: 2, receipt: "",
  dispatchReceipt: "CJI-0412", dispatchedAt: "2026-12-20",
  ...over,
})

type Bare = { event: string; store: string; productName: string; stockRow?: number }
const c = (event: string, store: string, productName: string): Bare => ({ event, store, productName })

test("a stock line dressed for Dispatch carries its count and no orders", () => {
  const r = stockDispatchRow(x({ unitBuy: 5, unitDispatch: 3, pending: 2 }))
  assert.equal(r.productName, "Labubu Pink")
  assert.equal(r.totalUnits, 2)
  assert.equal(r.totalOriginal, 5)
  assert.deepEqual(r.orders, [])
  assert.deepEqual(r.orderIds, [])
  assert.equal(r.stockRow, 7)
})

test("a stock line dressed for Receiving carries its box where the page reads boxes", () => {
  const r = stockArrivalRow(x({ unitDispatch: 4, unitArrive: 1, pending: 3 }))
  assert.equal(r.totalPending, 3)
  assert.equal(r.totalBought, 4)
  assert.equal(r.orders.length, 1)
  assert.equal(r.orders[0].dispatchReceipt, "CJI-0412")
  assert.equal(r.orders[0].dispatchedAt, "2026-12-20")
  assert.equal(r.orders[0].pending, 3)
})

test("a stock line sits directly under the customer line for the same product", () => {
  const out = mergeStockRows(
    [c("EV", "Popmart", "Hirono"), c("EV", "Popmart", "Labubu Pink"), c("EV", "Popmart", "Molly")],
    [{ ...c("EV", "Popmart", "Labubu Pink"), stockRow: 7 }],
  )
  assert.deepEqual(out.map((r) => r.productName), ["Hirono", "Labubu Pink", "Labubu Pink", "Molly"])
  assert.equal(out[2].stockRow, 7)
})

test("a second stock line for the product follows the first", () => {
  const out = mergeStockRows(
    [c("EV", "Popmart", "Labubu Pink"), c("EV", "Popmart", "Molly")],
    [{ ...c("EV", "Popmart", "Labubu Pink"), stockRow: 7 }, { ...c("EV", "Popmart", "Labubu Pink"), stockRow: 8 }],
  )
  assert.deepEqual(out.map((r) => r.stockRow), [undefined, 7, 8, undefined])
})

test("stock with no customer line sorts by name inside its store", () => {
  const out = mergeStockRows(
    [c("EV", "Popmart", "Hirono"), c("EV", "Popmart", "Molly")],
    [c("EV", "Popmart", "Labubu Pink")],
  )
  assert.deepEqual(out.map((r) => r.productName), ["Hirono", "Labubu Pink", "Molly"])
})

test("stock whose name matches no product lands under its event's — store", () => {
  const out = mergeStockRows(
    [c("EV1", "Popmart", "Hirono"), c("EV2", "Miniso", "Pouch")],
    [c("EV1", "", "Mystery Box")],
  )
  assert.deepEqual(out.map((r) => r.productName), ["Hirono", "Mystery Box", "Pouch"])
})

test("stock on a trip with no customer lines goes last", () => {
  const out = mergeStockRows([c("EV1", "Popmart", "Hirono")], [c("EV9", "Popmart", "Labubu Pink")])
  assert.deepEqual(out.map((r) => r.event), ["EV1", "EV9"])
})

test("the customer lines are not reordered or mutated by merging", () => {
  const customers = [c("EV", "Popmart", "Molly"), c("EV", "Popmart", "Hirono")]
  const out = mergeStockRows(customers, [c("EV", "Popmart", "Labubu Pink")])
  assert.equal(customers.length, 2)
  assert.deepEqual(out.filter((r) => r.productName !== "Labubu Pink").map((r) => r.productName), ["Molly", "Hirono"])
})

test("a stock key cannot be read as a customer key", () => {
  assert.equal(stockSelKey(12), "stock#12")
  assert.equal(stockSelKey(12, "CJI-0412"), "stock#12|CJI-0412")
  assert.ok(isStockKey(stockSelKey(12)))
  assert.ok(!isStockKey("POCN202603|12"))
})

test("a selection splits so no stock line reaches a customer save", () => {
  const stock = stockDispatchRow(x({}))
  const cust = { event: "EV", productName: "Labubu Pink" }
  const out = splitSelection<{ event: string; productName: string }>([cust, stock])
  assert.deepEqual(out.customer, [cust])
  assert.deepEqual(out.stock.map((s) => s.rowNumber), [7])
})

test("only stock ticked leaves nothing for a customer-only action", () => {
  assert.equal(splitSelection([stockDispatchRow(x({}))]).customer.length, 0)
})

test("stock that belongs to no trip is filed under —, not under nothing", () => {
  // excess_purchase.event is nullable: stock entered by hand need not name a
  // trip. Left as it comes, the list groups it under a blank heading and the
  // search — which lower-cases the trip name — throws on it.
  assert.equal(stockDispatchRow(x({ event: "" })).event, "—")
  assert.equal(stockArrivalRow(x({ event: "" })).event, "—")
  assert.equal(stockDispatchRow(x({ event: null as unknown as string })).event, "—")
})

test("stock on no trip goes to the bottom of the list", () => {
  const out = mergeStockRows(
    [c("EV1", "Popmart", "Hirono")],
    [c(stockDispatchRow(x({ event: "" })).event, "Popmart", "Labubu Pink")],
  )
  assert.deepEqual(out.map((r) => r.event), ["EV1", "—"])
})

test("the icon's label names the reason in words", () => {
  assert.equal(stockLabel("overbuy", { overbuy: "Overbuy" }), "Inventory · Overbuy")
})

test("a reason nobody wrote a label for is shown as it was typed, never as 'undefined'", () => {
  // The reason column is free text: rows carry values no label map knows.
  assert.equal(stockLabel("shelf-seed", { overbuy: "Overbuy" }), "Inventory · shelf-seed")
  assert.equal(stockLabel("", { overbuy: "Overbuy" }), "Inventory")
})

test("a row that may be stock does not type-check as a customer line", () => {
  // The customer saves allocate by product to whoever ordered. What keeps a
  // stock line out of them has to be the compiler, not four hand-written
  // ternaries: this file is type-checked, and the line below must NOT compile.
  const customerOnly = (row: CustomerLine<{ event: string }>) => row.event
  const row = stockDispatchRow(x({})) as WithStock<{ event: string }>
  // @ts-expect-error a row not yet shown to be a customer line is refused
  customerOnly(row)
  // Once parted, the customer half is accepted as it is.
  assert.deepEqual(splitSelection<{ event: string }>([row, { event: "EV" }]).customer.map(customerOnly), ["EV"])
})

test("merging runs on a browser that has no findLastIndex", () => {
  // ES2023. A phone a few years old does not have it, and the list is the
  // whole page: a missing method there is a blank screen, not a missing line.
  const proto = Array.prototype as { findLastIndex?: unknown }
  const saved = proto.findLastIndex
  delete proto.findLastIndex
  try {
    const out = mergeStockRows(
      [c("EV", "Popmart", "Hirono"), c("EV", "Popmart", "Labubu Pink")],
      [{ ...c("EV", "Popmart", "Labubu Pink"), stockRow: 7 }, c("EV", "Miniso", "Pouch")],
    )
    assert.deepEqual(out.map((r) => r.productName), ["Hirono", "Labubu Pink", "Labubu Pink", "Pouch"])
  } finally {
    proto.findLastIndex = saved
  }
})
