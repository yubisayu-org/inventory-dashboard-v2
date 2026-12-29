// Where a tap on a photo sits. A mark is kept as a share of the photo's width and height, so
// it stays on its spot whatever size the photo is shown at.

interface Box { left: number; top: number; width: number; height: number }

interface Point { x: number; y: number }

const share = (offset: number, length: number) =>
  length > 0 ? Math.min(1, Math.max(0, offset / length)) : 0

/** A tap inside an element's box, as a fraction of the box, clamped to 0…1. */
export function tapToPoint(clientX: number, clientY: number, box: Box): Point {
  return { x: share(clientX - box.left, box.width), y: share(clientY - box.top, box.height) }
}

/**
 * The spots within `reach` of a tap, nearest first. The distance is in screen pixels,
 * because it stands for a fingertip, which does not grow with the photo.
 */
export function spotsWithin<T extends Point>(
  clientX: number,
  clientY: number,
  box: Box,
  spots: T[],
  reach: number,
): T[] {
  const distance = (spot: T) =>
    Math.hypot(box.left + spot.x * box.width - clientX, box.top + spot.y * box.height - clientY)
  return spots
    .map((spot) => ({ spot, far: distance(spot) }))
    .filter(({ far }) => far <= reach)
    .sort((a, b) => a.far - b.far)
    .map(({ spot }) => spot)
}

/** The spot nearest to a tap, or null when none is within `reach`. */
export function nearestSpot<T extends Point>(
  clientX: number,
  clientY: number,
  box: Box,
  spots: T[],
  reach: number,
): T | null {
  return spotsWithin(clientX, clientY, box, spots, reach)[0] ?? null
}

/**
 * The spot a product would share if it were put on `spot`: only when another product is
 * already there. A tap is matched to a spot before the product is known, so the spot may
 * turn out to hold nothing but the product's own mark.
 */
export function sharedSpot(
  productId: number,
  spot: Point | null,
  marks: (Point & { productId: number })[],
): Point | null {
  if (!spot) return null
  const taken = marks.some((m) => m.productId !== productId && m.x === spot.x && m.y === spot.y)
  return taken ? { x: spot.x, y: spot.y } : null
}

/**
 * Where a point of a photo falls when the photo is shown cropped to fill a square, its
 * middle kept: a wide photo loses its sides, a tall one its top and bottom. A point in the
 * part cut away comes out below 0 or above 1.
 */
export function coverPoint({ x, y }: Point, width: number, height: number): Point {
  if (!(width > 0) || !(height > 0)) return { x, y }
  const shown = Math.min(width, height)
  return {
    x: 0.5 + (x - 0.5) * (width / shown),
    y: 0.5 + (y - 0.5) * (height / shown),
  }
}
