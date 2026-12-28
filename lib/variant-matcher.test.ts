import { test } from "node:test"
import assert from "node:assert/strict"
import {
  matchVariantGroups, groupRisk, defaultUnticked, reviewOrder, type MatchInput, type VariantGroup,
} from "./variant-matcher"

let nextId = 0
function p(name: string, extra: Partial<MatchInput> = {}): MatchInput {
  return { id: ++nextId, name, store: "MUJI", familyId: null, variantLabel: null, ...extra }
}

const summary = (products: MatchInput[]) =>
  matchVariantGroups(products).map((g) => ({
    parent: g.parentName,
    children: g.children.map((c) => c.label),
  }))

test("a plain product and its colours make one group", () => {
  const bag = p("10103 Multi Way Moon Bag")
  const brown = p("10103 Multi Way Moon Bag - Brown")
  const ivory = p("10103 Multi Way Moon Bag - Ivory")
  assert.deepEqual(matchVariantGroups([ivory, bag, brown]), [{
    parentId: bag.id,
    parentName: bag.name,
    store: "MUJI",
    familyId: null,
    children: [
      { id: brown.id, name: brown.name, label: "Brown" },
      { id: ivory.id, name: ivory.name, label: "Ivory" },
    ],
  }])
})

test("a plain space is not a separator", () => {
  assert.deepEqual(matchVariantGroups([p("Bag"), p("Bag Mini")]), [])
})

test("nested names all go under the outermost plain product", () => {
  assert.deepEqual(summary([p("Bag - Red - L"), p("Bag - Red"), p("Bag")]), [
    { parent: "Bag", children: ["Red", "Red - L"] },
  ])
})

test("stores never mix", () => {
  assert.deepEqual(matchVariantGroups([p("Bag"), p("Bag - Red", { store: "UNIQLO" })]), [])
  const groups = matchVariantGroups([
    p("Bag", { store: "UNIQLO" }), p("Bag - Blue", { store: "UNIQLO" }),
    p("Bag"), p("Bag - Red"),
  ])
  assert.deepEqual(groups.map((g) => [g.store, g.children.map((c) => c.label)]), [
    ["MUJI", ["Red"]],
    ["UNIQLO", ["Blue"]],
  ])
})

test("a child already in a family is skipped, and a group with none left is dropped", () => {
  assert.deepEqual(summary([p("Bag"), p("Bag - Red", { familyId: 7 }), p("Bag - Blue")]), [
    { parent: "Bag", children: ["Blue"] },
  ])
  assert.deepEqual(summary([p("Cap"), p("Cap - Red", { familyId: 7 })]), [])
})

test("a child in a family is still not a parent", () => {
  assert.deepEqual(summary([p("Bag"), p("Bag - Red", { familyId: 7 }), p("Bag - Red - L")]), [
    { parent: "Bag", children: ["Red - L"] },
  ])
})

test("a parent already in a family carries its id", () => {
  const [g] = matchVariantGroups([p("Bag", { familyId: 42 }), p("Bag - Red")])
  assert.equal(g.familyId, 42)
})

test("the prefix is case-insensitive, with any of the separators", () => {
  const [g] = matchVariantGroups([p("Moon Bag"), p("moon bag – Navy"), p("MOON BAG/Tan"), p("Moon Bag: L")])
  assert.deepEqual(g.children.map((c) => c.label).sort(), ["L", "Navy", "Tan"])
})

test("a name that is only the parent and a separator is not a child", () => {
  assert.deepEqual(matchVariantGroups([p("Bag"), p("Bag - ")]), [])
})

test("9000 products are matched quickly", () => {
  const products: MatchInput[] = []
  for (let i = 0; i < 3000; i++) {
    products.push(p(`Item ${i} - with - many - parts`), p(`Item ${i}`), p(`Item ${i} - Blue`))
  }
  const start = Date.now()
  assert.equal(matchVariantGroups(products).length, 3000)
  assert.ok(Date.now() - start < 1000)
})

const group = (parentName: string, childNames: string[], store = "MUJI"): VariantGroup => {
  const products = [p(parentName, { store }), ...childNames.map((n) => p(n, { store }))]
  return matchVariantGroups(products)[0]
}
const colours = (n: number) => Array.from({ length: n }, (_, i) => `Bag - ${i}`)

test("groupRisk: an ordinary group is safe", () => {
  assert.equal(groupRisk(group("Bag", ["Bag - Red", "Bag: L", "Bag /Tan"])), null)
  assert.equal(groupRisk(group("Bag", colours(8))), null)
})

test("groupRisk: a parent named like the store", () => {
  assert.equal(groupRisk(group("muji ", ["muji - Notebook"], " MUJI")), "named like the store")
})

test("groupRisk: more than 8 products", () => {
  assert.equal(groupRisk(group("Bag", colours(9))), "9 products — check")
})

test("groupRisk: a separator with no space on either side", () => {
  const reason = "no spaces around the separator"
  assert.equal(groupRisk(group("Bear", ["Bear - Red", "Bear-Brick"])), reason)
  assert.equal(groupRisk(group("15", ["15/15 Pro"])), reason)
})

test("risky groups start unticked and are listed after the safe ones", () => {
  const groups = [
    group("Bear", ["Bear-Brick"]), group("Bag", ["Bag - Red"]),
    group("MUJI", ["MUJI - Pen"]), group("Cap", ["Cap - Red"]),
  ]
  assert.deepEqual(reviewOrder(groups).map((g) => g.parentName), ["Bag", "Cap", "Bear", "MUJI"])
  assert.deepEqual([...defaultUnticked(groups)], [groups[0].parentId, groups[2].parentId])
})
