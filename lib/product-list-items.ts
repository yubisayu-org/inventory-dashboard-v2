/**
 * The Products page's list as the grid sees it: one item per top-level row, a family folded
 * into one, plus the tick-box arithmetic that goes with it. Pure, so it is unit-tested; the
 * page component only wires it up.
 */
import type { ProductRow, FamilyMeta, ProductFilters } from "./db"
import { parseProductFilters } from "./product-filters"
import type { BulkTarget } from "./db/bulk-price"

/**
 * A family as the list carries it: its meta over ALL members, and the members that matched.
 * `main` is the plain product when it matched — the family row then stands for it, and
 * `rows` holds only the other variants. Null when there is none or the search hid it.
 */
export type FamilyItem = FamilyMeta & { rows: ProductRow[]; main: ProductRow | null }

/**
 * A grid row. A loose product is itself; a family is a synthesized product-shaped row with id
 * `-familyId`, so it can share the grid's columns and never collides with a product id.
 */
export type ListItem = ProductRow & { family?: FamilyItem }

export type CheckState = "checked" | "indeterminate" | "unchecked"

/**
 * One item per top-level row, in the server's order. The server sends a family's matching
 * rows together, but this does not rely on it: the family item sits where its first row was.
 * A row whose family meta is missing stays a loose product rather than disappearing.
 */
export function buildListItems(rows: ProductRow[], families: Record<number, FamilyMeta>): ListItem[] {
  const items: ListItem[] = []
  const byFamily = new Map<number, FamilyItem>()
  for (const r of rows) {
    const meta = r.familyId != null ? families[r.familyId] : undefined
    if (!meta) {
      items.push(r)
      continue
    }
    const existing = byFamily.get(meta.id)
    if (existing) {
      existing.rows.push(r)
      continue
    }
    const family: FamilyItem = { ...meta, rows: [r], main: null }
    byFamily.set(meta.id, family)
    items.push({
      // The first matching variant's method, country, valas, gram and the rest — what the
      // family row shows in those columns.
      ...r,
      id: -meta.id,
      name: meta.name,
      store: meta.store,
      price: meta.minPrice,
      variantLabel: null,
      family,
    })
  }
  return items.map(finishFamily)
}

/**
 * Once every row of a family is in: if the main product is among them, the family row
 * becomes it (under the family's name), and it leaves the variants.
 */
function finishFamily(item: ListItem): ListItem {
  const family = item.family
  if (!family) return item
  // Active while any member is: a family is dimmed only when every one of them is off.
  const isActive = family.rows.some((r) => r.isActive)
  const main = family.rows.find((r) => r.id === family.mainId)
  if (!main) return { ...item, isActive }
  return {
    ...main,
    id: item.id,
    name: item.name,
    store: item.store,
    variantLabel: null,
    isActive,
    family: { ...family, main, rows: family.rows.filter((r) => r !== main) },
  }
}

/** The members that matched the search, the main product included. */
function matchedRows(family: FamilyItem): ProductRow[] {
  return family.main ? [family.main, ...family.rows] : family.rows
}

/** Members listed under the family row: all of them, less a main product the row stands for. */
export function otherVariantCount(family: FamilyItem): number {
  return family.variantCount - (family.main ? 1 : 0)
}

/** The plain product is on the family row and is switched off. */
export function mainIsInactive(family: FamilyItem): boolean {
  return family.main != null && !family.main.isActive
}

/** The family is the plain product and nothing else: nothing to count or expand. */
export function isMainOnly(family: FamilyItem): boolean {
  return family.main != null && otherVariantCount(family) === 0
}

/** A count of a whole family, main included, as opposed to the row's "+N variants". */
export function productCountText(n: number): string {
  return `${n} product${n === 1 ? "" : "s"}`
}

/** Members of the family that the search / filter hid from the list. */
export function hiddenVariantCount(family: FamilyItem): number {
  return Math.max(0, family.variantCount - matchedRows(family).length)
}

