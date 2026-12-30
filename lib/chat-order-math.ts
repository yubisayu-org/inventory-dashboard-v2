// What a chat order picture says, worked out from plain numbers. The page draws from this as
// well as the server, so nothing may be imported here.

/** What a picture should ask for: still to buy, less what is already with the seller. Never negative. */
export function toOrder(pending: number, withSeller: number): number {
  return Math.max(0, pending - withSeller)
}

export interface PhotoInfo {
  id: number
  store: string
  label: "chat" | "store"
  width: number
  height: number
  /** Added on the Products page to wait for its price. */
  forPricing: boolean
}

export interface BoardMark {
  productId: number
  name: string
  variantLabel: string | null
  familyId: number | null
  x: number
  y: number
  tag: string
  /** Changes whenever the mark does, so a picture cut around it can be cached until then. */
  v: string
  pending: number
  withSeller: number
  toOrder: number
}

/**
 * One drawn thing per spot: a lone untagged mark is a number; anything else is lines of
 * "tag × count". Counts of 0 are dropped, and a spot left with nothing is dropped.
 */
export interface Spot {
  x: number
  y: number
  number: number | null
  lines: { tag: string; count: number }[]
}

/** Shoe sizes in the order she reads them: numbers by value, then everything else by letter. */
function compareTags(a: string, b: string): number {
  const [na, nb] = [a, b].map((tag) => (tag ? Number(tag.replace("½", ".5")) : NaN))
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
  if (!Number.isNaN(na)) return -1
  if (!Number.isNaN(nb)) return 1
  return a.localeCompare(b)
}

export function spotsOf(marks: { x: number; y: number; tag: string; count: number }[]): Spot[] {
  const spots = new Map<string, Spot>()
  for (const { x, y, tag, count } of marks) {
    if (count <= 0) continue
    const key = `${x}|${y}`
    const spot = spots.get(key) ?? { x, y, number: null, lines: [] }
    spot.lines.push({ tag, count })
    spots.set(key, spot)
  }
  return [...spots.values()].map((spot) =>
    spot.lines.length === 1 && !spot.lines[0].tag
      ? { ...spot, number: spot.lines[0].count, lines: [] }
      : { ...spot, lines: spot.lines.sort((a, b) => compareTags(a.tag, b.tag)) },
  )
}

/**
 * A spot as one number: everything to buy there, its sizes added up. For a photo shown too
 * small to read a list of sizes on. A spot with nothing to buy is left off.
 */
export function spotTotals(marks: { x: number; y: number; count: number }[]): Spot[] {
  const totals = new Map<string, Spot>()
  for (const { x, y, count } of marks) {
    if (count <= 0) continue
    const key = `${x}|${y}`
    const spot = totals.get(key) ?? { x, y, number: 0, lines: [] }
    totals.set(key, { ...spot, number: (spot.number ?? 0) + count })
  }
  return [...totals.values()]
}

const SIZE = /^(\d{1,3}(\.5|½)?|XXS|XS|S|M|L|XL|XXL|XXXL)$/i

/**
 * A size to pre-fill from a product: the last token of the label (else the name) when it looks
 * like a size — one to three digits with an optional .5 or ½, or XXS…XXXL — else "". A longer
 * number is a product code.
 */
export function guessTag(name: string, variantLabel: string | null): string {
  const last = (variantLabel?.trim() || name.trim()).split(/\s+/).at(-1) ?? ""
  return SIZE.test(last) ? last : ""
}

export interface BoardWarning {
  productId: number
  name: string
  pending: number
}

/** A picture the seller has not answered yet, with the products still waiting on her answer. */
export interface OpenSent {
  id: number
  sentAt: string
  lines: { productId: number; name: string; qtySent: number }[]
}

/**
 * Whether more was asked for than is still to buy, as when she bought it on the list instead of
 * saving the answer. Until the order is closed, new orders for the product count as asked for.
 */
export function overtaken(order: OpenSent, marks: { productId: number; pending: number }[]): boolean {
  const pending = new Map(marks.map((m) => [m.productId, m.pending]))
  return order.lines.some((line) => line.qtySent > (pending.get(line.productId) ?? 0))
}

/** One line of the opened photo's list: a product, what is to buy of it, and what was submitted. */
export interface PanelRow {
  productId: number
  name: string
  /** Its mark, or null for a product that is not on this photo. */
  mark: BoardMark | null
  onPhoto: boolean
  /** Ordered, of this photo's family, and on no photo at all: no seller would be asked for it. */
  unplaced: boolean
  /** What the next picture would ask for. */
  toBuy: number
  /** What the submitted picture being answered asked for, or null when it did not ask for this. */
  sent: number | null
  /** What to offer as the seller's answer: all that was sent, less what was bought elsewhere since. */
  typed: number | null
}

/**
 * The opened photo as one list, so that a product is written once: its marks, then what a
 * submitted picture asked for that is no longer on the photo (it must still be answered),
 * then what is ordered and on no photo yet.
 *
 * `order`: the submitted picture being answered, the oldest when several wait, since each is
 * answered on its own. `waiting`: how many wait.
 */
