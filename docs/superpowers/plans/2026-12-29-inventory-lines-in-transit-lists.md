# Inventory Lines in the Dispatch and Receiving Lists — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spare-stock lines appear inside the customer table on the Dispatch List and the Receiving List, found by the same search, following the same route tabs, ticked into the same bulk actions.

**Architecture:** A stock line (`ExcessTransitItem`) is dressed as the page's own row type (`DispatchListItem` / `ArrivalListItem`) carrying a `stock` marker, then merged into the customer rows before the existing search → group → render pipeline. Everything downstream of the merge (search, grouping, counts, select-all, the Receipt column, the per-box projection) keeps working unchanged; only the three places a row *acts* — the row button, the bulk panels, the selection key — branch on the marker. Saving is untouched: customer lines keep their endpoints, stock lines keep `/api/sheets/excess-purchase/{row}/dispatch|arrive`.

**Tech Stack:** Next.js 16 client components, TypeScript, Tailwind, postgres.js (`sql` tagged templates), `node:test` via `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-29-inventory-lines-in-transit-lists-design.md`

## Global Constraints

- `AGENTS.md`: this Next.js has breaking changes. Read the relevant guide under `node_modules/next/dist/docs/` before writing page or route code. This plan adds no new Next API surface — it edits existing client components and one existing route handler.
- Branch `feat/inventory-lines-in-transit-lists` from `origin/development` (local `development` is 43 behind — fetch first). Do not commit onto `fix/pool-heals-after-ceiling`.
- No migration. No change to any POST handler. `excess_purchase.dispatch_receipt` and `.dispatched_at` already exist (migrations 056, 101).
- Tests run against the local database only: `npm test` loads `.env.development.local`. `.env.local` is live production — never pass it to a test run. Never `supabase db reset`.
- The marker is the grey storage-box icon after the product name: icon only, no words, no pill, no tinted row. Colour `text-muted`. SVG exactly as in the spec.
- A stock line must never be sent to `/api/sheets/dispatch` or `/api/sheets/arrival-list`: both allocate by product name / id to **customer orders**.
- Commit messages follow the repo's style (`feat: …` sentence in plain words) and end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Review Focus

1. **Two stock rows for one product in one event** (e.g. Overbuy and Overship). Expected: two lines, both under the customer line, each ticked and marked on its own. `buildRows` de-duplicates by `rowKey`, so without the `stockRow` part of the key the second line silently disappears. → Task 2 test.
2. **A stock line whose name matches no product** (`store` is `""`). Expected: shown under the `—` store group of its event, still markable. → Task 2 test.
3. **A stock line dispatched with no tracking number.** Expected on Receiving: `—` in the Receipt column under All, and on the Other tab only. → Task 1 test.
4. **Bulk save where a stock line fails after customer lines saved** (someone else marked it first → 409). Expected: saved lines untick, the failed line stays ticked, the error names the product. → Task 4 / Task 5 manual check, listed in Task 6.
5. **Only stock lines ticked.** Expected: Cancelled (Dispatch) and Not Received (Receiving) are not offered; a mixed selection opens those panels over the customer lines only, with a line saying the stock lines are left out. → Task 2 test for the split, Task 6 manual check for the bar.

---

## File Structure

| File | Responsibility |
|---|---|
| `lib/db/types.ts` (modify) | `ExcessTransitItem` gains `dispatchReceipt`, `dispatchedAt` |
| `lib/db/dispatch.ts` (modify) | `getExcessDispatchPending` fills the two new fields |
| `lib/db/fulfillment.ts` (modify) | `getExcessArrivalPending(event?, route?)` fills them and filters by route |
| `lib/db/excess-arrival-routes.test.ts` (create) | Route filter for stock lines, against the local database |
| `app/api/sheets/arrival-list/route.ts` (modify) | Passes `route` to `getExcessArrivalPending` |
| `lib/grouped-rows.ts` (+ test) (modify) | `rowKey` tells a stock line from a customer line |
| `lib/transit-rows.ts` (+ test) (create) | Pure: dress a stock line as a page row, merge, selection keys, split a selection |
| `components/StockIcon.tsx` (create) | The storage-box icon with its "Inventory · reason" label |
| `components/MarkStageModal.tsx` (create, moved) | The single stock-line popup, lifted out of `OverbuyTransitList` |
| `app/dashboard/dispatch-list/DispatchListClient.tsx` (modify) | One table; branches on `stock` |
| `app/dashboard/arrival-list/ArrivalListClient.tsx` (modify) | Same |
| `components/OverbuyTransitList.tsx` (delete) | Replaced |

