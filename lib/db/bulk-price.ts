// The bulk price engine: Reprice many products after a rate change, or set one store price
// (valas) across a selection such as a family of variants.
//
// A bulk Reprice stores exactly what opening each product's edit modal and pressing Save
// would store. It does not price anything itself: each row goes through the modal's body
// builder (lib/product-save-body.ts) and the products PUT's resolver
// (lib/product-save-server.ts), so the two cannot drift.
//
// Everything runs in the caller's transaction. Every row is computed before any is written,
// so a refusal (more than one currency, say) leaves nothing behind, and a write that fails
// throws out of the transaction and takes every earlier write in the batch with it.
//
// The preview (dryRun) and the apply recompute from the rows as they stand: the apply never
// trusts what the preview showed, which may be minutes old.
//
// Round trips do not grow with the batch: the rows, the countries and the defaults are read
// once, the pricing settings once per kind (and per country) through a PricingInputsCache,
// and the writes go PRODUCT_UPDATE_BATCH rows per statement. Only the failure path goes row
// by row, to say which product failed.

import type postgres from "postgres"
import type { DBExecutor } from "./actor"
import {
  getCountries, getProductIdsMatching, getProductsByIds, pricingContextOf, updateProduct, updateProducts,
} from "./catalog"
import type { ProductFilters } from "./catalog"
import { getProductDefaults } from "./settings"
import type { ProductRow } from "./types"
import type { PricingMethod } from "../pricing"
import { PricingInputError, PricingInputsCache } from "../pricing-server"
import { parseProductFilters } from "../product-filters"
import { buildProductSaveBody, draftFromRow } from "../product-save-body"
import { resolveProductUpdate, type ProductUpdate } from "../product-save-server"

export type BulkTarget = { familyId: number } | { ids: number[] } | { filters: ProductFilters }
export type BulkStatus = "price_changed" | "updated" | "unchanged" | "skipped" | "excluded"

export interface BulkPriceRow {
  id: number
  name: string
  variantLabel: string | null
  pricingMethod: PricingMethod
  priceBefore: number
  priceAfter: number
  costBefore: number
  costAfter: number
  status: BulkStatus
  reason?: string
}

export interface BulkPriceResult {
  rows: BulkPriceRow[]
  totals: Record<BulkStatus, number>
  /** The one currency of the priced rows, or null when they have none or several. */
  currency: string | null
}

/** A request the engine refuses, or a batch that failed; nothing was written. */
export class BulkPriceError extends Error {}

/** The most products one bulk action may touch. */
export const BULK_PRICE_MAX = 5000

const NO_COUNTRY_REASON = "No country, so no store price in a foreign currency"
const NO_VALAS_REASON = "No store price (valas) — open it to fix"
const NO_RATE_REASON = "No rate — open it to fix"

/** Whether the price is computed from valas: Profit Margin always (from the row's own rate
 *  when it has no country), the fee and Rate methods when they have a country. Target Price
 *  keeps its typed price and the rupiah modes price from cost, so a missing valas is normal. */
function pricedFromValas(row: ProductRow): boolean {
  if (row.pricingMethod === "overseas") return true
  return row.countryId != null && ["tier_fee", "flat_fee", "tier_kurs", "flat_kurs"].includes(row.pricingMethod)
}

function tooMany(count: number): BulkPriceError {
  return new BulkPriceError(`${count} is more than ${BULK_PRICE_MAX} products; narrow the filter`)
}

/** The product ids a target names, refusing more than BULK_PRICE_MAX. */
async function resolveTarget(target: BulkTarget, tx: DBExecutor): Promise<number[]> {
  const t = (target && typeof target === "object" ? target : {}) as Record<string, unknown>
  let ids: number[]
  if ("familyId" in t) {
    const familyId = Number(t.familyId)
    if (!Number.isInteger(familyId) || familyId < 1) throw new BulkPriceError("Invalid family")
    const rows = await tx<{ id: number }[]>`
      SELECT id FROM products WHERE family_id = ${familyId} ORDER BY id`
    ids = rows.map((r) => r.id)
  } else if ("ids" in t) {
    if (!Array.isArray(t.ids) || !t.ids.every((id) => Number.isInteger(id) && id > 0)) {
      throw new BulkPriceError("Invalid product ids")
    }
    ids = [...new Set(t.ids as number[])]
  } else if ("filters" in t) {
    const { ids: matched, total } = await getProductIdsMatching(parseProductFilters(t.filters), BULK_PRICE_MAX, tx)
    if (total > BULK_PRICE_MAX) throw tooMany(total)
    ids = matched
  } else {
    throw new BulkPriceError("Pick the products to price")
  }
  if (ids.length > BULK_PRICE_MAX) throw tooMany(ids.length)
  return ids
}

function statusFor(row: ProductRow, update: ProductUpdate): BulkStatus {
  if (update.price !== row.price) return "price_changed"
  if (
    update.valas !== row.valas ||
    update.kurs !== row.kurs ||
    update.cargoPerKg !== row.cargoPerKg ||
    update.cost !== row.cost ||
    update.profitFixed !== row.profitFixed ||
    update.tieredKurs !== row.tieredKurs
  ) return "updated"
  return "unchanged"
}

function failure(name: string, err: unknown): BulkPriceError {
  const message = err instanceof Error ? err.message : String(err)
  return new BulkPriceError(`${name}: ${message}`)
}

/**
 * Store every write, a batch per statement. A failed batch says nothing about WHICH row broke
 * it, so the writes sit under one savepoint: on failure everything is rolled back to it and
 * replayed one row at a time, in the same order, until the culprit fails again and can be
 * named. Either way the error leaves the transaction, so nothing of the batch is kept.
 */
