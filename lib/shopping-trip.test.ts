import { test } from "node:test"
import assert from "node:assert/strict"
import { tripToOpen } from "./shopping-trip"

// Newest first, as the list of trips comes.
const EVENTS = ["KR-MAR", "CN-DEC", "JP-OCT"]
const ACTIVE = ["KR-MAR", "CN-DEC"]

test("the trip she used last is opened again", () => {
  assert.equal(tripToOpen("CN-DEC", EVENTS, ACTIVE), "CN-DEC")
})

test("with nothing remembered, the newest trip still running", () => {
  assert.equal(tripToOpen(null, EVENTS, ACTIVE), "KR-MAR")
  assert.equal(tripToOpen("", EVENTS, ACTIVE), "KR-MAR")
})

test("a remembered trip that has been closed gives way to one still running", () => {
  assert.equal(tripToOpen("JP-OCT", EVENTS, ACTIVE), "KR-MAR")
})

test("a remembered trip that no longer exists is not opened", () => {
  assert.equal(tripToOpen("GONE", EVENTS, ACTIVE), "KR-MAR")
  assert.equal(tripToOpen("GONE", EVENTS, []), "")
})

test("with no trip running, the remembered one if it is still there", () => {
  assert.equal(tripToOpen("JP-OCT", EVENTS, []), "JP-OCT")
  assert.equal(tripToOpen(null, EVENTS, []), "")
  assert.equal(tripToOpen(null, [], []), "")
})
