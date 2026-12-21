// The one place a product save's request body is built.
//
// Two callers need exactly the same body: the Edit Product modal's Save, and the bulk
// Reprice, which must produce what opening the modal and pressing Save would have — no more,
// no less. Two copies of these rules would drift the day either learned a new field.
//
// Runs in the browser, so its runtime imports stay limited to the pure math in ./pricing
// and ./tier-fee. Everything else is `import type`.
//
// The server (lib/product-save-server.ts → computeProductPrice) remains the authority for
// tier_kurs, flat_kurs, flat_fee and valas-mode tier_fee: it recomputes their price and
// only falls back to the STORED price, never to body.price, when its formula yields 0. So
// for those four this sends the stored price as a placeholder rather than duplicating
// server-side lookups (kurs tiers, flat-fee settings) it has no access to.

import { calcAbroadPrice, calcRupiahFeePrice, ceilTo, isKursMethod } from "./pricing"
import type { FlatFeeMode, PricingMethod } from "./pricing"
import { RUPIAH_TIER_FEE_ROUND_TO } from "./tier-fee"
import type { ProductRow } from "./db/types"

/** The modal's editable fields, already coerced to numbers. */
export interface SaveDraft {
  name: string
  store: string
  method: PricingMethod
  countryId: number | null
  valas: number
  gram: number
  profitPct: number
  opFee: number
  packFee: number
  flatFeeMode: FlatFeeMode
  cost: number
  profitFixed: number
  /** Target Price's typed price; the stored price for every other method. */
  price: number
}

export interface SaveContext {
  /** The stored row, for the snapshots a save keeps unless the country changed. */
  row: Pick<ProductRow, "countryId" | "kurs" | "cargoPerKg">
  /** The DRAFT's country — its live rate and freight — or null when it has none. */
  country: { kurs: number; cargoPerKg: number } | null
  /** product_defaults.profit_margin_round_to, for overseas. */
  profitMarginRoundTo: number
}

/** A draft that, saved unchanged, re-saves the row as it stands. */
export function draftFromRow(row: ProductRow): SaveDraft {
  return {
    name: row.name,
    store: row.store,
    method: row.pricingMethod,
    countryId: row.countryId,
    valas: row.valas,
    gram: row.gram,
    profitPct: row.profitPct,
    opFee: row.operationalFee,
    packFee: row.packingFee,
    flatFeeMode: row.flatFeeMode,
    cost: row.cost,
    profitFixed: row.profitFixed,
    price: row.price,
  }
}

/** The PUT /api/sheets/products/[id] body for this draft. */
export function buildProductSaveBody(draft: SaveDraft, ctx: SaveContext): Record<string, unknown> {
  const { row, country } = ctx
  const hasCountry = draft.countryId != null
  const abroad = draft.method === "overseas"
  const kursMethod = isKursMethod(draft.method)
  const tierFeeValas = draft.method === "tier_fee" && hasCountry
  const tierFeeRupiah = draft.method === "tier_fee" && !hasCountry
  const flatFeeRupiah = draft.method === "flat_fee" && !hasCountry
  const targetRupiah = draft.method === "target_price" && !hasCountry

  const liveKurs = country?.kurs ?? row.kurs
  const liveCargo = country?.cargoPerKg ?? row.cargoPerKg

  // A Rate row was costed at the markup rate live when it was added, and that figure lives in
  // products.kurs. Keep it: rewriting it from countries.kurs on an unrelated edit would
  // re-cost the row at a rate it was never priced with. The exception is a country change,
  // where the old snapshot is a rate for the wrong currency entirely.
  const rateCostKurs = draft.countryId === row.countryId ? row.kurs : liveKurs

  let price: number
  if (abroad) {
    price = calcAbroadPrice({
      valas: draft.valas,
      kurs: liveKurs,
      gram: draft.gram,
      cargoPerKg: liveCargo,
      profitPct: draft.profitPct,
      operationalFee: draft.opFee,
      packingFee: draft.packFee,
      roundTo: ctx.profitMarginRoundTo,
    }).price
  } else if (tierFeeRupiah) {
    price = ceilTo(calcRupiahFeePrice(draft.cost, draft.profitFixed), RUPIAH_TIER_FEE_ROUND_TO)
  } else {
    // target_price: the typed price. The server-authoritative four: a placeholder the
    // server never reads on an update (see the header).
    price = draft.price
  }

  return {
    name: draft.name.trim(),
    store: draft.store.trim(),
    price,
    gram: draft.gram,
    pricingMethod: draft.method,
    countryId: draft.countryId,
    // Keyed on the country's presence, not on the method: that is what decides whether the
    // row is priced in foreign currency at all, for every method.
    valas: hasCountry ? draft.valas : 0,
    kurs: kursMethod ? rateCostKurs : hasCountry ? liveKurs : 0,
    // Every foreign-currency method books freight into cost; only the rupiah modes have no
    // weight term.
    cargoPerKg: hasCountry ? liveCargo : 0,
    profitPct: abroad ? draft.profitPct : 0,
    operationalFee: abroad ? draft.opFee : 5000,
    flatFeeMode: draft.flatFeeMode,
    // The Rate methods recover a packing charge in their price too, so they store their own.
    packingFee: abroad || kursMethod ? draft.packFee : 5000,
    // Typed only by the rupiah modes; the valas modes' cost is derived server-side.
    cost: tierFeeRupiah || flatFeeRupiah || targetRupiah ? draft.cost : 0,
    // Both Tier Fee modes type their fee. Flat Fee's comes from Settings, server-side.
    profitFixed: tierFeeRupiah || tierFeeValas ? draft.profitFixed : 0,
  }
}
