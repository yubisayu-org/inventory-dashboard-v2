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
 * The spot nearest to a tap, or null when none is within `reach`. The distance is in screen
 * pixels, because it stands for a fingertip, which does not grow with the photo.
 */
export function nearestSpot<T extends Point>(
  clientX: number,
  clientY: number,
  box: Box,
  spots: T[],
  reach: number,
): T | null {
  let nearest: T | null = null
  let best = reach
  for (const spot of spots) {
    const distance = Math.hypot(
      box.left + spot.x * box.width - clientX,
      box.top + spot.y * box.height - clientY,
    )
    if (distance <= best) {
      nearest = spot
      best = distance
    }
  }
  return nearest
}
