import { test } from "node:test"
import assert from "node:assert/strict"
import { coverPoint, nearestSpot, sharedSpot, spotsWithin, tapToPoint } from "./photo-tap"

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

test("a product shares a spot only when another product is already on it", () => {
  const marks = [
    { productId: 1, x: 0.2, y: 0.2 },
    { productId: 2, x: 0.6, y: 0.6 },
    { productId: 3, x: 0.6, y: 0.6 },
  ]
  // A new product on another's spot shares it.
  assert.deepEqual(sharedSpot(9, { x: 0.2, y: 0.2 }, marks), { x: 0.2, y: 0.2 })
  // A product on its own spot, alone there, shares nothing: it is only being moved.
  assert.equal(sharedSpot(1, { x: 0.2, y: 0.2 }, marks), null)
  // Its own spot, with another product on it, is still shared.
  assert.deepEqual(sharedSpot(2, { x: 0.6, y: 0.6 }, marks), { x: 0.6, y: 0.6 })
  // No spot was near the tap.
  assert.equal(sharedSpot(9, null, marks), null)
})

test("the spots a fingertip covers are listed nearest first, and the far ones left out", () => {
  // The box is 400 wide and 200 high from (100, 50): these sit 4, 12 and 80 pixels right of the tap.
  const near = { x: 0.26, y: 0.5 }, nearer = { x: 0.51, y: 0.5 }, mid = { x: 0.53, y: 0.5 }, far = { x: 0.7, y: 0.5 }
  assert.deepEqual(spotsWithin(300, 150, box, [far, mid, nearer, near], 28), [nearer, mid])
  assert.deepEqual(spotsWithin(300, 150, box, [far], 28), [])
})

test("a mark keeps its place on the photo when the photo is cropped to fill a square", () => {
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    assert.ok(Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`)
  // A square photo is not cropped.
  near(coverPoint({ x: 0.2, y: 0.7 }, 1000, 1000), { x: 0.2, y: 0.7 })
  // A wide photo, twice as wide as high, loses a quarter on each side: its middle stays the
  // middle, and what was a quarter in is now at the left edge.
  near(coverPoint({ x: 0.5, y: 0.3 }, 2000, 1000), { x: 0.5, y: 0.3 })
  near(coverPoint({ x: 0.25, y: 0.3 }, 2000, 1000), { x: 0, y: 0.3 })
  near(coverPoint({ x: 0.75, y: 0.3 }, 2000, 1000), { x: 1, y: 0.3 })
  // A mark in the part cut away lands outside, for whoever draws it to pull back to the edge.
  near(coverPoint({ x: 0.1, y: 0.3 }, 2000, 1000), { x: -0.3, y: 0.3 })
  // A tall photo loses top and bottom instead.
  near(coverPoint({ x: 0.4, y: 0.25 }, 1000, 2000), { x: 0.4, y: 0 })
  // A photo of unknown size is left as it is.
  near(coverPoint({ x: 0.4, y: 0.25 }, 0, 0), { x: 0.4, y: 0.25 })
})
