import { test } from "node:test"
import assert from "node:assert/strict"
import type { ProductRow, FamilyMeta } from "./db"
import {
  buildListItems, familyCheckState, toggleFamily, toggleProduct, togglePage, pageAllSelected,
  pageProductIds, bulkTarget, priceRange, hiddenVariantCount, productFiltersFrom,
  effectiveSelection, hiddenVariantsNote, selectionCount, otherVariantCount,
  mainIsInactive, isMainOnly, productCountText,
} from "./product-list-items"

function row(id: number, over: Partial<ProductRow> = {}): ProductRow {
  return {
    id, name: `Product ${id}`, store: "Store", price: 100_000, gram: 500,
    countryId: 1, countryName: "Japan", countryCurrency: "JPY",
    valas: 1000, kurs: 110, tieredKurs: null, cargoPerKg: 0, profitPct: 30,
    operationalFee: 5000, packingFee: 5000, cost: 0, profitFixed: 0,
    flatFeeMode: "fixed", pricingMethod: "overseas", isActive: true,
    familyId: null, variantLabel: null, createdAt: "", updatedAt: "",
    ...over,
  }
}

function fam(id: number, memberIds: number[], over: Partial<FamilyMeta> = {}): FamilyMeta {
  return {
    id, name: `Family ${id}`, store: "Longchamp", memberIds, variantCount: memberIds.length,
    minPrice: 100_000, maxPrice: 100_000, mainId: null, ...over,
  }
}

// ── buildListItems ────────────────────────────────────────────────────────

test("a loose product is its own item, in the server's order", () => {
  const items = buildListItems([row(3), row(1), row(2)], {})
  assert.deepEqual(items.map((i) => i.id), [3, 1, 2])
  assert.equal(items[0].family, undefined)
})

test("a family's rows fold into one item with a negative id, keeping the server's order", () => {
  const rows = [
    row(9),
    row(4, { familyId: 7, name: "Le Pliage Black", variantLabel: "Black", pricingMethod: "tier_kurs", countryName: "France", valas: 145, gram: 300 }),
    row(5, { familyId: 7, name: "Le Pliage Navy", variantLabel: "Navy", pricingMethod: "overseas", valas: 150 }),
    row(2),
  ]
  const items = buildListItems(rows, { 7: fam(7, [4, 5, 6], { name: "Le Pliage", store: "Longchamp", minPrice: 90_000, maxPrice: 120_000 }) })
  assert.deepEqual(items.map((i) => i.id), [9, -7, 2])
  const f = items[1]
  assert.equal(f.name, "Le Pliage")
  assert.equal(f.store, "Longchamp")
  assert.equal(f.price, 90_000)
  // The first matching variant's method / country / valas / gram.
  assert.equal(f.pricingMethod, "tier_kurs")
  assert.equal(f.countryName, "France")
  assert.equal(f.valas, 145)
  assert.equal(f.gram, 300)
  assert.equal(f.variantLabel, null)
  assert.ok(f.family)
  assert.deepEqual(f.family.rows.map((r) => r.id), [4, 5])
  assert.deepEqual(f.family.memberIds, [4, 5, 6])
  assert.equal(f.family.variantCount, 3)
})

test("a family item is active while any of its variants is", () => {
  const rows = [row(1, { familyId: 2, isActive: false }), row(3, { familyId: 2, isActive: true })]
  assert.equal(buildListItems(rows, { 2: fam(2, [1, 3]) })[0].isActive, true)
  const off = [row(1, { familyId: 2, isActive: false }), row(3, { familyId: 2, isActive: false })]
  assert.equal(buildListItems(off, { 2: fam(2, [1, 3]) })[0].isActive, false)
})

test("a row whose family meta is missing stays a loose product rather than vanishing", () => {
  const items = buildListItems([row(1, { familyId: 99 })], {})
  assert.deepEqual(items.map((i) => i.id), [1])
  assert.equal(items[0].family, undefined)
})

