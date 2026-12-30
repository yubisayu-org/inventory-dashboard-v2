import { test } from "node:test"
import assert from "node:assert/strict"
import { calcAbroadPrice } from "./pricing"
import { photoPrice, readPriceForm, type PriceForm } from "./photo-pricing"

const typed = (over: Partial<PriceForm> = {}): PriceForm => ({
  name: "34510", valas: "198", gram: "600", profitPct: "30", countryId: 1, ...over,
})

test("a form typed in full reads as numbers, the name trimmed", () => {
  assert.deepEqual(readPriceForm(typed({ name: "  34510 " })), {
    inputs: { name: "34510", valas: 198, gram: 600, profitPct: 30, countryId: 1 },
    errors: null,
  })
})

test("a price takes a dot or a comma, and at most two decimals", () => {
  assert.equal(readPriceForm(typed({ valas: "198.5" })).inputs?.valas, 198.5)
  // An iPhone set to Indonesian has only a comma on its number pad.
  assert.equal(readPriceForm(typed({ valas: "59,90" })).inputs?.valas, 59.9)
  assert.equal(readPriceForm(typed({ valas: " 198 " })).inputs?.valas, 198)
  // Never read as one: three digits after the mark is a thousands mark as often as not.
  for (const valas of ["1.000", "1,000", "1.234,5", "abc", "", "0", "0.00", "-5", "1e3"]) {
    const read = readPriceForm(typed({ valas }))
    assert.equal(read.inputs, null, valas)
    assert.ok(read.errors?.valas, valas)
  }
})

test("numbers no bag has are refused before they can overflow a price", () => {
  assert.ok(readPriceForm(typed({ valas: "10000000" })).inputs)
  assert.ok(readPriceForm(typed({ valas: "10000000.01" })).errors?.valas)
  assert.ok(readPriceForm(typed({ gram: "1000001" })).errors?.gram)
  assert.ok(readPriceForm(typed({ name: "x".repeat(200) })).inputs)
  assert.ok(readPriceForm(typed({ name: "x".repeat(201) })).errors?.name)
})

test("the weight is a whole number above nothing", () => {
  assert.equal(readPriceForm(typed({ gram: "600" })).inputs?.gram, 600)
  for (const gram of ["", "0", "600.5", "600,5", "-1", "abc"]) {
    assert.ok(readPriceForm(typed({ gram })).errors?.gram, gram)
  }
})

test("the margin is a whole number from 0 to 99", () => {
  assert.equal(readPriceForm(typed({ profitPct: "0" })).inputs?.profitPct, 0)
  assert.equal(readPriceForm(typed({ profitPct: "99" })).inputs?.profitPct, 99)
  for (const profitPct of ["", "100", "30.5", "-1", "abc"]) {
    assert.ok(readPriceForm(typed({ profitPct })).errors?.profitPct, profitPct)
  }
})

test("a name and a currency are needed, and every wrong field is named at once", () => {
  const read = readPriceForm({ name: "  ", valas: "", gram: "", profitPct: "", countryId: null })
  assert.equal(read.inputs, null)
  assert.deepEqual(Object.keys(read.errors ?? {}).sort(), ["countryId", "gram", "name", "profitPct", "valas"])
})

test("the price is the Products form's own, for the same numbers", () => {
  const country = { kurs: 2300, cargoPerKg: 120000 }
  const fees = { operationalFee: 10000, packingFee: 0, roundTo: 1000 }
  const expected = calcAbroadPrice({ valas: 198, gram: 600, profitPct: 30, ...country, ...fees }).price
  assert.equal(photoPrice({ valas: 198, gram: 600, profitPct: 30 }, country, fees), expected)
  // 198 × 2300 + 0.6 × 120000 = 527400; ÷ 0.7 = 753428.57…; + 10000, rounded up to the thousand.
  assert.equal(expected, 764000)
})

test("a country without a rate has no price", () => {
  const fees = { operationalFee: 5000, packingFee: 5000, roundTo: 1000 }
  assert.equal(photoPrice({ valas: 198, gram: 600, profitPct: 30 }, { kurs: 0, cargoPerKg: 120000 }, fees), 0)
})
