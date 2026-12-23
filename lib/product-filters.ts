// The one parser for the products list's filters. The list's GET route, the page's "select all
// matching" target and the bulk engine's request body all turn untyped input into
// ProductFilters here, so a filter can't be honoured by one and ignored by another (which
// would let a bulk write reach rows the list hid).
//
// The map is keyed by every ProductFilters key, so adding a key to the interface fails tsc
// until it is handled here. No DB import: the type is erased.

import type { ProductFilters } from "./db/catalog"

const text = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined
  const t = v.trim()
  return t ? t : undefined
}
const filledBlank = (v: unknown): "filled" | "blank" | undefined =>
  v === "filled" || v === "blank" ? v : undefined

const PARSERS: { [K in keyof ProductFilters]-?: (v: unknown) => ProductFilters[K] } = {
  search: text,
  name: text,
  store: text,
  type: text,
  country: text,
  valas: filledBlank,
  gram: filledBlank,
}

/** Only the known filter keys, as the types the WHERE builder expects; blank strings, wrong
 *  types and unknown keys are dropped. */
export function parseProductFilters(src: unknown): ProductFilters {
  const raw = (src && typeof src === "object" ? src : {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(PARSERS) as (keyof ProductFilters)[]) {
    const v = PARSERS[key](raw[key])
    if (v !== undefined) out[key] = v
  }
  return out as ProductFilters
}
