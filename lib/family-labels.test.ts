import { test } from "node:test"
import assert from "node:assert/strict"
import { labelFromName, suggestFamily, variantLabelFor } from "./family-labels"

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

test("a name with nothing left over gets a blank label (the main product)", () => {
  assert.deepEqual(suggestFamily(["Tote", "Tote Navy"]), {
    familyName: "Tote",
    labels: ["", "Navy"],
  })
})

test("leftover labels lose their leading separator", () => {
  const bag = "10103 Multi Way Moon Bag"
  assert.deepEqual(suggestFamily([bag, `${bag} - Brown`, `${bag} - Ivory`]), {
    familyName: bag,
    labels: ["", "Brown", "Ivory"],
  })
})

test("labelFromName reads what follows the parent name and a separator", () => {
  const bag = "10103 Multi Way Moon Bag"
  assert.equal(labelFromName(bag, `${bag} - Brown`), "Brown")
  assert.equal(labelFromName(bag, `${bag} – Ivory`), "Ivory")
  assert.equal(labelFromName(bag, `${bag}/Black`), "Black")
  assert.equal(labelFromName(bag, `${bag} | L`), "L")
  assert.equal(labelFromName(bag, "10103 multi way moon bag - Navy"), "Navy")
})

test("labelFromName gives null without a separator or a remainder", () => {
  assert.equal(labelFromName("Bag", "Bag Mini"), null)
  assert.equal(labelFromName("Bag", "Bag"), null)
  assert.equal(labelFromName("Bag", "Bag - "), null)
  assert.equal(labelFromName("Bag", "Backpack - Red"), null)
})

test("the family name loses a trailing separator", () => {
  assert.deepEqual(suggestFamily(["X - Brown", "X - Ivory"]), {
    familyName: "X",
    labels: ["Brown", "Ivory"],
  })
})

test("a new variant's label is never blank", () => {
  assert.equal(variantLabelFor("X", "X", "X - Black", " Onyx "), "Onyx")
  assert.equal(variantLabelFor("X", "X", "X - Black", null), "Black")
  assert.equal(variantLabelFor("X", "X", "X Black", ""), "Black")
  assert.equal(variantLabelFor("X - Brown", "X - Brown", "X - Ivory", null), "Ivory")
  assert.equal(variantLabelFor("Tote", "Tote", "Weekender", null), "Weekender")
  assert.equal(variantLabelFor("Tote", "Tote", " tote ", null), "tote")
  assert.equal(variantLabelFor("X - Light Brown", "X", "X - Light Grey", null), "Light Grey")
})
