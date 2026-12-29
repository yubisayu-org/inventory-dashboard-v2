import sql from "../db-pool"
import { fetchPaidStatusMap, compareOrderPriority } from "./shopping-list"
import type { ExcessTransitItem, ExcessReason } from "./types"

// ─── Dispatch List ──────────────────────────────────────────────────────────
//
// Clone of the shopping-list step, one lifecycle stage later: buy → DISPATCH →
// arrive. Where the shopping list gates on "still needs buying" (unit_buy <
// unit), the dispatch list gates on "bought but not yet dispatched"
// (unit_dispatch < unit_buy) — an order only shows up here once it has a
// unit_buy to dispatch against at all.

export interface DispatchListOrder {
  id: number
  customer: string
  unitBuy: number      // cap for this stage — units bought, i.e. dispatchable
  unitDispatch: number // already dispatched (0 if none)
  pending: number      // unitBuy - unitDispatch
}

export interface DispatchListItem {
  event: string
  productId: number
  productName: string
  store: string
  totalUnits: number      // remaining to dispatch
  totalOriginal: number   // full bought qty (SUM(unit_buy), for partial-state display)
  customerCount: number
  // No customers[]: it restated `orders`, and nothing read it. orderIds and
  // customerCount stay because the bulk-cancel panel genuinely uses them —
  // cancelling names individual order rows, unlike receiving and buying, which
  // send a product and a quantity and let the server allocate.
  orderIds: number[]
  orders: DispatchListOrder[]
}

export async function getDispatchList(event?: string): Promise<DispatchListItem[]> {
  // Includes partially-dispatched orders (unit_dispatch < unit_buy), not just
  // untouched ones. Aggregations expose both the remaining-to-dispatch
  // quantity and the full bought quantity so the UI can show "5 / 10" when an
  // order is partially dispatched.
  //
  // The paid-status fetch runs in parallel with the items query — they touch
  // overlapping tables but don't depend on each other's results, so paying for
  // both RTTs at once is wasted latency. When an event is selected we already
  // know the event list upfront ([event]); when not, we pass null and let the
  // status query span all events (a touch more work than scoping it to the
  // events the items query returns, but worth it for the parallelism).
  const eventsForStatus = event ? [event] : null

  const [rows, statusMap] = await Promise.all([
    event
      ? sql`
          SELECT
            o.event,
            o.product_id,
            p.name AS product_name,
            p.store,
            SUM(o.unit_buy - COALESCE(o.unit_dispatch, 0))::int AS total_pending,
            prod_total.total_original,
            COUNT(DISTINCT o.customer)::int AS customer_count,
            ARRAY_AGG(o.id ORDER BY o.id) AS order_ids,
            JSON_AGG(JSON_BUILD_OBJECT(
              'id', o.id,
              'customer', o.customer,
              'unitBuy', o.unit_buy,
              'unitDispatch', COALESCE(o.unit_dispatch, 0),
              'pending', o.unit_buy - COALESCE(o.unit_dispatch, 0)
            ) ORDER BY o.customer, o.id) AS orders
          FROM orders o
          JOIN products p ON p.id = o.product_id
          -- Full bought qty spans ALL bought orders for the product (including
          -- the fully-dispatched rows the WHERE below filters out), so the UI
          -- shows "remaining / total bought" rather than "remaining / open rows".
          JOIN (
            SELECT event, product_id, SUM(unit_buy)::int AS total_original
            FROM orders
            WHERE event = ${event} AND unit_buy IS NOT NULL
            GROUP BY event, product_id
          ) prod_total ON prod_total.event = o.event AND prod_total.product_id = o.product_id
          WHERE (o.unit_buy IS NOT NULL AND (o.unit_dispatch IS NULL OR o.unit_dispatch < o.unit_buy)) AND o.event = ${event}
          GROUP BY o.event, o.product_id, p.name, p.store, prod_total.total_original
          HAVING SUM(o.unit_buy - COALESCE(o.unit_dispatch, 0)) > 0
          ORDER BY p.name, p.store
        `
      : sql`
          SELECT
            o.event,
            o.product_id,
            p.name AS product_name,
            p.store,
            SUM(o.unit_buy - COALESCE(o.unit_dispatch, 0))::int AS total_pending,
            prod_total.total_original,
            COUNT(DISTINCT o.customer)::int AS customer_count,
            ARRAY_AGG(o.id ORDER BY o.id) AS order_ids,
            JSON_AGG(JSON_BUILD_OBJECT(
              'id', o.id,
              'customer', o.customer,
              'unitBuy', o.unit_buy,
              'unitDispatch', COALESCE(o.unit_dispatch, 0),
              'pending', o.unit_buy - COALESCE(o.unit_dispatch, 0)
            ) ORDER BY o.customer, o.id) AS orders
          FROM orders o
          JOIN products p ON p.id = o.product_id
          JOIN events e ON e.name = o.event
          -- Full bought qty spans ALL bought orders for the (event, product),
          -- including the fully-dispatched rows the WHERE below filters out.
          JOIN (
            SELECT event, product_id, SUM(unit_buy)::int AS total_original
            FROM orders
            WHERE unit_buy IS NOT NULL
            GROUP BY event, product_id
          ) prod_total ON prod_total.event = o.event AND prod_total.product_id = o.product_id
          WHERE o.unit_buy IS NOT NULL AND (o.unit_dispatch IS NULL OR o.unit_dispatch < o.unit_buy)
          GROUP BY o.event, o.product_id, p.name, p.store, prod_total.total_original
          HAVING SUM(o.unit_buy - COALESCE(o.unit_dispatch, 0)) > 0
          -- Most recently created event first (matches the dashboard's event
          -- ordering); product name then store within each event. MAX() because
          -- created_at is constant per event but not in the GROUP BY.
          ORDER BY MAX(e.created_at) DESC NULLS LAST, o.event, p.name, p.store
        `,
    fetchPaidStatusMap(eventsForStatus),
  ])

  // A row without an `orders` array is impossible for this query (JSON_AGG over
  // a grouped join always yields one). If it happens anyway, the connection
  // handed back a response that belongs to a different query — seen once when
  // dev-mode pool churn desynced a pooled connection. Fail with a clear message
  // instead of a baffling `undefined.map` crash deep in the mapping below.
  for (const r of rows) {
    if (!Array.isArray(r.orders)) {
      throw new Error("Dispatch list query returned a malformed row (missing orders array) — likely a desynced DB connection; retry the request")
    }
  }

  const items: DispatchListItem[] = rows.map((r) => ({
    event: r.event as string,
    productId: r.product_id as number,
    productName: r.product_name as string,
    store: r.store as string,
    totalUnits: r.total_pending as number,
    totalOriginal: r.total_original as number,
    customerCount: r.customer_count as number,
    orderIds: r.order_ids as number[],
    orders: r.orders as DispatchListOrder[],
  }))

  // Order each product's customers by allocation priority (paid → partial →
  // unpaid, then earliest order) so the dispatch modal's fill preview — which
  // walks this array in order — matches the server-side allocation.
  // Sorted by payment status, not shipped with it — the dispatch table shows no
  // per-customer payment state, so the array's order is the whole message.
  for (const item of items) {
    item.orders.sort(compareOrderPriority(item.event, statusMap))
  }

  return items
}

