import { test } from "node:test"
import assert from "node:assert/strict"
import type { BulkPriceRow } from "./db/bulk-price"
import type { ProductRow, FamilyMeta } from "./db"
import {
  parseValas, resultPill, previewTotals, totalsLine, excludeIdsFor, confirmTarget, previewPage, tickAllState,
  toggleAll, toggleExcluded, canConfirm, sharedValas, sharedCurrency, knownTargetRows, productsLabel, savedMessage,
  TIER_RATE_NOTE, PREVIEW_PAGE_SIZE,
} from "./bulk-preview"

function row(id: number, over: Partial<BulkPriceRow> = {}): BulkPriceRow {
  return {
    id, name: `Product ${id}`, variantLabel: null, pricingMethod: "overseas",
    priceBefore: 100_000, priceAfter: 100_000, costBefore: 80_000, costAfter: 80_000,
    status: "unchanged", ...over,
  }
}
const up = (id: number, over: Partial<BulkPriceRow> = {}) =>
  row(id, { status: "price_changed", priceAfter: 110_000, costAfter: 88_000, ...over })
const down = (id: number) => row(id, { status: "price_changed", priceAfter: 90_000 })
const cost = (id: number) => row(id, { status: "updated", pricingMethod: "target_price", costAfter: 85_000 })
const skipped = (id: number, reason = "No country") => row(id, { status: "skipped", reason })
const none = new Set<number>()

// ── parseValas ────────────────────────────────────────────────────────────

test("parseValas: a plain or decimal number reads as itself", () => {
  assert.equal(parseValas("155"), 155)
  assert.equal(parseValas("155.5"), 155.5)
  assert.equal(parseValas(" 2000 "), 2000)
})

test("parseValas: empty, 0, negative and non-numeric are no store price", () => {
  for (const s of ["", "   ", "0", "0.00", "-5", "abc", "12abc", "Infinity", "NaN"]) {
    assert.equal(parseValas(s), null, JSON.stringify(s))
  }
})

test("parseValas: rounds to the cent valas is stored at, so the preview prices what is stored", () => {
  assert.equal(parseValas("155.555"), 155.56)
  assert.equal(parseValas("155.554"), 155.55)
  // Rounds to nothing: no store price.
  assert.equal(parseValas("0.004"), null)
})

// ── resultPill ────────────────────────────────────────────────────────────

test("resultPill: a price that rises is Price up, one that falls Price down", () => {
  assert.deepEqual(resultPill(up(1), none, { action: "reprice" }), { label: "Price up", tone: "up" })
  assert.deepEqual(resultPill(down(1), none, { action: "reprice" }), { label: "Price down", tone: "down" })
})

test("resultPill: same price, new cost is Cost updated", () => {
  assert.deepEqual(resultPill(cost(1), none, { action: "reprice" }), { label: "Cost updated", tone: "cost" })
})

test("resultPill: skipped carries the server's reason", () => {
  assert.deepEqual(resultPill(skipped(1, "No country, so no store price in a foreign currency"), none, { action: "set_valas" }), {
    label: "Skipped", tone: "neutral", note: "No country, so no store price in a foreign currency",
  })
})

test("resultPill: an unticked row is Left out whatever it would have been", () => {
  assert.deepEqual(resultPill(up(1), new Set([1]), { action: "reprice" }), { label: "Left out", tone: "neutral" })
  // The server's own "excluded" too.
  assert.deepEqual(resultPill(row(1, { status: "excluded" }), none, { action: "reprice" }), { label: "Left out", tone: "neutral" })
})

test("resultPill: an unchanged Rate row in a reprice says it follows the rate tiers", () => {
  for (const m of ["tier_kurs", "flat_kurs"] as const) {
    assert.deepEqual(resultPill(row(1, { pricingMethod: m }), none, { action: "reprice" }), {
      label: "Unchanged", tone: "neutral", note: TIER_RATE_NOTE,
    })
  }
  assert.equal(TIER_RATE_NOTE, "Follows Settings → Rate tiers, not the country rate")
})

test("resultPill: no tier note on other unchanged rows, a changed Rate row, or a set store price", () => {
  assert.deepEqual(resultPill(row(1), none, { action: "reprice" }), { label: "Unchanged", tone: "neutral" })
  assert.deepEqual(resultPill(up(1, { pricingMethod: "tier_kurs" }), none, { action: "reprice" }), { label: "Price up", tone: "up" })
  assert.deepEqual(resultPill(row(1, { pricingMethod: "tier_kurs" }), none, { action: "set_valas" }), { label: "Unchanged", tone: "neutral" })
})

// ── previewTotals ─────────────────────────────────────────────────────────