async function writeAll(
  writes: { id: number; name: string; data: ProductUpdate }[],
  tx: DBExecutor,
): Promise<void> {
  const t = tx as postgres.TransactionSql
  if (typeof t.savepoint !== "function") throw new Error("runBulkPrice must run inside a transaction")
  try {
    await t.savepoint((sp) => updateProducts(writes, sp))
  } catch (batchErr) {
    for (const w of writes) {
      try {
        await updateProduct(w.id, w.data, tx)
      } catch (err) {
        throw failure(w.name, err)
      }
    }
    // Nothing failed on its own: a transient failure, a deadlock say. Still refuse the batch.
    throw failure("Saving the products failed", batchErr)
  }
}

/** "EUR", "EUR and JPY", "EUR, JPY and KRW". */
function listOf(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
}

export async function runBulkPrice(
  opts: {
    action: "reprice" | "set_valas"
    valas?: number
    target: BulkTarget
    excludeIds?: number[]
    dryRun: boolean
  },
  tx: DBExecutor,
): Promise<BulkPriceResult> {
  const { action, dryRun } = opts
  if (action !== "reprice" && action !== "set_valas") throw new BulkPriceError("Unknown action")
  const setValas = action === "set_valas"
  // To the cent, as NUMERIC(12,2) stores it, so the price is the one the stored valas gives.
  const valas = typeof opts.valas === "number" ? Math.round(opts.valas * 100) / 100 : opts.valas
  if (setValas && (typeof valas !== "number" || !Number.isFinite(valas) || valas <= 0)) {
    throw new BulkPriceError("Enter a store price above 0")
  }

  const ids = await resolveTarget(opts.target, tx)
  const excluded = new Set(opts.excludeIds ?? [])
  // Locked for an apply, so nothing changes between computing a row and writing it.
  const products = await getProductsByIds(ids, tx, { forUpdate: !dryRun })
  // Once per call, not per row.
  const [countryList, { profitMarginRoundTo }] = await Promise.all([getCountries(tx), getProductDefaults(tx)])
  const countries = new Map(countryList.map((c) => [c.id, c]))
  const inputs = new PricingInputsCache()

  type Priced = { result: BulkPriceRow; update?: ProductUpdate; currency?: string | null }

  const priceOne = async (row: ProductRow): Promise<Priced> => {
    const before = {
      id: row.id,
      name: row.name,
      variantLabel: row.variantLabel,
      pricingMethod: row.pricingMethod,
      priceBefore: row.price,
      costBefore: row.cost,
    }
    const untouched = { ...before, priceAfter: row.price, costAfter: row.cost }

    if (excluded.has(row.id)) return { result: { ...untouched, status: "excluded" } }
    if (setValas && row.countryId == null) {
      return { result: { ...untouched, status: "skipped", reason: NO_COUNTRY_REASON } }
    }

    const country = row.countryId != null ? countries.get(row.countryId) : undefined
    // A price worked out from valas × rate collapses to its fees when either is 0. The modal
    // would show that as a blank to fix; a bulk run must not write it unseen.
    if (pricedFromValas(row)) {
      const effValas = setValas ? (valas as number) : row.valas
      if (!(effValas > 0)) return { result: { ...untouched, status: "skipped", reason: NO_VALAS_REASON } }
      if (row.pricingMethod === "overseas" && !((country?.kurs ?? row.kurs) > 0)) {
        return { result: { ...untouched, status: "skipped", reason: NO_RATE_REASON } }
      }
    }
    const body = buildProductSaveBody(
      { ...draftFromRow(row), ...(setValas ? { valas: valas as number } : {}) },
      { row, country: country ? { kurs: country.kurs, cargoPerKg: country.cargoPerKg } : null, profitMarginRoundTo },
    )

    let update: ProductUpdate
    try {
      update = await resolveProductUpdate(row.id, body, tx, { current: pricingContextOf(row), inputs })
    } catch (err) {
      if (err instanceof PricingInputError) {
        return { result: { ...untouched, status: "skipped", reason: err.message } }
      }
      throw failure(row.name, err)
    }

    return {
      result: { ...before, priceAfter: update.price, costAfter: update.cost, status: statusFor(row, update) },
      update,
      currency: row.countryId != null ? row.countryCurrency || row.countryName : null,
    }
  }

  // One row at a time, though with the preload most rows now issue no query at all.
  const priced: Priced[] = []
  for (const row of products) priced.push(await priceOne(row))
  const rows = priced.map((p) => p.result)
  // Currency of each row that was priced (not skipped, not excluded); null for rupiah rows.
  const pricedCurrencies = new Set(priced.filter((p) => p.update).map((p) => p.currency ?? null))

  // One store price means one currency: 2000 means nothing across EUR and JPY at once.
  if (setValas && pricedCurrencies.size > 1) {
    const names = [...pricedCurrencies].filter((c): c is string => c != null).sort()
    throw new BulkPriceError(`Pick one country: this selection has ${listOf(names)}`)
  }

  if (!dryRun) {
    const writes = priced.flatMap((p) =>
      p.update && (p.result.status === "price_changed" || p.result.status === "updated")
        ? [{ id: p.result.id, name: p.result.name, data: p.update }]
        : [],
    )
    if (writes.length > 0) await writeAll(writes, tx)
  }

  const totals: Record<BulkStatus, number> = { price_changed: 0, updated: 0, unchanged: 0, skipped: 0, excluded: 0 }
  for (const r of rows) totals[r.status]++
  const [only] = pricedCurrencies
  const currency = pricedCurrencies.size === 1 && only != null ? only : null

  return { rows, totals, currency }
}
