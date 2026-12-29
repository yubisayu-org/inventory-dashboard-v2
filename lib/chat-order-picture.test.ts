import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { FIXTURES } from "./claims/fixtures"
import { badgeCentre, renderMarkCrop, renderOrderPicture } from "./chat-order-picture"

// 1600 by 2133, so a badge here has a radius of 72.
const PHOTO = FIXTURES.original

/** The red, green and blue of one pixel of a JPEG. */
async function pixel(jpeg: Buffer, x: number, y: number) {
  const data = await sharp(jpeg).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer()
  return { r: data[0], g: data[1], b: data[2] }
}

const isRed = ({ r, g, b }: { r: number; g: number; b: number }) => r > 180 && g < 90 && b < 90
const isWhite = ({ r, g, b }: { r: number; g: number; b: number }) => r > 200 && g > 200 && b > 200

test("the picture is the photo at its own size", async () => {
  const meta = await sharp(await renderOrderPicture(PHOTO, [])).metadata()
  assert.deepEqual([meta.width, meta.height, meta.format], [1600, 2133, "jpeg"])
})

test("a mark with nothing to order is not drawn", async () => {
  const drawn = await renderOrderPicture(PHOTO, [{ x: 0.5, y: 0.5, count: 0 }])
  assert.ok(drawn.equals(await renderOrderPicture(PHOTO, [])))
})

test("a mark with a count is drawn where it was placed", async () => {
  const bare = await renderOrderPicture(PHOTO, [])
  const drawn = await renderOrderPicture(PHOTO, [{ x: 0.5, y: 0.5, count: 3 }])

  const centre = await pixel(drawn, 800, 1066)
  assert.notDeepEqual(centre, await pixel(bare, 800, 1066))
  assert.ok(isRed(centre) || isWhite(centre), JSON.stringify(centre))
  // Clear of the digit but still inside the circle.
  const beside = await pixel(drawn, 855, 1066)
  assert.ok(isRed(beside), JSON.stringify(beside))
})

test("a badge at the edge stays inside the picture", () => {
  const corner = badgeCentre({ x: 0, y: 1 }, 1600, 2133, 72)
  assert.ok(corner.cx >= 72, `cx is ${corner.cx}`)
  assert.ok(corner.cy <= 2133 - 72, `cy is ${corner.cy}`)
  assert.deepEqual(badgeCentre({ x: 0.5, y: 0.5 }, 1600, 2133, 72), { cx: 800, cy: 1066.5 })
})

test("a three-digit count still renders", async () => {
  const many = await renderOrderPicture(PHOTO, [{ x: 0.5, y: 0.5, count: 120 }])
  const one = await renderOrderPicture(PHOTO, [{ x: 0.5, y: 0.5, count: 1 }])
  assert.ok(!many.equals(one))
})

test("two sizes at one spot are a list, not two badges on top of each other", async () => {
  const at = { x: 0.5, y: 0.5 }
  const list = await renderOrderPicture(PHOTO, [
    { ...at, count: 2, tag: "37" },
    { ...at, count: 1, tag: "38" },
  ])
  const badge = await renderOrderPicture(PHOTO, [{ ...at, count: 3 }])
  const swapped = await renderOrderPicture(PHOTO, [
    { ...at, count: 2, tag: "38" },
    { ...at, count: 1, tag: "37" },
  ])
  assert.ok(!list.equals(badge))
  assert.ok(!list.equals(swapped))
})

test("a tag with markup in it cannot break the picture", async () => {
  const drawn = await renderOrderPicture(PHOTO, [{ x: 0.5, y: 0.5, count: 1, tag: "<&>" }])
  assert.equal((await sharp(drawn).metadata()).format, "jpeg")
})

test("the cut for a list line is 160 square", async () => {
  const meta = await sharp(await renderMarkCrop(PHOTO, 0.5, 0.5)).metadata()
  assert.deepEqual([meta.width, meta.height, meta.format], [160, 160, "jpeg"])
})

test("a cut at the corner is still a full square", async () => {
  const corner = await renderMarkCrop(PHOTO, 0, 0)
  const meta = await sharp(corner).metadata()
  assert.deepEqual([meta.width, meta.height], [160, 160])
  // Slid inwards rather than cut short, so a mark just inside the corner shows the same square.
  assert.ok(corner.equals(await renderMarkCrop(PHOTO, 0.01, 0.01)))
})