test("hidden variants are the family's members that did not match", () => {
  const items = buildListItems([row(4, { familyId: 7 })], { 7: fam(7, [4, 5, 6]) })
  assert.equal(hiddenVariantCount(items[0].family!), 2)
  const all = buildListItems([row(4, { familyId: 7 }), row(5, { familyId: 7 })], { 7: fam(7, [4, 5]) })
  assert.equal(hiddenVariantCount(all[0].family!), 0)
})

// ── priceRange ────────────────────────────────────────────────────────────

test("a price range only when the variants' prices differ", () => {
  assert.equal(priceRange(fam(1, [1, 2], { minPrice: 5_000, maxPrice: 5_000 })), null)
  assert.deepEqual(priceRange(fam(1, [1, 2], { minPrice: 5_150_000, maxPrice: 5_300_000 })), [5_150_000, 5_300_000])
})

// ── ticking ───────────────────────────────────────────────────────────────

test("a family reads checked, indeterminate or unchecked from its members", () => {
  assert.equal(familyCheckState(new Set([1, 2, 3]), [1, 2, 3]), "checked")
  assert.equal(familyCheckState(new Set([2]), [1, 2, 3]), "indeterminate")
  assert.equal(familyCheckState(new Set([9]), [1, 2, 3]), "unchecked")
  assert.equal(familyCheckState(new Set([1]), []), "unchecked")
})

test("ticking a family ticks every member, the ones hidden by the search too", () => {
  // Only 4 matched the search; 5 and 6 are hidden members.
  const items = buildListItems([row(4, { familyId: 7 })], { 7: fam(7, [4, 5, 6]) })
  const next = toggleFamily(new Set([1]), items[0].family!.memberIds)
  assert.deepEqual([...next].sort(), [1, 4, 5, 6])
})

test("toggling a partly ticked family ticks the rest; a fully ticked one unticks all", () => {
  assert.deepEqual([...toggleFamily(new Set([4]), [4, 5, 6])].sort(), [4, 5, 6])
  assert.deepEqual([...toggleFamily(new Set([4, 5, 6, 9]), [4, 5, 6])], [9])
})

test("toggling never mutates the set it was given", () => {
  const s = new Set([1])
  toggleFamily(s, [2, 3])
  toggleProduct(s, 1)
  togglePage(s, buildListItems([row(5)], {}))
  assert.deepEqual([...s], [1])
})

test("toggling a product flips just that id", () => {
  assert.deepEqual([...toggleProduct(new Set([1, 2]), 2)], [1])
  assert.deepEqual([...toggleProduct(new Set([1]), 2)].sort(), [1, 2])
})

test("the page is all selected only when every loose product and every family member is", () => {
  const items = buildListItems(
    [row(1), row(4, { familyId: 7 })],
    { 7: fam(7, [4, 5]) },
  )
  assert.equal(pageAllSelected(new Set([1, 4]), items), false)
  assert.equal(pageAllSelected(new Set([1, 4, 5]), items), true)
  assert.equal(pageAllSelected(new Set(), []), false)
})

test("the page's products include a family's hidden members", () => {
  const items = buildListItems([row(1), row(4, { familyId: 7 })], { 7: fam(7, [4, 5]) })
  assert.deepEqual(pageProductIds(items), [1, 4, 5])
})

test("the header box ticks the whole page, or unticks it when it is all ticked", () => {
  const items = buildListItems([row(1), row(4, { familyId: 7 })], { 7: fam(7, [4, 5]) })
  assert.deepEqual([...togglePage(new Set([9]), items)].sort(), [1, 4, 5, 9])
  assert.deepEqual([...togglePage(new Set([1, 4, 5, 9]), items)], [9])
})

// ── bulk target ───────────────────────────────────────────────────────────

test("a family's own button targets the family", () => {
  assert.deepEqual(
    bulkTarget({ familyId: 7, selectAllMatching: true, filters: { country: "japan" }, selected: new Set([1]) }),
    { familyId: 7 },
  )
})

test("select all matching targets the filters, not the ticked ids", () => {
  assert.deepEqual(
    bulkTarget({ selectAllMatching: true, filters: { country: "japan" }, selected: new Set([1, 2]) }),
    { filters: { country: "japan" } },
  )
})

test("otherwise the target is the ticked ids, in order", () => {
  assert.deepEqual(
    bulkTarget({ selectAllMatching: false, filters: { country: "japan" }, selected: new Set([5, 2, 9]) }),
    { ids: [2, 5, 9] },
  )
})