---

### Task 1: The server says which box a stock line is in

**Files:**
- Modify: `lib/db/types.ts` (`ExcessTransitItem`), `lib/db/dispatch.ts` (`getExcessDispatchPending`), `lib/db/fulfillment.ts` (`getExcessArrivalPending`), `app/api/sheets/arrival-list/route.ts` (GET)
- Test: `lib/db/excess-arrival-routes.test.ts`

**Interfaces:**
- Produces: `ExcessTransitItem.dispatchReceipt: string` (the tracking text as stored, `""` if none) and `ExcessTransitItem.dispatchedAt: string` (`YYYY-MM-DD`, `""` if none). `ExcessTransitItem.receipt` stays the *purchase* receipt.
- Produces: `getExcessArrivalPending(event?: string, route?: string): Promise<ExcessTransitItem[]>` — `route` undefined or `"all"` means every route; `"other"` means no known prefix.

- [ ] **Step 1: Branch**

```bash
git fetch origin
git switch -c feat/inventory-lines-in-transit-lists origin/development
```

The spec and this plan are untracked files and come along.

- [ ] **Step 2: Write the failing test** — `lib/db/excess-arrival-routes.test.ts`, modelled on `lib/db/arrival-routes.test.ts` (same `TAG`/`EVENT` setup, same `after` cleanup plus `DELETE FROM excess_purchase WHERE event = ${EVENT}`, same `sql.end()`).

Seed three `excess_purchase` rows on `EVENT`, all `unit_buy = 2, unit_dispatch = 2, unit_arrive NULL`, `items` = `${TAG}_air` / `_sea` / `_none`, with `dispatch_receipt` = `CJI-${TAG}` / `MNC-${TAG}` / `''`, `dispatched_at = NOW()`.

```ts
test("unfiltered, every stock line in transit is listed with its box", async () => {
  const rows = await getExcessArrivalPending(EVENT)
  assert.equal(rows.length, 3)
  const air = rows.find((r) => r.items === `${TAG}_air`)!
  assert.equal(air.dispatchReceipt, `CJI-${TAG}`)
  assert.match(air.dispatchedAt, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(air.pending, 2)
})

test("the air tab lists only stock that flew", async () => {
  const rows = await getExcessArrivalPending(EVENT, "air")
  assert.deepEqual(rows.map((r) => r.items), [`${TAG}_air`])
})

test("stock sent with no tracking number is on Other and nowhere else", async () => {
  const other = await getExcessArrivalPending(EVENT, "other")
  assert.deepEqual(other.map((r) => r.items), [`${TAG}_none`])
  assert.equal(other[0].dispatchReceipt, "")
  const sea = await getExcessArrivalPending(EVENT, "sea")
  assert.deepEqual(sea.map((r) => r.items), [`${TAG}_sea`])
})

test("'all' is the same as no route", async () => {
  assert.equal((await getExcessArrivalPending(EVENT, "all")).length, 3)
})
```

- [ ] **Step 3: Run it, see it fail**

Run: `npx tsx --env-file-if-exists=.env.development.local --test lib/db/excess-arrival-routes.test.ts`
Expected: FAIL — `dispatchReceipt` is `undefined`, and the `"air"` call returns 3 rows.

- [ ] **Step 4: Implement**

