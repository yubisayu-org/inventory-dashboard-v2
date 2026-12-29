import { test } from "node:test"
import assert from "node:assert/strict"
import { nearestSpot, tapToPoint } from "./photo-tap"

const box = { left: 100, top: 50, width: 400, height: 200 }

test("a tap is a share of the picture's width and height", () => {
  assert.deepEqual(tapToPoint(300, 150, box), { x: 0.5, y: 0.5 })
  assert.deepEqual(tapToPoint(100, 50, box), { x: 0, y: 0 })
  assert.deepEqual(tapToPoint(200, 200, box), { x: 0.25, y: 0.75 })
})

test("a tap outside the picture lands on its edge", () => {
  assert.deepEqual(tapToPoint(20, 150, box), { x: 0, y: 0.5 })
  assert.deepEqual(tapToPoint(300, 900, box), { x: 0.5, y: 1 })
})

test("a picture not laid out yet gives its corner, not NaN", () => {
  assert.deepEqual(tapToPoint(300, 150, { left: 100, top: 50, width: 0, height: 0 }), { x: 0, y: 0 })
})

test("a tap joins a dot by its distance on screen, whichever way it is off", () => {
  const spot = { x: 0.5, y: 0.5 }
  assert.equal(nearestSpot(328, 150, box, [spot], 28), spot)
  assert.equal(nearestSpot(300, 178, box, [spot], 28), spot)
  assert.equal(nearestSpot(329, 150, box, [spot], 28), null)
  assert.equal(nearestSpot(300, 179, box, [spot], 28), null)
})

test("between two dots a tap joins the nearer", () => {
  const near = { x: 0.55, y: 0.5 }
  assert.equal(nearestSpot(315, 150, box, [{ x: 0.5, y: 0.5 }, near], 28), near)
  assert.equal(nearestSpot(315, 150, box, [], 28), null)
})
