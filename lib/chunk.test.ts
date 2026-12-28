import { test } from "node:test"
import assert from "node:assert/strict"
import { chunk } from "./chunk"

test("chunk splits in order, the last one short", () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
  assert.deepEqual(chunk([1, 2], 50), [[1, 2]])
  assert.deepEqual(chunk([], 50), [])
})

test("chunk refuses a size that would never finish", () => {
  assert.throws(() => chunk([1], 0))
})
