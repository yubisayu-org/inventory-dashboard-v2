/**
 * The shared column grid for the in-transit tables.
 *
 * Receiving and Dispatch each draw one table — customer lines and spare-stock
 * lines together — and the two pages are read one after the other, so their
 * columns agree. Declared once and imported: three files each holding their
 * own copy of the same widths is what once let them drift apart.
 *
 * Receiving's table is `table-fixed`, so these widths are what the browser
 * uses there — content never renegotiates them. The unlisted product column
 * takes whatever is left, which is why Dispatch's five-column table still
 * lines up on the right: its product column simply absorbs the width
 * Receiving gives to Receipt.
 */
export const TRANSIT_COL = {
  /** Trip, or the parcel when a route tab is open. */
  group: "w-44",
  store: "w-36",
  /** Receipt on Receiving (the trip, under a route tab). Dispatch has no such column. */
  detail: "w-40",
  qty: "w-20",
  action: "w-10",
} as const
