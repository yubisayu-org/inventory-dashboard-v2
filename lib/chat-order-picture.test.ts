import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
  const drawn = await renderOrderPicture(PHOTO, [{ x: 0.5, y: 0.5, count: 3 }], "red")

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

// ─── A mark in the colour of what is under it ───────────────────────────────

const near = (a: { r: number; g: number; b: number }, [r, g, b]: number[], by = 30) =>
  Math.abs(a.r - r) <= by && Math.abs(a.g - g) <= by && Math.abs(a.b - b) <= by

/** 1000 by 1000, so a badge has a radius of 45: a dark red left half, a pale yellow right half. */
async function twoColours(run: (file: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "mark-colour-"))
  try {
    const half = (rgb: { r: number; g: number; b: number }) =>
      sharp({ create: { width: 500, height: 1000, channels: 3, background: rgb } }).png().toBuffer()
    const file = join(dir, "two.jpg")
    await writeFile(file, await sharp({ create: { width: 1000, height: 1000, channels: 3, background: "#000" } })
      .composite([
        { input: await half({ r: 150, g: 20, b: 30 }), left: 0, top: 0 },
        { input: await half({ r: 240, g: 230, b: 150 }), left: 500, top: 0 },
      ])
      .jpeg({ quality: 95 }).toBuffer())
    await run(file)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("a badge is the colour of the product under it, with a rim and number that show on it", async () => {
  await twoColours(async (file) => {
    const drawn = await renderOrderPicture(file, [
      { x: 0.25, y: 0.5, count: 1 },
      { x: 0.75, y: 0.5, count: 1 },
    ])
    // Inside each circle, clear of the digit.
    assert.ok(near(await pixel(drawn, 250 + 30, 500), [150, 20, 30]), JSON.stringify(await pixel(drawn, 280, 500)))
    assert.ok(near(await pixel(drawn, 750 + 30, 500), [240, 230, 150]), JSON.stringify(await pixel(drawn, 780, 500)))
    // On the rim: white round the dark one, dark round the light one, or they would not be seen.
    assert.ok(isWhite(await pixel(drawn, 250 + 45, 500)), JSON.stringify(await pixel(drawn, 295, 500)))
    assert.ok(near(await pixel(drawn, 750 + 45, 500), [17, 17, 17], 40), JSON.stringify(await pixel(drawn, 795, 500)))
  })
})

test("the lines of a list of sizes take the colour under the spot too", async () => {
  await twoColours(async (file) => {
    const drawn = await renderOrderPicture(file, [
      { x: 0.75, y: 0.5, count: 2, tag: "37" },
      { x: 0.75, y: 0.5, count: 1, tag: "38" },
    ])
    const red = await renderOrderPicture(file, [
      { x: 0.75, y: 0.5, count: 2, tag: "37" },
      { x: 0.75, y: 0.5, count: 1, tag: "38" },
    ], "red")
    // Somewhere on the stack there is red in the one and none in the other.
    const reds = async (jpeg: Buffer) => {
      const { data } = await sharp(jpeg).extract({ left: 650, top: 440, width: 200, height: 120 }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      let n = 0
      for (let i = 0; i < data.length; i += 3) if (isRed({ r: data[i], g: data[i + 1], b: data[i + 2] })) n++
      return n
    }
    assert.ok(await reds(red) > 500)
    assert.equal(await reds(drawn), 0)
  })
})

test("the red of before is still there to go back to", async () => {
  await twoColours(async (file) => {
    const drawn = await renderOrderPicture(file, [{ x: 0.75, y: 0.5, count: 1 }], "red")
    assert.ok(isRed(await pixel(drawn, 750 + 30, 500)))
    assert.ok(isWhite(await pixel(drawn, 750 + 45, 500)))
  })
})
