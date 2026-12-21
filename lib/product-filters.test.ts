import { test } from "node:test"
import assert from "node:assert/strict"
import { parseProductFilters } from "./product-filters"
import { buildProductWhere } from "./db/catalog"

test("every filter key round-trips", () => {
  const all = { search: "a", name: "b", store: "c", type: "d", country: "e", valas: "filled", gram: "blank" }
  assert.deepEqual(parseProductFilters(all), all)
})

test("unknown keys, blank strings and wrong types are dropped; text is trimmed", () => {
  assert.deepEqual(
    parseProductFilters({ search: "  bag ", name: "   ", store: 5, junk: "x", valas: "maybe", gram: null }),
    { search: "bag" },
  )
  assert.deepEqual(parseProductFilters(null), {})
  assert.deepEqual(parseProductFilters("x"), {})
})

test("the WHERE builder treats a blank search as none and trims a padded one", () => {
  assert.deepEqual(buildProductWhere({ search: "  " }), buildProductWhere({}))
  assert.deepEqual(buildProductWhere({ search: " bag " }), buildProductWhere({ search: "bag" }))
  assert.deepEqual(buildProductWhere({ store: " \t" }), buildProductWhere({}))
})
