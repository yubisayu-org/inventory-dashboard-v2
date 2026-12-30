import sql from "../db-pool"
import {
  toOrder,
  type BoardMark, type BoardPhoto, type BoardWarning, type OpenSent, type PhotoInfo,
} from "../chat-order-math"
import { withActor, type DBExecutor } from "./actor"
import { tsToString } from "./helpers"
import type { PhotoLabel } from "./product-photos"
import { getShoppingList, markProductBought } from "./shopping-list"

export class NothingToSendError extends Error {
  constructor() {
    super("There is nothing to order on this photo.")
  }
}

export class AlreadyAnsweredError extends Error {
  constructor() {
    super("The seller's answer to this order is already saved.")
  }
}

/** The message names the product and both numbers. */
export class AnswerTooLargeError extends Error {}

/**
 * One Sent, undo or answer at a time, held until the transaction ends.
 *
 * Each of them reads what is with the seller and then writes on the strength of it. Without
 * this, a second tap on Sent asks the seller for everything twice, and a second tap on Save
 * buys the same pieces twice. It is one lock for all photos because a product can be moved
 * from one photo to another while its order is open.
 */
const CHAT_ORDER_LOCK = 138_001

async function lockChatOrders(db: DBExecutor): Promise<void> {
  await db`SELECT pg_advisory_xact_lock(${CHAT_ORDER_LOCK})`
}

interface OpenLine {
  chatOrderId: number
  photoId: number
  sentAt: Date
  // Null on a sent order with no lines left, its products having been deleted.
  productId: number | null
  name: string
  qtySent: number
}

async function openLines(event: string): Promise<OpenLine[]> {
  return sql<OpenLine[]>`
    SELECT co.id AS "chatOrderId", co.photo_id AS "photoId", co.sent_at AS "sentAt",
           l.product_id AS "productId", p.name, l.qty_sent AS "qtySent"
      FROM chat_orders co
      LEFT JOIN chat_order_lines l ON l.chat_order_id = co.id AND l.qty_confirmed IS NULL
      LEFT JOIN products p ON p.id = l.product_id
     WHERE co.event = ${event} AND co.answered_at IS NULL
     ORDER BY co.id, l.id`
}

/**
 * How much waits on a seller's answer, by trip and product: the same lines the board counts.
 * It can be more than is still to buy, so whoever shows it caps it at that, as the board does.
 */
export async function openSentByProduct(
  db: DBExecutor = sql,
): Promise<{ event: string; productId: number; qty: number }[]> {
  const rows = await db<{ event: string; productId: number; qty: number }[]>`
    SELECT co.event, l.product_id AS "productId", SUM(l.qty_sent)::int AS qty
      FROM chat_orders co
      JOIN chat_order_lines l ON l.chat_order_id = co.id AND l.qty_confirmed IS NULL
     WHERE co.answered_at IS NULL
     GROUP BY co.event, l.product_id`
  return rows.map((r) => ({ ...r }))
}

async function pendingByProduct(event: string): Promise<Map<number, number>> {
  // Asked for no event, getShoppingList answers for all of them.
  if (!event) return new Map()
  return new Map((await getShoppingList(event)).map((item) => [item.productId, item.totalUnits]))
}

/**
 * `event` empty: no numbers (every pending is 0).
 *
 * `orOpen`: besides the photos with `label`, those that have an order open for the event. A
 * photo moved to the other label while its order is open can then still be answered.
 */
