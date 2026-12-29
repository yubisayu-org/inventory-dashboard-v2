import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import sharp from "sharp"
import { looksLikePhoto, prepareProductPhoto } from "./product-photo-image"
import { FIXTURES } from "./claims/fixtures"

/** A plain JPEG of the given size: only the dimensions matter to these tests. */
function plain(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: "#888888" } }).jpeg()
}

test("a sideways iPhone photo is stored upright", async () => {
  // Orientation 6 says "turn me a quarter to the right before showing me",
  // which is how an iPhone held upright writes a landscape sensor's pixels.
  const sideways = await plain(400, 200).withMetadata({ orientation: 6 }).toBuffer()
  assert.equal((await sharp(sideways).metadata()).orientation, 6, "the fixture must really be sideways")

  const { full, thumb, width, height } = await prepareProductPhoto(sideways)

  assert.equal(width, 200)
  assert.equal(height, 400)
  const meta = await sharp(full).metadata()
  assert.equal(meta.width, 200)
  assert.equal(meta.height, 400)
  // A tag left behind would turn the already turned pixels a second time.
  assert.ok(meta.orientation === undefined || meta.orientation === 1)
  const small = await sharp(thumb).metadata()
  assert.equal(small.width, 200)
  assert.equal(small.height, 400)
})

test("a HEIC becomes a JPEG", async () => {
  const { full, thumb } = await prepareProductPhoto(readFileSync(FIXTURES.heic))

  assert.equal((await sharp(full).metadata()).format, "jpeg")
  assert.equal((await sharp(thumb).metadata()).format, "jpeg")
})

test("a large photo is shrunk to 1800 on its longer side", async () => {
  const { full, width, height } = await prepareProductPhoto(await plain(4000, 3000).toBuffer())

  assert.equal(width, 1800)
  assert.equal(height, 1350)
  const meta = await sharp(full).metadata()
  assert.equal(meta.width, 1800)
  assert.equal(meta.height, 1350)
})

test("a small photo is not enlarged", async () => {
  const { width, height } = await prepareProductPhoto(await plain(800, 600).toBuffer())

  assert.equal(width, 800)
  assert.equal(height, 600)
})

test("the small copy is at most 480 on its longer side", async () => {
  // Portrait, so that a limit applied to the width alone would be caught.
  const { thumb } = await prepareProductPhoto(await plain(3000, 4000).toBuffer())

  const meta = await sharp(thumb).metadata()
  assert.equal(meta.width, 360)
  assert.equal(meta.height, 480)
})

test("something that is not an image is refused", async () => {
  await assert.rejects(prepareProductPhoto(Buffer.from("hello")))
})

test("a photo is known by its type, or by its name when the phone sent none", () => {
  assert.equal(looksLikePhoto("image/jpeg", "a.jpg"), true)
  assert.equal(looksLikePhoto("image/heic", "IMG_1.HEIC"), true)
  assert.equal(looksLikePhoto("", "IMG_1.HEIC"), true)
  assert.equal(looksLikePhoto("application/octet-stream", "IMG_1.heif"), true)
  assert.equal(looksLikePhoto("application/octet-stream", "notes.pdf"), false)
  assert.equal(looksLikePhoto("", "a.jpg"), false)
  assert.equal(looksLikePhoto("application/pdf", "a.heic"), false)
})

test("a HEIC sent with no type is still a photo once it has crossed a request", async () => {
  const form = new FormData()
  form.append("file", new File([new Uint8Array([1, 2, 3])], "IMG_1.HEIC"))
  const received = (await new Request("http://x", { method: "POST", body: form }).formData()).get("file")

  assert.ok(received instanceof File)
  // Whatever stands in for "no type" on the way, the file must not be turned away.
  assert.equal(looksLikePhoto(received.type, received.name), true)
})
