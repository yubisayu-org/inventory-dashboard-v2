# Price by Photo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A photo can be added on the Products page before any product exists, waits for its price, and makes the plain product when the price is typed on it; Chat Order then lists only the photos that need the owner.

**Architecture:** A flag on the photo (`for_pricing`) and a link table (`product_photo_products`) carry everything; "waiting" and "priced" are read, never stored. One pure module holds the form's checks and the price (calling `calcAbroadPrice`), used by both the browser's preview and the server's save. The Chat Order board learns a photo's tied products, and a pure `needsHer` decides what the tab lists.

**Tech Stack:** Next.js 16 app router (read `node_modules/next/dist/docs/` before any Next-specific code), React 19, Tailwind v4, postgres-js tagged templates, `node:test` via `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-30-price-by-photo-design.md`

## Global Constraints

- Owner only: every new route calls `requireSession` then `requireOwner`.
- Develop against the local database only (`.env.development.local`); never reset it; the migration is applied locally with `psql -f` on that one file.
- `ProductsPageClient.tsx`: no change to the list, the add form or the edit modal. The tab switch lives in a new file around it.
- `AddPhotosSheet`, `uploadPhoto`, `POST /api/product-photos`, `getBoard`, `familySuggestions`: anything added is optional and defaults to today's behaviour.
- Pricing method is always `overseas` with a country; price from `calcAbroadPrice` with `roundTo = product_defaults.profit_margin_round_to`; the server never takes a price from the browser.
- Weight and margin are whole numbers; the price takes at most two decimals; margin 0…99.
- No grant to `invoice_reader` or `catalogue_public`.
- Copy: "Price by photo", "Product list", "Waiting for price", "Priced", "Save product", "Price another product on this photo", "Done", "Show n photos with nothing to buy".

## Review Focus

1. A bag just priced has no family: an order on it must bring its photo into Chat Order and offer it to place. (Task 3 tests)
2. The saved price must equal the form's preview and the Products form's price for the same inputs. (Task 1 tests, against `calcAbroadPrice` directly)
3. A name that exists in the store: tied instead of duplicated, refused when already tied elsewhere. (Task 1 tests)
4. A country without a rate, or none chosen: refused, never a product at price 0. (Task 1 tests)
5. Photos added from Chat Order with no mark must stay listed there; photos waiting for a price must not. (Task 3 tests)

---

### Task 1: Data — migration, the tie, the price

**Files:**
- Create: `supabase/migrations/140_price_by_photo.sql`, `lib/photo-pricing.ts`, `lib/photo-pricing.test.ts`, `lib/db/photo-pricing.ts`, `lib/db/photo-pricing.test.ts`
- Modify: `lib/db/product-photos.ts` (`ProductPhoto.forPricing`, `createPhoto` input `forPricing?: boolean`), `lib/chat-order-math.ts` (`PhotoInfo.forPricing: boolean`), `app/api/product-photos/http.ts` (`photoInfo`), `lib/db.ts` (export)

**Interfaces — produces:**

```ts
// lib/photo-pricing.ts (pure, browser-safe)
export interface PriceForm { name: string; valas: string; gram: string; profitPct: string; countryId: number | null }
export interface PriceInputs { name: string; valas: number; gram: number; profitPct: number; countryId: number }
export interface PriceStart { countryId: number | null; gram: number | null; profitPct: number; operationalFee: number; packingFee: number; roundTo: number }
export interface PricingCountry { id: number; name: string; currency: string; kurs: number; cargoPerKg: number }
/** The typed form as numbers, or which field is wrong and why. */
export function readPriceForm(form: PriceForm): { inputs: PriceInputs; errors: null } | { inputs: null; errors: Partial<Record<keyof PriceForm, string>> }
/** Rupiah price for these inputs; 0 when the country has no rate. */
export function photoPrice(inputs: Pick<PriceInputs, "valas" | "gram" | "profitPct">, country: Pick<PricingCountry, "kurs" | "cargoPerKg">, fees: Pick<PriceStart, "operationalFee" | "packingFee" | "roundTo">): number

// lib/db/photo-pricing.ts
export interface PricedProduct { id: number; name: string; price: number }
export interface PricingPhoto extends PhotoInfo { products: PricedProduct[] }
export class PriceRefusedError extends Error {}                    // 400
export class NameTakenError extends Error { existing: { id: number; name: string }; tiedElsewhere: boolean }   // 409
export class AlreadyTiedError extends Error {}                     // 409
export async function getPricingBoard(db?): Promise<{ waiting: PricingPhoto[]; priced: PricingPhoto[] }>
export async function getPricingPhoto(photoId: number, db?): Promise<PricingPhoto | null>
export async function getPricingCountries(db?): Promise<PricingCountry[]>     // kurs > 0 only
export async function pricingStart(store: string, db?): Promise<PriceStart>
export async function priceProductOnPhoto(photoId: number, inputs: PriceInputs, db): Promise<PricedProduct>
export async function tieProduct(photoId: number, productId: number, db): Promise<PricedProduct>
export async function untieProduct(photoId: number, productId: number, db?): Promise<void>
```

