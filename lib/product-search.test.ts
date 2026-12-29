import { test } from "node:test"
import assert from "node:assert/strict"
import { searchPatterns } from "./product-search"

test("every word of a search is looked for on its own", () => {
  assert.deepEqual(searchPatterns("GAODI STREET 00306"), ["%GAODI%", "%STREET%", "%00306%"])
  assert.deepEqual(searchPatterns("  strap   coffee 39 "), ["%strap%", "%coffee%", "%39%"])
})

test("nothing typed is nothing to look for", () => {
  assert.deepEqual(searchPatterns(""), [])
  assert.deepEqual(searchPatterns("   "), [])
})

test("a sign that means 'anything' to the database is looked for as itself", () => {
  assert.deepEqual(searchPatterns("50% a_b c\\d"), ["%50\\%%", "%a\\_b%", "%c\\\\d%"])
})

test("a very long search is cut to its first words", () => {
  assert.equal(searchPatterns("a b c d e f g h i j k l m n o p q r s t").length, 16)
  // A store of two words and a whole name after it keeps every word, its size too.
  assert.equal(searchPatterns("GAODI STREET 00306 Strap Flat Sneakers - Coffee 39").at(-1), "%39%")
})
