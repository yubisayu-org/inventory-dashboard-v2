/**
 * Spare stock as a row of the Dispatch and Receiving lists.
 *
 * Stock travels in the same boxes as the customer orders, so it is shown in the
 * same table: found by the same search, grouped under the same trip and store,
 * ticked into the same box. Rather than teach every part of those pages a
 * second kind of row, a stock line is dressed as the page's own row type and
 * carries a marker. Search, grouping, counts and the receipt column then read
 * it like any other line.
 *
 * The marker is what must never be lost. A row acts in three places — its own
 * button, the bulk panels, its selection key — and each of them saves a
 * customer line by PRODUCT, letting the server allocate the units to whoever
 * ordered. A stock line sent down that path would be handed to customers.
 * `splitSelection` is the one door every bulk save goes through for that
 * reason.
 */
import type { ArrivalListItem, DispatchListItem, ExcessTransitItem } from "@/lib/db"

/** What a stock line carries on top of the page's row type. */
export type StockMark = { stock: ExcessTransitItem; stockRow: number }

/** A row of the list: a customer line, or a stock line carrying its mark. */
export type WithStock<T> = T & Partial<StockMark>

export function stockDispatchRow(x: ExcessTransitItem): DispatchListItem & StockMark {
  return {
    event: x.event,
    productId: 0,
    productName: x.items,
    store: x.store,
    totalUnits: x.pending,
    totalOriginal: x.unitBuy,
    customerCount: 0,
    orderIds: [],
    orders: [],
    stock: x,
    stockRow: x.rowNumber,
  }
}

export function stockArrivalRow(x: ExcessTransitItem): ArrivalListItem & StockMark {
  return {
    event: x.event,
    productId: 0,
    productName: x.items,
    store: x.store,
    totalPending: x.pending,
    totalBought: x.unitDispatch,
    // One entry, standing for the box. The Receiving page reads a line's
    // parcels, its tracking-number search and its per-box split all off
    // `orders[].dispatchReceipt`; giving the stock line one such entry gets it
    // all three without a second code path. Nobody ordered it: no customer.
    orders: [{
      id: 0,
      customer: "",
      unitBuy: x.unitDispatch,
      unitArrive: x.unitArrive,
      pending: x.pending,
      dispatchReceipt: x.dispatchReceipt,
      dispatchedAt: x.dispatchedAt,
    }],
    stock: x,
    stockRow: x.rowNumber,
  }
}

type Placed = { event: string; store: string; productName: string }

/**
 * Customer lines in the order they came, with each stock line put where the
 * eye will look for it: directly under the customer line for the same product,
 * or — when nobody ordered it — by name among its store's lines.
 *
 * The tables group by trip then store and keep the order they are given inside
 * each group, so placing a line here is what places it on screen.
 */
export function mergeStockRows<T extends Placed>(customers: T[], stock: T[]): T[] {
  const out = [...customers]
  const storeOf = (r: Placed) => r.store || "—"

  for (const line of stock) {
    const sameStore = (r: Placed) => r.event === line.event && storeOf(r) === storeOf(line)

    let at = out.findLastIndex((r) => sameStore(r) && r.productName === line.productName)
    if (at >= 0) { out.splice(at + 1, 0, line); continue }

    at = out.findIndex((r) => sameStore(r) && r.productName.localeCompare(line.productName) > 0)
    if (at >= 0) { out.splice(at, 0, line); continue }

    at = out.findLastIndex(sameStore)
    if (at < 0) at = out.findLastIndex((r) => r.event === line.event)
    // -1 + 1 is 0 only when the list is empty; otherwise "not found" must mean
    // the end, not the top.
    out.splice(at < 0 ? out.length : at + 1, 0, line)
  }
  return out
}

const STOCK_KEY = "stock#"

/**
 * A stock line's selection key. Built from its own row, never from a product,
 * so it cannot be the key of a customer line — and carries the box under a
 * route tab for the same reason the customer key does.
 */
export function stockSelKey(stockRow: number, parcel?: string): string {
  return `${STOCK_KEY}${stockRow}${parcel ? `|${parcel}` : ""}`
}

export function isStockKey(key: string): boolean {
  return key.startsWith(STOCK_KEY)
}

/**
 * A ticked selection, parted into what saves as customer orders and what saves
 * as stock. Every bulk action goes through this: the customer endpoints
 * allocate by product, and must never be handed a stock line.
 */
export function splitSelection<T>(rows: WithStock<T>[]): { customer: T[]; stock: ExcessTransitItem[] } {
  const customer: T[] = []
  const stock: ExcessTransitItem[] = []
  for (const r of rows) {
    if (r.stock) stock.push(r.stock)
    else customer.push(r)
  }
  return { customer, stock }
}
