/**
 * The bulk price dialog's arithmetic: what each previewed row's result pill says, the totals
 * line, what Confirm sends, and when it may. Pure, so it is unit-tested; the dialog component
 * only wires it up.
 *
 * Unticking a row is local: the preview's other rows do not depend on it, so it moves that
 * row to "Left out" here and no new dry run is needed. Confirm then sends the unticked ids as
 * `excludeIds`, and the server recomputes everything from the rows as they are by then.
 */
import type { BulkPriceRow, BulkStatus, BulkTarget } from "./db/bulk-price"
import type { ProductRow, FamilyMeta } from "./db"

export type BulkAction = "reprice" | "set_valas"

export const PREVIEW_PAGE_SIZE = 50

export const TIER_RATE_NOTE = "Follows Settings → Rate tiers, not the country rate"

/** up = the price rises, down = it falls, cost = only the cost moved. */
export type PillTone = "up" | "down" | "cost" | "neutral"

export interface ResultPill {
  label: string
  tone: PillTone
  note?: string
}

/**
 * The store price as the edit modal's Valas input reads it — a number, nothing for an empty,
 * zero, negative or non-numeric entry — rounded to the cent, as NUMERIC(12,2) stores it, so
 * the preview prices the same valas that ends up stored.
 */
export function parseValas(input: string): number | null {
  const s = input.trim()
  if (!s) return null
  const n = Number(s)
  if (!Number.isFinite(n)) return null
  const cents = Math.round(n * 100) / 100
  return cents > 0 ? cents : null
}

function isLeftOut(row: BulkPriceRow, excluded: Set<number>): boolean {
  return row.status === "excluded" || excluded.has(row.id)
}

export function resultPill(row: BulkPriceRow, excluded: Set<number>, ctx: { action: BulkAction }): ResultPill {
  if (isLeftOut(row, excluded)) return { label: "Left out", tone: "neutral" }
  switch (row.status) {
    case "price_changed":
      return row.priceAfter > row.priceBefore ? { label: "Price up", tone: "up" } : { label: "Price down", tone: "down" }
    case "updated":
      return { label: "Cost updated", tone: "cost" }
    case "skipped":
      return row.reason ? { label: "Skipped", tone: "neutral", note: row.reason } : { label: "Skipped", tone: "neutral" }
    default: {
      // A Rate product's rate comes from Settings → Rate tiers, so a country rate change
      // leaves it where it was — say so, or it reads as a product the reprice missed.
      const rate = row.pricingMethod === "tier_kurs" || row.pricingMethod === "flat_kurs"
      return ctx.action === "reprice" && rate
        ? { label: "Unchanged", tone: "neutral", note: TIER_RATE_NOTE }
        : { label: "Unchanged", tone: "neutral" }
    }
  }
}

export interface PreviewTotals {
  priceUp: number
  priceDown: number
  costUpdated: number
  unchanged: number
  leftOut: number
  skipped: number
  /** What Confirm would save: the price and cost changes still ticked. */
  saveCount: number
  /** The reason every skipped row shares, or null when they differ (or none are skipped). */
  skippedReason: string | null
}

export function previewTotals(rows: BulkPriceRow[], excluded: Set<number>): PreviewTotals {
  const t: PreviewTotals = {
    priceUp: 0, priceDown: 0, costUpdated: 0, unchanged: 0, leftOut: 0, skipped: 0, saveCount: 0, skippedReason: null,
  }
  const reasons = new Set<string>()
  for (const r of rows) {
    if (isLeftOut(r, excluded)) t.leftOut++
    else if (r.status === "price_changed") {
      if (r.priceAfter > r.priceBefore) t.priceUp++
      else t.priceDown++
    } else if (r.status === "updated") t.costUpdated++
    else if (r.status === "skipped") {
      t.skipped++
      reasons.add(r.reason ?? "")
    } else t.unchanged++
  }
  t.saveCount = t.priceUp + t.priceDown + t.costUpdated
  const [only] = reasons
  t.skippedReason = reasons.size === 1 && only ? only : null
  return t
}

/** The totals line under the table: the non-zero counts, in this order. */
export function totalsLine(t: PreviewTotals): { count: number; label: string }[] {
  const parts: [number, string][] = [
    [t.priceUp, "price up"],
    [t.priceDown, "price down"],
    [t.costUpdated, "cost updated"],
    [t.unchanged, "unchanged"],
    [t.leftOut, "left out"],
    [t.skipped, t.skippedReason ? `skipped: ${t.skippedReason}` : "skipped"],
  ]
  return parts.filter(([n]) => n > 0).map(([count, label]) => ({ count, label }))
}

