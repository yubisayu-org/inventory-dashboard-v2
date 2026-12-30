/**
 * The trip Chat Order opens on when she has not chosen one.
 *
 * A picture for a seller is for one trip, so without a trip Chat Order has no numbers, no
 * download and no Sent to seller: a page that asks to be set up on every visit. She works
 * one trip at a time, so the one she used last is nearly always the one she wants.
 *
 * `remembered`: the trip she chose last, on this device. `events` and `active` come newest
 * first. A trip that has been closed gives way to one still running; with none running the
 * remembered one is still worth opening, to look back at it. "" when there is nothing to go by.
 */
export function tripToOpen(remembered: string | null, events: string[], active: string[]): string {
  if (remembered && active.includes(remembered)) return remembered
  if (active.length > 0) return active[0]
  if (remembered && events.includes(remembered)) return remembered
  return ""
}

const KEY = "shopping-list:trip"

/** The trip she chose last on this device, or null. Null too where nothing can be kept. */
export function rememberedTrip(): string | null {
  try {
    return window.localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function rememberTrip(trip: string): void {
  try {
    window.localStorage.setItem(KEY, trip)
  } catch {
    // Private browsing: she chooses the trip again next time, as before.
  }
}
