import type { Spot } from "@/lib/chat-order-math"
import { RED_BADGE, type BadgeColours } from "@/lib/mark-colour"

/**
 * What the shared picture will show at a spot, laid over a photo on the screen. Like the
 * picture's own badges it is pulled in from the edge, so a number near one is not cut off.
 *
 * Never in the way of a tap, which the photo under it must get. `selected`: the mark being
 * moved is on this spot. `colours`: those of the photo under the spot (`usePhotoColours`).
 */
export default function SpotBadge({ spot, selected = false, colours = RED_BADGE }: {
  spot: Spot
  selected?: boolean
  colours?: BadgeColours
}) {
  const paint = { backgroundColor: colours.fill, borderColor: colours.ink, color: colours.ink }
  const lines = spot.lines.map(({ tag, count }) => `${tag} × ${count}`)
  const isNumber = spot.number !== null
  const halfWidth = isNumber ? "0.875rem" : `${(Math.max(...lines.map((l) => l.length)) + 2) / 2}ch`
  const halfHeight = isNumber ? "0.875rem" : `${lines.length * 0.6875}rem`

  return (
    <span
      style={{
        left: `clamp(${halfWidth}, ${spot.x * 100}%, 100% - ${halfWidth})`,
        top: `clamp(${halfHeight}, ${spot.y * 100}%, 100% - ${halfHeight})`,
      }}
      className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 text-xs font-bold tabular-nums ${
        selected ? `z-10 ring-4 ring-brand ${isNumber ? "rounded-full" : "rounded"}` : ""
      }`}
    >
      {isNumber ? (
        <span style={paint} className="flex h-7 min-w-7 items-center justify-center rounded-full border-2 px-1 text-sm shadow">
          {spot.number}
        </span>
      ) : (
        <span className="flex flex-col gap-0.5">
          {lines.map((line, i) => (
            <span key={`${line}-${i}`} style={paint} className="whitespace-nowrap rounded border px-1.5 text-center leading-[1.125rem] shadow">
              {line}
            </span>
          ))}
        </span>
      )}
    </span>
  )
}
