import { test } from "node:test"
import assert from "node:assert/strict"
import { coloursFor, sampleSpot, RED_BADGE } from "./mark-colour"

/** A picture `width` wide: its left half one colour, its right half another. Three bytes a pixel. */
function halves(width: number, height: number, left: number[], right: number[]) {
  const data = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(x < width / 2 ? left : right, (y * width + x) * 3)
  }
  return { data, width, height, channels: 3 }
}

test("a mark takes the colour of the picture under it", () => {
  const picture = halves(100, 80, [200, 30, 30], [240, 230, 150])
  assert.deepEqual(sampleSpot(picture, 0.25, 0.5), [200, 30, 30])
  assert.deepEqual(sampleSpot(picture, 0.75, 0.5), [240, 230, 150])
})

test("only what is right under the mark counts, not the product next to it", () => {
  const picture = halves(100, 80, [200, 30, 30], [240, 230, 150])
  // Four pixels left of the border between the two.
  assert.deepEqual(sampleSpot(picture, 0.46, 0.5), [200, 30, 30])
})

test("a mark on the very edge, or dragged past it, still has a colour", () => {
  const picture = halves(100, 80, [200, 30, 30], [240, 230, 150])
  assert.deepEqual(sampleSpot(picture, 0, 0), [200, 30, 30])
  assert.deepEqual(sampleSpot(picture, 1, 1), [240, 230, 150])
  assert.deepEqual(sampleSpot(picture, -0.2, 1.4), [200, 30, 30])
})

test("the fourth byte of a pixel is not taken for a colour", () => {
  const data = new Uint8ClampedArray(4 * 4 * 4)
  for (let i = 0; i < 16; i++) data.set([10, 20, 30, 255], i * 4)
  assert.deepEqual(sampleSpot({ data, width: 4, height: 4, channels: 4 }, 0.5, 0.5), [10, 20, 30])
})

test("the number is white on a dark colour and dark on a light one", () => {
  assert.deepEqual(coloursFor([200, 30, 30]), { fill: "#c81e1e", ink: "#ffffff" })
  assert.deepEqual(coloursFor([20, 20, 40]), { fill: "#141428", ink: "#ffffff" })
  assert.deepEqual(coloursFor([240, 230, 150]), { fill: "#f0e696", ink: "#111111" })
  assert.deepEqual(coloursFor([255, 255, 255]), { fill: "#ffffff", ink: "#111111" })
})

test("with no colour to go by, the mark is the red it used to be", () => {
  assert.deepEqual(coloursFor(null), RED_BADGE)
  assert.deepEqual(RED_BADGE, { fill: "#dc2626", ink: "#ffffff" })
})
