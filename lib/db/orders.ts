import sql from "../db-pool"
import { tsToString, normalizeCustomer } from "./helpers"
import { fetchPaidStatusMap, compareOrderPriority } from "./shopping-list"
import type { DBExecutor } from "./actor"
import { closeBoughtSent } from "./chat-order-close"
import { ensureFamilyFor } from "./product-families"
import { variantLabelFor } from "../family-labels"
import type { SheetOptions, ItemOption, OrderRow, FormRow, ExcessRow, ExcessReason, PurchaseUpdate, ArriveUpdate, DispatchUpdate, ExcessDispatchUpdate, ExcessArriveUpdate } from "./types"

// ─── Options ────────────────────────────────────────────────────────────────

// Seed accounts so the Account picker isn't empty before any payment has used
// them — once a payment uses a new one it's picked up from the DB instead.
const FALLBACK_ACCOUNTS = ["BCA", "JAGO", "QRIS", "TRANSFER"]

export async function getSheetOptions(): Promise<SheetOptions> {
  const [eventsRows, productRows, customerRows, accountRows] = await Promise.all([
    sql`SELECT name, is_active FROM events ORDER BY created_at DESC, id DESC`,
    sql`SELECT id, name, store, price, is_active FROM products WHERE name != '' ORDER BY name`,
    sql`
      SELECT instagram_id, whatsapp FROM customers
      WHERE instagram_id NOT LIKE '\\_old%' AND instagram_id != 'gantialamat'
      ORDER BY instagram_id
    `,
    sql`SELECT DISTINCT account FROM payments WHERE account IS NOT NULL AND account != ''`,
  ])

  // Collapse handles that differ only by a leading "@" or case (legacy Sheets
  // imports stored e.g. "shinta.michiko" while app writes store "@shinta.michiko")
  // into a single canonical entry, so the picker shows each customer once.
  // The customers table is left untouched — this only de-dupes the options list.
  const customers = [
    ...new Set(customerRows.map((r) => normalizeCustomer(r.instagram_id))),
  ].sort()

  // Canonical customer handle → mobile (whatsapp), for the order picker's meta.
  // First non-empty number wins when handles collapse to the same canonical.
  const customerMobiles: Record<string, string> = {}
  for (const r of customerRows) {
    const key = normalizeCustomer(r.instagram_id)
    const wa = ((r.whatsapp as string) ?? "").trim()
    if (wa && !customerMobiles[key]) customerMobiles[key] = wa
  }

  const accounts = [
    ...new Set([...FALLBACK_ACCOUNTS, ...accountRows.map((r) => r.account as string)]),
  ].sort()

  return {
    events: eventsRows.map((r) => r.name),
    activeEvents: eventsRows.filter((r) => r.is_active).map((r) => r.name),
    items: productRows.map((r) => ({ id: r.id, name: r.name, store: r.store, price: r.price, active: r.is_active })),
    customers,
    customerMobiles,
    accounts,
  }
}

// ─── Orders (Duplicate_Form) ────────────────────────────────────────────────

export async function getDuplicateFormRows(limit?: number): Promise<FormRow[]> {
  let rows
  if (limit && limit > 0) {
    rows = await sql`
      SELECT * FROM (
        SELECT o.id, o.event, o.customer, o.product_id, o.unit_price,
               p.name AS product_name, o.unit, o.note,
               o.created_at, o.updated_at, o.unit_buy, o.receipt,
               o.unit_arrive, o.unit_ship, o.unit_dispatch, o.dispatch_receipt, o.unit_hold,
               c.data_diri AS customer_data_diri
        FROM orders o
        JOIN products p ON p.id = o.product_id
        LEFT JOIN customers c
          ON lower(replace(c.instagram_id, '@', '')) = lower(replace(o.customer, '@', ''))
        ORDER BY o.id DESC LIMIT ${limit}
      ) sub ORDER BY id ASC
    `
  } else {
    rows = await sql`
      SELECT o.id, o.event, o.customer, o.product_id, o.unit_price,
             p.name AS product_name, o.unit, o.note,
             o.created_at, o.updated_at, o.unit_buy, o.receipt,
             o.unit_arrive, o.unit_ship, o.unit_dispatch, o.dispatch_receipt, o.unit_hold,
             c.data_diri AS customer_data_diri
      FROM orders o
      JOIN products p ON p.id = o.product_id
      LEFT JOIN customers c
        ON lower(replace(c.instagram_id, '@', '')) = lower(replace(o.customer, '@', ''))
      ORDER BY o.id ASC
    `
  }

  return rows.map(mapFormRow)
}

/**
 * Returns every order for a single event, ordered chronologically (id ASC).
 * Used by FIFO allocators in /api/sheets/arrive and /api/sheets/purchasing —
 * each route applies its own per-row eligibility filter on top.
 *
 * The win over `getDuplicateFormRows()` is scoping the read to one event so
 * we don't transfer the entire orders table across the wire each time.
 */
export async function getDuplicateFormRowsForEvent(event: string): Promise<FormRow[]> {
  const rows = await sql`
    SELECT o.id, o.event, o.customer, o.product_id, o.unit_price,
           p.name AS product_name, o.unit, o.note,
           o.created_at, o.updated_at, o.unit_buy, o.receipt,
           o.unit_arrive, o.unit_ship, o.unit_dispatch, o.dispatch_receipt, o.unit_hold,
           c.data_diri AS customer_data_diri
    FROM orders o
    JOIN products p ON p.id = o.product_id
    LEFT JOIN customers c
      ON lower(replace(c.instagram_id, '@', '')) = lower(replace(o.customer, '@', ''))
    WHERE o.event = ${event}
    ORDER BY o.id ASC
  `
  return rows.map(mapFormRow)
}

/**
 * Like getDuplicateFormRowsForEvent but for several events in one round-trip.
 * Used by the excess-purchase allocators, whose excess rows can span multiple
 * events: we scope the read to exactly those events instead of transferring the
 * entire orders table (the prior getDuplicateFormRows() behaviour). Returns []
 * for an empty event list so callers can skip the query entirely.
 */
export async function getDuplicateFormRowsForEvents(events: string[]): Promise<FormRow[]> {
  if (events.length === 0) return []
  const rows = await sql`
    SELECT o.id, o.event, o.customer, o.product_id, o.unit_price,
           p.name AS product_name, o.unit, o.note,
           o.created_at, o.updated_at, o.unit_buy, o.receipt,
           o.unit_arrive, o.unit_ship, o.unit_dispatch, o.dispatch_receipt, o.unit_hold,
           c.data_diri AS customer_data_diri
    FROM orders o
    JOIN products p ON p.id = o.product_id
    LEFT JOIN customers c
      ON lower(replace(c.instagram_id, '@', '')) = lower(replace(o.customer, '@', ''))
    WHERE o.event = ANY(${events})
    ORDER BY o.id ASC
  `
  return rows.map(mapFormRow)
}

/**
 * Like getDuplicateFormRowsForEvent but scoped by product name across ALL
 * events. Used by the excess-purchase allocators so an excess row can spill
 * into matching orders in other events (fill same event first, then oldest
 * elsewhere). Scoping to the handful of item names being applied keeps the read
 * bounded — we still don't transfer the whole orders table. Returns [] for an
 * empty item list so callers can skip the query.
 */
export async function getDuplicateFormRowsForItems(items: string[]): Promise<FormRow[]> {
  if (items.length === 0) return []
  const rows = await sql`
    SELECT o.id, o.event, o.customer, o.product_id, o.unit_price,
           p.name AS product_name, o.unit, o.note,
           o.created_at, o.updated_at, o.unit_buy, o.receipt,
           o.unit_arrive, o.unit_ship, o.unit_dispatch, o.dispatch_receipt, o.unit_hold,
           c.data_diri AS customer_data_diri
    FROM orders o
    JOIN products p ON p.id = o.product_id
    LEFT JOIN customers c
      ON lower(replace(c.instagram_id, '@', '')) = lower(replace(o.customer, '@', ''))
    WHERE p.name = ANY(${items})
    ORDER BY o.id ASC
  `
  return rows.map(mapFormRow)
}

export interface PaginatedFormRows {
  rows: FormRow[]
  totalCount: number
  page: number
  pageSize: number
  totalPages: number
}

