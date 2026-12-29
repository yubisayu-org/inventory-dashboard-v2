# Inventory lines inside the Dispatch and Receiving lists

Date: 2026-12-29
Status: approved 2026-12-29, built on feat/inventory-lines-in-transit-lists

## Why

The Dispatch List and the Receiving List each show two stacked tables: customer
orders on top, and below them the spare stock travelling with those orders
("INVENTORY IN TRANSIT" / "INVENTORY AWAITING ARRIVAL", rendered by
`components/OverbuyTransitList.tsx`).

The search box only filters the top table. While packing, the owner types a
product name, sees the customer line, and does not see that two more units of
the same product are sitting in a second table further down the page. The
second table also ignores the Air / Sea / Suitcase tabs on Receiving, so it
shows every box's stock on every tab.

## Goal

One list per page. A stock line sits in the same table as the customer lines,
is found by the same search, follows the same tabs, and can be ticked into the
same box.

## Not in scope

- The Shopping List. It has no inventory section.
- Adding the two counts together into one line per product (the "Shape B" that
  was mocked up and turned down). Customer stock and spare stock stay two
  separate counts, saved the way they are saved today.
- Any change to how a dispatch or an arrival is saved. No migration.
- A filter that shows only stock lines.

## Must not happen

- A stock line being mistaken for a customer line, or the other way round, in a
  way that changes a customer's order. Each line keeps saving through its own
  existing endpoint.
- Ticking the air box's line also ticking the sea box's line.

## Approaches considered

1. **One list, stock on its own line (chosen).** The stock line appears in the
   customer table, in the same event and store group, marked with an icon. The
   work is almost all on screen; the two saving paths are untouched.
2. **One line per product, counts added.** Reads best in the hand ("7 Labubu"),
   but marking it must split the units between customers and stock in one save,
   on both pages. Turned down: larger, and it changes saving.
3. **Keep two tables, make search filter both.** The smallest fix, but the stock
   line still sits a scroll away from the customer line for the same product,
   which is the confusion that was reported.

## What the owner sees

Both pages, desktop and phone:

- The "CUSTOMER ORDER" and "INVENTORY …" headings are gone. One table.
- A stock line looks like a customer line with a small grey storage-box icon
  directly after the product name. Icon only, no words, no pill, no tinted row.
  Colour is the muted grey already used for secondary text.

  ```
  Event       Store     Product                Qty
  POCN202603  Popmart   ☐ Labubu Pink            5   ➤
                        ☐ Labubu Pink ▭          2   ➤     ← ▭ = storage-box icon
  ```

  The icon (decided, from the mockups):

  ```html
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
       stroke-linecap="round" stroke-linejoin="round">
    <rect x="2" y="3" width="20" height="5" rx="1"/>
    <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/>
    <path d="M10 12h4"/>
  </svg>
  ```

- Hovering the icon says why the units are stock: "Inventory · Overbuy",
  "Inventory · Overship", and so on, using the existing `REASON_LABEL`. The same
  words are the icon's accessible label. On a phone there is no hover; the
  reason is shown in the popup that opens when the line is marked.
- Search finds stock lines by product name, event and store — and by tracking
  number on Receiving — exactly as it finds customer lines.
- The event filter already applies to stock lines (the server filters them);
  that stays.
- "N items" counts on collapsed groups, and Select all, include stock lines.

### Where a stock line sits

Inside its event group, inside its store group. If a customer line for the same
product name is in that group, the stock line goes directly under it. Otherwise
it sorts by name among the store's lines. A store with only stock lines still
gets its group (and starts collapsed on the phone like every other store).

### Marking one line

Unchanged. The action button on a stock line opens today's stock popup
(`MarkStageModal`): quantity, tracking number at dispatch, "nothing more is
coming" and the counted-more question at arrival. The popup gains one line
showing the reason, since the Reason column is gone.

### Ticking several lines

Stock lines get a checkbox on desktop as well as phone, and join the page's one
selection bar.