// ── filters ───────────────────────────────────────────────────────────────

test("the list's search and filters become ProductFilters, empty ones dropped", () => {
  assert.deepEqual(
    productFiltersFrom("yellow ", { country: "Japan", store: "", valas: "filled", junk: "x" }),
    { search: "yellow", country: "Japan", valas: "filled" },
  )
  assert.deepEqual(productFiltersFrom("", {}), {})
  // valas / gram only take their two legal values.
  assert.deepEqual(productFiltersFrom("", { gram: "maybe" }), {})
})

// ── what the screen shows as selected ─────────────────────────────────────

test("without all-matching, the screen shows exactly the ticked ids", () => {
  const items = buildListItems([row(1), row(4, { familyId: 7 })], { 7: fam(7, [4, 5, 6]) })
  const sel = new Set([4, 5, 6, 9])
  assert.deepEqual([...effectiveSelection({ selected: sel, selectAllMatching: false, items })], [4, 5, 6, 9])
})

test("under all-matching, only the visible matching products read as selected, hidden members never", () => {
  // The header box ticked the whole page first, hidden members 5 and 6 included.
  const items = buildListItems([row(1), row(4, { familyId: 7 })], { 7: fam(7, [4, 5, 6]) })
  const ticked = togglePage(new Set(), items)
  assert.deepEqual([...ticked].sort(), [1, 4, 5, 6])
  const shown = effectiveSelection({ selected: ticked, selectAllMatching: true, items })
  assert.deepEqual([...shown].sort(), [1, 4])
  // So the family box is honest: some of the family, not all of it.
  assert.equal(familyCheckState(shown, items[1].family!.memberIds), "indeterminate")
  assert.equal(hiddenVariantsNote(items[1].family!, shown), "2 variants hidden by the search, not selected")
  // ...which is what the target says: the filter, which only matches the visible ones.
  assert.deepEqual(bulkTarget({ selectAllMatching: true, filters: { search: "x" }, selected: ticked }), { filters: { search: "x" } })
})

test("the hidden line says ticked only when a hidden member really is", () => {
  const items = buildListItems([row(4, { familyId: 7 })], { 7: fam(7, [4, 5]) })
  const f = items[0].family!
  assert.equal(hiddenVariantsNote(f, new Set([4])), "1 variant hidden by the search, not selected")
  assert.equal(hiddenVariantsNote(f, new Set([4, 5])), "1 variant hidden by the search, ticked with the family")
  const all = buildListItems([row(4, { familyId: 7 }), row(5, { familyId: 7 })], { 7: fam(7, [4, 5]) })
  assert.equal(hiddenVariantsNote(all[0].family!, new Set()), null)
})

test("the bar counts what the target will touch", () => {
  // Ticked ids, hidden members included, are what { ids } sends.
  assert.equal(selectionCount({ selected: new Set([4, 5, 6]), selectAllMatching: false, productCount: 200 }), 3)
  // All-matching sends the filter, which resolves to the matching products.
  assert.equal(selectionCount({ selected: new Set([4, 5, 6]), selectAllMatching: true, productCount: 200 }), 200)
})

// ── the plain (main) product as the family's head ─────────────────────────

const mainMeta = { 7: fam(7, [4, 5, 6], { name: "Moon Bag", mainId: 4, minPrice: 90_000, maxPrice: 130_000 }) }
// The main row is deliberately not first: mainId decides, never row order.
const mainRows = () => [
  row(5, { familyId: 7, variantLabel: "Brown", price: 90_000, pricingMethod: "overseas" }),
  row(4, { familyId: 7, price: 120_000, pricingMethod: "tier_kurs", gram: 300 }),
  row(6, { familyId: 7, variantLabel: "Ivory", price: 130_000 }),
]