/**
 * Sentinel value for {@link PaginatedFormRows.totalCount} when the caller
 * passed `skipCount: true`. Means "I already have the total from a prior
 * request with the same filters/search/sort — don't trust this field, reuse
 * your cached value." Avoids the O(N) `COUNT(*)` work when the user is just
 * paging through results without changing what's being counted.
 */
export const TOTAL_COUNT_UNCHANGED = -1

export async function getDuplicateFormRowsPaginated(opts: {
  page: number
  pageSize: number
  search?: string
  event?: string
  customer?: string
  items?: string
  /** Purchase receipt, matched on the front of the code. */
  receipt?: string
  /** The box a parcel travelled in, matched on the front of the code. */
  dispatchReceipt?: string
  note?: string
  dateFrom?: string
  dateTo?: string
  sortKey?: string
  sortDir?: "asc" | "desc"
  newestFirst?: boolean
  /**
   * When true, skip the COUNT(*) query and return TOTAL_COUNT_UNCHANGED for
   * totalCount / totalPages. The caller is responsible for reusing the
   * previously cached count. Set this when only the page changed within an
   * otherwise identical query — the count cannot have changed.
   */
  skipCount?: boolean
}): Promise<PaginatedFormRows> {
  const { page, pageSize, search, event, customer, items, receipt, dispatchReceipt,
          note, dateFrom, dateTo, newestFirst, skipCount } = opts
  const offset = (page - 1) * pageSize

  const conditions: string[] = []
  const params: (string | number)[] = []

  // Column filters are "contains" in the UI (and on every client-side page),
  // so match them case-insensitively as substrings — not exact equality.
  if (event) {
    params.push(`%${event.toLowerCase()}%`)
    conditions.push(`lower(o.event) LIKE $${params.length}`)
  }
  if (customer) {
    params.push(`%${customer.toLowerCase()}%`)
    conditions.push(`lower(o.customer) LIKE $${params.length}`)
  }
  if (items) {
    params.push(`%${items.toLowerCase()}%`)
    conditions.push(`lower(p.name) LIKE $${params.length}`)
  }
  // The two receipts are not the same kind of thing, and the production data
  // says so plainly.
  //
  // A purchase receipt is however the shopping trip was described -- "chiko 25
  // mar", "31jan - sea", "tbo 31jan" -- so the useful part is as often in the
  // middle as at the front. Substring.
  if (receipt) {
    params.push(`%${receipt.toLowerCase()}%`)
    conditions.push(`lower(COALESCE(o.receipt, '')) LIKE $${params.length}`)
  }
  // A dispatch receipt is a code: HC, HC/KS-2601, CJI-06. Its prefix is the
  // question worth asking -- "HC" means every hand-carry box, "HC/KS" means
  // that route's -- and matching from the front leaves room for an index,
  // which a leading wildcard never can.
  if (dispatchReceipt) {
    params.push(`${dispatchReceipt.toLowerCase()}%`)
    conditions.push(`lower(COALESCE(o.dispatch_receipt, '')) LIKE $${params.length}`)
  }
  // Note presence filter: "has" = non-empty note, "none" = blank/null.
  if (note === "has") {
    conditions.push(`COALESCE(TRIM(o.note), '') <> ''`)
  } else if (note === "none") {
    conditions.push(`COALESCE(TRIM(o.note), '') = ''`)
  }
  // Inclusive date range on the order's created_at day (timestamptz → ::date).
  if (dateFrom) {
    params.push(dateFrom)
    conditions.push(`o.created_at::date >= $${params.length}`)
  }
  if (dateTo) {
    params.push(dateTo)
    conditions.push(`o.created_at::date <= $${params.length}`)
  }
  if (search) {
    params.push(`%${search.toLowerCase()}%`)
    const p = `$${params.length}`
    conditions.push(`(lower(o.event) LIKE ${p} OR lower(o.customer) LIKE ${p} OR lower(p.name) LIKE ${p} OR lower(o.note) LIKE ${p} OR CAST(o.unit AS TEXT) LIKE ${p})`)
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""

  const SORT_COLUMNS: Record<string, string> = {
    event: "o.event", customer: "o.customer", items: "p.name",
    unit: "o.unit", unitPrice: "o.unit_price", note: "o.note", createdAt: "o.created_at",
    unitBuy: "o.unit_buy", receipt: "o.receipt", dispatchReceipt: "o.dispatch_receipt",
    unitArrive: "o.unit_arrive", unitShip: "o.unit_ship", unitHold: "o.unit_hold",
    unitDispatch: "o.unit_dispatch",
    updatedAt: "o.updated_at",
  }
  const sortCol = (opts.sortKey && SORT_COLUMNS[opts.sortKey]) || "o.id"
  const sortDir = opts.sortDir === "desc" || (!opts.sortKey && newestFirst) ? "DESC" : "ASC"

  // Rows query: LIMIT/OFFSET means this is bounded work even on a big table.
  // The customers LEFT JOIN is here (not in the count) because hasAddress is
  // read off it for each rendered row.
  const dataQuery = sql.unsafe(
    `SELECT o.id, o.event, o.customer, o.product_id, o.unit_price,
            p.name AS product_name, o.unit, o.note,
            o.created_at, o.updated_at, o.unit_buy, o.receipt,
            o.unit_arrive, o.unit_ship, o.unit_dispatch, o.dispatch_receipt, o.unit_hold,
            c.data_diri AS customer_data_diri
     FROM orders o
     JOIN products p ON p.id = o.product_id
     LEFT JOIN customers c
       ON lower(replace(c.instagram_id, '@', '')) = lower(replace(o.customer, '@', ''))
     ${where}
     ORDER BY ${sortCol} ${sortDir}, o.id ${sortDir}
     LIMIT ${pageSize} OFFSET ${offset}`,
    params,
  )

  if (skipCount) {
    const dataRows = await dataQuery
    return {
      rows: dataRows.map(mapFormRow),
      totalCount: TOTAL_COUNT_UNCHANGED,
      page,
      pageSize,
      totalPages: TOTAL_COUNT_UNCHANGED,
    }
  }

  // Count query: mirrors the rows query's WHERE but omits the customers join
  // (LEFT JOIN can't change row count) so the planner has less to do.
  const countQuery = sql.unsafe(
    `SELECT COUNT(*)::int AS c
     FROM orders o
     JOIN products p ON p.id = o.product_id
     ${where}`,
    params,
  )

  const [dataRows, countRows] = await Promise.all([dataQuery, countQuery])
  const totalCount = Number(countRows[0]?.c ?? 0)
  return {
    rows: dataRows.map(mapFormRow),
    totalCount,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
  }
}

function mapFormRow(r: Record<string, unknown>): FormRow {
  // NULL means the customer row doesn't exist (yet); treat as no address.
  const dataDiri = (r.customer_data_diri as string | null) ?? ""
  return {
    rowNumber: r.id as number,
    event: r.event as string,
    customer: r.customer as string,
    productId: r.product_id as number,
    items: r.product_name as string,
    unitPrice: r.unit_price as number,
    unit: r.unit as number,
    note: r.note as string,
    createdAt: tsToString(r.created_at as Date | null),
    updatedAt: tsToString(r.updated_at as Date | null),
    unitBuy: (r.unit_buy as number) ?? null,
    receipt: (r.receipt as string) ?? "",
    unitArrive: (r.unit_arrive as number) ?? null,
    unitShip: (r.unit_ship as number) ?? null,
    unitDispatch: (r.unit_dispatch as number) ?? null,
    dispatchReceipt: (r.dispatch_receipt as string) ?? "",
    unitHold: (r.unit_hold as number) ?? null,
    hasAddress: dataDiri.trim().length > 0,
  }
}

export async function appendOrders(
  orders: OrderRow[],
  db: DBExecutor = sql,
): Promise<{ id: number; productId: number }[]> {
  if (orders.length === 0) return []

  const normalized = orders.map((o) => ({
    ...o,
    customer: normalizeCustomer(o.customer),
  }))

  // Auto-create customer records for any new customers
  const uniqueCustomers = [...new Set(normalized.map((o) => o.customer))]
  await db`
    INSERT INTO customers (instagram_id)
    VALUES ${db(uniqueCustomers.map((c) => [c]))}
    ON CONFLICT (instagram_id) DO NOTHING
  `

  const inserted = await db`
    INSERT INTO orders ${db(
      normalized.map((o) => ({
        event: o.event,
        customer: o.customer,
        product_id: o.productId,
        unit_price: o.unitPrice,
        unit: o.unit,
        note: o.note,
      }))
    )}
    RETURNING id, product_id
  `
  return inserted.map((r) => ({ id: r.id as number, productId: r.product_id as number }))
}

/**
 * Bought units that belong to no order.
 *
 * A unit you have paid for is either on somebody's order or on your shelf.
 * `unit_buy` above `unit` means it is on neither — bought, and attached to
 * nothing. That happens two ways and they look identical afterwards: shrinking
 * an order you had already bought for, and buying more than was ordered.
 *
 * Caught here rather than at either edit, because this is the state that is
 * wrong, whichever keystroke arrived at it.
 */
export function strandedBoughtUnits(unit: number, unitBuy: number): number {
  return Math.max(0, (unitBuy || 0) - (unit || 0))
}

/**
 * Put bought-but-unattached units on the shelf, and take them off the order.
 *
 * Called when an edit has left `unit_buy` above `unit` — she wants fewer than
 * were bought, or more were bought than she wanted. Either way the surplus
 * physically exists, and Inventory is where a unit with no buyer belongs.
 *
 * Carries the dispatched count forward for surplus already in transit, the
 * same way returnOrderUnitsToExcess does: stock in the air still has to land
 * somewhere the books know about.
 */
export async function bankStrandedBoughtUnits(
  orderId: number,
  db: DBExecutor = sql,
  /**
   * Why the order shrank. Both answers put the units on the shelf -- the stock
   * exists either way -- but they are different facts about the same box, and
   * a month later "we bought two by accident" and "she changed her mind" are
   * not the same story. Written on the Inventory row and on the order's own
   * note, so whoever reads either one is told which.
   */
  cause: "staff_mistake" | "customer_changed_mind" = "staff_mistake",
): Promise<{ banked: number }> {
  const rows = (await db`
    SELECT o.event, o.customer, o.unit, o.unit_buy, o.unit_dispatch, o.receipt, p.name AS product_name
      FROM orders o JOIN products p ON p.id = o.product_id
     WHERE o.id = ${orderId}
     FOR UPDATE OF o
  `) as unknown as {
    event: string; customer: string; unit: number; unit_buy: number | null
    unit_dispatch: number | null; receipt: string | null; product_name: string
  }[]
  const r = rows[0]
  if (!r) throw new Error("Order not found")

  const unit = Number(r.unit) || 0
  const unitBuy = Number(r.unit_buy) || 0
  const banked = strandedBoughtUnits(unit, unitBuy)
  if (banked === 0) return { banked: 0 }

  const dispatched = Math.min(banked, Math.max(0, (Number(r.unit_dispatch) || 0) - unit))
  // overbuy is the shop buying more than it needed; customer_cancelled is her
  // deciding she did not want it. Both already exist as reasons.
  const reason = cause === "customer_changed_mind" ? "customer_cancelled" : "overbuy"
  // Whose order it fell off, and which answer put it here.
  //
  // The reason column says overbuy or customer_cancelled, which is the same
  // distinction the dialog asks for -- but nothing said whose order it was, and
  // a shelf full of "Overbuy" rows answers no question anyone actually asks. A
  // real parcel number keeps its place at the front, untouched, because the
  // allocation screens read it; the handle and the answer follow it.
  const causeLabel = cause === "customer_changed_mind" ? "customer ask" : "staff correction"
  const receipt = [(r.receipt ?? "").trim(), r.customer ?? "", causeLabel]
    .filter(Boolean).join(" · ")
  await db`
    INSERT INTO excess_purchase (event, items, unit_buy, receipt, unit_dispatch, reason)
    VALUES (${r.event}, ${r.product_name}, ${banked}, ${receipt},
            ${dispatched > 0 ? dispatched : null}, ${reason})`

  // The units are the shelf's now, so the order stops claiming them -- and the
  // line says why it shrank, because the number alone will not remember.
  const stamp = cause === "customer_changed_mind"
    ? `${banked} unit ke Inventory — customer batal`
    : `${banked} unit ke Inventory — salah input`
  await db`
    UPDATE orders
       SET unit_buy = ${unit},
           unit_dispatch = LEAST(COALESCE(unit_dispatch, 0), ${unit}),
           note = CASE WHEN COALESCE(note, '') = '' THEN ${stamp}
                       ELSE note || ' · ' || ${stamp} END,
           updated_at = NOW()
     WHERE id = ${orderId}`

  return { banked }
}

export async function updateFormRow(
  rowNumber: number,
  data: Pick<FormRow, "event" | "customer" | "productId" | "unitPrice" | "unit" | "note">,
  db: DBExecutor = sql,
): Promise<void> {
  const customer = normalizeCustomer(data.customer)
  // Auto-create customer record if it doesn't exist
  await db`
    INSERT INTO customers (instagram_id) VALUES (${customer})
    ON CONFLICT (instagram_id) DO NOTHING
  `
  await db`
    UPDATE orders
    SET event = ${data.event}, customer = ${customer}, product_id = ${data.productId},
        unit_price = ${data.unitPrice}, unit = ${data.unit}, note = ${data.note},
        updated_at = NOW()
    WHERE id = ${rowNumber}
  `
}

export async function updateFormRowStage2(
  rowNumber: number,
  data: { unitBuy: number; receipt: string },
  db: DBExecutor = sql,
): Promise<void> {
  await db`
    UPDATE orders
    SET unit_buy = ${data.unitBuy}, receipt = ${data.receipt}, updated_at = NOW()
    WHERE id = ${rowNumber}
  `
}

export async function updateFormRowStage3(
  rowNumber: number,
  data: { unitArrive: number; unitShip: number; unitHold: number },
  db: DBExecutor = sql,
): Promise<void> {
  await db`
    UPDATE orders
    SET unit_arrive = ${data.unitArrive}, unit_ship = ${data.unitShip},
        unit_hold = ${data.unitHold}, updated_at = NOW()
    WHERE id = ${rowNumber}
  `
}

/**
 * Owner-only edit of a single quantity column on an order row, used by both
 * the List Order table's inline cells and its edit modal. Updates exactly one
 * column so sibling fields (e.g. unit_hold, receipt) aren't clobbered by a
 * partial edit. Kept separate from Stages 2/3 so the purchasing/arrival flow
 * contracts (which write multiple columns together) aren't entangled with
 * one-off manual fixes.
 */
export async function updateOrderOwnerCell(
  rowNumber: number,
  column: "unit_buy" | "unit_arrive" | "unit_dispatch",
  value: number | null,
  db: DBExecutor = sql,
): Promise<void> {
  if (column === "unit_buy") {
    await db`
      UPDATE orders
      SET unit_buy = ${value}, updated_at = NOW()
      WHERE id = ${rowNumber}
    `
  } else if (column === "unit_dispatch") {
    await db`
      UPDATE orders
      SET unit_dispatch = ${value}, updated_at = NOW()
      WHERE id = ${rowNumber}
    `
  } else {
    await db`
      UPDATE orders
      SET unit_arrive = ${value}, updated_at = NOW()
      WHERE id = ${rowNumber}
    `
  }
}

/**
 * Inline note edit from the List Order table. Notes carry no permission
 * restriction (admins edit them through the modal too), so this is intentionally
 * separate from updateOrderOwnerCell and touches only the note column.
 */
export async function updateOrderNote(
  rowNumber: number,
  note: string,
  db: DBExecutor = sql,
): Promise<void> {
  await db`
    UPDATE orders
    SET note = ${note}, updated_at = NOW()
    WHERE id = ${rowNumber}
  `
}

export async function updateOrderReceipt(
  rowNumber: number,
  receipt: string,
  db: DBExecutor = sql,
): Promise<void> {
  await db`
    UPDATE orders
    SET receipt = ${receipt}, updated_at = NOW()
    WHERE id = ${rowNumber}
  `
}

export async function updateOrderDispatchReceipt(
  rowNumber: number,
  dispatchReceipt: string,
  db: DBExecutor = sql,
): Promise<void> {
  await db`
    UPDATE orders
    SET dispatch_receipt = ${dispatchReceipt}, updated_at = NOW()
    WHERE id = ${rowNumber}
  `
}

export async function deleteFormRow(rowNumber: number, db: DBExecutor = sql): Promise<void> {
  await db`DELETE FROM orders WHERE id = ${rowNumber}`
}

export interface ReturnToExcessResult {
  /** Bought units moved into excess_purchase. */
  excessUnits: number
  /** Whether the order row was removed entirely (quantity hit 0). */
  deleted: boolean
  /** The order's quantity after the operation (0 when deleted). */
  newUnit: number
}

/**
 * Reverse a mistaken order: remove `removeUnits` from an order row and bank the
 * bought-but-not-yet-arrived surplus into excess_purchase — atomically.
 *
 * Handles both mistake shapes:
 *  - doubled quantity on one row → the row shrinks; surplus bought units → excess.
 *  - a whole duplicate row       → removing its full quantity deletes the row;
 *                                  its bought units → excess.
 *
 * Only bought units that have NOT progressed to arrived/shipped/held can move
 * to excess (stock already committed to this customer can't be reassigned), so
 * the order may not shrink below what's already arrived/shipped/held. Run via
 * withActor so the read-modify-write is one audited transaction.
 */
export async function returnOrderUnitsToExcess(
  rowNumber: number,
  removeUnits: number,
  db: DBExecutor = sql,
): Promise<ReturnToExcessResult> {
  if (!Number.isInteger(removeUnits) || removeUnits < 1) {
    throw new Error("removeUnits must be a positive integer")
  }

  const rows = await db`
    SELECT o.event, o.unit, o.unit_buy, o.unit_dispatch, o.unit_arrive, o.unit_ship, o.unit_hold,
           o.receipt, p.name AS product_name
    FROM orders o
    JOIN products p ON p.id = o.product_id
    WHERE o.id = ${rowNumber}
    FOR UPDATE OF o
  `
  if (rows.length === 0) throw new Error("Order not found")
  const r = rows[0]

  const unit = Number(r.unit) || 0
  const unitBuy = Number(r.unit_buy) || 0
  const unitDispatch = Number(r.unit_dispatch) || 0
  const unitArrive = Number(r.unit_arrive) || 0
  const unitShip = Number(r.unit_ship) || 0
  const unitHold = Number(r.unit_hold) || 0

  // Units already received/committed to this customer can't be reassigned.
  const committed = Math.max(unitArrive, unitShip + unitHold)
  const newUnit = unit - removeUnits
  if (newUnit < committed) {
    throw new Error(
      `Cannot remove ${removeUnits} unit(s): ${committed} already arrived/shipped/held on this order.`,
    )
  }

  // Bought units the shrunk order no longer needs become excess. Because
  // newUnit >= committed >= unitArrive, this never moves arrived stock — but it
  // can still move already-dispatched (in-transit) stock, so carry forward
  // however much of the surplus was already dispatched instead of discarding
  // it (that's what left this stock untracked once it landed in excess_purchase).
  const excessUnits = Math.max(0, unitBuy - newUnit)
  const excessDispatch = Math.min(excessUnits, Math.max(0, unitDispatch - newUnit))
  const receipt = (r.receipt as string) ?? ""

  if (excessUnits > 0) {
    await db`
      INSERT INTO excess_purchase (event, items, unit_buy, receipt, unit_dispatch)
      VALUES (${r.event as string}, ${r.product_name as string}, ${excessUnits}, ${receipt}, ${excessDispatch > 0 ? excessDispatch : null})
    `
  }

  if (newUnit <= 0) {
    await db`DELETE FROM orders WHERE id = ${rowNumber}`
    return { excessUnits, deleted: true, newUnit: 0 }
  }

  // Drop unit_buy to the row's new (smaller) need only when units actually moved
  // to excess; otherwise leave unit_buy untouched (e.g. removing unbought units).
  if (excessUnits > 0) {
    await db`
      UPDATE orders
      SET unit = ${newUnit}, unit_buy = ${unitBuy - excessUnits},
          unit_dispatch = LEAST(COALESCE(unit_dispatch, 0), ${newUnit}), updated_at = NOW()
      WHERE id = ${rowNumber}
    `
  } else {
    await db`
      UPDATE orders
      SET unit = ${newUnit}, updated_at = NOW()
      WHERE id = ${rowNumber}
    `
  }
  return { excessUnits, deleted: false, newUnit }
}

// ─── Bulk updates ───────────────────────────────────────────────────────────

export async function bulkUpdatePurchase(updates: PurchaseUpdate[], db: DBExecutor = sql): Promise<void> {
  if (updates.length === 0) return
  const ids = updates.map((u) => u.rowNumber)
  const unitBuys = updates.map((u) => u.unitBuy)
  const receipts = updates.map((u) => u.receipt)
  await db`
    UPDATE orders SET
      unit_buy = data.unit_buy,
      receipt = data.receipt,
      updated_at = NOW()
    FROM unnest(${ids}::int[], ${unitBuys}::int[], ${receipts}::text[])
      AS data(id, unit_buy, receipt)
    WHERE orders.id = data.id
  `
}

export async function bulkUpdateArrive(
  updates: ArriveUpdate[],
  db: DBExecutor = sql,
  /**
   * The delivery this batch came in, when one was named.
   *
   * Written in the same statement as the units, so the audit row that credits
   * the arrival also carries the cargo. Blank leaves each row's own cargo
   * alone: a second batch counted into a box that already knows its delivery
   * must not blank it.
   */
  cargo = "",
): Promise<void> {
  if (updates.length === 0) return
  const ids = updates.map((u) => u.rowNumber)
  const arrives = updates.map((u) => u.unitArrive)
  const code = cargo.trim()
  await db`
    UPDATE orders SET
      unit_arrive = data.unit_arrive,
      ${code ? db`cargo_receipt = ${code},` : db``}
      updated_at = NOW()
    FROM unnest(${ids}::int[], ${arrives}::int[])
      AS data(id, unit_arrive)
    WHERE orders.id = data.id
  `
}

export async function bulkUpdateDispatch(updates: DispatchUpdate[], db: DBExecutor = sql): Promise<void> {
  if (updates.length === 0) return
  const ids = updates.map((u) => u.rowNumber)
  const dispatches = updates.map((u) => u.unitDispatch)
  const receipts = updates.map((u) => u.dispatchReceipt)
  await db`
    UPDATE orders SET
      unit_dispatch = data.unit_dispatch,
      dispatch_receipt = data.dispatch_receipt,
      -- Stamped on the first dispatch and never again: correcting a receipt,
      -- or dispatching the rest of a part-filled line later, must not restart
      -- the clock the receiving list measures a parcel's age with.
      dispatched_at = COALESCE(orders.dispatched_at, NOW()),
      updated_at = NOW()
    FROM unnest(${ids}::int[], ${dispatches}::int[], ${receipts}::text[])
      AS data(id, unit_dispatch, dispatch_receipt)
    WHERE orders.id = data.id
  `
}

export async function bulkUpdateExcessDispatch(updates: ExcessDispatchUpdate[], db: DBExecutor = sql): Promise<void> {
  if (updates.length === 0) return
  const ids = updates.map((u) => u.rowNumber)
  const dispatches = updates.map((u) => u.unitDispatch)
  const receipts = updates.map((u) => u.dispatchReceipt)
  await db`
    UPDATE excess_purchase SET
      unit_dispatch = data.unit_dispatch,
      dispatch_receipt = data.dispatch_receipt,
      dispatched_at = COALESCE(excess_purchase.dispatched_at, NOW()),
      updated_at = NOW()
    FROM unnest(${ids}::int[], ${dispatches}::int[], ${receipts}::text[])
      AS data(id, unit_dispatch, dispatch_receipt)
    WHERE excess_purchase.id = data.id
  `
}

/**
 * Settle an excess row against what was actually counted in the box.
 *
 * The three counters on an excess row -- bought, dispatched, arrived -- have to
 * climb in that order, and each stage is capped by the one before it. That is
 * right for a customer's order, where `unit_dispatch` is a promise. It is wrong
 * for surplus: how many spare units were bought is a number nobody knows until
 * the box is open, and it was being asked for weeks earlier at a desk, in a
 * place that has no idea which parcel they would travel in.
 *
 * So the count wins. Counting MORE than the row says raises bought and
 * dispatched to match -- the units were always hers, the row simply had the
 * wrong number on it. Counting FEWER and declaring the row closed lowers both,
 * because a row left showing one unit pending forever is a row nobody can tell
 * apart from one still on a boat.
 *
 * What the write-down costs: `unit_buy` stops saying three were bought. That
 * fact survives in `audit.audit_log`, which keeps old_row and new_row for every
 * write -- but it is no longer on the page. Giving the loss a home of its own
 * would need a column; nothing here pretends otherwise.
 *
 * Never called for a customer's order line, where the same edit would quietly
 * rewrite what somebody was promised.
 */
export async function reconcileExcessOnArrival(
  data: { rowNumber: number; unitBuy: number; unitDispatch: number; unitArrive: number },
  db: DBExecutor = sql,
): Promise<void> {
  await db`
    UPDATE excess_purchase SET
      unit_buy      = ${data.unitBuy},
      unit_dispatch = ${data.unitDispatch},
      unit_arrive   = ${data.unitArrive},
      updated_at    = NOW()
    WHERE id = ${data.rowNumber}
  `
}

export async function bulkUpdateExcessArrive(updates: ExcessArriveUpdate[], db: DBExecutor = sql): Promise<void> {
  if (updates.length === 0) return
  const ids = updates.map((u) => u.rowNumber)
  const arrives = updates.map((u) => u.unitArrive)
  await db`
    UPDATE excess_purchase SET
      unit_arrive = data.unit_arrive,
      updated_at = NOW()
    FROM unnest(${ids}::int[], ${arrives}::int[])
      AS data(id, unit_arrive)
    WHERE excess_purchase.id = data.id
  `
}

// ─── Excess Purchase ────────────────────────────────────────────────────────

export async function getExcessPurchaseRows(): Promise<ExcessRow[]> {
  const rows = await sql`
    SELECT id, event, items, unit_buy, receipt, reason, expected_item,
           unit_dispatch, unit_arrive, dispatch_receipt, created_at, updated_at
    FROM excess_purchase ORDER BY id ASC
  `
  return rows.map((r) => ({
    rowNumber: r.id,
    event: r.event,
    items: r.items,
    unitBuy: r.unit_buy,
    receipt: r.receipt ?? "",
    reason: (r.reason ?? "overbuy") as ExcessReason,
    expectedItem: r.expected_item ?? "",
    unitDispatch: r.unit_dispatch,
    unitArrive: r.unit_arrive,
    dispatchReceipt: r.dispatch_receipt ?? "",
    createdAt: tsToString(r.created_at),
    updatedAt: tsToString(r.updated_at),
  }))
}

function mapExcessRow(r: Record<string, unknown>): ExcessRow {
  return {
    rowNumber: r.id as number,
    event: r.event as string,
    items: r.items as string,
    unitBuy: r.unit_buy as number,
    receipt: (r.receipt as string) ?? "",
    reason: ((r.reason as string) ?? "overbuy") as ExcessReason,
    expectedItem: (r.expected_item as string) ?? "",
    unitDispatch: r.unit_dispatch as number | null,
    unitArrive: r.unit_arrive as number | null,
    dispatchReceipt: (r.dispatch_receipt as string) ?? "",
    createdAt: tsToString(r.created_at as Date | null),
    updatedAt: tsToString(r.updated_at as Date | null),
    price: r.price != null ? Number(r.price) : null,
  }
}

export interface PaginatedExcess {
  rows: ExcessRow[]
  totalCount: number
  filteredSum: number | null
  filteredValue: number | null  // sum(unit_buy × product sell price), matched by item name — null when skipCount=true
  page: number
  pageSize: number
  totalPages: number
}

/** Sentinel for totalCount/totalPages when skipCount was requested. */
export const EXCESS_TOTAL_COUNT_UNCHANGED = -1

/**
 * One page of excess-purchase (Inventory) rows with server-side
 * search/filter/sort. Mirrors getPaymentsPaginated. filteredSum is the summed
 * unit_buy across the whole filtered set (units still to apply). filteredValue
 * estimates the sell-through value by joining each row's item name to the
 * products table's price — same name-collision-across-stores caveat as
 * Apply's matching, so a bare name shared by multiple stores is averaged
 * rather than picked exactly.
 */
export async function getExcessPurchasePaginated(opts: {
  page: number
  pageSize: number
  search?: string
  event?: string
  items?: string
  receipt?: string
  reason?: string
  sortKey?: string
  sortDir?: "asc" | "desc"
  skipCount?: boolean
}): Promise<PaginatedExcess> {
  const { page, pageSize, search, skipCount } = opts
  const offset = (page - 1) * pageSize

  const conditions: string[] = []
  const params: (string | number)[] = []

  if (search) {
    params.push(`%${search.toLowerCase()}%`)
    const p = `$${params.length}`
    conditions.push(
      `(lower(e.event) LIKE ${p} OR lower(e.items) LIKE ${p} OR lower(COALESCE(e.receipt,'')) LIKE ${p} OR lower(COALESCE(e.expected_item,'')) LIKE ${p})`,
    )
  }

  const textFilters: [string | undefined, string][] = [
    [opts.event, "event"],
    [opts.items, "items"],
    [opts.receipt, "receipt"],
    [opts.reason, "reason"],
  ]
  for (const [value, col] of textFilters) {
    if (value) {
      params.push(`%${value.toLowerCase()}%`)
      conditions.push(`lower(COALESCE(e.${col},'')) LIKE $${params.length}`)
    }
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""

  const SORT_COLUMNS: Record<string, string> = {
    event: "event", items: "items", reason: "reason",
    unitBuy: "unit_buy", receipt: "receipt", createdAt: "created_at", updatedAt: "updated_at",
  }
  const sortCol = (opts.sortKey && SORT_COLUMNS[opts.sortKey]) || "id"
  const sortDir = opts.sortDir === "asc" ? "ASC" : "DESC"

  const dataRows = await sql.unsafe(
    `WITH product_price AS (SELECT name, AVG(price) AS price FROM products GROUP BY name)
     SELECT e.id, e.event, e.items, e.unit_buy, e.receipt, e.reason, e.expected_item,
            e.unit_dispatch, e.unit_arrive, e.dispatch_receipt, e.created_at, e.updated_at, pp.price
     FROM excess_purchase e
     LEFT JOIN product_price pp ON pp.name = e.items
     ${where}
     ORDER BY ${sortCol} ${sortDir}, e.id ${sortDir}
     LIMIT ${pageSize} OFFSET ${offset}`,
    params,
  )
  const rows = (dataRows as Record<string, unknown>[]).map(mapExcessRow)

  if (skipCount) {
    return { rows, totalCount: EXCESS_TOTAL_COUNT_UNCHANGED, filteredSum: null, filteredValue: null, page, pageSize, totalPages: EXCESS_TOTAL_COUNT_UNCHANGED }
  }

  const [countRows, sumRows] = await Promise.all([
    sql.unsafe(`SELECT COUNT(*)::int AS c FROM excess_purchase e ${where}`, params),
    sql.unsafe(
      `WITH product_price AS (SELECT name, AVG(price) AS price FROM products GROUP BY name)
       SELECT
         COALESCE(SUM(e.unit_buy), 0)::bigint AS s,
         COALESCE(SUM(e.unit_buy * COALESCE(pp.price, 0)), 0)::bigint AS v
       FROM excess_purchase e
       LEFT JOIN product_price pp ON pp.name = e.items
       ${where}`,
      params,
    ),
  ])
  const totalCount = Number((countRows as Record<string, unknown>[])[0]?.c ?? 0)
  const filteredSum = Number((sumRows as Record<string, unknown>[])[0]?.s ?? 0)
  const filteredValue = Number((sumRows as Record<string, unknown>[])[0]?.v ?? 0)
  return { rows, totalCount, filteredSum, filteredValue, page, pageSize, totalPages: Math.max(1, Math.ceil(totalCount / pageSize)) }
}

/**
 * Cancel the given order lines down to what has already shipped, keeping the
 * rows for history so they drop off the shopping/dispatch/arrival lists. Used
 * when an order can't be fulfilled (wrong/broken/missing delivery, or a
 * customer cancelling): each invoice drops, so the existing overpayment
 * materialization auto-creates a refund for anyone who had paid.
 *
 * "Down to what has shipped", not to zero. Zeroing outright is what this did,
 * and a line whose parcel had already gone came off the invoice with it: the
 * bill is SUM(unit_price * unit), so the goods left and the charge for them
 * vanished. Ten lines in production went out that way, worth Rp 5.721.000,
 * every one of those customers showing settled against a bill that did not
 * include what they had received.
 *
 * Everything nearby already knew this. cancelOrderUnits floors unit_buy at
 * unit_ship and reduceOrderRefundOnly does the same -- then this one undid
 * their care.
 *
 * A line with nothing shipped still goes to zero, exactly as before. A line
 * with a shipped unit keeps that unit, because she has it and owes for it.
 */
export async function cancelOrderLines(orderIds: number[], db: DBExecutor = sql): Promise<number> {
  if (orderIds.length === 0) return 0
  const res = await db`
    UPDATE orders
    SET unit          = COALESCE(unit_ship, 0),
        unit_buy      = COALESCE(unit_ship, 0),
        unit_dispatch = LEAST(COALESCE(unit_dispatch, 0), COALESCE(unit_ship, 0)),
        unit_arrive   = LEAST(COALESCE(unit_arrive, 0), COALESCE(unit_ship, 0)),
        updated_at    = NOW()
    WHERE id = ANY(${orderIds})
  `
  return res.count
}

/**
 * Cancel only the *un-dispatched remainder* of the given orders: drop the bought
 * units that haven't been dispatched yet (unit_buy → unit_dispatch) and reduce
 * the ordered count by the same amount (unit -= unit_buy - unit_dispatch) so
 * those units fall off the customer's invoice — the overpayment materialization
 * then auto-refunds anyone who paid. Already-dispatched units (unit_dispatch)
 * stay put, and nothing is logged to Inventory. Rows with nothing pending
 * (unit_buy <= unit_dispatch) are left untouched. Since qty = unit_buy -
 * unit_dispatch and unit >= unit_buy, the new unit never drops below the
 * retained unit_dispatch — the invariant unit >= unit_buy >= unit_dispatch holds.
 */
export async function cancelUndispatchedRemainder(orderIds: number[], db: DBExecutor = sql): Promise<number> {
  if (orderIds.length === 0) return 0
  const res = await db`
    UPDATE orders
    SET unit = unit - (COALESCE(unit_buy, 0) - COALESCE(unit_dispatch, 0)),
        unit_buy = COALESCE(unit_dispatch, 0),
        updated_at = NOW()
    WHERE id = ANY(${orderIds})
      AND COALESCE(unit_buy, 0) > COALESCE(unit_dispatch, 0)
  `
  return res.count
}

/**
 * Wrong-product delivery for overseas events where the expected item can't be
 * re-ordered. In one audited transaction:
 *  - log the received SKU to excess_purchase as ready stock (reason=wrong_product), and
 *  - zero the chosen customer orders (unit + unit_buy → 0, rows kept for history)
 *    so the expected item drops off their invoices.
 * No refund is created here: once the invoice drops, the existing overpayment
 * materialization auto-creates a refund for any customer who already paid.
 */
export async function recordWrongProduct(
  data: {
    event: string
    expectedItem: string
    receivedItem: string
    qty: number
    cancelOrderIds: number[]
  },
  db: DBExecutor = sql,
): Promise<{ cancelledOrders: number; excessUnits: number }> {
  if (data.qty > 0 && data.receivedItem.trim()) {
    await appendExcessPurchase(
      [{
        event: data.event,
        items: data.receivedItem,
        unitBuy: data.qty,
        receipt: "",
        reason: "wrong_product",
        expectedItem: data.expectedItem,
      }],
      db,
    )
  }

  const cancelledOrders = await cancelOrderLines(data.cancelOrderIds, db)
  return { cancelledOrders, excessUnits: data.qty }
}

/**
 * Broken on arrival: the expected product arrived but is damaged/unsellable.
 * Log the broken units to inventory (excess_purchase) flagged reason 'broken'
 * — so they're tracked but NOT assignable to orders (the apply-to-orders flow
 * skips broken rows) — and cancel the chosen customer orders (refunds
 * auto-materialize if paid). Mirrors recordWrongProduct.
 */
export async function recordBrokenArrival(
  data: {
    event: string
    productName: string
    qty: number
    cancelOrderIds: number[]
  },
  db: DBExecutor = sql,
): Promise<{ cancelledOrders: number; excessUnits: number }> {
  if (data.qty > 0 && data.productName.trim()) {
    await appendExcessPurchase(
      [{
        event: data.event,
        items: data.productName,
        unitBuy: data.qty,
        receipt: "",
        reason: "broken",
      }],
      db,
    )
  }

  const cancelledOrders = await cancelOrderLines(data.cancelOrderIds, db)
  return { cancelledOrders, excessUnits: data.qty }
}

/**
 * Missing on arrival: the expected item never showed up (lost in transit, short
 * shipment, etc.). Like recordBrokenArrival, the chosen customer orders are
 * cancelled (refunds auto-materialize if paid) — but nothing is logged to
 * excess_purchase, because there are no physical units to track.
 */
export async function recordMissingArrival(
  data: { cancelOrderIds: number[] },
  db: DBExecutor = sql,
): Promise<{ cancelledOrders: number }> {
  const cancelledOrders = await cancelOrderLines(data.cancelOrderIds, db)
  return { cancelledOrders }
}

/**
 * Cancel `qty` units of a single order line rather than the whole line —
 * the invoice's per-line "Cancel Order" action, for when only part of what a
 * customer ordered falls through. Reduces `unit` by qty; `unit_buy` drops by
 * whichever is smaller of qty and the still-in-hand bought units
 * (unit_buy - unit_ship), so it never falls below what's already shipped.
 * That reclaimed portion is logged to Inventory (reason=customer_cancelled).
 * Moves the order and nothing else. Pricing the refund and telling her are
 * cancelOrderLineForCustomer's job, after this commits -- what she is owed
 * depends on the invoice as it stands once the units are off it.
 *
 * qty === the full unit count behaves like a full-line cancel, except
 * unit_buy lands on unit_ship instead of being force-zeroed — correct even
 * when part of the line already shipped, unlike the bulk cancelOrderLines
 * path the Arrival List uses (which always zeroes both fields outright).
 */
export async function cancelOrderUnits(
  data: {
    orderId: number; qty: number; event: string; productName: string; receipt?: string
    /** Stamped onto the line's note, appended behind whatever is already
     *  there. The note she was ordering against is why the line exists. */
    stamp?: string
  },
  db: DBExecutor = sql,
): Promise<{ excessUnits: number; remainingUnit: number }> {
  const [order] = await db`
    SELECT unit, unit_buy, unit_ship FROM orders WHERE id = ${data.orderId} FOR UPDATE
  `
  if (!order) throw new Error("Order not found")

  const unit = order.unit as number
  const unitBuy = (order.unit_buy as number) ?? 0
  const unitShip = (order.unit_ship as number) ?? 0

  if (!(data.qty >= 1)) throw new Error("qty must be at least 1")
  if (data.qty > unit) throw new Error(`Cannot cancel more than the ${unit} units ordered`)
  // A parcel that has gone cannot be un-ordered. The banked stock already
  // excluded shipped units, but `unit` itself had no floor -- and the invoice
  // is SUM(unit_price * unit), so cancelling 3 of a 3-unit line with 1 shipped
  // billed her for nothing while she held the goods. That is how ten lines
  // worth Rp 5.721.000 came off invoices.
  //
  // The screen already hides the control on a shipped line. This is the same
  // rule where it cannot be skipped by calling the route directly.
  if (unit - data.qty < unitShip) {
    throw new Error(
      `${unitShip} unit${unitShip === 1 ? " has" : "s have"} already shipped, `
      + `so this line cannot be cancelled. She has the goods — if the money `
      + `needs to go back, that is a refund.`,
    )
  }

  const excessUnits = Math.min(data.qty, Math.max(0, unitBuy - unitShip))
  const remainingUnit = unit - data.qty
  const remainingUnitBuy = unitBuy - excessUnits

  if (excessUnits > 0) {
    await appendExcessPurchase(
      [{
        event: data.event,
        items: data.productName,
        unitBuy: excessUnits,
        receipt: data.receipt ?? "",
        reason: "customer_cancelled",
      }],
      db,
    )
  }

  await db`
    UPDATE orders
    SET unit = ${remainingUnit}, unit_buy = ${remainingUnitBuy},
        unit_dispatch = LEAST(COALESCE(unit_dispatch, 0), ${remainingUnitBuy}), updated_at = NOW()
    WHERE id = ${data.orderId}
  `

  // Appended, never replacing, and never twice: cancelling the rest of a line
  // that was already stamped would otherwise say it again.
  const stamp = data.stamp?.trim()
  if (stamp) {
    await db`
      UPDATE orders
      SET note = CASE WHEN note = '' THEN ${stamp} ELSE note || ' · ' || ${stamp} END,
          updated_at = NOW()
      WHERE id = ${data.orderId} AND position(${stamp} in note) = 0
    `
  }

  return { excessUnits, remainingUnit }
}

/**
 * Reduce an order line by `qty` units without logging anything to Inventory —
 * the refund-only primitive behind not-received partial cancellation. Drops
 * unit, unit_buy and unit_dispatch by qty (the cancelled units come off the
 * dispatched-but-unarrived pool), each floored so nothing falls below what's
 * already committed downstream (unit_buy ≥ unit_ship, unit_dispatch ≥
 * unit_arrive). Reducing `unit` drops the invoice, so an overpaid customer's
 * refund auto-materializes. Callers that must also return stock log Inventory
 * themselves. Unlike cancelOrderUnits (invoice-cancel: clamps unit_dispatch to
 * the shrunk unit_buy), this subtracts qty from unit_dispatch directly.
 */
export async function reduceOrderRefundOnly(
  data: { orderId: number; qty: number },
  db: DBExecutor = sql,
): Promise<void> {
  await db`
    UPDATE orders
    SET unit = unit - ${data.qty},
        unit_buy = GREATEST(COALESCE(unit_ship, 0), COALESCE(unit_buy, 0) - ${data.qty}),
        unit_dispatch = GREATEST(COALESCE(unit_arrive, 0), COALESCE(unit_dispatch, 0) - ${data.qty}),
        updated_at = NOW()
    WHERE id = ${data.orderId}
  `
}

export async function appendExcessPurchase(
  rows: {
    event: string
    items: string
    unitBuy: number
    receipt: string
    reason?: ExcessReason
    expectedItem?: string
    // Most callers (wrong-product, broken, overship, manual "Add Inventory")
    // are stock already physically in hand at insert time, so these default to
    // fully-arrived (unitBuy) below. The purchasing-overflow caller — bought
    // more than any pending order needed, nothing dispatched yet — passes
    // null explicitly to opt out of that default.
    unitDispatch?: number | null
    unitArrive?: number | null
  }[],
  db: DBExecutor = sql,
): Promise<void> {
  if (rows.length === 0) return
  await db`
    INSERT INTO excess_purchase ${db(
      rows.map((r) => ({
        // Blank event → NULL: manual "Add Inventory" rows may have no event.
        // Auto-spill callers always pass a real event, so this is a no-op there.
        event: r.event || null,
        items: r.items,
        unit_buy: r.unitBuy,
        receipt: r.receipt,
        reason: r.reason ?? "overbuy",
        expected_item: r.expectedItem ?? null,
        unit_dispatch: r.unitDispatch !== undefined ? r.unitDispatch : r.unitBuy,
        unit_arrive: r.unitArrive !== undefined ? r.unitArrive : r.unitBuy,
      }))
    )}
  `
}

/**
 * What turned up instead, per item she ordered, for one trip.
 *
 * A wrong delivery is recorded the moment it is marked: excess_purchase keeps
 * the SKU that arrived under `items` and the one she ordered under
 * `expected_item`. A refund raised by hand afterwards can therefore say what
 * came, instead of asking whoever is writing it to remember.
 *
 * Latest wins where the same item went wrong twice — that is the delivery
 * anyone is still talking about.
 */
export async function getWrongDeliveries(event: string): Promise<Record<string, string>> {
  const rows = (await sql`
    SELECT DISTINCT ON (expected_item) expected_item, items
      FROM excess_purchase
     WHERE event = ${event} AND reason = 'wrong_product'
       AND COALESCE(expected_item, '') <> ''
     ORDER BY expected_item, id DESC
  `) as unknown as { expected_item: string; items: string }[]
  return Object.fromEntries(rows.map((r) => [r.expected_item, r.items]))
}

/** Item name → total remaining sellable-excess units (every reason except
 *  broken/missing — same scope as the Inventory page's "Apply All"), for the
 *  Shopping List's "Apply Excess" button (shown per item when this map has a
 *  positive entry for that item's product name). */
export async function getSellableExcessTotals(): Promise<Record<string, number>> {
  const rows = await sql`
    SELECT items, SUM(unit_buy)::int AS total
    FROM excess_purchase
    WHERE reason NOT IN ('broken', 'missing', 'returned_unsellable')
    GROUP BY items
  `
  const totals: Record<string, number> = {}
  for (const r of rows) totals[r.items as string] = r.total as number
  return totals
}

export interface ApplyExcessToItemResult {
  filled: { rowNumber: number; customer: string; oldUnitBuy: number; unitBuy: number }[]
  applied: number
  remainder: number
}

/**
 * Apply sellable excess stock (every reason except broken/missing — same
 * scope as the Inventory page's "Apply All") to a Shopping List item's own
 * pending orders — the mirror of the Inventory page's "Apply Excess" (which
 * starts from an excess row and picks target orders): this starts from the
 * order side and pulls from whichever excess_purchase rows match the item
 * name, favoring this event's own excess first, then oldest. Capped at `qty`
 * units total. Orders are filled paid → partial → unpaid then earliest order,
 * matching markProductBought's priority so the client's FIFO preview (which
 * walks the same pre-sorted item.orders) matches what actually gets applied.
 *
 * Each excess row's own unit_dispatch/unit_arrive caps what a target order can
 * inherit — same reasoning as the Inventory page's apply routes: in-transit
 * excess (not yet arrived) must not make the target look arrived just because
 * it was reassigned on paper.
 */
export async function applyExcessToShoppingItem(
  data: { event: string; productId: number; productName: string; qty: number; receipt: string },
  db: DBExecutor = sql,
): Promise<ApplyExcessToItemResult> {
  if (!Number.isInteger(data.qty) || data.qty < 1) {
    throw new Error("qty must be a positive integer")
  }

  const [orderRows, excessRows, statusMap] = await Promise.all([
    db`
      SELECT id, customer, unit, unit_buy, unit_dispatch, unit_arrive, receipt, dispatch_receipt
      FROM orders
      WHERE event = ${data.event} AND product_id = ${data.productId}
        AND (unit_buy IS NULL OR unit_buy < unit)
      ORDER BY id ASC
    `,
    db`
      SELECT id, unit_buy, unit_dispatch, unit_arrive
      FROM excess_purchase
      WHERE items = ${data.productName} AND reason NOT IN ('broken', 'missing', 'returned_unsellable') AND unit_buy > 0
      ORDER BY (event = ${data.event}) DESC, id ASC
    `,
    fetchPaidStatusMap([data.event]),
  ])

  const orders = (orderRows as Record<string, unknown>[])
    .map((r) => ({
      id: r.id as number,
      customer: r.customer as string,
      unit: r.unit as number,
      unitBuy: (r.unit_buy as number) ?? 0,
      unitDispatch: (r.unit_dispatch as number) ?? 0,
      unitArrive: (r.unit_arrive as number) ?? 0,
      receipt: (r.receipt as string) ?? "",
      dispatchReceipt: (r.dispatch_receipt as string) ?? "",
    }))
    .sort(compareOrderPriority(data.event, statusMap))

  const excess = (excessRows as Record<string, unknown>[]).map((r) => ({
    id: r.id as number,
    unitBuy: r.unit_buy as number,
    unitDispatch: r.unit_dispatch as number | null,
    unitArrive: r.unit_arrive as number | null,
  }))

  const origUnitArrive = new Map(orders.map((o) => [o.id, o.unitArrive]))
  const origUnitDispatch = new Map(orders.map((o) => [o.id, o.unitDispatch]))
  const workingUnitBuy = new Map(orders.map((o) => [o.id, o.unitBuy]))
  const updates = new Map<number, {
    customer: string
    oldUnitBuy: number
    unitBuy: number
    receipt: string
    dispatchReceipt: string
    arriveDelta: number
    dispatchDelta: number
  }>()
  const excessToDelete: number[] = []
  const excessToUpdate: { rowNumber: number; unitBuy: number; unitDispatch: number | null; unitArrive: number | null }[] = []

  let remainingQty = data.qty

  for (const src of excess) {
    if (remainingQty <= 0) break
    let excessBudget = Math.min(src.unitBuy, remainingQty)
    let remainingDispatch = src.unitDispatch ?? 0
    let remainingArrive = src.unitArrive ?? 0
    let consumed = 0

    for (const order of orders) {
      if (excessBudget <= 0) break
      const current = workingUnitBuy.get(order.id)!
      const cap = order.unit - current
      if (cap <= 0) continue
      const allocate = Math.min(cap, excessBudget)
      const dispatchGive = Math.min(allocate, remainingDispatch)
      const arriveGive = Math.min(allocate, remainingArrive)
      remainingDispatch -= dispatchGive
      remainingArrive -= arriveGive

      const prev = updates.get(order.id)
      const existingReceipt = prev ? prev.receipt : order.receipt
      const combinedReceipt = data.receipt
        ? (existingReceipt ? `${existingReceipt}, ${data.receipt}` : data.receipt)
        : existingReceipt

      updates.set(order.id, {
        customer: order.customer,
        oldUnitBuy: prev?.oldUnitBuy ?? current,
        unitBuy: current + allocate,
        receipt: combinedReceipt,
        dispatchReceipt: prev?.dispatchReceipt ?? order.dispatchReceipt,
        arriveDelta: (prev?.arriveDelta ?? 0) + arriveGive,
        dispatchDelta: (prev?.dispatchDelta ?? 0) + dispatchGive,
      })
      workingUnitBuy.set(order.id, current + allocate)
      excessBudget -= allocate
      consumed += allocate
      remainingQty -= allocate
    }

    if (consumed > 0) {
      const newExcessUnitBuy = src.unitBuy - consumed
      if (newExcessUnitBuy <= 0) {
        excessToDelete.push(src.id)
      } else {
        excessToUpdate.push({
          rowNumber: src.id,
          unitBuy: newExcessUnitBuy,
          unitDispatch: remainingDispatch > 0 ? remainingDispatch : null,
          unitArrive: remainingArrive > 0 ? remainingArrive : null,
        })
      }
    }
  }

  const entries = Array.from(updates.entries())
  await bulkUpdatePurchase(
    entries.map(([rowNumber, d]) => ({ rowNumber, unitBuy: d.unitBuy, receipt: d.receipt })),
    db,
  )
  // Filled from stock she already has, so a picture sent for the same pieces is over.
  await closeBoughtSent(data.event, db)
  await bulkUpdateArrive(
    entries.map(([rowNumber, d]) => ({ rowNumber, unitArrive: (origUnitArrive.get(rowNumber) ?? 0) + d.arriveDelta })),
    db,
  )
  await bulkUpdateDispatch(
    entries.map(([rowNumber, d]) => ({
      rowNumber,
      unitDispatch: (origUnitDispatch.get(rowNumber) ?? 0) + d.dispatchDelta,
      dispatchReceipt: d.dispatchReceipt,
    })),
    db,
  )
  for (const u of excessToUpdate) {
    await updateExcessRowRemaining(u.rowNumber, { unitBuy: u.unitBuy, unitDispatch: u.unitDispatch, unitArrive: u.unitArrive }, db)
  }
  for (const id of excessToDelete) await deleteExcessRow(id, db)

  return {
    filled: entries.map(([rowNumber, d]) => ({ rowNumber, customer: d.customer, oldUnitBuy: d.oldUnitBuy, unitBuy: d.unitBuy })),
    applied: data.qty - remainingQty,
    remainder: remainingQty,
  }
}

/**
 * Write back an excess row's remaining unit_buy after a partial apply, along
 * with whatever's left of its own unit_dispatch/unit_arrive — so the row's
 * remaining units don't keep claiming a dispatch/arrival level that was
 * actually given away to the orders it was just applied to.
 */
export async function updateExcessRowRemaining(
  rowNumber: number,
  data: { unitBuy: number; unitDispatch: number | null; unitArrive: number | null },
  db: DBExecutor = sql,
): Promise<void> {
  await db`
    UPDATE excess_purchase SET
      unit_buy = ${data.unitBuy}, unit_dispatch = ${data.unitDispatch}, unit_arrive = ${data.unitArrive},
      updated_at = NOW()
    WHERE id = ${rowNumber}
  `
}

/**
 * Edit a manually-tracked (or any) excess row — event, item, quantity, reason,
 * receipt/note. Mainly for retargeting a manually-added row's event when it's
 * finally going to be applied against a real future order: "Apply" only ever
 * matches orders in the row's own event, so old stock has to be pointed at
 * whichever event is about to use it.
 */
export async function updateExcessRow(
  rowNumber: number,
  data: Partial<{
    event: string
    items: string
    unitBuy: number
    receipt: string
    reason: ExcessReason
  }>,
  db: DBExecutor = sql,
): Promise<void> {
  const fields: string[] = []
  const params: (string | number | null)[] = []
  // Blank event → NULL so clearing the event on edit passes the FK (NULL is exempt).
  if (data.event !== undefined) { params.push(data.event || null); fields.push(`event = $${params.length}`) }
  if (data.items !== undefined) { params.push(data.items); fields.push(`items = $${params.length}`) }
  if (data.unitBuy !== undefined) { params.push(data.unitBuy); fields.push(`unit_buy = $${params.length}`) }
  if (data.receipt !== undefined) { params.push(data.receipt); fields.push(`receipt = $${params.length}`) }
  if (data.reason !== undefined) { params.push(data.reason); fields.push(`reason = $${params.length}`) }

  if (fields.length === 0) return
  params.push(rowNumber)
  await db.unsafe(
    `UPDATE excess_purchase SET ${fields.join(", ")}, updated_at = NOW() WHERE id = $${params.length}`,
    params,
  )
}

export async function deleteExcessRow(rowNumber: number, db: DBExecutor = sql): Promise<void> {
  await db`DELETE FROM excess_purchase WHERE id = ${rowNumber}`
}


/**
 * A copy of a product under a new name, for a variant of something already
 * ordered — the same bag in navy, the same shirt in L.
 *
 * The copy is made here rather than in the browser because a product row is
 * where this shop's margins live: cost, profit, the supplier it came from. The
 * old path fetched all of that to the client and posted it back unchanged,
 * which is why only an owner could do it — staff cannot be handed the pricing
 * to copy it. Nothing about the source leaves the server now; a caller says
 * which product and what to call the new one.
 *
 * Every column is carried over except the name, so the variant prices exactly
 * as its source does. Copying the stored price rather than recomputing it is
 * deliberate: same inputs, same answer, and no chance of the two drifting if a
 * rate moves between the two calls.
 *
 * The copy and its source end up in one family (made by ensureFamilyFor if the
 * source has none), so run this inside a transaction.
 */
export async function duplicateProductAsVariant(
  fromProductId: number,
  name: string,
  db: DBExecutor = sql,
  variantLabel: string | null = null,
): Promise<{ id: number; price: number }> {
  const wanted = name.trim()
  if (!wanted) throw new Error("A name is required")

  const familyId = await ensureFamilyFor(fromProductId, db, wanted)
  const [source] = await db<{ name: string }[]>`
    SELECT name FROM products WHERE id = ${fromProductId}`
  const [family] = await db<{ name: string }[]>`
    SELECT name FROM product_families WHERE id = ${familyId}`
  const label = variantLabelFor(source.name, family.name, wanted, variantLabel)

  const [row] = (await db`
    INSERT INTO products (
      name, store, price, gram, country_id, valas, kurs, cargo_per_kg,
      profit_pct, operational_fee, packing_fee, cost, profit_fixed,
      is_active, pricing_method, tiered_kurs, flat_fee_mode, family_id, variant_label
    )
    SELECT ${wanted}, store, price, gram, country_id, valas, kurs, cargo_per_kg,
           profit_pct, operational_fee, packing_fee, cost, profit_fixed,
           is_active, pricing_method, tiered_kurs, flat_fee_mode, ${familyId}, ${label}
      FROM products WHERE id = ${fromProductId}
    RETURNING id, price
  `) as unknown as { id: number; price: number }[]

  if (!row) throw new Error("The product this order is on no longer exists")
  return row
}
