import { test } from "node:test"
import assert from "node:assert/strict"
import type { ProductRow } from "./db/types"
import { calcAbroadPrice } from "./pricing"
import { buildProductSaveBody, draftFromRow } from "./product-save-body"

function row(over: Partial<ProductRow>): ProductRow {
  return {
    id: 1, name: "Bag", store: "MUJI", price: 0, gram: 0,
    countryId: null, countryName: "", countryCurrency: "",
    valas: 0, kurs: 0, tieredKurs: null, cargoPerKg: 0,
    profitPct: 0, operationalFee: 5000, packingFee: 5000, cost: 0, profitFixed: 0,
    flatFeeMode: "fixed", pricingMethod: "overseas", isActive: true,
    familyId: null, variantLabel: null, createdAt: "", updatedAt: "",
    ...over,
  }
}

const ctxFor = (r: ProductRow, country: { kurs: number; cargoPerKg: number } | null) => ({
  row: { countryId: r.countryId, kurs: r.kurs, cargoPerKg: r.cargoPerKg },
  country,
  profitMarginRoundTo: 5000,
})

test("overseas reprice picks up the country's new rate", () => {
  const r = row({
    pricingMethod: "overseas", countryId: 1, kurs: 105, cargoPerKg: 150000,
    valas: 16500, gram: 900, profitPct: 20, operationalFee: 5000, packingFee: 5000,
  })
  const body = buildProductSaveBody(draftFromRow(r), ctxFor(r, { kurs: 110, cargoPerKg: 150000 }))
  assert.equal(body.kurs, 110)
  assert.equal(body.price, calcAbroadPrice({
    valas: 16500, kurs: 110, gram: 900, cargoPerKg: 150000, profitPct: 20,
    operationalFee: 5000, packingFee: 5000, roundTo: 5000,
  }).price)
})

test("a Rate product keeps its own cost rate", () => {
  for (const method of ["tier_kurs", "flat_kurs"] as const) {
    const r = row({ pricingMethod: method, countryId: 1, kurs: 105, cargoPerKg: 140000, valas: 100 })
    const country = { kurs: 110, cargoPerKg: 150000 }
    const body = buildProductSaveBody(draftFromRow(r), ctxFor(r, country))
    assert.equal(body.kurs, 105, method)
    assert.equal(body.cargoPerKg, country.cargoPerKg, method)
  }
})

test("a Rate product moved to another country takes that country's rate", () => {
  for (const method of ["tier_kurs", "flat_kurs"] as const) {
    const r = row({ pricingMethod: method, countryId: 1, kurs: 105, valas: 100 })
    const country = { kurs: 9500, cargoPerKg: 120000 }
    const draft = { ...draftFromRow(r), countryId: 2 }
    const body = buildProductSaveBody(draft, ctxFor(r, country))
    assert.equal(body.kurs, country.kurs, method)
  }
})

test("valas-mode Tier Fee sends its saved fee", () => {
  const r = row({ pricingMethod: "tier_fee", countryId: 1, kurs: 105, valas: 1000, profitFixed: 25000 })
  const body = buildProductSaveBody(draftFromRow(r), ctxFor(r, { kurs: 105, cargoPerKg: 0 }))
  assert.equal(body.profitFixed, r.profitFixed)
})

test("rupiah Tier Fee rounds to 1000", () => {
  const r = row({ pricingMethod: "tier_fee", countryId: null, cost: 101200, profitFixed: 15000 })
  const body = buildProductSaveBody(draftFromRow(r), ctxFor(r, null))
  assert.equal(body.price, 117000)
})

test("Target Price sends its typed price", () => {
  const r = row({ pricingMethod: "target_price", countryId: null, cost: 80000, price: 123456 })
  const body = buildProductSaveBody(draftFromRow(r), ctxFor(r, null))
  assert.equal(body.price, r.price)
})

test("a rupiah row sends no valas, rate or freight", () => {
  // A stale valas/rate left on a row whose country was cleared must not be sent.
  const r = row({ pricingMethod: "tier_fee", countryId: null, valas: 50, kurs: 105, cargoPerKg: 150000 })
  const body = buildProductSaveBody(draftFromRow(r), ctxFor(r, null))
  assert.equal(body.valas, 0)
  assert.equal(body.kurs, 0)
  assert.equal(body.cargoPerKg, 0)
})
