import { readFile } from "node:fs/promises"
import sharp from "sharp"
import { spotsOf, type Spot } from "@/lib/chat-order-math"
import { composeOverlay } from "@/lib/photo-overlay"

export interface PictureMark {
  x: number
  y: number
  count: number
  tag?: string
}

// One colour and nothing but numbers: the picture goes to a seller, who needs to know which and
// how many, and has no use for how far the buying has got.
const FILL = "#dc2626"

/** Gap between the lines of a spot that asks for several sizes. */
const LINE_GAP = 4

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/** Where a badge of radius r is drawn for a mark: its centre pulled inside the picture. */
export function badgeCentre(
  mark: { x: number; y: number },
  width: number,
  height: number,
  r: number,
): { cx: number; cy: number } {
  return { cx: clamp(mark.x * width, r, width - r), cy: clamp(mark.y * height, r, height - r) }
}

const edge = (r: number) => `stroke="#fff" stroke-width="${Math.max(3, Math.round(r * 0.14))}"`

// The baseline sits a third of the type size below the middle, which centres digits.
const label = (text: string, cx: number, cy: number, size: number) =>
  `<text x="${cx}" y="${cy + size * 0.35}" text-anchor="middle" font-size="${size}"
         font-weight="700" fill="#fff">${text}</text>`

const escapeXml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

function badge(count: number, cx: number, cy: number, r: number): string {
  const digits = String(count).length
  const size = Math.round(r * (digits === 1 ? 1.15 : digits === 2 ? 0.95 : 0.72))
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${FILL}" ${edge(r)}/>${label(String(count), cx, cy, size)}`
}

/**
 * Roughly how wide a line is in bold type, in ems.
 *
 * An SVG cannot be asked how wide its text came out, so this errs on the generous side: a
 * rectangle with a little air in it reads fine, and one the text runs out of does not.
 */
function textEms(text: string): number {
  let ems = 0
  for (const char of text) {
    if (/[ .,:;'!|ijl]/.test(char)) ems += 0.35
    else if (/[0-9a-z]/.test(char)) ems += 0.65
    else if (/[A-LN-VX-Z]/.test(char)) ems += 0.75
    else ems += 1
  }
  return ems
}

/** One rounded rectangle per size, stacked and centred on the spot. */
function list(spot: Spot, width: number, height: number, r: number): string {
  const size = Math.round(r * 0.72)
  const lineHeight = Math.round(r * 1.1)
  const lines = spot.lines.map(({ tag, count }) => `${tag} × ${count}`)
  // All as wide as the widest, so the stack reads as one thing belonging to one spot.
  const lineWidth = Math.round((Math.max(...lines.map(textEms)) + 1) * size)
  const stackHeight = lines.length * (lineHeight + LINE_GAP) - LINE_GAP

  const cx = clamp(spot.x * width, lineWidth / 2, width - lineWidth / 2)
  const cy = clamp(spot.y * height, stackHeight / 2, height - stackHeight / 2)

  return lines
    .map((line, i) => {
      const top = cy - stackHeight / 2 + i * (lineHeight + LINE_GAP)
      return `<rect x="${cx - lineWidth / 2}" y="${top}" width="${lineWidth}" height="${lineHeight}"
                    rx="${Math.round(lineHeight * 0.25)}" fill="${FILL}" ${edge(r)}/>${label(escapeXml(line), cx, top + lineHeight / 2, size)}`
    })
    .join("")
}

/** The photo at its stored size with, per spot (`spotsOf`), a number badge or a "tag × count" list. JPEG. */
export async function renderOrderPicture(file: string, marks: PictureMark[]): Promise<Buffer> {
  // The stored file as it is: it was written upright, so there is nothing to turn, and handing
  // it over undecoded means the photo is compressed once more rather than twice.
  const base = await readFile(file)
  const { width = 0, height = 0 } = await sharp(base).metadata()
  const r = Math.max(22, Math.round(Math.min(width, height) * 0.045))

  const drawn = spotsOf(marks.map((mark) => ({ ...mark, tag: mark.tag ?? "" })))
    .map((spot) => {
      if (spot.number === null) return list(spot, width, height, r)
      const { cx, cy } = badgeCentre(spot, width, height, r)
      return badge(spot.number, cx, cy, r)
    })
    .join("")

  return composeOverlay(base, width, height, drawn, 85)
}

/** Share of the photo's shorter side the cut for a list line covers. */
const CROP_SHARE = 0.28

/** A 160×160 JPEG cut around a mark, for a Shopping List line. */
export async function renderMarkCrop(file: string, x: number, y: number): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(file).metadata()
  const box = Math.round(Math.min(width, height) * CROP_SHARE)

  // Clamped so a mark near an edge yields a full square that slides inward rather than a sliver.
  const left = clamp(Math.round(x * width - box / 2), 0, width - box)
  const top = clamp(Math.round(y * height - box / 2), 0, height - box)

  return sharp(file)
    .extract({ left, top, width: box, height: box })
    .resize({ width: 160, height: 160 })
    .jpeg({ quality: 85 })
    .toBuffer()
}