/** [min, max] when the variants' prices differ, null when they are all one price. */
export function priceRange(family: Pick<FamilyMeta, "minPrice" | "maxPrice">): [number, number] | null {
  return family.minPrice !== family.maxPrice ? [family.minPrice, family.maxPrice] : null
}

export function familyCheckState(selected: Set<number>, memberIds: number[]): CheckState {
  if (memberIds.length === 0) return "unchecked"
  const n = memberIds.filter((id) => selected.has(id)).length
  if (n === 0) return "unchecked"
  return n === memberIds.length ? "checked" : "indeterminate"
}

/** Ticks every member when any is unticked, otherwise unticks them all. */
export function toggleFamily(selected: Set<number>, memberIds: number[]): Set<number> {
  const next = new Set(selected)
  if (familyCheckState(selected, memberIds) === "checked") memberIds.forEach((id) => next.delete(id))
  else memberIds.forEach((id) => next.add(id))
  return next
}

export function toggleProduct(selected: Set<number>, id: number): Set<number> {
  const next = new Set(selected)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

/** Every product id the page's items stand for, a family's hidden members included. */
export function pageProductIds(items: ListItem[]): number[] {
  return items.flatMap((i) => (i.family ? i.family.memberIds : [i.id]))
}

export function pageAllSelected(selected: Set<number>, items: ListItem[]): boolean {
  const ids = pageProductIds(items)
  return ids.length > 0 && ids.every((id) => selected.has(id))
}

/** The header box: ticks the whole page, or unticks it when it is all ticked already. */
export function togglePage(selected: Set<number>, items: ListItem[]): Set<number> {
  const ids = pageProductIds(items)
  const next = new Set(selected)
  if (pageAllSelected(selected, items)) ids.forEach((id) => next.delete(id))
  else ids.forEach((id) => next.add(id))
  return next
}

/**
 * What the screen shows as selected, which must be what the bulk target will touch.
 * Normally that is the ticked ids, a family's hidden members included (an `{ ids }` target
 * sends them). Under "select all matching" the target is the filter, and a filter never
 * reaches a member the search hid, so only the visible matching products read as selected —
 * whatever the header box ticked before. A family with hidden members then reads
 * indeterminate, which is the truth.
 */
export function effectiveSelection(opts: {
  selected: Set<number>
  selectAllMatching: boolean
  items: ListItem[]
}): Set<number> {
  if (!opts.selectAllMatching) return opts.selected
  return new Set(opts.items.flatMap((i) => (i.family ? matchedRows(i.family).map((r) => r.id) : [i.id])))
}

/** The line under an expanded family whose search hid some members; null when none are. */
export function hiddenVariantsNote(family: FamilyItem, shownSelected: Set<number>): string | null {
  const hidden = hiddenVariantCount(family)
  if (hidden === 0) return null
  const shown = new Set(matchedRows(family).map((r) => r.id))
  const ticked = family.memberIds.some((id) => !shown.has(id) && shownSelected.has(id))
  const n = `${hidden} variant${hidden === 1 ? "" : "s"} hidden by the search`
  return ticked ? `${n}, ticked with the family` : `${n}, not selected`
}

/** The selection bar's count: the products the bulk target names. */
export function selectionCount(opts: {
  selected: Set<number>
  selectAllMatching: boolean
  productCount: number
}): number {
  return opts.selectAllMatching ? opts.productCount : opts.selected.size
}

/**
 * What a bulk price action applies to: a family's own button names the family; "select all
 * matching" names the filters (the server resolves them); otherwise the ticked ids.
 */
export function bulkTarget(opts: {
  familyId?: number
  selectAllMatching: boolean
  filters: ProductFilters
  selected: Set<number>
}): BulkTarget {
  if (opts.familyId != null) return { familyId: opts.familyId }
  if (opts.selectAllMatching) return { filters: opts.filters }
  return { ids: [...opts.selected].sort((a, b) => a - b) }
}

/**
 * The list's search box and query-param filters as ProductFilters — the same filter the
 * list was fetched with, so "select all matching" means exactly the products it counted.
 */
export function productFiltersFrom(search: string, filters: Record<string, string>): ProductFilters {
  return parseProductFilters({ ...filters, search })
}