test("previewTotals: counts each result; saveCount is the price and cost changes", () => {
  const rows = [up(1), up(2), down(3), cost(4), row(5), skipped(6)]
  assert.deepEqual(previewTotals(rows, none), {
    priceUp: 2, priceDown: 1, costUpdated: 1, unchanged: 1, leftOut: 0, skipped: 1, saveCount: 4,
    skippedReason: "No country",
  })
})

test("previewTotals: an unticked row moves to Left out and out of saveCount", () => {
  const rows = [up(1), up(2), cost(3), row(4)]
  const t = previewTotals(rows, new Set([1, 3]))
  assert.equal(t.priceUp, 1)
  assert.equal(t.costUpdated, 0)
  assert.equal(t.leftOut, 2)
  assert.equal(t.saveCount, 1)
  // Unticking an unchanged row saves nothing either way.
  assert.equal(previewTotals(rows, new Set([4])).saveCount, 3)
})

test("previewTotals: an id that is not in the rows changes nothing", () => {
  assert.equal(previewTotals([up(1)], new Set([99])).leftOut, 0)
})

test("previewTotals: skippedReason only when every skipped row shares one", () => {
  assert.equal(previewTotals([skipped(1, "a"), skipped(2, "a")], none).skippedReason, "a")
  assert.equal(previewTotals([skipped(1, "a"), skipped(2, "b")], none).skippedReason, null)
  assert.equal(previewTotals([up(1)], none).skippedReason, null)
})

// ── totalsLine ────────────────────────────────────────────────────────────

test("totalsLine: the non-zero counts in order, the shared skip reason after skipped", () => {
  const t = previewTotals([up(1), up(2), cost(3), row(4), skipped(5, "Rate product with no country")], new Set([2]))
  assert.deepEqual(totalsLine(t), [
    { count: 1, label: "price up" },
    { count: 1, label: "cost updated" },
    { count: 1, label: "unchanged" },
    { count: 1, label: "left out" },
    { count: 1, label: "skipped: Rate product with no country" },
  ])
  assert.deepEqual(totalsLine(previewTotals([down(1)], none)), [{ count: 1, label: "price down" }])
})

// ── excludeIdsFor ─────────────────────────────────────────────────────────

test("excludeIdsFor: exactly the unticked ids among the rows, sorted", () => {
  const rows = [up(3), up(1), up(2)]
  assert.deepEqual(excludeIdsFor(rows, new Set([3, 1, 42])), [1, 3])
  assert.deepEqual(excludeIdsFor(rows, none), [])
})

// ── confirmTarget ─────────────────────────────────────────────────────────

test("confirmTarget: every row the dry run returned, by id — more than one preview page, skipped and left-out included", () => {
  const rows = Array.from({ length: PREVIEW_PAGE_SIZE * 2 + 3 }, (_, i) => up(200 - i))
  rows.push(skipped(7), row(5, { status: "excluded" }))
  const { ids } = confirmTarget(rows)
  assert.equal(ids.length, rows.length)
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b))
  assert.deepEqual(confirmTarget([up(2), up(2)]), { ids: [2] })
})

// ── ticking ───────────────────────────────────────────────────────────────

test("toggleExcluded: unticks then ticks again, without touching the given set", () => {
  const s = new Set([1])
  assert.deepEqual([...toggleExcluded(s, 2)].sort(), [1, 2])
  assert.deepEqual([...toggleExcluded(s, 1)], [])
  assert.deepEqual([...s], [1])
})

test("tickAllState / toggleAll: over the rows that can be saved, skipped ones aside", () => {
  const rows = [up(1), row(2), skipped(3)]
  assert.equal(tickAllState(rows, none), "checked")
  assert.equal(tickAllState(rows, new Set([1])), "indeterminate")
  assert.equal(tickAllState(rows, new Set([1, 2])), "unchecked")
  assert.deepEqual([...toggleAll(rows, none)].sort(), [1, 2])
  assert.deepEqual([...toggleAll(rows, new Set([1]))], [])
  assert.equal(tickAllState([skipped(1)], none), "unchecked")
})

// ── previewPage ───────────────────────────────────────────────────────────

test("previewPage: 50 rows a page, clamped to the last page", () => {
  assert.equal(PREVIEW_PAGE_SIZE, 50)
  const rows = Array.from({ length: 120 }, (_, i) => up(i + 1))
  const p1 = previewPage(rows, 0)
  assert.equal(p1.rows.length, 50)
  assert.equal(p1.rows[0].id, 1)
  assert.deepEqual([p1.page, p1.pageCount, p1.from, p1.to], [0, 3, 1, 50])
  const p3 = previewPage(rows, 2)
  assert.deepEqual([p3.rows.length, p3.from, p3.to], [20, 101, 120])
  // A re-run that came back shorter: the page is clamped, not empty.
  assert.equal(previewPage(rows.slice(0, 10), 2).page, 0)
  assert.deepEqual(previewPage([], 0), { rows: [], page: 0, pageCount: 1, from: 0, to: 0 })
})

