/**
 * The colour of a mark: that of the product under it, so the mark itself says which colour is
 * meant. Shared by the picture drawn for the seller and the marks laid over a photo on the
 * page, so both show the same.
 */

/**
 * "spot": each mark in the colour under it. "red": every mark the one red it used to be.
 *
 * Red is parked here on the owner's word (30 Dec 2026), in case she wants it back: change
 * this one line.
 */
export type MarkColouring = "spot" | "red"
export const MARK_COLOURING: MarkColouring = "spot"

export type Rgb = [number, number, number]

/** `fill` for the badge itself, `ink` for its rim and what is written on it. */
export interface BadgeColours {
  fill: string
  ink: string
}

export const RED_BADGE: BadgeColours = { fill: "#dc2626", ink: "#ffffff" }

/** Pixels in rows, `channels` bytes each, of which the first three are red, green and blue. */
export interface Pixels {
  data: ArrayLike<number>
  width: number
  height: number
  channels: number
}

/** How far the square that is looked at reaches from the mark, as a share of the shorter side. */
const REACH = 0.015

/**
 * The colour under a mark at (x, y), each a share of the picture's width and height.
 *
 * The average of a small square, not one pixel: one pixel can be a speck of light or a thread
 * of another colour. Small, because she taps the colour she means, and a wide square would
 * mix in the product next to it. A mark on or past the edge is read at the edge.
 */
export function sampleSpot({ data, width, height, channels }: Pixels, x: number, y: number): Rgb {
  const reach = Math.max(1, Math.round(Math.min(width, height) * REACH))
  const at = (share: number, size: number) => Math.max(0, Math.min(size - 1, Math.round(share * size - 0.5)))
  const cx = at(x, width)
  const cy = at(y, height)

  const sum = [0, 0, 0]
  let count = 0
  for (let py = Math.max(0, cy - reach); py <= Math.min(height - 1, cy + reach); py++) {
    for (let px = Math.max(0, cx - reach); px <= Math.min(width - 1, cx + reach); px++) {
      const i = (py * width + px) * channels
      sum[0] += data[i]
      sum[1] += data[i + 1]
      sum[2] += data[i + 2]
      count++
    }
  }
  return [Math.round(sum[0] / count), Math.round(sum[1] / count), Math.round(sum[2] / count)]
}

const hex = (rgb: Rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`

/**
 * A badge of this colour. Its rim and number are white on a dark colour and near black on a
 * light one: a badge the colour of what is under it is only seen by its rim.
 *
 * `null`: there is no colour to go by (the photo is not loaded yet), so the red of before.
 */
export function coloursFor(rgb: Rgb | null): BadgeColours {
  if (!rgb) return RED_BADGE
  const light = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255
  return { fill: hex(rgb), ink: light < 0.6 ? "#ffffff" : "#111111" }
}