// ─── Excess (overbuy) Dispatch Pending ─────────────────────────────────────
//
// excess_purchase rows that have been bought but not yet dispatched. Unlike
// getDispatchList these have no customer to allocate to — the row just
// advances its own buy -> dispatch stage. Shown among the customer lines on
// the Dispatch List, marked as stock (see lib/transit-rows).

export async function getExcessDispatchPending(event?: string): Promise<ExcessTransitItem[]> {
  const rows = event
    ? await sql`
        WITH product_store AS (SELECT name, MIN(store) AS store FROM products GROUP BY name)
        SELECT e.id, e.event, e.items, e.reason, e.unit_buy,
               COALESCE(e.unit_dispatch, 0) AS unit_dispatch,
               COALESCE(e.unit_arrive, 0) AS unit_arrive,
               e.receipt, COALESCE(ps.store, '') AS store,
               COALESCE(e.dispatch_receipt, '') AS dispatch_receipt,
               COALESCE(to_char(e.dispatched_at, 'YYYY-MM-DD'), '') AS dispatched_at
        FROM excess_purchase e
        LEFT JOIN product_store ps ON ps.name = e.items
        WHERE e.unit_buy IS NOT NULL
          AND (e.unit_dispatch IS NULL OR e.unit_dispatch < e.unit_buy)
          AND e.event = ${event}
        ORDER BY e.id ASC
      `
    : await sql`
        WITH product_store AS (SELECT name, MIN(store) AS store FROM products GROUP BY name)
        SELECT e.id, e.event, e.items, e.reason, e.unit_buy,
               COALESCE(e.unit_dispatch, 0) AS unit_dispatch,
               COALESCE(e.unit_arrive, 0) AS unit_arrive,
               e.receipt, COALESCE(ps.store, '') AS store,
               COALESCE(e.dispatch_receipt, '') AS dispatch_receipt,
               COALESCE(to_char(e.dispatched_at, 'YYYY-MM-DD'), '') AS dispatched_at
        FROM excess_purchase e
        LEFT JOIN product_store ps ON ps.name = e.items
        WHERE e.unit_buy IS NOT NULL
          AND (e.unit_dispatch IS NULL OR e.unit_dispatch < e.unit_buy)
        ORDER BY e.id ASC
      `
  return rows.map((r) => ({
    rowNumber: r.id as number,
    // Nullable in the table: stock entered by hand need not name a trip.
    event: (r.event as string | null) ?? "",
    items: r.items as string,
    store: r.store as string,
    reason: r.reason as ExcessReason,
    unitBuy: r.unit_buy as number,
    unitDispatch: r.unit_dispatch as number,
    unitArrive: r.unit_arrive as number,
    pending: (r.unit_buy as number) - (r.unit_dispatch as number),
    receipt: (r.receipt as string) ?? "",
    // Already set on a row dispatched in part: what has left so far.
    dispatchReceipt: r.dispatch_receipt as string,
    dispatchedAt: r.dispatched_at as string,
  }))
}

