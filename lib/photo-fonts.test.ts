import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import sharp from "sharp"
import { composeOverlay } from "./photo-overlay"
import { shippedFonts } from "./photo-fonts"

test("the fonts the pictures are lettered with come with the app", () => {
  const fonts = shippedFonts()
  assert.ok(fonts, "no fonts found beside the app")
  for (const file of ["DejaVuSans.ttf", "DejaVuSans-Bold.ttf"]) assert.ok(existsSync(`${fonts.dir}/${file}`), file)
  // The drawing library is pointed at them, and at nothing of the machine's own.
  assert.equal(process.env.FONTCONFIG_FILE, fonts.config)
  const config = readFileSync(fonts.config, "utf8")
  assert.ok(config.includes(`<dir>${fonts.dir}</dir>`), config)
})

test("a number on a picture is drawn with ink, not left out", async () => {
  // White letters on a black card: everything light in the result is lettering.
  const base = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#000" } }).jpeg().toBuffer()
  const letters = `<text x="200" y="130" text-anchor="middle" font-size="90" font-weight="700" fill="#fff">38 × 2</text>`
  const lettered = await sharp(await composeOverlay(base, 400, 200, letters, 90)).greyscale().raw().toBuffer()
  const blank = await sharp(await composeOverlay(base, 400, 200, "", 90)).greyscale().raw().toBuffer()
  const light = (pixels: Buffer) => pixels.reduce((n, value) => n + (value > 128 ? 1 : 0), 0)
  assert.equal(light(blank), 0)
  // "38 × 2" at this size covers thousands of pixels; a font that is missing leaves a box or nothing.
  assert.ok(light(lettered) > 4000, `only ${light(lettered)} light pixels`)
})
