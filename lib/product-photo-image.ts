import sharp from "sharp"
import { decodable } from "./whatsapp/heic"

export const PHOTO_EDGE = 1800
export const PHOTO_QUALITY = 80
export const THUMB_EDGE = 480
export const THUMB_QUALITY = 70

/**
 * Whether an upload is worth trying to read as a photo. An iPhone's HEIC can be sent with no
 * type, which arrives at the server as application/octet-stream, so it is known by its name.
 * Whatever is let through and is not really a photo, prepareProductPhoto refuses.
 */
export function looksLikePhoto(type: string, name: string): boolean {
  if (type && type !== "application/octet-stream") return type.startsWith("image/")
  return /\.(heic|heif)$/i.test(name)
}

/**
 * One JPEG of the photo, turned the way the phone says it was held and no longer
 * than `edge` on either side.
 *
 * The turn is written into the pixels rather than left as an EXIF tag, because
 * marks are placed as positions on this picture and whatever draws it later must
 * agree on which way is up. sharp drops the tag from its output, so nothing
 * downstream can turn it a second time.
 */
function upright(decoded: Buffer, edge: number, quality: number) {
  return sharp(decoded)
    .rotate()
    .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality })
    .toBuffer({ resolveWithObject: true })
}

/** Upright JPEGs: the copy marks are placed on, and the small one for lists. */
export async function prepareProductPhoto(
  input: Buffer,
): Promise<{ full: Buffer; thumb: Buffer; width: number; height: number }> {
  // Once for both sizes: a HEIC decode in JavaScript costs about a second.
  const decoded = await decodable(input)
  const full = await upright(decoded, PHOTO_EDGE, PHOTO_QUALITY)
  const thumb = await upright(decoded, THUMB_EDGE, THUMB_QUALITY)

  return { full: full.data, thumb: thumb.data, width: full.info.width, height: full.info.height }
}