// ─── Dispatch Document ──────────────────────────────────────────────────────

export interface DispatchDocLine {
  productName: string
  qty: number
  valas: number
  currency: string
  receipt: string
}

/**
 * Per-(dispatch_receipt, product) tally of *dispatched* units for one event, for
 * the cargo-style dispatch document. `receipt` is an optional case-insensitive
 * SUBSTRING match on the receipt (e.g. "MNC" matches "MNC38179"); empty/absent =
 * every dispatched batch for the event. valas/currency come from the product and
 * its country, so the cargo template can price and group the lines by currency.
 *
 * Read from `dispatch_manifest` (migration 123), which records a row per box,
 * product and dispatch as it happens.
 *
 * It used to reconstruct this from `audit.audit_log` — the orders row cannot
 * answer it, because a line dispatched in several batches accumulates its
 * receipts comma-joined in one `dispatch_receipt` while `unit_dispatch` holds
 * only the running total. That worked, at the cost of slicing a string out of
 * JSON in an append-only log on every read, and it answered a question the
 * database had no table for.
 *
 * The manifest is now that table, and it says something the audit log could
 * only imply: what was PACKED, as opposed to who was served. Arrival reassigns
 * `orders.dispatch_receipt` to whoever paid first; the manifest does not move.
 *
 * A dispatch recorded without a tracking ref writes no manifest row — a box
 * with no name is not one anybody can look up.
 */
/** What the receipt parameter means when it asks for the unnamed lines. */
export const UNCODED_SCOPE = "(no box code)"

export async function getDispatchDocument(
  /**
   * The trip, or null for a document about a box wherever its goods came from.
   *
   * A box is a physical thing and two of the shop's carry goods from more than
   * one trip -- MU-19953 carries three. Asked with a trip, the document showed
   * that trip's share and called itself the box's, which is the same lie the
   * box screen used to tell in its header.
   */
  event: string | null,
  receipt?: string | null,
): Promise<DispatchDocLine[]> {
  // A prefix, not a substring: "CJI" means every box whose code starts that
  // way, and "CJI-04" means that box. Matching the middle of a code made
  // "04" quietly reach CJI-04 and MNC-2047 alike, and the field on the screen
  // now fills itself from a box card, where a prefix is what a trimmed code is.
  // The uncoded group asks for the opposite of a code: the lines packed before
  // anybody wrote a number on the box. It is a group on the screen, so it is a
  // document like any other rather than a hole the page cannot reach.
  const receiptFilter =
    receipt === UNCODED_SCOPE
      ? sql`AND batch.receipt = ''`
      : receipt && receipt.trim()
        ? sql`AND batch.receipt ILIKE ${`${receipt.trim()}%`}`
        : sql``
  const rows = await sql`
    SELECT
      p.name AS product_name,
      p.valas,
      COALESCE(c.currency, '') AS currency,
      batch.receipt AS receipt,
      SUM(batch.qty)::int AS qty
    FROM dispatch_manifest batch
    JOIN products p ON p.id = batch.product_id
    LEFT JOIN countries c ON c.id = p.country_id
    WHERE TRUE
      ${event ? sql`AND batch.event = ${event}` : sql``}
      ${receiptFilter}
    GROUP BY p.id, c.currency, batch.receipt
    HAVING SUM(batch.qty) > 0
    ORDER BY batch.receipt, p.name
  `
  return rows.map((r) => ({
    productName: r.product_name as string,
    qty: r.qty as number,
    valas: Number(r.valas) || 0,
    currency: (r.currency as string) ?? "",
    receipt: (r.receipt as string) ?? "",
  }))
}

/**
 * How a dispatched parcel travelled, read off the front of its receipt.
 *
 * The code is typed by hand at dispatch time, so this is a convention rather
 * than a constraint: HC went in a suitcase, CJI flew as cargo, MNC came by
 * sea. Anything else — or nothing at all — is "other", which is deliberately
 * visible rather than hidden, because an unrecognised prefix is usually a typo
 * worth seeing.
 */
