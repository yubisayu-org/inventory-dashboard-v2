# Product Photos and the Chat Order Picture — Part 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A photo of a bag can be added under a store name, each product tapped onto it, and — for a chosen trip — shared to the seller with the number still to buy drawn on each colour; what was sent is remembered until the seller's invoice is typed in.

**Architecture:** Photos and their marks are their own tables; a mark points at an existing product, and a product sits on at most one photo. Numbers are never stored: they are `getShoppingList`'s "still to buy" minus what is in an open sent order. The seller's answer buys through the existing `markProductBought`. Images live in the private `wa-posts` bucket under a `product-photos/` prefix and are served by the app's own routes (stable URLs the browser can cache) rather than by signed URLs. The Shopping List page becomes two tabs; today's list is one of them, nearly untouched.

**Tech Stack:** Next.js 16 app router (read `node_modules/next/dist/docs/` before any route or page code), React 19, Tailwind v4, postgres-js on Supabase Postgres, sharp, `node:test` via `tsx` (`npm test`).

**Spec:** `docs/superpowers/specs/2026-12-29-wechat-order-pictures-design.md` — read it alongside this plan. This plan builds **"Part 1 — build now"** only; Parts 2–4 are not built, but nothing here may assume a photo has a mark, a product or a family.

## Global Constraints

- Work in this worktree (`.worktrees/wechat-order-pictures`, branch `feat/wechat-order-pictures`, from `origin/development`). It has no `node_modules` and no env file yet: run `npm ci`, and copy `.env.development.local` from the main checkout (it is git-ignored).
- Develop against `.env.development.local` (local DB). `.env.local` is LIVE PRODUCTION — never use it.
- Local migrations: `supabase migration up`. **Never** `supabase db reset`.
- The production migration is applied by the owner in the Supabase SQL editor; do not try to apply it.
- Every new route is owner-only: `requireSession()` then `requireOwner(session)`; writes run inside `withActor(session.user.email, tx => …)` or pass the actor on.
- `lib/storage.ts` and anything importing it stay server-side.
- Public roles (`invoice_reader`, `catalogue_public`) get no grant on anything new.
- Group Order and Catalogue Posts behave exactly as before. The rekap picture must come out unchanged (Task 4 pins it before touching it).
- A product is marked on at most one photo. A photo has one label: `chat` or `store`.
- Marks may share a spot (same `x` and `y`): sizes of one shoe. Marks sharing a spot must each carry a non-empty `tag`; a mark alone at its spot may have none.
- A number on a picture = `getShoppingList`'s remaining for that event and product, minus open sent quantities. No second way of counting.
- Tab names in the UI: **Store Order** and **Chat Order**. Buttons: **Add photos**, **Share**, **Sent to seller**, **Seller's answer**, **Move to Chat Order** / **Move to Store Order**.
- Nothing but the photo, number badges and "tag × number" lists is drawn on a shared picture.
- Opening a tab must not download full-size photos: lists use the small copy.
- No test command for types exists; use `npx tsc --noEmit`. There is no linter.
- Commit after each task in the repo's style (`feat: …` / `fix: …`, a sentence describing behaviour) with the trailer `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Review Focus

1. **A portrait iPhone photo (EXIF-rotated) or a HEIC** — it is stored upright as JPEG, so a tap in the browser and a badge on the server land on the same bag. (Tests in Task 2.)
2. **A seller's answer larger than what is still to buy** (a piece was bought on the Store Order line meanwhile, or an order was cancelled) — refused, naming the product; no excess purchase is created. (Test in Task 3.)
3. **Sent pressed when nothing is left to order, or a second time before the seller answers** — the first is refused; the second carries only orders that arrived since. (Tests in Task 3.)
4. **A product moved to another photo, or its photo relabelled, while its pieces are with the seller** — they still count as with the seller, and the answer still buys them. (Test in Task 3.)
5. **A mark at the very edge of the photo, and a count of two or three digits** — the badge stays wholly inside the picture and the number stays inside the badge. (Test in Task 4.)

---

### Task 1: Schema, photos and marks

**Files:**
- Create: `supabase/migrations/138_product_photos.sql`, `lib/db/product-photos.ts`
- Modify: `lib/db.ts` (re-export), `lib/db/catalog.ts` (`deleteProduct`), `app/api/sheets/products/[id]/route.ts` (DELETE handler)
- Test: `lib/db/product-photos.test.ts`