export async function getBoard(
  event: string,
  filter: { label?: PhotoLabel; orOpen?: boolean; photoId?: number } = {},
): Promise<BoardPhoto[]> {
  const label = filter.label ?? null
  const photoId = filter.photoId ?? null
  // The same photos for both queries below, which each call the table ph.
  const wanted = () => sql`
    (${label}::text IS NULL OR ph.label = ${label}
      OR (${filter.orOpen ?? false}::boolean AND EXISTS (
            SELECT 1 FROM chat_orders co
             WHERE co.photo_id = ph.id AND co.event = ${event} AND co.answered_at IS NULL)))
    AND (${photoId}::int IS NULL OR ph.id = ${photoId})`
  const [photos, markRows, unmarked, tieRows] = await Promise.all([
    sql<PhotoInfo[]>`
      SELECT ph.id, ph.store, ph.label, ph.width, ph.height, ph.for_pricing AS "forPricing"
        FROM product_photos ph
       WHERE ${wanted()}
       ORDER BY ph.id DESC`,
    sql<(Omit<BoardMark, "v" | "pending" | "withSeller" | "toOrder"> & { photoId: number; changedAt: Date })[]>`
      SELECT m.photo_id AS "photoId", m.product_id AS "productId", p.name,
             p.variant_label AS "variantLabel", p.family_id AS "familyId",
             m.point_x AS x, m.point_y AS y, m.tag, COALESCE(m.updated_at, m.created_at) AS "changedAt"
        FROM product_photo_marks m
        JOIN product_photos ph ON ph.id = m.photo_id
        JOIN products p ON p.id = m.product_id
       WHERE ${wanted()}
       ORDER BY m.id`,
    // Marked on no photo at all, not just none of these: a colour that has a picture of its
    // own will be asked for there. Of the families that are on a photo, by a mark or by
    // having been priced on one, and the priced products themselves: one that was just
    // priced has no family yet.
    sql<{ id: number; name: string; familyId: number | null }[]>`
      SELECT p.id, p.name, p.family_id AS "familyId" FROM products p
       WHERE p.id IN (
               SELECT member.id FROM products member
                WHERE member.family_id IN (
                        SELECT fp.family_id FROM product_photo_marks m JOIN products fp ON fp.id = m.product_id
                        UNION
                        SELECT fp.family_id FROM product_photo_products t JOIN products fp ON fp.id = t.product_id)
               UNION
               SELECT t.product_id FROM product_photo_products t)
         AND NOT EXISTS (SELECT 1 FROM product_photo_marks m WHERE m.product_id = p.id)
       ORDER BY p.id`,
    sql<{ photoId: number; productId: number; familyId: number | null }[]>`
      SELECT t.photo_id AS "photoId", t.product_id AS "productId", p.family_id AS "familyId"
        FROM product_photo_products t
        JOIN product_photos ph ON ph.id = t.photo_id
        JOIN products p ON p.id = t.product_id
       WHERE ${wanted()}`,
  ])

  // What is with the seller is read before what is still to buy, never after. An answer saved
  // between the two then counts as both waiting and bought, and the picture asks for too few
  // for a moment; the other way round it would ask for pieces that were just bought.
  const open = await openLines(event)
  const pending = await pendingByProduct(event)

  const sent = new Map<number, number>()
  for (const { productId, qtySent } of open) {
    if (productId !== null) sent.set(productId, (sent.get(productId) ?? 0) + qtySent)
  }

  return photos.map((photo) => {
    const marks = markRows
      .filter((m) => m.photoId === photo.id)
      .map(({ photoId: _photoId, changedAt, ...mark }): BoardMark => {
        const stillToBuy = pending.get(mark.productId) ?? 0
        const withSeller = Math.min(sent.get(mark.productId) ?? 0, stillToBuy)
        return {
          ...mark,
          v: String(changedAt.getTime()),
          pending: stillToBuy,
          withSeller,
          toOrder: toOrder(stillToBuy, withSeller),
        }
      })

    // The photo's products: what is marked on it, what was priced on it, and the families
    // of both. A product in no family is the photo's only by being priced on it.
    const tied = tieRows.filter((t) => t.photoId === photo.id)
    const tiedIds = new Set(tied.map((t) => t.productId))
    const families = new Set([...marks, ...tied].map((p) => p.familyId).filter((id) => id !== null))
    const warnings: BoardWarning[] = unmarked
      .filter((p) => (tiedIds.has(p.id) || (p.familyId !== null && families.has(p.familyId)))
        && (pending.get(p.id) ?? 0) > 0)
      .map((p) => ({ productId: p.id, name: p.name, pending: pending.get(p.id) ?? 0 }))

    const openSent = new Map<number, OpenSent>()
    for (const line of open) {
      if (line.photoId !== photo.id) continue
      const order = openSent.get(line.chatOrderId)
        ?? { id: line.chatOrderId, sentAt: tsToString(line.sentAt), lines: [] }
      if (line.productId !== null) {
        order.lines.push({ productId: line.productId, name: line.name, qtySent: line.qtySent })
      }
      openSent.set(order.id, order)
    }

    return {
      photo: { ...photo },
      marks,
      warnings,
      openSent: [...openSent.values()],
      toOrderTotal: marks.reduce((sum, m) => sum + m.toOrder, 0),
      tied: tied.length,
    }
  })
}