- `ExcessTransitItem`: add the two fields with a comment that `receipt` is the purchase receipt and `dispatchReceipt` the box.
- `getExcessArrivalPending(event?, route?)`: collapse the two near-identical queries into one using `(${ev}::text IS NULL OR e.event = ${ev})`, select `COALESCE(e.dispatch_receipt, '')` and `COALESCE(to_char(e.dispatched_at, 'YYYY-MM-DD'), '')`, and resolve the route with the **same** `LEFT JOIN LATERAL … dispatch_route_prefixes … ORDER BY length(dp.prefix) DESC LIMIT 1` that `getArrivalList` uses a few lines above it, on `upper(btrim(COALESCE(e.dispatch_receipt, '')))`. Filter `(${rt}::text IS NULL OR COALESCE(rt.route_key, 'other') = ${rt})` with `rt = route && route !== "all" ? route : null`. A joined receipt (`"MNC-1, CJI-4"`) is matched as one string, exactly as customer lines are.
- `getExcessDispatchPending`: select and map the same two fields (a partly dispatched row already has them).
- `route.ts` GET: `getExcessArrivalPending(event, route)`.

- [ ] **Step 5: Run it, see it pass**

Run: `npx tsx --env-file-if-exists=.env.development.local --test lib/db/excess-arrival-routes.test.ts lib/db/arrival-routes.test.ts`
Expected: PASS, both files.

- [ ] **Step 6: Commit**

```bash
git add lib/db/types.ts lib/db/dispatch.ts lib/db/fulfillment.ts lib/db/excess-arrival-routes.test.ts app/api/sheets/arrival-list/route.ts docs/superpowers
git commit -m "feat: a stock line knows which box it left in"
```

---

### Task 2: A stock line as a row of the list

**Files:**
- Modify: `lib/grouped-rows.ts`, `lib/grouped-rows.test.ts`
- Create: `lib/transit-rows.ts`, `lib/transit-rows.test.ts`

**Interfaces:**
- Consumes: `ExcessTransitItem` with `dispatchReceipt`, `dispatchedAt` (Task 1); `DispatchListItem`, `ArrivalListItem` (type-only imports from `@/lib/db`).
- Produces, in `lib/grouped-rows.ts`:
  - `GroupableItem = { event: string; store: string; productId: number; stockRow?: number }`
  - `rowKey` appends `|stock${stockRow}` when `stockRow` is set.
- Produces, in `lib/transit-rows.ts`:

```ts
export type StockMark = { stock: ExcessTransitItem; stockRow: number }
export type WithStock<T> = T & Partial<StockMark>

export function stockDispatchRow(x: ExcessTransitItem): DispatchListItem & StockMark
export function stockArrivalRow(x: ExcessTransitItem): ArrivalListItem & StockMark
export function mergeStockRows<T extends { event: string; store: string; productName: string }>(customers: T[], stock: T[]): T[]
export function stockSelKey(stockRow: number, parcel?: string): string   // "stock#12" | "stock#12|CJI-0412"
export function isStockKey(key: string): boolean
export function splitSelection<T>(rows: WithStock<T>[]): { customer: T[]; stock: ExcessTransitItem[] }
```

Field mapping (decided here so both pages agree):

| Row field | `stockDispatchRow` | `stockArrivalRow` |
|---|---|---|
| `event`, `store` | from `x` | from `x` |
| `productId` | `0` | `0` |
| `productName` | `x.items` | `x.items` |
| remaining | `totalUnits = x.pending` | `totalPending = x.pending` |
| of | `totalOriginal = x.unitBuy` | `totalBought = x.unitDispatch` |
| `orders` | `[]` | one entry: `{ id: 0, customer: "", unitBuy: x.unitDispatch, unitArrive: x.unitArrive, pending: x.pending, dispatchReceipt: x.dispatchReceipt, dispatchedAt: x.dispatchedAt }` |
| dispatch only | `customerCount: 0`, `orderIds: []` | — |
| marker | `stock: x`, `stockRow: x.rowNumber` | same |

The single `orders` entry on the arrival row is deliberate: the Receiving page's Receipt chips, its tracking-number search and its per-box projection all read `orders[].dispatchReceipt`, so the stock line gets all three with no new code.

`mergeStockRows` ordering (the signature does not determine it):
1. Start from `customers` in their given order.
2. For each stock row, in given order: if a row with the same `event`, same `store || "—"` and same `productName` is already in the list, insert directly after the **last** such row (so a second stock row for the product follows the first).
3. Otherwise, among rows with the same `event` and `store || "—"`, insert before the first whose `productName` sorts after it (`localeCompare`), else after the last of them.
4. If no row shares its event and store: after the last row of the same `event`; if the event is absent, at the end.