- [ ] Migration 140: `ALTER TABLE product_photos ADD COLUMN IF NOT EXISTS for_pricing BOOLEAN NOT NULL DEFAULT FALSE`; `CREATE TABLE IF NOT EXISTS product_photo_products (id SERIAL PK, photo_id → product_photos ON DELETE CASCADE, product_id → products ON DELETE CASCADE, created_at, CONSTRAINT product_photo_products_one_photo UNIQUE (product_id))`; index on `photo_id`; audit trigger; wrapped in BEGIN/COMMIT; header comment in the style of 138. Apply to the local database.
- [ ] Failing tests, `lib/photo-pricing.test.ts`: `readPriceForm` accepts `"198"`, `"198.5"`, `"198,5"`→ refused (comma), trims the name; refuses empty name, valas ≤ 0 or more than two decimals, gram not a whole number > 0, margin not a whole number 0…99, `countryId` null — each with its field named. `photoPrice` equals `calcAbroadPrice(...).price` for (198, 600 g, 30 %, kurs 2300, cargo 120000, fees 10000 + 0, roundTo 1000) and is 0 when `kurs` is 0.
- [ ] Implement `lib/photo-pricing.ts`; tests pass.
- [ ] Failing tests, `lib/db/photo-pricing.test.ts` (own TAG, own store name, cleans up in `after`): a for-pricing photo with no product and no mark is waiting; with a tied product it is priced and lists the product's current name and price; with a mark and no product it is in neither; a Chat Order photo (`forPricing` false) is in neither. `priceProductOnPhoto` stores method `overseas`, the country's `kurs` and `cargo_per_kg`, the start fees, price = `photoPrice`, and ties it, all in the caller's transaction (a throw after it leaves no product). A country without a rate → `PriceRefusedError`. Same name + store → `NameTakenError` with the existing id, `tiedElsewhere` true when that product is tied to another photo. `tieProduct` of a product tied elsewhere → `AlreadyTiedError`; of a product from another store → `PriceRefusedError`. Deleting the product puts the photo back in waiting. `pricingStart` reads the newest `overseas` product with a country in the exact store, else the defaults with `gram: null`.
- [ ] Implement `lib/db/photo-pricing.ts` and the `forPricing` additions; all tests pass; `npx tsc --noEmit` clean.
- [ ] Commit.

### Task 2: Routes

**Files:**
- Create: `app/api/product-photos/pricing/route.ts` (GET board + countries), `app/api/product-photos/[id]/price/route.ts` (GET photo + start, POST price or tie), `app/api/product-photos/[id]/price/[productId]/route.ts` (DELETE untie)
- Modify: `app/api/product-photos/route.ts` (POST reads `forPricing === "1"`), `lib/upload-product-photo.ts` (optional fourth argument `{ forPricing?: boolean }`)