test("with a main product the family row is that product, and the variants exclude it", () => {
  const [f] = buildListItems(mainRows(), mainMeta)
  assert.equal(f.id, -7)
  assert.equal(f.name, "Moon Bag")
  assert.equal(f.price, 120_000)
  assert.equal(f.pricingMethod, "tier_kurs")
  assert.equal(f.gram, 300)
  assert.equal(f.variantLabel, null)
  assert.equal(f.family!.main?.id, f.family!.mainId)
  assert.deepEqual(f.family!.rows.map((r) => r.id), [5, 6])
  assert.equal(otherVariantCount(f.family!), 2)
  assert.equal(hiddenVariantCount(f.family!), 0)
})

test("a main hidden by the search leaves the family row as it was", () => {
  const [f] = buildListItems(mainRows().filter((r) => r.id !== 4), mainMeta)
  assert.equal(f.family!.main, null)
  assert.equal(f.price, 90_000)
  assert.equal(f.pricingMethod, "overseas")
  assert.deepEqual(f.family!.rows.map((r) => r.id), [5, 6])
  assert.equal(otherVariantCount(f.family!), 3)
  assert.equal(hiddenVariantCount(f.family!), 1)
})

test("no mainId, no main", () => {
  const [f] = buildListItems([row(4, { familyId: 7 }), row(5, { familyId: 7 })], { 7: fam(7, [4, 5]) })
  assert.equal(f.family!.main, null)
  assert.deepEqual(f.family!.rows.map((r) => r.id), [4, 5])
})

test("hidden variants are not miscounted when the main is shown", () => {
  const [f] = buildListItems(mainRows().filter((r) => r.id !== 6), mainMeta)
  assert.equal(otherVariantCount(f.family!), 2)
  assert.equal(hiddenVariantCount(f.family!), 1)
  assert.equal(hiddenVariantsNote(f.family!, new Set([4, 5])), "1 variant hidden by the search, not selected")
})

test("the family's active state counts the main product", () => {
  const rows = mainRows().map((r) => ({ ...r, isActive: r.id === 4 }))
  assert.equal(buildListItems(rows, mainMeta)[0].isActive, true)
})

test("ticking and bulk targets still include the main product", () => {
  const items = buildListItems(mainRows(), mainMeta)
  const ticked = toggleFamily(new Set(), items[0].family!.memberIds)
  assert.equal(familyCheckState(ticked, items[0].family!.memberIds), "checked")
  assert.equal(familyCheckState(new Set([5, 6]), items[0].family!.memberIds), "indeterminate")
  assert.deepEqual(bulkTarget({ selectAllMatching: false, filters: {}, selected: ticked }), { ids: [4, 5, 6] })
  assert.deepEqual(pageProductIds(items), [4, 5, 6])
  const shown = effectiveSelection({ selected: new Set(), selectAllMatching: true, items })
  assert.deepEqual([...shown].sort(), [4, 5, 6])
})

test("an inactive main is called out, whatever the other colours are", () => {
  const rows = mainRows().map((r) => ({ ...r, isActive: r.id !== 4 }))
  const [f] = buildListItems(rows, mainMeta)
  assert.equal(f.isActive, true)
  assert.equal(mainIsInactive(f.family!), true)
  assert.equal(mainIsInactive(buildListItems(mainRows(), mainMeta)[0].family!), false)
  // No main on screen, nothing to call out.
  const hidden = buildListItems(rows.filter((r) => r.id !== 4), mainMeta)
  assert.equal(mainIsInactive(hidden[0].family!), false)
})

test("a family of just the plain product has no other variants to show", () => {
  const only = buildListItems([row(4, { familyId: 7 })], { 7: fam(7, [4], { mainId: 4 }) })
  assert.equal(isMainOnly(only[0].family!), true)
  assert.equal(isMainOnly(buildListItems(mainRows(), mainMeta)[0].family!), false)
  // Others exist but the search hid them: still not main-only.
  assert.equal(isMainOnly(buildListItems(mainRows().filter((r) => r.id === 4), mainMeta)[0].family!), false)
  // One member that carries a label is an ordinary variant row.
  const labelled = buildListItems([row(4, { familyId: 7, variantLabel: "Red" })], { 7: fam(7, [4]) })
  assert.equal(isMainOnly(labelled[0].family!), false)
})

test("whole-family counts are worded as products", () => {
  assert.equal(productCountText(1), "1 product")
  assert.equal(productCountText(3), "3 products")
})