- [ ] **Step 1: Write the failing tests**

`lib/grouped-rows.test.ts`, add:

```ts
test("two stock lines and a customer line for one product stay three rows", () => {
  const items = [
    { event: "EV", store: "S", productId: 42 },
    { event: "EV", store: "S", productId: 0, stockRow: 7 },
    { event: "EV", store: "S", productId: 0, stockRow: 8 },
  ]
  const rows = buildRows(groupItems(items), new Set(), new Set())
  assert.equal(rows.filter((r) => r.type === "item").length, 3)
  const keys = new Set(rows.flatMap((r) => (r.type === "item" ? [rowKey(r.event, r.store, r.item)] : [])))
  assert.equal(keys.size, 3)
  assert.ok(spansMatchRows(rows))
})

test("a customer line's key is what it was before stock lines existed", () => {
  assert.equal(rowKey("EV", "S", { event: "EV", store: "S", productId: 42 }), "EV|S|EV|42")
})
```

`lib/transit-rows.test.ts` — with a local `x(over: Partial<ExcessTransitItem>)` factory defaulting to `{ rowNumber: 7, event: "EV", items: "Labubu Pink", store: "Popmart", reason: "overbuy", unitBuy: 2, unitDispatch: 2, unitArrive: 0, pending: 2, receipt: "", dispatchReceipt: "CJI-0412", dispatchedAt: "2026-12-20" }`, and `c(event, store, productName)` for a bare customer row, typed `{ event: string; store: string; productName: string; stockRow?: number }` so a stock row built by spreading it type-checks under `tsc`:

```ts
test("a stock line dressed for Dispatch carries its count and no orders", () => {
  const r = stockDispatchRow(x({ unitBuy: 5, unitDispatch: 3, pending: 2 }))
  assert.equal(r.productName, "Labubu Pink")
  assert.equal(r.totalUnits, 2)
  assert.equal(r.totalOriginal, 5)
  assert.deepEqual(r.orders, [])
  assert.deepEqual(r.orderIds, [])
  assert.equal(r.stockRow, 7)
})

test("a stock line dressed for Receiving carries its box where the page reads boxes", () => {
  const r = stockArrivalRow(x({ unitDispatch: 4, unitArrive: 1, pending: 3 }))
  assert.equal(r.totalPending, 3)
  assert.equal(r.totalBought, 4)
  assert.equal(r.orders.length, 1)
  assert.equal(r.orders[0].dispatchReceipt, "CJI-0412")
  assert.equal(r.orders[0].dispatchedAt, "2026-12-20")
  assert.equal(r.orders[0].pending, 3)
})

test("a stock line sits directly under the customer line for the same product", () => {
  const out = mergeStockRows(
    [c("EV", "Popmart", "Hirono"), c("EV", "Popmart", "Labubu Pink"), c("EV", "Popmart", "Molly")],
    [{ ...c("EV", "Popmart", "Labubu Pink"), stockRow: 7 }],
  )
  assert.deepEqual(out.map((r) => r.productName), ["Hirono", "Labubu Pink", "Labubu Pink", "Molly"])
  assert.equal((out[2] as { stockRow?: number }).stockRow, 7)
})

test("a second stock line for the product follows the first", () => {
  const out = mergeStockRows(
    [c("EV", "Popmart", "Labubu Pink"), c("EV", "Popmart", "Molly")],
    [{ ...c("EV", "Popmart", "Labubu Pink"), stockRow: 7 }, { ...c("EV", "Popmart", "Labubu Pink"), stockRow: 8 }],
  )
  assert.deepEqual(out.map((r) => (r as { stockRow?: number }).stockRow), [undefined, 7, 8, undefined])
})

test("stock with no customer line sorts by name inside its store", () => {
  const out = mergeStockRows(
    [c("EV", "Popmart", "Hirono"), c("EV", "Popmart", "Molly")],
    [c("EV", "Popmart", "Labubu Pink")],
  )
  assert.deepEqual(out.map((r) => r.productName), ["Hirono", "Labubu Pink", "Molly"])
})

test("stock whose name matches no product lands under its event's — store", () => {
  const out = mergeStockRows(
    [c("EV1", "Popmart", "Hirono"), c("EV2", "Miniso", "Pouch")],
    [c("EV1", "", "Mystery Box")],
  )
  assert.deepEqual(out.map((r) => r.productName), ["Hirono", "Mystery Box", "Pouch"])
})

test("stock on a trip with no customer lines goes last", () => {
  const out = mergeStockRows([c("EV1", "Popmart", "Hirono")], [c("EV9", "Popmart", "Labubu Pink")])
  assert.deepEqual(out.map((r) => r.event), ["EV1", "EV9"])
})

test("a stock key cannot be read as a customer key", () => {
  assert.equal(stockSelKey(12), "stock#12")
  assert.equal(stockSelKey(12, "CJI-0412"), "stock#12|CJI-0412")
  assert.ok(isStockKey(stockSelKey(12)))
  assert.ok(!isStockKey("POCN202603|12"))
})

test("a selection splits so no stock line reaches a customer save", () => {
  const stock = stockDispatchRow(x({}))
  const cust = { event: "EV", productName: "Labubu Pink" }
  const out = splitSelection([cust, stock])
  assert.deepEqual(out.customer, [cust])
  assert.deepEqual(out.stock.map((s) => s.rowNumber), [7])
})

test("only stock ticked leaves nothing for a customer-only action", () => {
  assert.equal(splitSelection([stockDispatchRow(x({}))]).customer.length, 0)
})
```