**Interfaces:**
- Produces tables:
  - `product_photos(id SERIAL PK, store TEXT NOT NULL DEFAULT '', label TEXT NOT NULL CHECK (label IN ('chat','store')), image_path TEXT NOT NULL, thumb_path TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ)`
  - `product_photo_marks(id SERIAL PK, photo_id INTEGER NOT NULL REFERENCES product_photos(id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT, point_x DOUBLE PRECISION NOT NULL CHECK (point_x BETWEEN 0 AND 1), point_y DOUBLE PRECISION NOT NULL CHECK (point_y BETWEEN 0 AND 1), tag TEXT NOT NULL DEFAULT '', created_at …, updated_at …, CONSTRAINT product_photo_marks_one_photo UNIQUE (product_id))`, index on `photo_id`; the FK is named `product_photo_marks_product_id_fkey`.
  - `chat_orders(id SERIAL PK, photo_id INTEGER NOT NULL REFERENCES product_photos(id) ON DELETE CASCADE, event TEXT NOT NULL REFERENCES events(name) ON UPDATE CASCADE, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), answered_at TIMESTAMPTZ, receipt TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '')`
  - `chat_order_lines(id SERIAL PK, chat_order_id INTEGER NOT NULL REFERENCES chat_orders(id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, qty_sent INTEGER NOT NULL CHECK (qty_sent > 0), qty_confirmed INTEGER CHECK (qty_confirmed >= 0), UNIQUE (chat_order_id, product_id))`, index on `(product_id)`.
  - Audit triggers on all four (drop-then-create, as in `137_product_families.sql`). No GRANT (019's default privileges cover the app role).
- Produces, from `lib/db/product-photos.ts`:

```ts
export type PhotoLabel = "chat" | "store"
export interface ProductPhoto { id: number; store: string; label: PhotoLabel; imagePath: string; thumbPath: string; width: number; height: number; createdAt: string }
export interface PhotoMark { photoId: number; productId: number; x: number; y: number; tag: string; updatedAt: string }
export class MarkTakenError extends Error { constructor(public photoId: number) }  // product already on another photo
export class PhotoBusyError extends Error {}      // photo has an open sent order
export class ProductMarkedError extends Error {}  // product delete refused
export class TagNeededError extends Error {}      // marks sharing a spot must all be tagged

export async function createPhoto(input: { store: string; label: PhotoLabel; imagePath: string; thumbPath: string; width: number; height: number; createdBy: string }, db?: DBExecutor): Promise<ProductPhoto>
export async function getPhoto(id: number, db?: DBExecutor): Promise<ProductPhoto | null>
export async function updatePhoto(id: number, patch: { label?: PhotoLabel; store?: string }, db?: DBExecutor): Promise<ProductPhoto>
export async function deletePhoto(id: number, db?: DBExecutor): Promise<{ imagePath: string; thumbPath: string }>
export async function setMark(input: { photoId: number; productId: number; x: number; y: number; tag?: string; move?: boolean }, db?: DBExecutor): Promise<PhotoMark>
/** Change a mark's tag only. Emptying it is refused with TagNeededError while another mark shares its spot. */
export async function setMarkTag(photoId: number, productId: number, tag: string, db?: DBExecutor): Promise<PhotoMark>
export async function removeMark(photoId: number, productId: number, db?: DBExecutor): Promise<void>
export async function getMarksByProduct(db?: DBExecutor): Promise<Record<number, PhotoMark>>
```

- [ ] **Step 1: Set the worktree up** — `npm ci`; copy `.env.development.local` from the main checkout; `npm test` passes before any change.
- [ ] **Step 2: Write the failing tests** in `lib/db/product-photos.test.ts` (pattern: `lib/db/product-families.test.ts` — unique `TAG`, clean up in `after`, `sql.end()`):
  - `test("a photo is stored with its store and label")` — `createPhoto` then `getPhoto` round-trips every field.
  - `test("a mark is moved by marking the same product again on the same photo")` — second `setMark` with new x/y leaves one row with the new point.
  - `test("a product on one photo is refused on a second")` — `setMark` on photo B rejects with `MarkTakenError` whose `photoId` is A's.
  - `test("with move, the product leaves the first photo")` — `setMark({ …, move: true })` leaves the only mark on B.
  - `test("a point outside the photo is refused")` — x `1.2` rejects.
  - `test("two sizes can share a spot when both are tagged")` — product A at (0.3, 0.4) tag `"37"`, product B at the same point tag `"38"`: two rows, same point.
  - `test("joining a spot without a tag is refused")` — B at A's point with no tag rejects with `TagNeededError`; so does B with a tag when A's tag is empty.
  - `test("a tag cannot be emptied while the spot is shared")` — `setMarkTag(photo, A, "")` rejects with `TagNeededError`; once B is removed it succeeds.
  - `test("a tag is trimmed and capped at 12 characters")`.
  - `test("moving a photo to the other label keeps its marks")` — `updatePhoto(id, { label: "store" })`.
  - `test("deleting a photo deletes its marks and returns its files")`.
  - `test("a photo with an unanswered sent order cannot be deleted")` — insert a `chat_orders` row with `answered_at NULL`; `deletePhoto` rejects with `PhotoBusyError`.
  - `test("a marked product cannot be deleted, and the error says why")` — `deleteProduct(id)` rejects with `ProductMarkedError` whose message is `"This product is marked on a photo. Remove its mark first."`; after `removeMark` it deletes.
  - `test("public roles cannot read the new tables")` — `has_table_privilege` is `false` for `catalogue_public` and `invoice_reader` on all four tables.
- [ ] **Step 3: Run** `npx tsx --env-file-if-exists=.env.development.local --test lib/db/product-photos.test.ts`. Expected: FAIL (relation does not exist).
- [ ] **Step 4: Write the migration** with a header comment in the repo's explanatory style, and apply it: `supabase migration up`.
- [ ] **Step 5: Implement `lib/db/product-photos.ts`** and re-export it from `lib/db.ts`. `setMark` upserts on `(product_id)` only when the existing row is on the same photo or `move` is true; "same spot" means equal `point_x` and `point_y` on the same photo, compared excluding the product being set; an omitted `tag` keeps the existing one when moving a mark, and is `''` for a new one.
- [ ] **Step 6: In `deleteProduct`**, catch the Postgres foreign-key error (`code === "23503"` and `constraint_name === "product_photo_marks_product_id_fkey"`) and throw `ProductMarkedError`; in the DELETE route, answer it with status 409 and its message instead of the generic 500.
- [ ] **Step 7: Run the file's tests, then `npm test`.** Expected: PASS.
- [ ] **Step 8: Commit** — `feat: a photo can hold marks that point at products`.

---

### Task 2: Preparing a photo for storage

**Files:**
- Create: `lib/product-photo-image.ts`
- Test: `lib/product-photo-image.test.ts`

**Interfaces:**
- Produces:

```ts
export const PHOTO_EDGE = 1800
export const PHOTO_QUALITY = 80
export const THUMB_EDGE = 480
export const THUMB_QUALITY = 70
/** Upright JPEGs: the copy marks are placed on, and the small one for lists. */
export async function prepareProductPhoto(input: Buffer): Promise<{ full: Buffer; thumb: Buffer; width: number; height: number }>
```

- [ ] **Step 1: Write the failing tests:**
  - `test("a sideways iPhone photo is stored upright")` — build a 400×200 JPEG with `sharp(...).withMetadata({ orientation: 6 })`; result `width === 200`, `height === 400`, and the `full` buffer's own metadata has no orientation other than 1/undefined.
  - `test("a HEIC becomes a JPEG")` — input `lib/claims/__fixtures__/shelf.heic`; `sharp(full).metadata().format === "jpeg"`.
  - `test("a large photo is shrunk to 1800 on its longer side")` — a 4000×3000 input gives `width === 1800`, `height === 1350`.
  - `test("a small photo is not enlarged")` — 800×600 stays 800×600.
  - `test("the small copy is at most 480 on its longer side")`.
  - `test("something that is not an image is refused")` — `Buffer.from("hello")` rejects.
- [ ] **Step 2: Run** the test file. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** with `decodable` from `lib/whatsapp/heic.ts`, then `sharp(decoded).rotate()` (bakes the EXIF orientation in), `resize({ width: EDGE, height: EDGE, fit: "inside", withoutEnlargement: true })`, `.jpeg({ quality })`. `width`/`height` are those of `full`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat: a product photo is stored upright, in two sizes`.

---

### Task 3: The numbers, Sent, and the seller's answer

**Files:**
- Create: `lib/chat-order-math.ts`, `lib/db/chat-orders.ts`
- Modify: `lib/db.ts` (re-export)
- Test: `lib/chat-order-math.test.ts`, `lib/db/chat-orders.test.ts`

**Interfaces:**
- Consumes: Task 1's tables and `ProductPhoto`/`PhotoLabel`; `getShoppingList(event)` and `markProductBought(data, actor, db?)` from `lib/db/shopping-list.ts`. The only change allowed there is the optional third parameter: given a transaction it reads the orders and writes inside it instead of opening its own; without it, it behaves exactly as before.
- Produces, from `lib/chat-order-math.ts` (no imports — the browser uses it too):

```ts
/** What a picture should ask for: still to buy, less what is already with the seller. Never negative. */
export function toOrder(pending: number, withSeller: number): number
export interface PhotoInfo { id: number; store: string; label: "chat" | "store"; width: number; height: number }
export interface BoardMark { productId: number; name: string; variantLabel: string | null; familyId: number | null; x: number; y: number; tag: string; v: string; pending: number; withSeller: number; toOrder: number }
/** One drawn thing per spot: a lone untagged mark is a number; anything else is lines of "tag × count". Counts of 0 are dropped, and a spot left with nothing is dropped. */
export interface Spot { x: number; y: number; number: number | null; lines: { tag: string; count: number }[] }
export function spotsOf(marks: { x: number; y: number; tag: string; count: number }[]): Spot[]
/** A size to pre-fill from a product: the last token of the label (else the name) when it looks like a size — one to three digits with an optional .5 or ½, or XXS…XXXL — else "". A longer number is a product code, not a size. */
export function guessTag(name: string, variantLabel: string | null): string
export interface BoardWarning { productId: number; name: string; pending: number }
export interface OpenSent { id: number; sentAt: string; lines: { productId: number; name: string; qtySent: number }[] }
export interface BoardPhoto { photo: PhotoInfo; marks: BoardMark[]; warnings: BoardWarning[]; openSent: OpenSent[]; toOrderTotal: number }
/** Stores A–Z; inside a store, photos with something to order first, then newest first. */
export function groupBoard(photos: BoardPhoto[]): { store: string; photos: BoardPhoto[] }[]
```

- Produces, from `lib/db/chat-orders.ts`:

```ts
export class NothingToSendError extends Error {}
export class AlreadyAnsweredError extends Error {}
export class AnswerTooLargeError extends Error {}   // message names the product and both numbers
/** `event` empty: no numbers (every pending is 0). */
export async function getBoard(event: string, filter?: { label?: PhotoLabel; photoId?: number }): Promise<BoardPhoto[]>
export async function markSent(photoId: number, event: string, actor: string): Promise<{ id: number }>
export async function undoSent(chatOrderId: number, actor: string): Promise<void>
export async function answerSent(chatOrderId: number, input: { confirmed: Record<number, number>; receipt: string }, actor: string): Promise<{ bought: Record<number, number> }>
/** Members of the families already marked on this photo that are on no photo yet. */
export async function familySuggestions(photoId: number): Promise<{ id: number; name: string; variantLabel: string | null }[]>
```

Rules the tests pin:
- `pending` for a product is `totalUnits` of its row in `getShoppingList(event)`, else 0.
- `withSeller` for an event and product is the sum of `qty_sent` over lines with `qty_confirmed IS NULL` in chat orders with `answered_at IS NULL` — across **all** photos, keyed by product — capped at `pending`.
- A warning is a product that shares a `family_id` with a product marked on this photo, is marked on **no** photo, and has `pending > 0`.
- `markSent` writes one line per mark on the photo with `toOrder > 0`, `qty_sent = toOrder`.
- `answerSent` needs a whole number for every line, `0 ≤ n ≤ qty_sent` and `n ≤` that product's `pending` now; it checks every line before writing anything. Then, in **one transaction**: per line `markProductBought(…, actor, tx)` (when `n > 0`) and `qty_confirmed = n`; last `answered_at` and `receipt`. If any purchase reports `excessUnits > 0` (something else bought the piece meanwhile) it throws `AnswerTooLargeError` and the whole answer rolls back. So an answer is all or nothing: a failure leaves no order bought, no line confirmed and no `excess_purchase` row, and saving again is safe.
- `undoSent` deletes the chat order; refused with `AlreadyAnsweredError` once it is answered or any line is confirmed.

- [ ] **Step 1: Write the failing tests** in `lib/chat-order-math.test.ts`: `spotsOf` — a lone untagged mark with count 3 gives `{ number: 3, lines: [] }`; two tagged marks at one point with counts 2 and 1 give `number: null` and lines `37 × 2`, `38 × 1` in tag order (numeric where both are numbers); a tagged mark alone gives one line, not a number; a count of 0 is dropped and a spot with only zeros is absent. `guessTag("Runner - Red 37", null) === "37"`, `guessTag("x", "Black 41.5") === "41.5"`, `guessTag("Tee", "Navy XL") === "XL"`, `guessTag("Moon Bag - Brown", "Brown") === ""`, `guessTag("Bag 10103", null) === ""`, `guessTag("Sneaker 245", null) === "245"`. And: `toOrder(9, 4) === 5`, `toOrder(3, 5) === 0`, `toOrder(0, 0) === 0`; `groupBoard` puts store "A" before "B", a photo with `toOrderTotal 0` after one with `7` in the same store, and newest first among equals.
- [ ] **Step 2: Write the failing tests** in `lib/db/chat-orders.test.ts`. Fixture in `before`: a test event (as `lib/whatsapp/render.test.ts` creates one), a family with a plain bag and three colours Red/Black/White, a customer, orders giving Red 3, Black 2, White 4 and plain 3 pending; one photo labelled `chat` with marks on the three colours.
  - `test("the numbers are the Shopping List's")` — `getBoard(event, { label: "chat" })` gives `pending`/`toOrder` 3, 2, 4 and `toOrderTotal 9`.
  - `test("orders on a family member marked on no photo are a warning")` — warnings is the plain bag with `pending 3`.
  - `test("a family spread over two photos warns on neither")` — mark the plain bag on a second photo; both photos' warnings are empty.
  - `test("with no event there are no numbers")` — `getBoard("")` gives every `pending 0`.
  - `test("sent pieces leave the picture")` — after `markSent`, `withSeller` 3/2/4, `toOrder` 0/0/0, `openSent[0].lines` 3/2/4.
  - `test("orders arriving after Sent show alone")` — add an order for Red 2; `toOrder` Red 2, others 0; a second `markSent` writes a single line, Red 2.
  - `test("Sent with nothing to order is refused")` — `NothingToSendError`.
  - `test("the seller's short answer buys what was confirmed and returns the rest")` — the owner's own case: sent 3/2/4, `answerSent` with 2/2/2 and receipt `"INV-1"`; orders' `unit_buy` sums are 2/2/2 with that receipt; the board then shows `toOrder` Red 1, Black 0, White 2 and no `openSent`.
  - `test("an answer above what is still to buy is refused and nothing is written")` — buy one Red through `markProductBought` first, then answer Red 3: `AnswerTooLargeError`, no `unit_buy` change, no `excess_purchase` row for the event, the order still open.
  - `test("an answer above what was sent is refused")`; `test("an answer missing a colour is refused")`.
  - `test("a product moved to another photo is still with the seller, and the answer still buys it")` — `setMark({ …, move: true })` between `markSent` and `answerSent`.
  - `test("Sent can be undone until it is answered")` — `undoSent` restores `toOrder`; after an answer it rejects with `AlreadyAnsweredError`.
  - `test("the family's unmarked colours are suggested")` — `familySuggestions` returns only members on no photo.
  Each test makes its own photo, products and orders (a small helper in the file), so none depends on what another left behind.
- [ ] **Step 3: Run both files.** Expected: FAIL (module not found).
- [ ] **Step 4: Implement** both modules; re-export `chat-orders` from `lib/db.ts`. `getBoard` calls `getShoppingList(event)` once and reads `totalUnits` by `productId` — do not write a second pending query.
- [ ] **Step 5: Run both files, then `npm test`.** Expected: PASS.
- [ ] **Step 6: Commit** — `feat: a picture asks only for what is not already with the seller`.

---

### Task 4: Drawing the order picture

**Files:**
- Create: `lib/photo-overlay.ts`, `lib/chat-order-picture.ts`, `lib/claims/__fixtures__/rekap-golden.jpg`
- Modify: `lib/whatsapp/render.ts` (`renderShoppingList` only)
- Test: `lib/whatsapp/render.test.ts` (one test added), `lib/chat-order-picture.test.ts`

**Interfaces:**
- Produces:

```ts
// lib/photo-overlay.ts — the part the rekap and the order picture share
/** `base` with an SVG overlay of `inner` composited over it, as a JPEG. */
export async function composeOverlay(base: Buffer, width: number, height: number, inner: string, quality: number): Promise<Buffer>

// lib/chat-order-picture.ts
export interface PictureMark { x: number; y: number; count: number; tag?: string }
/** Where a badge of radius r is drawn for a mark: its centre pulled inside the picture. */
export function badgeCentre(mark: { x: number; y: number }, width: number, height: number, r: number): { cx: number; cy: number }
/** The photo at its stored size with, per spot (`spotsOf`), a number badge or a "tag × count" list. JPEG. */
export async function renderOrderPicture(file: string, marks: PictureMark[]): Promise<Buffer>
/** A 160×160 JPEG cut around a mark, for a Shopping List line. */
export async function renderMarkCrop(file: string, x: number, y: number): Promise<Buffer>
```

Badge, fixed here: radius `r = max(22, round(min(width, height) * 0.045))`; circle fill `#dc2626`, stroke `#fff` of width `max(3, round(r * 0.14))`; the count in white, weight 700, `font-size = round(r * 1.15)` for one digit, `r * 0.95` for two, `r * 0.72` for three or more; no pill, no tick, one colour. A spot with lines is drawn as stacked rounded rectangles (fill `#dc2626`, white stroke as above, height `round(r * 1.1)`, 4 px apart), one per line, each reading `<tag> × <count>` in white, weight 700, `font-size = round(r * 0.72)`, wide enough for its text; the stack is centred on the spot and pulled inside the picture like a badge. The tag is XML-escaped. `renderMarkCrop` cuts a square of `0.28 ×` the shorter side, clamped inside the photo as `renderSlotCrop` clamps, with no ring.

- [ ] **Step 1: Pin the rekap before touching it.** Add to `lib/whatsapp/render.test.ts`: `test("the rekap picture is what it has always been")` — renders `populatedPost()`, decodes both it and `lib/claims/__fixtures__/rekap-golden.jpg` to raw RGB, and asserts same dimensions, a mean absolute difference per channel below `1.0`, and — because the badges are under 1% of the picture and a mean alone would let every badge change colour — that fewer than `50` pixels differ by more than `40` on any channel. When `RECORD_GOLDEN=1` is set it writes the fixture instead of asserting. Record once on the untouched code: `RECORD_GOLDEN=1 npx tsx --env-file-if-exists=.env.development.local --test lib/whatsapp/render.test.ts`, then run without the variable. Expected: PASS.
- [ ] **Step 2: Move the shared part.** Create `composeOverlay` from the last statements of `renderShoppingList` (the `<svg>` wrapper with its `<style>` font line, `composite`, `.jpeg`), and have `renderShoppingList` call it with quality `82`. Change nothing else in `render.ts`. Run `lib/whatsapp/render.test.ts`. Expected: PASS, golden included.
- [ ] **Step 3: Write the failing tests** in `lib/chat-order-picture.test.ts` (photo: `FIXTURES.original`, 1600×2133):
  - `test("the picture is the photo at its own size")` — 1600×2133, `jpeg`.
  - `test("a mark with nothing to order is not drawn")` — `renderOrderPicture(file, [{ x: .5, y: .5, count: 0 }])` equals, byte for byte, `renderOrderPicture(file, [])`.
  - `test("a mark with a count is drawn where it was placed")` — with `count: 3` at (0.5, 0.5), the pixel at the picture's centre differs from the no-marks render and is red-dominant or white (the digit).
  - `test("a badge at the edge stays inside the picture")` — `badgeCentre({ x: 0, y: 1 }, 1600, 2133, 72)` is `{ cx: ≥ 72, cy: ≤ 2133 − 72 }`; and for `{ x: .5, y: .5 }` it is the exact centre.
  - `test("a three-digit count still renders")` — `count: 120` does not throw and differs from `count: 1`.
  - `test("two sizes at one spot are a list, not two badges on top of each other")` — marks `{ x: .5, y: .5, count: 2, tag: "37" }` and `{ x: .5, y: .5, count: 1, tag: "38" }` render without throwing, differ from a single `count: 3` badge at that point, and differ from the same two marks with the tags swapped.
  - `test("a tag with markup in it cannot break the picture")` — tag `"<&>"` renders.
  - `test("the cut for a list line is 160 square")`; `test("a cut at the corner is still a full square")` — `(0, 0)`.
- [ ] **Step 4: Run.** Expected: FAIL (module not found).
- [ ] **Step 5: Implement** `lib/chat-order-picture.ts` on `composeOverlay` (quality `85`).
- [ ] **Step 6: Run the two test files, then `npm test`.** Expected: PASS.
- [ ] **Step 7: Commit** — `feat: the order picture is the photo with a number on each mark`.

---

### Task 5: Routes

**Files (all new, under `app/api/product-photos/`):**
- `route.ts` — `GET ?event=&label=` → `{ photos: BoardPhoto[] }`; `POST` multipart (`file`, `store`, `label`, optional `productId`) → `{ photo: PhotoInfo }`, one photo per request
- `[id]/route.ts` — `GET ?event=` → `{ photo: BoardPhoto, suggestions }`; `PATCH { label?, store? }`; `DELETE`
- `[id]/marks/route.ts` — `PUT { productId, x, y, tag?, move? }` → 200, or 409 `{ error, takenByPhotoId }` on `MarkTakenError`, or 400 with the message on `TagNeededError`; a `tag` is trimmed and one longer than 12 characters is a 400 (a list line must fit the picture)
- `[id]/marks/[productId]/route.ts` also takes `PATCH { tag }` (`setMarkTag`)
- `[id]/marks/[productId]/route.ts` — `DELETE`
- `[id]/image/route.ts` — `GET ?size=thumb|full` → JPEG
- `[id]/order-picture/route.ts` — `GET ?event=` → JPEG
- `[id]/sent/route.ts` — `POST { event }` → `{ id }`
- `sent/[chatOrderId]/route.ts` — `DELETE` (undo)
- `sent/[chatOrderId]/answer/route.ts` — `POST { confirmed, receipt }`
- `marks/route.ts` — `GET` → `{ marks: Record<number, { photoId: number; v: string }> }`
- `crop/[productId]/route.ts` — `GET` → JPEG

**Interfaces:**
- Consumes: everything Tasks 1–4 produce; `uploadPostImage`, `deletePostImage`, `WA_POSTS_BUCKET` from `lib/storage.ts`; `localPostImage` from `lib/whatsapp/post-image.ts` (downloads once to a disk cache and returns a file path — use it for every read of a stored image).
- Produces: the URLs above, which Tasks 6–9 call.

Decisions:
- Object keys: `product-photos/<randomUUID()>.jpg` and `product-photos/<same>-thumb.jpg`.
- `POST` with `productId`: `store` is taken from that product and the form's `store` ignored; no mark is made (the tap makes it). If the DB insert fails after upload, delete both objects.
- `DELETE` a photo: `deletePhoto` first, then `deletePostImage` for both keys; a storage failure is logged, not returned.
- `image` and `crop`: `Cache-Control: private, max-age=31536000, immutable` (a photo's pixels never change; a moved mark changes `v` in the crop's URL). `order-picture`: `Cache-Control: no-store`, `Content-Disposition: inline; filename="order-<id>.jpg"`.
- `crop` is cut from the **thumb** copy, `order-picture` is drawn on the **full** copy.
- `order-picture` without `event` → 400. `NothingToSendError` → 400, `AlreadyAnsweredError` → 409, `AnswerTooLargeError` → 400, `PhotoBusyError` → 409, each with the error's own message.
- Uploads over 25 MB or not `image/*` (HEIC/HEIF by extension when the type is empty) → 400.

- [ ] **Step 1: Read** the route-handler and dynamic-segment guides in `node_modules/next/dist/docs/` (per `AGENTS.md`), and `app/api/sheets/shopping-list/route.ts` plus `app/api/whatsapp/posts/[id]/rekap/route.ts` as the house pattern.
- [ ] **Step 2: Write the routes.** Each is auth, parse, one call into Tasks 1–4, map errors. No logic of its own.
- [ ] **Step 3: Verify.** `npx tsc --noEmit` passes. With `npm run dev` and an owner session, in the browser's console: upload one JPEG with `fetch` + `FormData`; `GET /api/product-photos` lists it; `PUT` a mark; `GET …/order-picture?event=<a local event>` shows the photo; a signed-out `curl -i` on any of them answers 401.
- [ ] **Step 4: Commit** — `feat: product photos can be added, marked and drawn over the API`.

---

### Task 6: Adding photos and marking them

**Files:**
- Create: `components/product-photos/AddPhotosSheet.tsx`, `components/product-photos/PhotoSheet.tsx`, `lib/photo-tap.ts`
- Test: `lib/photo-tap.test.ts`

**Interfaces:**
- Consumes: Task 5's routes; `components/ProductSearchPicker.tsx`; `hooks/useRememberedValue.ts`; `hooks/useSheetOptions.ts` (store names); `app/dashboard/catalogue-posts/ComposerProductStep.tsx` as the pattern for "choose, then tap".
- Produces:

```ts
// lib/photo-tap.ts
/** A tap inside an element's box, as a fraction of the box, clamped to 0…1. */
export function tapToPoint(clientX: number, clientY: number, box: { left: number; top: number; width: number; height: number }): { x: number; y: number }

// components
<AddPhotosSheet label={PhotoLabel} onAdded={(photos: PhotoInfo[]) => void} onClose={() => void} />
<PhotoSheet photoId={number} event={string} placingProductId={number | null} onChanged={() => void} onClose={() => void} />
```

- [ ] **Step 1: Write the failing tests** for `tapToPoint`: the box's centre is `(0.5, 0.5)`; its top-left `(0, 0)`; a tap left of or below the box clamps to `0` / `1`; a zero-width box returns `(0, 0)` rather than `NaN`.
- [ ] **Step 2: Run.** FAIL. **Step 3: Implement.** **Step 4: Run.** PASS.
- [ ] **Step 5: Build `AddPhotosSheet`.** A multiple file input (`accept="image/*,.heic,.heif"`), one store field with a datalist of existing store names that starts on `useRememberedValue("product-photos:store")` and remembers on a successful upload, and an upload that sends one request per file and shows `n of m`. A file that fails is named with its error and the rest carry on.
- [ ] **Step 6: Build `PhotoSheet`.** A full-screen sheet on the phone, a centred dialog from `md` up. It shows the full-size image with a dot per mark; a list of the marked products; **Add product** (the picker, its query starting from the photo's store and selected when the field takes focus, so that typing a name replaces it — the search matches the whole query as one phrase) and the family suggestions as one-tap chips; choosing one arms placing, and the next tap on the image `PUT`s the mark. Choosing an existing mark and tapping moves it; each mark has a remove button. A tap that lands within 28 px of an existing dot while placing joins that dot's spot (its exact `x`, `y`) instead of making a new one; joining asks for a tag for the product being placed and for the mark already there if it has none, and offers **Place separately**, which puts the mark exactly where she tapped as a spot of its own (the app turns pinch-zoom off, so two different products that sit close together need a way not to be joined). **Every** new placement, joined or alone, sends `tag: guessTag(name, variantLabel)` (moving a mark within its photo sends no tag, so one she edited is kept) — so "Ballet Shoes - Black 37" alone on its spot still reads "37 × 2" on the picture, while "Moon Bag - Brown" gets no tag and stays a plain number. Every mark in the list shows its tag in a small editable field (`PATCH`). A 409 on `PUT` asks "It is on another photo. Move it here?" and retries with `move: true`. A **Move to Chat Order / Move to Store Order** button, and **Delete photo** behind a confirm. When `placingProductId` is given, the sheet opens already armed for that product. Until the full-size image has loaded the sheet says "Loading the photo…" instead of asking for a tap, and a photo that failed to load says so in its own message that choosing a product does not clear. Leave a clearly bounded slot under the image for Task 7's order controls.
- [ ] **Step 7: Verify.** `npx tsc --noEmit`. Nothing mounts these yet; Task 7 does.
- [ ] **Step 8: Commit** — `feat: a photo's products are marked by choosing one and tapping where it sits`.

---

### Task 7: The two tabs, and Chat Order

**Files:**
- Create: `app/dashboard/shopping-list/ShoppingListTabs.tsx`, `components/product-photos/ChatOrderTab.tsx`, `components/product-photos/SellerAnswerForm.tsx`, `lib/share-pictures.ts`
- Modify: `app/dashboard/shopping-list/page.tsx` (render `ShoppingListTabs`), `app/dashboard/shopping-list/ShoppingListClient.tsx` (controlled event only), `components/product-photos/PhotoSheet.tsx` (fill the slot)

**Interfaces:**
- Consumes: Tasks 3, 5, 6; `components/EventSelect.tsx`.
- Produces:

```ts
// ShoppingListClient gains two optional props; without them it behaves as today
{ selectedEvent?: string; onSelectedEventChange?: (event: string) => void }

// lib/share-pictures.ts (browser only)
/** Fetches each URL and offers them to the share sheet as JPEG files. Returns object URLs to show for saving when sharing is unavailable or cancelled, else []. */
export async function sharePictures(pictures: { url: string; filename: string }[]): Promise<string[]>
```

- [ ] **Step 1: Read** the page/searchParams guide in `node_modules/next/dist/docs/`.
- [ ] **Step 2: `ShoppingListTabs`.** Two tabs, **Store Order** (default) and **Chat Order**, kept in the URL as `?tab=chat` so a link can open either; it owns the selected event and passes it to both. Store Order renders `ShoppingListClient` with the two new props. Make `ShoppingListClient` use the props when given, its own state when not — no other change in this task.
- [ ] **Step 3: `ChatOrderTab`.** The event picker (same component, same value); with no event chosen, the line "Choose a trip to see what to order." above the photos, which then show no numbers. Photos from `GET /api/product-photos?event=…&label=chat`, laid out with `groupBoard`: a store heading, then each photo as its **thumb** with what `spotsOf` returns laid over it by the page (absolutely positioned at `x`, `y`: a number, or the "tag × count" lines), `N to buy`, the per-colour line ("Brown 2 · Black 1" — `variantLabel`, else the name), the warnings ("3 pcs ordered on <name> — not on any photo"), any open sent order ("Waiting for seller — Red 3 · Black 2 · White 4"), and **Share**. A photo with `toOrderTotal 0` is dimmed with no Share; one with no marks says "Tap to mark". Tapping a photo opens `PhotoSheet`. **Add photos** opens `AddPhotosSheet` with `label="chat"`. A store with more than one photo to order gets **Share all**.
- [ ] **Step 4: Share.** `sharePictures` follows `app/katalog/[secret]/KatalogClient.tsx` (`navigator.canShare({ files })` then `navigator.share({ files })`, falling back to showing the pictures to be saved). The URL is `/api/product-photos/<id>/order-picture?event=…`.
- [ ] **Step 5: Sent and the seller's answer,** in `PhotoSheet`'s slot and reachable from the tab: after a share, **Sent to seller** (`POST …/sent`); an open sent order shows its lines, **Undo**, and **Seller's answer**, which opens `SellerAnswerForm` — one row per line with the quantity sent beside a number input that starts at it, a receipt field, **Save** (`POST …/answer`). A refusal shows the server's message and keeps the form.
- [ ] **Step 6: Verify in `npm run dev`** (owner, phone-width and desktop): the default tab looks and works exactly as before; `?tab=chat` opens Chat Order; add two photos under one store; mark three colours of a family that has local orders; numbers match the Store Order tab's remaining for the same trip; Share produces a JPEG with only the photo and badges; Sent moves the numbers to "Waiting for seller"; a short answer marks the confirmed pieces bought on the Store Order tab and returns the rest to the picture. `npx tsc --noEmit` and `npm test` pass.
- [ ] **Step 7: Commit** — `feat: the Shopping List has a Chat Order tab that draws what to order`.

---

### Task 7b: Sent records what the picture showed

Why: "Sent to seller" recorded the numbers at the moment it was pressed. An order that arrives between Share and Sent would be recorded as asked for although the seller never saw it, and the seller's answer form starts on the quantity sent — a quick Save would mark a piece bought that was never ordered.

**Files:**
- Modify: `lib/db/chat-orders.ts` (`markSent`), `app/api/product-photos/[id]/order-picture/route.ts`, `app/api/product-photos/[id]/sent/route.ts`, `lib/share-pictures.ts`, `components/product-photos/OrderControls.tsx`
- Test: `lib/db/chat-orders.test.ts`

**Interfaces:**

```ts
// lib/db/chat-orders.ts — the fourth parameter is new and optional; without it, behaviour is exactly as before
/** `shown`: what the shared picture asked for, by product id. Each line is recorded as the smaller of that and what is still to order now. */
export async function markSent(photoId: number, event: string, actor: string, shown?: Record<number, number>): Promise<{ id: number }>

// lib/share-pictures.ts — the return type changes
/** `toSave`: object URLs to show for saving when sharing is unavailable or cancelled, else []. `shown[i]`: what picture i asked for, by product id — `{}` when it was drawn with no numbers, `null` when the server did not say. */
export async function sharePictures(pictures: { url: string; filename: string }[]): Promise<{ toSave: string[]; shown: (Record<number, number> | null)[] }>
```

Decisions:
- `GET …/order-picture` adds the response header `X-Order-Shown`: a JSON object of product id → the count it drew, for the marks with a count above 0 (built from the same `board.marks` it draws from, so the header and the picture cannot disagree).
- `sharePictures` reads that header from each response it fetched (missing or unparsable → `null`; an empty object is a real answer: the picture had no numbers).
- `OrderControls` keeps, per photo, what its last share showed, and `POST …/sent` sends `{ event, shown }` for that photo. Only when it does not know what the picture showed (`null`, or no share in this visit) does it send no `shown`, and the server then behaves as before. A picture drawn with no numbers sends `shown: {}`, which the server answers with `NothingToSendError` — and such a picture offers no **Sent to seller** at all.
- `POST …/sent`: `shown`, when given, must be an object whose keys are product ids and whose values are whole numbers above 0; anything else is a 400 "The picture's numbers could not be read".
- `markSent` with `shown`: for each mark on the photo that has a line in `shown`, the quantity is `min(shown[productId], mark.toOrder)`; a result of 0 or less is left out; a product in `shown` that is not marked on this photo is ignored; if nothing is left, `NothingToSendError`. Marks with no line in `shown` are not sent at all, whatever their `toOrder` is now.

- [ ] **Step 1: Write the failing tests** in `lib/db/chat-orders.test.ts`:
  - `test("Sent records what the picture showed, not an order that arrived after it")` — a product with 3 to order; `markSent(photo, event, actor, { [id]: 2 })` records `qty_sent = 2`, and the board afterwards has `withSeller 2`, `toOrder 1`.
  - `test("a picture's number larger than what is left is cut to what is left")` — 3 to order, `shown` says 5 → `qty_sent = 3`.
  - `test("a product the picture did not show is not sent")` — two marked products each with pieces to order, `shown` names one → one line only; the other's `toOrder` is unchanged.
  - `test("a product that is not on this photo is ignored")` — `shown` names a product marked nowhere on the photo together with one that is → one line.
  - `test("nothing left of what the picture showed is nothing to send")` — `shown` names only a product whose `toOrder` is 0 now → `NothingToSendError`, and no `chat_orders` row.
  - The existing tests of `markSent` without `shown` pass unchanged.
- [ ] **Step 2: Run.** FAIL. **Step 3: Implement** `markSent`, the header, the route's parsing, `sharePictures`, and `OrderControls`. **Step 4: Run** the focused file, then `npx tsc --noEmit`, then `npm test` once. PASS.
- [ ] **Step 5: Commit** — `fix: Sent to seller records what the shared picture showed`.

---

### Task 8: Pictures on Store Order lines

**Files:**
- Modify: `app/dashboard/shopping-list/ShoppingListClient.tsx`

**Interfaces:**
- Consumes: `GET /api/product-photos/marks`, `GET /api/product-photos/crop/[productId]?v=`, `GET /api/product-photos?label=store`, `PhotoSheet`, `AddPhotosSheet`.

- [ ] **Step 1: Load the marks** once beside the list (a second request, never inside `getShoppingList` — the list's own query and payload do not change), and again after a photo sheet closes.
- [ ] **Step 2: Show the picture.** In both the desktop row's product cell and the phone card, a line whose `productId` is in the marks gets a 40 px rounded `<img loading="lazy" width height>` of its crop before the name. Lines without one are laid out exactly as today. Tapping it opens `PhotoSheet` for that photo with the list's event.
- [ ] **Step 3: Waiting.** A line whose product has pieces with a seller shows "n with seller" in the muted style the partial-bought figure uses. Take it from one `GET /api/product-photos?event=…` when an event is selected; with "All Events" it is not shown.
- [ ] **Step 4: Store photos.** In the toolbar, **Add photos** (opens `AddPhotosSheet` with `label="store"`); and, when any `store`-labelled photo has no marks, a link "n photos to mark" that lists them and opens `PhotoSheet`.
- [ ] **Step 5: Verify in `npm run dev`:** with no photos at all, the tab's layout and network requests are today's plus one small `marks` request; a marked product shows its picture on both layouts; the picture opens the photo; marking as bought and Out of stock work as before. `npx tsc --noEmit`.
- [ ] **Step 6: Commit** — `feat: a Shopping List line shows the item when it is on a photo`.

---

### Task 9: A photo from the product

**Files:**
- Create: `components/product-photos/ProductPhotoButton.tsx`
- Modify: `app/dashboard/products/ProductsPageClient.tsx` (`ProductActions`, `EditProductModal`, `handleMobileDelete`)

**Interfaces:**
- Consumes: Tasks 5–6.
- Produces: `<ProductPhotoButton productId={number} />` — a camera icon. If the product is on a photo it opens `PhotoSheet`. If not: pick one file, then two buttons **Chat Order** / **Store Order**, then `POST /api/product-photos` with `productId`, then `PhotoSheet` with `placingProductId` set, so the next tap places this product.

- [ ] **Step 1: Build the button**; it reads `GET /api/product-photos/marks` once per mount of the page (lift the fetch to `ProductsPageClient` and pass the map down, so a page of rows makes one request).
- [ ] **Step 2: Place it** in `ProductActions` (desktop row, beside Duplicate) and in `EditProductModal`'s action row (the one the phone reaches by tapping a card). The phone's card itself is not changed.
- [ ] **Step 3: The delete message.** Both delete handlers already show `json.error`; confirm a marked product now reads "This product is marked on a photo. Remove its mark first." on desktop and phone.
- [ ] **Step 4: Verify in `npm run dev`:** from a product with no photo — add, choose Chat Order, tap; it appears in the Chat Order tab under the product's store. From a product with a photo — the button opens it. The phone's product list still shows one plain card per product and no family tools. `npx tsc --noEmit`, `npm test`.
- [ ] **Step 5: Commit** — `feat: a photo can be added from the product it shows`.

---

### Task 10: Hand-over

**Files:**
- Modify: `docs/superpowers/specs/2026-12-29-wechat-order-pictures-design.md` (status line only)

- [ ] **Step 1: Run everything:** `npm test`, `npx tsc --noEmit`, `npm run build`. All pass.
- [ ] **Step 2: Walk the owner's own case once more in `npm run dev`,** end to end on a phone-width window: photo from the product → mark three colours → orders 3/2/4 → Share → Sent → answer 2/2/2 → picture shows 1 and 2 → Out of stock for one of them from the Store Order line still works.
- [ ] **Step 3: Set the spec's status** to "Part 1 built on `feat/wechat-order-pictures`; migration 138 not yet applied to production".
- [ ] **Step 4: Commit** — `docs: part 1 of chat order pictures is built`.
- [ ] **Step 5: Tell the owner, in plain words,** what to do before release: paste `supabase/migrations/138_product_photos.sql` into the Supabase SQL editor as `postgres`, then release as usual (push `development`, merge the PR to `main`). Do not push or open the PR unless she asks.