/**
 * Remembers what the picture asked for, so those pieces leave the next one.
 *
 * `shown`: what the shared picture asked for, by product id. Each line is recorded as the
 * smaller of that and what is still to order now, so an order that came in after the picture
 * was drawn is not taken for one the seller has seen.
 */
export async function markSent(
  photoId: number,
  event: string,
  actor: string,
  shown?: Record<number, number>,
): Promise<{ id: number }> {
  return withActor(actor, async (tx) => {
    await lockChatOrders(tx)
    const [board] = await getBoard(event, { photoId })
    if (!board) throw new Error("Photo not found.")
    const asked = board.marks
      .map(({ productId, toOrder }) => ({
        productId,
        quantity: shown ? Math.min(shown[productId] ?? 0, toOrder) : toOrder,
      }))
      .filter((line) => line.quantity > 0)
    if (asked.length === 0) throw new NothingToSendError()

    const [order] = await tx<{ id: number }[]>`
      INSERT INTO chat_orders (photo_id, event, created_by)
      VALUES (${photoId}, ${event}, ${actor}) RETURNING id`
    for (const { productId, quantity } of asked) {
      await tx`
        INSERT INTO chat_order_lines (chat_order_id, product_id, qty_sent)
        VALUES (${order.id}, ${productId}, ${quantity})`
    }
    return { id: order.id }
  })
}

/** The sent order, refused once it is answered. */
async function openOrder(chatOrderId: number, db: DBExecutor): Promise<{ event: string }> {
  const [order] = await db<{ event: string; answered_at: Date | null }[]>`
    SELECT event, answered_at FROM chat_orders WHERE id = ${chatOrderId}`
  if (!order) throw new Error("This order was not found. It may have been undone.")
  if (order.answered_at) throw new AlreadyAnsweredError()
  return { event: order.event }
}

/** Forgets the order as if the picture was never sent. */
export async function undoSent(chatOrderId: number, actor: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await lockChatOrders(tx)
    await openOrder(chatOrderId, tx)
    // An answer confirms its lines and closes the order together, so this should never be found.
    // It is checked because a confirmed line has been bought, and undoing would hide that.
    const confirmed = await tx`
      SELECT 1 FROM chat_order_lines
       WHERE chat_order_id = ${chatOrderId} AND qty_confirmed IS NOT NULL LIMIT 1`
    if (confirmed.length > 0) throw new AlreadyAnsweredError()
    await tx`DELETE FROM chat_orders WHERE id = ${chatOrderId}`
  })
}

/**
 * Buys what the seller confirmed and closes the order; the rest goes back to being to buy.
 *
 * One transaction, so an answer is saved whole or not at all: after a failure nothing is
 * bought, and saving it again is safe.
 *
 * `buy` is there for the tests, to make a purchase fail. Nothing else should pass it.
 */