// ── canConfirm ────────────────────────────────────────────────────────────

test("canConfirm: only with a preview for the current valas, something to save, nothing in flight", () => {
  const ok = { hasPreview: true, valasMatches: true, loading: false, pending: false, saving: false, saveCount: 3 }
  assert.equal(canConfirm(ok), true)
  assert.equal(canConfirm({ ...ok, hasPreview: false }), false)
  assert.equal(canConfirm({ ...ok, valasMatches: false }), false)
  assert.equal(canConfirm({ ...ok, loading: true }), false)
  assert.equal(canConfirm({ ...ok, pending: true }), false)
  assert.equal(canConfirm({ ...ok, saving: true }), false)
  assert.equal(canConfirm({ ...ok, saveCount: 0 }), false)
})

// ── sharedValas ───────────────────────────────────────────────────────────

test("sharedValas: the one valas the priced rows share, else null", () => {
  assert.equal(sharedValas([{ valas: 145, countryId: 1 }, { valas: 145, countryId: 1 }]), 145)
  assert.equal(sharedValas([{ valas: 145, countryId: 1 }, { valas: 120, countryId: 1 }]), null)
  // A row with no country gets no store price, so its valas doesn't count.
  assert.equal(sharedValas([{ valas: 145, countryId: 1 }, { valas: 0, countryId: null }]), 145)
  assert.equal(sharedValas([]), null)
})

test("sharedCurrency: the one currency of the rows with a country, else null", () => {
  assert.equal(sharedCurrency([{ countryId: 1, countryCurrency: "EUR" }, { countryId: 1, countryCurrency: "EUR" }]), "EUR")
  assert.equal(sharedCurrency([{ countryId: 1, countryCurrency: "EUR" }, { countryId: 2, countryCurrency: "JPY" }]), null)
  assert.equal(sharedCurrency([{ countryId: 1, countryCurrency: "EUR" }, { countryId: null, countryCurrency: "" }]), "EUR")
  assert.equal(sharedCurrency([{ countryId: 1, countryCurrency: "" }]), null)
  assert.equal(sharedCurrency([]), null)
})

// ── knownTargetRows ───────────────────────────────────────────────────────

const prow = (id: number) => ({ id, valas: 145, countryId: 1, countryCurrency: "EUR" }) as ProductRow
const fmeta = (id: number, memberIds: number[]) =>
  ({ id, name: "F", store: "S", memberIds, variantCount: memberIds.length, minPrice: 0, maxPrice: 0 }) as FamilyMeta

test("knownTargetRows: a family's members when the page knows every one, else null", () => {
  const byId = new Map([1, 2, 3].map((id) => [id, prow(id)]))
  const ctx = { byId, families: { 7: fmeta(7, [1, 2]), 8: fmeta(8, [3, 4]) }, pageRows: [], productCount: 0 }
  assert.deepEqual(knownTargetRows({ familyId: 7 }, ctx)?.map((r) => r.id), [1, 2])
  // Member 4 is hidden by the search and was never fetched.
  assert.equal(knownTargetRows({ familyId: 8 }, ctx), null)
  assert.equal(knownTargetRows({ familyId: 9 }, ctx), null)
})

test("knownTargetRows: ticked ids when all are known; a filter only when the page holds every match", () => {
  const byId = new Map([1, 2].map((id) => [id, prow(id)]))
  const ctx = { byId, families: {}, pageRows: [prow(1), prow(2)], productCount: 2 }
  assert.deepEqual(knownTargetRows({ ids: [1, 2] }, ctx)?.map((r) => r.id), [1, 2])
  assert.equal(knownTargetRows({ ids: [1, 5] }, ctx), null)
  assert.deepEqual(knownTargetRows({ filters: {} }, ctx)?.map((r) => r.id), [1, 2])
  assert.equal(knownTargetRows({ filters: {} }, { ...ctx, productCount: 214 }), null)
})

// ── copy ──────────────────────────────────────────────────────────────────

test("productsLabel / savedMessage: the count from the server's totals", () => {
  assert.equal(productsLabel(1), "1 product")
  assert.equal(productsLabel(199), "199 products")
  assert.equal(
    savedMessage({ price_changed: 188, updated: 11, unchanged: 13, skipped: 1, excluded: 1 }),
    "Saved 199 products",
  )
  assert.equal(savedMessage({ price_changed: 0, updated: 1, unchanged: 0, skipped: 0, excluded: 0 }), "Saved 1 product")
})