- **Dispatch → "Dispatched".** The existing panel lists every ticked line, stock
  lines carrying the icon. One tracking number for all of them. Customer lines
  save as today (one request per event); each stock line saves through
  `/api/sheets/excess-purchase/{row}/dispatch` with its quantity **and the
  tracking number**. Today's separate bulk button for stock sends no tracking
  number, so stock dispatched that way lands on no box; this closes that.
- **Dispatch → "Cancelled".** Customer lines only — cancelling refunds people,
  and a stock line has nobody to refund. Ticked stock lines are left out of the
  panel, with a line saying so. If only stock lines are ticked, the action is
  not offered.
- **Receiving → "Received".** The existing panel lists every ticked line. Stock
  lines save through `/api/sheets/excess-purchase/{row}/arrive`. The delivery
  (cargo) asked for once in that panel applies to customer lines only; the stock
  endpoint has no such field.
- **Receiving → "Not Received".** Customer lines only, same treatment as
  Cancelled. A stock line that is short is closed from its own popup.

In a bulk panel a stock line's quantity cannot be raised above what is pending.
Counting more than the paperwork says is a question the single-line popup
already asks properly; bulk does not try to.

If some saves fail, the lines that saved are unticked and the rest stay ticked
with the error shown, as the panels do today.

### Receiving: tabs and boxes

Stock lines follow the route tabs. A stock line is filed by the tracking number
it was dispatched under, with the same prefix rule customer lines use.

- Under **All**, the Receipt column shows the stock line's tracking number with
  the same coloured clock as customer lines.
- Under a route tab, where the table groups by box, the stock line sits under
  its box.

## What changes underneath

- `getExcessArrivalPending` (`lib/db/fulfillment.ts`) reads two more columns
  that already exist on `excess_purchase` — `dispatch_receipt` and
  `dispatched_at` — and takes the route, filtering with the same
  `dispatch_route_prefixes` longest-prefix match `getArrivalList` uses.
  `ExcessTransitItem` gains `dispatchReceipt` and `dispatchedAt`. Its existing
  `receipt` field is the *purchase* receipt and keeps that meaning.
- `GET /api/sheets/arrival-list` passes the route through.
- `DispatchListClient` and `ArrivalListClient` build their rows from both
  sources. A row is either a customer line or a stock line; selection keys for
  stock lines are built from the `excess_purchase` row id (plus the box on a
  route tab), so they can never collide with a customer line's
  `event|productId` key.
- `OverbuyTransitList`'s table, phone cards and its own bulk popup are removed.
  `MarkStageModal` is kept and used by both pages.

## Calls I made (not discussed — say if any is wrong)

1. Cancelled and Not Received skip stock lines rather than acting on them.
2. Bulk panels cap a stock line at its pending count.
3. A stock line dispatched in two goes under two tracking numbers, stored joined
   ("MNC-1, CJI-4"). Customer lines dispatched in two are stored the same way,
   and the Receiving List already treats that joined text as one box name,
   filed by its first code. Stock lines are treated identically — one rule for
   both kinds of line. (Revised while planning: the first draft showed such a
   line under each box, which would have been a second rule.) Splitting it
   properly belongs to the parked box-manifest work.
4. A stock line's store is found by matching the product name, as today. A name
   used by two stores can file the line under the wrong one. Unchanged.
5. No "show only inventory" filter. Easy to add later if it is missed.

## Left to the builder

- How the two pages share the row-merging and the icon (one helper and one small
  component is the obvious shape; the pages already keep parallel copies of
  their table code).
- Unit tests for the pure parts: merging and ordering rows, selection keys, the
  search match. The route filter is one SQL clause mirrored from
  `getArrivalList`; check it against the local database.

## Checking it

On the local database, with a product that has both customer orders and spare
stock in one event:

- Dispatch: search the name → both lines show. Tick both, mark dispatched with
  one tracking number → both leave the list; the stock row carries the tracking
  number and appears on that box's manifest.
- Receiving: both lines show under that box's route tab and not under the other
  tabs. Tick both, mark received → both leave the list.
- Stock-only product: appears once, with the icon, and marks through its popup.
