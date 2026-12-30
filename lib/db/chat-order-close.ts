import sql from "../db-pool"
import type { DBExecutor } from "./actor"

/**
 * Closes the trip's sent orders that have nothing left to wait for: every product asked for
 * on them is bought in full, or no longer wanted. Returns how many were closed.
 *
 * An order with the seller normally ends with the seller's answer. But she can also mark the
 * same goods Purchased on the Shopping List, and then no answer will ever be typed: the photo
 * would say "With seller" for good, and worse, pieces ordered afterwards would be taken for
 * ones the seller has already seen and left off the next picture.
 *
 * Whoever lowers what is still to buy calls this in the same transaction, after the change.
 * It looks at the whole trip, not at the products just bought, so an order left behind by a
 * path that does not call it is closed by the next purchase for the trip.
 *
 * Only whole orders: while one product on an order is still to buy, the seller is still
 * asked for it, and her answer has to be typed for the order as it was sent.
 *
 * No answer is recorded on the lines (`qty_confirmed` stays empty) and no receipt: what the
 * seller confirmed was never said. `answered_at` alone says the order is over.
 *
 * Deliberately without the lock the Sent, undo and answer paths take. They take it before
 * they touch orders, and a purchase has touched orders by the time it gets here, so taking
 * it would let the two wait on each other for ever. The price: a Sent saved in the same
 * instant as the purchase can be missed, and waits for the next purchase or for her answer.
 */
export async function closeBoughtSent(event: string, db: DBExecutor = sql): Promise<number> {
  const closed = await db`
    UPDATE chat_orders co
       SET answered_at = NOW()
     WHERE co.event = ${event}
       AND co.answered_at IS NULL
       -- One whose products were all deleted has no lines; it is not this function's to judge.
       AND EXISTS (SELECT 1 FROM chat_order_lines l WHERE l.chat_order_id = co.id)
       AND NOT EXISTS (
             SELECT 1
               FROM chat_order_lines l
               JOIN orders o ON o.event = co.event AND o.product_id = l.product_id
              WHERE l.chat_order_id = co.id
                AND o.unit > COALESCE(o.unit_buy, 0))
    RETURNING co.id`
  return closed.length
}