- [ ] `GET /api/product-photos/pricing` → `{ waiting, priced, countries }`, `no-store`.
- [ ] `GET /api/product-photos/[id]/price` → `{ photo: PricingPhoto, start: PriceStart, countries }`; 404 when the photo is gone.
- [ ] `POST /api/product-photos/[id]/price` body `{ name, valas, gram, profitPct, countryId }` (strings as typed; the route runs `readPriceForm`) → `{ product }`; or `{ useExisting: productId }` → `{ product }`. 400 with `{ error, fields }` for a refused form; 409 with `{ error, existing, tiedElsewhere }` for a taken name; 409 for `AlreadyTiedError`. Inside `withActor`.
- [ ] `DELETE /api/product-photos/[id]/price/[productId]` → `{ success: true }`.
- [ ] `tsc` clean; commit.

### Task 3: Chat Order lists only what needs her

**Files:**
- Modify: `lib/db/chat-orders.ts` (`getBoard`: tied products per photo, warnings widened; `familySuggestions`: tied products and their families), `lib/chat-order-math.ts` (`BoardPhoto.tied: number`, `needsHer`), `components/product-photos/ChatOrderTab.tsx`
- Test: `lib/chat-order-math.test.ts`, `lib/db/chat-orders.test.ts`

**Interfaces — produces:**

```ts
// BoardPhoto gains: tied: number   — how many products are tied to it by pricing
export function needsHer(board: BoardPhoto): boolean
// toOrderTotal > 0 || openSent.length > 0 || warnings.length > 0
//   || (marks.length === 0 && !board.photo.forPricing)
```

- [ ] Failing tests: `needsHer` for each of the four kinds, false for a marked photo with nothing to buy, false for a for-pricing photo with no mark (waiting or priced). Board: a product tied to a photo, in no family, with a pending order on the event → that photo's `warnings` names it; once marked, no warning; `familySuggestions` offers the tied product itself and, when it has a family, the family's unmarked members (respecting `onlyToBuy`).
- [ ] Implement; `ChatOrderTab` splits each store's photos into needed and the rest, shows the rest only after "Show n photos with nothing to buy" (one toggle for the tab, off on every load; "Hide them" when on); a store with only hidden photos is not listed while hidden. The empty state when everything is hidden: "Nothing to order." with the toggle.
- [ ] Tests pass; `tsc` clean; commit.

### Task 4: The Products page tab and the price sheet

**Files:**
- Create: `app/dashboard/products/ProductsTabs.tsx`, `components/product-photos/PriceByPhotoTab.tsx`, `components/product-photos/PricePhotoSheet.tsx`
- Modify: `app/dashboard/products/page.tsx` (render `ProductsTabs` in `Suspense`), `components/product-photos/AddPhotosSheet.tsx` (optional `forPricing` prop: passes it to `uploadPhoto`, subtitle "To Price by photo")

- [ ] `ProductsTabs`: the Shopping List's tab bar pattern; `?tab=photos` opens Price by photo; default renders `ProductsPageClient` untouched.
- [ ] `PriceByPhotoTab`: loads `/api/product-photos/pricing`; "Add photos"; Waiting for price (count) grouped by store A–Z; Priced grouped the same with each product's name and `Rp` price under the card, 60 newest then "Show more"; the small-card grid of Chat Order; latest-load-wins as in `ChatOrderTab`.
- [ ] `PricePhotoSheet`: the photo whole; products already priced on it (name, price, "Remove from this photo"); the form (code/name, price + currency select, weight, margin), live selling price from `photoPrice`, the faint fees line, field errors from `readPriceForm` and from the server; on a taken name the offer "Use the existing “…” for this photo" (absent when `tiedElsewhere`); after a save: what was made, "Price another product on this photo", "Done"; "Delete photo" with a confirm. Inputs `text-base` on a phone, `inputMode` decimal/numeric.
- [ ] `tsc` clean; `next build` passes; commit.

### Task 5: Check, review, hand over

- [ ] `npm test`, `npx tsc --noEmit`, `next build`.
- [ ] Signed-in HTTP run on the local copy: extend `smoke-http.ts` with the pricing routes (waiting → price → priced → name taken → use existing refused when tied → untie → delete), cleaning up its products and photos.
- [ ] Real browser (headless Chrome) on the local copy: the tab at computer and phone sizes; price one photo through the form; the photo appears in Chat Order only after an order exists on its product.
- [ ] One independent review of the whole branch on the most capable model; fix what it finds.
- [ ] Report to the owner: what was built, what was checked, what was not; migration 140 must be applied to production before release.
