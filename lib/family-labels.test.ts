import { test } from "node:test"
import assert from "node:assert/strict"
import { suggestFamily } from "./family-labels"

test("the shared leading words become the family name", () => {
  assert.deepEqual(suggestFamily(["Le Pliage Medium Black", "Le Pliage Medium Navy"]), {
    familyName: "Le Pliage Medium",
    labels: ["Black", "Navy"],
  })
})

test("a label can be more than one word", () => {
  assert.deepEqual(
    suggestFamily(["Onitsuka Mexico 66 Yellow 23", "Onitsuka Mexico 66 White 24"]),
    { familyName: "Onitsuka Mexico 66", labels: ["Yellow 23", "White 24"] },
  )
})

test("the prefix stops at a word boundary", () => {
  assert.deepEqual(suggestFamily(["Tee Black", "Teeshirt Navy"]), {
    familyName: "",
    labels: ["Tee Black", "Teeshirt Navy"],
  })
})

test("a name with nothing left keeps its full name as label", () => {
  assert.deepEqual(suggestFamily(["Tote", "Tote Navy"]), {
    familyName: "Tote",
    labels: ["Tote", "Navy"],
  })
})