export async function answerSent(
  chatOrderId: number,
  input: { confirmed: Record<number, number>; receipt: string },
  actor: string,
  buy: typeof markProductBought = markProductBought,
): Promise<{ bought: Record<number, number> }> {
  const receipt = input.receipt.trim()

  return withActor(actor, async (tx) => {
    await lockChatOrders(tx)
    const { event } = await openOrder(chatOrderId, tx)
    const lines = await tx<{ id: number; productId: number; name: string; qtySent: number }[]>`
      SELECT l.id, l.product_id AS "productId", p.name, l.qty_sent AS "qtySent"
        FROM chat_order_lines l
        JOIN products p ON p.id = l.product_id
       WHERE l.chat_order_id = ${chatOrderId}
       ORDER BY l.id`

    // Buying writes back a total worked out from what it read. So a purchase of the same goods
    // already under way on the Shopping List is waited for here, and counted, not overwritten.
    await tx`
      SELECT id FROM orders
       WHERE event = ${event} AND product_id = ANY(${lines.map((l) => l.productId)})
       ORDER BY id FOR UPDATE`
    const pending = await pendingByProduct(event)

    const answers = lines.map((line) => {
      const quantity = input.confirmed[line.productId]
      if (!Number.isInteger(quantity) || quantity < 0) {
        throw new Error(`Fill in how many of ${line.name} the seller confirmed, as a whole number.`)
      }
      if (quantity > line.qtySent) {
        throw new AnswerTooLargeError(
          `${line.name}: ${quantity} confirmed, but only ${line.qtySent} were sent to the seller.`)
      }
      // Anything above this would be stored as excess stock instead of filling an order.
      const stillToBuy = pending.get(line.productId) ?? 0
      if (quantity > stillToBuy) {
        throw new AnswerTooLargeError(
          `${line.name}: ${quantity} confirmed, but only ${stillToBuy} are still to buy.`)
      }
      return { ...line, quantity }
    })

    const bought: Record<number, number> = {}
    for (const { id, productId, name, quantity } of answers) {
      if (quantity > 0) {
        const { excessUnits } = await buy(
          { event, productId, productName: name, quantityBought: quantity, receipt }, actor, tx)
        if (excessUnits > 0) {
          throw new AnswerTooLargeError(
            `${name}: some of these were bought elsewhere meanwhile, so ${quantity} is now ${excessUnits} too many.`)
        }
      }
      await tx`UPDATE chat_order_lines SET qty_confirmed = ${quantity} WHERE id = ${id}`
      bought[productId] = quantity
    }

    await tx`
      UPDATE chat_orders SET answered_at = NOW(), receipt = ${receipt} WHERE id = ${chatOrderId}`
    return { bought }
  })
}

/**
 * Members of the families already marked on this photo that are on no photo yet. With
 * `onlyToBuy`, only those with pieces still to buy, on the trip given or else on any trip:
 * the same short list the photo's search gives, so a shoe in every size is not forty chips.
 */
export async function familySuggestions(
  photoId: number,
  { event = "", onlyToBuy = false }: { event?: string; onlyToBuy?: boolean } = {},
): Promise<{ id: number; name: string; variantLabel: string | null }[]> {
  const toBuy = sql`
    AND EXISTS (
      SELECT 1 FROM orders o
       WHERE o.product_id = p.id
         AND o.unit > COALESCE(o.unit_buy, 0)
         AND (${event} = '' OR o.event = ${event}))`
  const rows = await sql<{ id: number; name: string; variantLabel: string | null }[]>`
    SELECT p.id, p.name, p.variant_label AS "variantLabel" FROM products p
     WHERE (p.family_id IN (
              SELECT fp.family_id FROM product_photo_marks m
                JOIN products fp ON fp.id = m.product_id
               WHERE m.photo_id = ${photoId})
            -- And what was priced on the photo: its family, and the product itself, which
            -- has no family until its first colour is made.
            OR p.family_id IN (
              SELECT fp.family_id FROM product_photo_products t
                JOIN products fp ON fp.id = t.product_id
               WHERE t.photo_id = ${photoId})
            OR p.id IN (SELECT t.product_id FROM product_photo_products t WHERE t.photo_id = ${photoId}))
       AND NOT EXISTS (SELECT 1 FROM product_photo_marks m WHERE m.product_id = p.id)
       ${onlyToBuy ? toBuy : sql``}
     ORDER BY p.id`
  return rows.map((r) => ({ ...r }))
}
