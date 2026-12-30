import sharp from "sharp"
import { shippedFonts } from "./photo-fonts"

// Before anything is lettered: see `shippedFonts`.
shippedFonts()

/**
 * `base` with an SVG overlay of `inner` composited over it, as a JPEG.
 *
 * The last step of both pictures drawn over a photograph, the rekap and the order picture, so
 * that they are lettered alike. `width` and `height` are those of `base`: the overlay's
 * coordinates are its pixels.
 */
export async function composeOverlay(
  base: Buffer,
  width: number,
  height: number,
  inner: string,
  quality: number,
): Promise<Buffer> {
  const overlay = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <style>text { font-family: Helvetica, Arial, "DejaVu Sans", sans-serif; }</style>
      ${inner}
    </svg>`,
  )

  return sharp(base)
    .composite([{ input: overlay, top: 0, left: 0 }])
    .jpeg({ quality })
    .toBuffer()
}