/** Confirm's excludeIds: exactly the unticked rows of this preview, sorted. */
export function excludeIdsFor(rows: BulkPriceRow[], excluded: Set<number>): number[] {
  return rows.filter((r) => excluded.has(r.id)).map((r) => r.id).sort((a, b) => a - b)
}

/**
 * Confirm's target: exactly the products the preview showed, by id. The server then writes
 * those rows and no others, whatever was created, joined or left the filter since; it still
 * recomputes each from its current state. Uses every row of the dry run, not the page shown.
 */
export function confirmTarget(rows: BulkPriceRow[]): { ids: number[] } {
  return { ids: [...new Set(rows.map((r) => r.id))].sort((a, b) => a - b) }
}

export function toggleExcluded(excluded: Set<number>, id: number): Set<number> {
  const next = new Set(excluded)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

/** A skipped row saves nothing either way, so it has no tick box and the header ignores it. */
export function canTick(row: BulkPriceRow): boolean {
  return row.status !== "skipped"
}

export function tickAllState(rows: BulkPriceRow[], excluded: Set<number>): "checked" | "indeterminate" | "unchecked" {
  const ids = rows.filter(canTick).map((r) => r.id)
  if (ids.length === 0) return "unchecked"
  const out = ids.filter((id) => excluded.has(id)).length
  if (out === 0) return "checked"
  return out === ids.length ? "unchecked" : "indeterminate"
}

/** The header box: ticks every row when any is unticked, otherwise unticks them all. */
export function toggleAll(rows: BulkPriceRow[], excluded: Set<number>): Set<number> {
  return tickAllState(rows, excluded) === "checked" ? new Set(rows.filter(canTick).map((r) => r.id)) : new Set()
}

export function previewPage<T>(rows: T[], page: number): { rows: T[]; page: number; pageCount: number; from: number; to: number } {
  const pageCount = Math.max(1, Math.ceil(rows.length / PREVIEW_PAGE_SIZE))
  const p = Math.min(Math.max(0, page), pageCount - 1)
  const start = p * PREVIEW_PAGE_SIZE
  const slice = rows.slice(start, start + PREVIEW_PAGE_SIZE)
  return { rows: slice, page: p, pageCount, from: slice.length ? start + 1 : 0, to: start + slice.length }
}

/**
 * Confirm is live only for a preview of the valas now in the box (`valasMatches`), with
 * something to save, and nothing in flight: not a dry run, not a valas still being typed
 * (`pending`), not a save already sent.
 */
export function canConfirm(s: {
  hasPreview: boolean
  valasMatches: boolean
  loading: boolean
  pending: boolean
  saving: boolean
  saveCount: number
}): boolean {
  return s.hasPreview && s.valasMatches && !s.loading && !s.pending && !s.saving && s.saveCount > 0
}

/** The one valas the rows with a country share — the "Current" beside the input — else null. */
export function sharedValas(rows: { valas: number; countryId: number | null }[]): number | null {
  const values = new Set(rows.filter((r) => r.countryId != null).map((r) => r.valas))
  const [only] = values
  return values.size === 1 ? only : null
}

/** The one currency the rows with a country share — for "New valas (EUR)" — else null. */
export function sharedCurrency(rows: { countryId: number | null; countryCurrency: string }[]): string | null {
  const values = new Set(rows.filter((r) => r.countryId != null).map((r) => r.countryCurrency))
  const [only] = values
  return values.size === 1 && only ? only : null
}

/**
 * Every product of a bulk target, from the rows the page has fetched — or null when the page
 * can't name them all (a family member hidden by the search, a filter wider than the page).
 * Only for the dialog's "Current" hint: the server resolves the real target itself.
 */
export function knownTargetRows(
  target: BulkTarget,
  ctx: { byId: Map<number, ProductRow>; families: Record<number, FamilyMeta>; pageRows: ProductRow[]; productCount: number },
): ProductRow[] | null {
  const all = (ids: number[]) => {
    const rows = ids.map((id) => ctx.byId.get(id))
    return rows.every((r): r is ProductRow => r != null) ? rows : null
  }
  if ("familyId" in target) {
    const meta = ctx.families[target.familyId]
    return meta ? all(meta.memberIds) : null
  }
  if ("ids" in target) return all(target.ids)
  return ctx.pageRows.length === ctx.productCount ? ctx.pageRows : null
}

export function productsLabel(n: number): string {
  return `${n} product${n === 1 ? "" : "s"}`
}

/** After a save, from the server's own totals: what was written, not what the preview said. */
export function savedMessage(totals: Record<BulkStatus, number>): string {
  return `Saved ${productsLabel(totals.price_changed + totals.updated)}`
}