- [ ] **Step 2: Run them, see them fail**

Run: `npx tsx --test lib/grouped-rows.test.ts lib/transit-rows.test.ts`
Expected: FAIL — `./transit-rows` not found; the three-rows test counts 2.

- [ ] **Step 3: Implement** `rowKey` / `GroupableItem` in `lib/grouped-rows.ts`, then `lib/transit-rows.ts` per the Interfaces block. `lib/transit-rows.ts` imports types only (`import type`), so the test runs without a database.

- [ ] **Step 4: Run them, see them pass**

Run: `npx tsx --test lib/grouped-rows.test.ts lib/transit-rows.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/grouped-rows.ts lib/grouped-rows.test.ts lib/transit-rows.ts lib/transit-rows.test.ts
git commit -m "feat: a stock line can stand in the list as a row of its own"
```

---

### Task 3: The icon, and the popup on its own

**Files:**
- Create: `components/StockIcon.tsx`, `components/MarkStageModal.tsx`
- Modify: `components/OverbuyTransitList.tsx` (import the moved popup; deleted in Task 5)

**Interfaces:**
- Produces: `export default function StockIcon({ reason, size = 15 }: { reason: ExcessReason; size?: number })` — an inline `<span title=… aria-label=… role="img">` wrapping the spec's SVG, classes `inline-flex shrink-0 text-muted`. Label text: `` `Inventory · ${REASON_LABEL[reason]}` `` (`REASON_LABEL` from `@/app/dashboard/excess-purchase/ExcessTable`).
- Produces: `export default function MarkStageModal({ item, stage, onClose, onSuccess }: { item: ExcessTransitItem; stage: "dispatch" | "arrive"; onClose: () => void; onSuccess: () => void })` — the existing component moved verbatim, plus one line under the `{item.items} — {item.event}` paragraph: `<p className="text-xs text-muted">Inventory · {REASON_LABEL[item.reason]}</p>`.