export function panelRows(board: BoardPhoto): { rows: PanelRow[]; order: OpenSent | null; waiting: number } {
  const order = board.openSent[0] ?? null
  const sent = new Map((order?.lines ?? []).map((line) => [line.productId, line]))
  const unplaced = new Map(board.warnings.map((w) => [w.productId, w]))

  const rows: PanelRow[] = board.marks.map((mark) => {
    const qty = sent.get(mark.productId)?.qtySent ?? null
    return {
      productId: mark.productId, name: mark.name, mark, onPhoto: true, unplaced: false,
      toBuy: mark.toOrder,
      sent: qty,
      // More than is still to buy would be turned down: the rest was bought on the list.
      typed: qty === null ? null : Math.min(qty, mark.pending),
    }
  })
  const listed = new Set(rows.map((r) => r.productId))

  for (const line of order?.lines ?? []) {
    if (listed.has(line.productId)) continue
    const warning = unplaced.get(line.productId)
    rows.push({
      productId: line.productId, name: line.name, mark: null, onPhoto: false, unplaced: warning !== undefined,
      toBuy: warning ? Math.max(0, warning.pending - line.qtySent) : 0,
      sent: line.qtySent,
      typed: warning ? Math.min(line.qtySent, warning.pending) : line.qtySent,
    })
    listed.add(line.productId)
  }
  for (const warning of board.warnings) {
    if (listed.has(warning.productId)) continue
    rows.push({
      productId: warning.productId, name: warning.name, mark: null, onPhoto: false, unplaced: true,
      toBuy: warning.pending, sent: null, typed: null,
    })
  }
  return { rows, order, waiting: board.openSent.length }
}

const MAX_ID = 2_147_483_647

/** What a shared picture asked for, by product id, or null when it cannot be read as that. */
export function parseShown(value: unknown): Record<number, number> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null
  const shown: Record<number, number> = {}
  for (const [key, count] of Object.entries(value)) {
    const id = /^\d+$/.test(key) ? Number(key) : 0
    if (id < 1 || id > MAX_ID || !Number.isInteger(count) || count <= 0) return null
    shown[id] = count
  }
  return shown
}

export interface BoardPhoto {
  photo: PhotoInfo
  marks: BoardMark[]
  warnings: BoardWarning[]
  openSent: OpenSent[]
  toOrderTotal: number
  /** How many products were priced on it. They have no place on it until they are marked. */
  tied: number
}

/**
 * Whether Chat Order lists the photo without being asked: something to buy on it, an order
 * of it with the seller, pieces ordered on one of its products that is on no photo, or a
 * photo that was added there and is not marked yet. A photo added for pricing is not there
 * to be marked: it waits on the Products page, and comes here when something is ordered.
 */
export function needsHer(board: BoardPhoto): boolean {
  return board.toOrderTotal > 0
    || board.openSent.length > 0
    || board.warnings.length > 0
    || (board.marks.length === 0 && !board.photo.forPricing)
}

/** Stores A–Z; inside a store, photos with something to order first, then newest first. */
export function groupBoard(photos: BoardPhoto[]): { store: string; photos: BoardPhoto[] }[] {
  const stores = new Map<string, BoardPhoto[]>()
  for (const photo of photos) {
    const store = photo.photo.store
    stores.set(store, [...(stores.get(store) ?? []), photo])
  }
  return [...stores]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([store, own]) => ({
      store,
      // Ids are handed out in order, so the highest is the newest.
      photos: own.sort(
        (a, b) => Number(b.toOrderTotal > 0) - Number(a.toOrderTotal > 0) || b.photo.id - a.photo.id,
      ),
    }))
}

/**
 * The lines whose product is marked on a Chat Order photo. They belong to that tab, so the
 * Store Order list leaves them out. A product on a Store Order photo, or on none, is not one.
 */
export function chatLines<T extends { productId: number }>(
  lines: T[],
  marks: Record<number, { label: string } | undefined>,
): T[] {
  return lines.filter((line) => marks[line.productId]?.label === "chat")
}

/**
 * The photos that carry what she typed: every word must be on the photo, in any order and
 * any letter case. A photo's words are its store, the names and tags of what is marked on
 * it, and the names of what is ordered and not placed on it yet. Nothing typed: `photos`.
 */
export function searchBoard(photos: BoardPhoto[], query: string): BoardPhoto[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return photos
  return photos.filter((board) => {
    const text = [
      board.photo.store,
      ...board.marks.flatMap((m) => [m.name, m.variantLabel ?? "", m.tag]),
      ...board.warnings.map((w) => w.name),
    ].join("\n").toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/**
 * What the Store Order list shows. `chat` are the lines that belong to Chat Order: left out,
 * unless she searches for one, as when a seller is out of a piece and it is bought in a store
 * instead. With a search it is whatever matches.
 */
export function storeLines<T>(lines: T[], chat: T[], query: string, matches: (line: T, query: string) => boolean): T[] {
  const typed = query.trim()
  if (typed) return lines.filter((line) => matches(line, typed))
  if (chat.length === 0) return lines
  const left = new Set(chat)
  return lines.filter((line) => !left.has(line))
}
