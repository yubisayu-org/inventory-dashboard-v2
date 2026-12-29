import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import sharp from "sharp"
import sql from "../db-pool"
import { FIXTURES } from "../claims/fixtures"
import { createPost, addClaim, setSlots, listSlots, setSlotLabel, setSlotBought } from "../db/claims"
import { renderShoppingList, SHOPPING_LIST_WIDTH } from "./render"

const EVENT = `TESTRENDER${process.hrtime.bigint()}`

before(async () => {
  await sql`
    INSERT INTO events (name, warehouse_id)
    SELECT ${EVENT}, id FROM warehouses ORDER BY id LIMIT 1
    ON CONFLICT DO NOTHING
  `
})

after(async () => {
  await sql`DELETE FROM wa_posts WHERE event = ${EVENT}`
  await sql`DELETE FROM events WHERE name = ${EVENT}`
  await sql.end()
})

/** A post with two SKU at one position and one elsewhere. */
async function populatedPost() {
  const { id: postId } = await createPost({
    event: EVENT, imagePath: FIXTURES.original, imageWidth: 1600, imageHeight: 2133,
    store: "Nishimatsuya", countryId: null, pricingMethod: "overseas", note: "", safeHues: [130],
  })
  const ids: number[] = []
  for (const [note, point] of [
    ["size 90", { x: 0.6, y: 0.47 }],
    ["size 95", { x: 0.6, y: 0.47 }],
    ["", { x: 0.24, y: 0.79 }],
  ] as const) {
    const { id } = await addClaim({
      postId, sender: "1", customer: null, source: "ink", point,
      variantId: null, quantity: 1, note, confidence: 1, state: "pending", messageId: "",
    })
    ids.push(id)
  }
  await setSlots(postId, [
    { point: { x: 0.6, y: 0.47 }, variantId: null, size: "90", claimIds: [ids[0]] },
    { point: { x: 0.6, y: 0.47 }, variantId: null, size: "95", claimIds: [ids[1]] },
    { point: { x: 0.24, y: 0.79 }, variantId: null, size: "", claimIds: [ids[2]] },
  ])
  const slots = await listSlots(postId)
  await setSlotLabel(slots[0].id, "Brown Bear Set")
  await setSlotLabel(slots[1].id, "Brown Bear Set")
  await setSlotLabel(slots[2].id, "Bunny Dressing Set")
  await setSlotBought(slots[0].id, 1)
  return { postId, slots }
}

test("the picture is the photo itself, with nothing appended below it", async () => {
  const { postId } = await populatedPost()
  const image = await renderShoppingList(postId)
  const meta = await sharp(image).metadata()

  assert.equal(meta.width, SHOPPING_LIST_WIDTH)
  // The fixture is 1600x2133, so the photo alone is 1200 tall at this width.
  // Anything taller means a panel crept back under it.
  assert.equal(meta.height, 1200)
  assert.equal(meta.format, "jpeg")
})

test("a post with no claims still renders, rather than failing", async () => {
  const { id: postId } = await createPost({
    event: EVENT, imagePath: FIXTURES.original, imageWidth: 1600, imageHeight: 2133,
    store: "Nishimatsuya", countryId: null, pricingMethod: "overseas", note: "", safeHues: [],
  })
  const image = await renderShoppingList(postId)
  const meta = await sharp(image).metadata()
  assert.equal(meta.width, SHOPPING_LIST_WIDTH)
})

// Recorded from the code as it stood before the order picture came to share its last step, so
// that sharing it cannot quietly change what the rekap looks like. Compared as pixels with a
// little slack rather than as bytes, because a JPEG encoder may differ between machines.
const GOLDEN = "lib/claims/__fixtures__/rekap-golden.jpg"

const decode = (jpeg: Buffer) => sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true })

/**
 * How far two RGB rasters of one size are apart, measured two ways.
 *
 * The mean catches a change spread over the whole picture. The badges cover under 1% of it, so
 * a badge could change colour and barely move the mean; counting the pixels that moved a long
 * way is what catches that.
 */
function difference(a: Buffer, b: Buffer): { mean: number; changed: number } {
  let total = 0
  let changed = 0
  for (let i = 0; i < a.length; i += 3) {
    const [red, green, blue] = [0, 1, 2].map((c) => Math.abs(a[i + c] - b[i + c]))
    total += red + green + blue
    if (Math.max(red, green, blue) > 40) changed++
  }
  return { mean: total / a.length, changed }
}

/** Encoder noise between machines stays under this; a badge drawn differently does not. */
const CHANGED_LIMIT = 50

test("the rekap picture is what it has always been", async () => {
  const { postId } = await populatedPost()
  const image = await renderShoppingList(postId)
  if (process.env.RECORD_GOLDEN === "1") return writeFile(GOLDEN, image)

  const [now, then] = await Promise.all([decode(image), decode(await readFile(GOLDEN))])
  assert.deepEqual(
    [now.info.width, now.info.height, now.info.channels],
    [then.info.width, then.info.height, then.info.channels],
  )
  const { mean, changed } = difference(now.data, then.data)
  assert.ok(mean < 1.0, `mean difference per channel is ${mean}`)
  assert.ok(changed < CHANGED_LIMIT, `${changed} pixels differ by more than 40`)
})

test("the rekap pin notices a badge that changes colour", async () => {
  const { data, info } = await decode(await readFile(GOLDEN))
  const recoloured = Buffer.from(data)

  // Only the red inside the circle of the untouched slot's badge: the shelf has red of its own,
  // and repainting that as well would be a far bigger change than the one being tried.
  const cx = 0.24 * info.width
  const cy = 0.79 * info.height
  for (let y = Math.floor(cy - 20); y <= cy + 20; y++) {
    for (let x = Math.floor(cx - 20); x <= cx + 20; x++) {
      const i = (y * info.width + x) * 3
      const red = data[i] > 150 && data[i + 1] < 90 && data[i + 2] < 90
      if (red && Math.hypot(x - cx, y - cy) <= 20) recoloured.set([0x16, 0xa3, 0x4a], i)
    }
  }

  const { mean, changed } = difference(recoloured, data)
  assert.ok(changed >= CHANGED_LIMIT, `only ${changed} pixels differ by more than 40`)
  // The mean alone would have let it through, which is why the count is there.
  assert.ok(mean < 1.0, `mean difference per channel is ${mean}`)
})

test("an unknown post is an error, not an empty image", async () => {
  await assert.rejects(() => renderShoppingList(0), /no such post/)
})