- [ ] **Step 1: Create `StockIcon.tsx`** with the SVG from the spec (`viewBox="0 0 24 24"`, `strokeWidth="2"`, `rect x=2 y=3 w=20 h=5 rx=1`, `M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8`, `M10 12h4`), `width`/`height` = `size`.
- [ ] **Step 2: Move `MarkStageModal`** out of `OverbuyTransitList.tsx` into `components/MarkStageModal.tsx` (`"use client"`), add the reason line, and import it back into `OverbuyTransitList.tsx` so the pages still build.
- [ ] **Step 3: Verify**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add components/StockIcon.tsx components/MarkStageModal.tsx components/OverbuyTransitList.tsx
git commit -m "refactor: the stock popup and its icon stand on their own"
```

---

### Task 4: Dispatch List — one table

**Files:**
- Modify: `app/dashboard/dispatch-list/DispatchListClient.tsx`

**Interfaces:**
- Consumes: `stockDispatchRow`, `mergeStockRows`, `stockSelKey`, `isStockKey`, `splitSelection`, `WithStock` (Task 2); `StockIcon`, `MarkStageModal` (Task 3); `groupItems`, `buildRows`, `rowKey` from `@/lib/grouped-rows`.

No unit tests here — the page has no component harness; the logic it relies on is pinned in Task 2. Verification is `tsc`, the build, and the run-through in Task 6.

- [ ] **Step 1: One row list.** Add `type Row = WithStock<DispatchListItem>`. Add `const allRows = useMemo(() => mergeStockRows<Row>(items, excessPending.map(stockDispatchRow)), [items, excessPending])`. Point `filteredItems` and `selectedItems` at `allRows` instead of `items` (the existing search predicate is unchanged; `selectedItems` keeps resolving off the unfiltered list, as its comment says). Seed the phone's collapsed stores from both sources in `fetchItems`.
- [ ] **Step 2: Use the shared grouping.** Delete this file's local `groupItems`, `buildRows`, `RowDescriptor` and import them from `@/lib/grouped-rows` (the Receiving page already does). Desktop row `key` becomes `rowKey(row.event, row.store, row.item)`; the phone card `key` becomes the row's `selKey`.
- [ ] **Step 3: Selection key.** `selKey(item)` returns `stockSelKey(item.stockRow)` when `item.stockRow != null`, else today's `` `${event}|${productId}` ``.
- [ ] **Step 4: Render.** Remove the "CUSTOMER ORDER" title bar and the `<OverbuyTransitList>` element. In both the desktop cell and the phone card, render `<StockIcon reason={item.stock.reason} />` directly after the product name when `item.stock`. The row's action button: `item.stock ? setStockMarking(item.stock) : setDispatchingItem(item)` (new state `stockMarking: ExcessTransitItem | null`), rendering `<MarkStageModal stage="dispatch" …>` with `onSuccess` = close + `handleDispatchedSuccess()`.
- [ ] **Step 5: Bulk "Dispatched".** `ConfirmDispatchPanel` keeps taking `items: Row[]` for display and quantities (stock rows show the icon). On submit, `splitSelection`:
  - customer rows → today's per-event `POST /api/sheets/dispatch` payloads, unchanged;
  - each stock row with qty > 0 → `POST /api/sheets/excess-purchase/${rowNumber}/dispatch` with `{ qty: Math.min(qty, pending), receipt: tracking.trim() }`.

  A stock row's quantity input gets `max={pending}`. `onPartial` changes to `(succeededEvents: string[], succeededStockRows: number[]) => void`; the parent unticks customer keys by event as it does now — skipping keys where `isStockKey(key)` — and unticks `stockSelKey(row)` for each saved stock row. A failed stock save's error line reads `` `${items}: ${message}` ``.
- [ ] **Step 6: Bulk "Cancelled".** Pass `splitSelection(selectedItems).customer` to `ConfirmCancelPanel`, plus `skippedStock: number`; when `skippedStock > 0` the panel shows, under its warning: `{n} inventory line(s) left out — nothing to cancel or refund.` In the `SelectionActionBar` `actions` array, include the Cancelled action only when the customer part is non-empty.
- [ ] **Step 7: Verify**

Run: `npx tsc --noEmit && npm run build`
Expected: both succeed.

- [ ] **Step 8: Commit**

```bash
git add app/dashboard/dispatch-list/DispatchListClient.tsx
git commit -m "feat: stock rides in the dispatch list, found by the same search"
```

---

### Task 5: Receiving List — one table, and the old one goes

**Files:**
- Modify: `app/dashboard/arrival-list/ArrivalListClient.tsx`
- Delete: `components/OverbuyTransitList.tsx`

**Interfaces:**
- Consumes: `stockArrivalRow`, `mergeStockRows`, `stockSelKey`, `splitSelection`, `WithStock` (Task 2); `StockIcon`, `MarkStageModal` (Task 3); `getExcessArrivalPending` already route-filtered by the server (Task 1).

- [ ] **Step 1: One row list.** `type ArrivalRow = WithStock<ArrivalListItem> & { parcel?: string; parcelSentOn?: string }`. `allRows = mergeStockRows(items, excessPending.map(stockArrivalRow))`; `filteredItems` reads `allRows` instead of `items`. Nothing else in that memo changes: the search predicate and the per-box projection read `orders[].dispatchReceipt`, which the stock row carries. The projection's `{ ...item }` spread keeps `stock` / `stockRow`. Seed the phone's collapsed stores from both sources.
- [ ] **Step 2: Selection key.** `selKey` returns `stockSelKey(item.stockRow, item.parcel)` for a stock row.
- [ ] **Step 3: Render.** Remove the "CUSTOMER ORDER" title bar and `<OverbuyTransitList>`. `<StockIcon>` after the name on desktop (inside the existing `min-w-0` flex so the name still truncates and the icon does not) and on the phone card. Row action: stock → `MarkStageModal stage="arrive"` with `onSuccess` = close + `handleArrivedSuccess()`; customer → `ArriveModal` as now.
- [ ] **Step 4: Bulk "Received".** In `ConfirmReceivePanel`, split on submit: customer rows → today's `POST /api/sheets/arrival-list` targets, unchanged (cargo included); stock rows → `POST /api/sheets/excess-purchase/${rowNumber}/arrive` with `{ qty: Math.min(qty, pending) }`. `max={pending}` on a stock row's input. Succeeded keys returned to `onPartial` include each saved stock row's `selKey`. The "one delivery for everything ticked" cargo lookup considers customer rows only; if the selection is stock only, the cargo field is not shown.
- [ ] **Step 5: Bulk "Not Received".** `NotReceivedPanel` gets `splitSelection(selectedItems).customer` and `skippedStock`; same one-line note as Task 4 Step 6 with the wording `{n} inventory line(s) left out — close a short one from its own popup.` The action is offered only when the customer part is non-empty.
- [ ] **Step 6: Delete `components/OverbuyTransitList.tsx`** and its imports. Update the comment in `components/transit-columns.ts` that describes two stacked tables: one table per page now; `detail` is Receipt on Receiving.
- [ ] **Step 7: Verify**

Run: `npx tsc --noEmit && npm run build && npm test`
Expected: all succeed.

- [ ] **Step 8: Commit**

```bash
git add -A app/dashboard/arrival-list components
git commit -m "feat: stock rides in the receiving list, under its own box"
```

---

### Task 6: Run-through on the local database

**Files:** none (fixes found here go into the task that owns the code).

- [ ] **Step 1:** Start the app against the local database (`npm run dev`, port 3001; confirm `.env.development.local` is what it loaded). Find or create a product with customer orders **and** a spare-stock row in one event, bought and not dispatched.
- [ ] **Step 2: Dispatch.** Search the product name → two lines, the second with the grey box icon; hover says "Inventory · …". Tick both → Dispatched → one tracking number with an air prefix → both leave the list. In the database: the stock row's `dispatch_receipt` is that number and `dispatch_manifest` has a `source = 'surplus'` row for it.
- [ ] **Step 3: Dispatch, only stock ticked.** The bar offers Dispatched and not Cancelled. With one customer line added, Cancelled opens over the customer line only and says one inventory line is left out. Close without confirming.
- [ ] **Step 4: Receiving.** The air tab shows both lines under that box; the sea tab shows neither; All shows the tracking number with its clock on both. Tick both → Received → both leave.
- [ ] **Step 5: Failure path (Review Focus 4).** Tick a stock line on Dispatch, mark the same row dispatched from a second tab, then confirm the bulk panel in the first. Expected: the error names the product and the line stays ticked.
- [ ] **Step 6: Phone width.** Both pages at 390px: stock line inside its store group, icon after the name, checkbox and action button work.
- [ ] **Step 7:** `npm test` once more; commit any fixes with the task they belong to.
