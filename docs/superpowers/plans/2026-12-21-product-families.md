# Product Families + Bulk Reprice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Link colour/size variants into product families with a per-variant label, and reprice or set a new store price for a family or any selection in one action, with a preview.

**Architecture:** A `product_families` table plus `products.family_id` / `products.variant_label`; every variant stays a full product row. The edit modal's "what does a save send" logic moves into one import-free builder that both the modal and a new server-side bulk engine use, and the PUT handler's "body → stored row" logic moves into one server function both use, so a bulk Reprice is a manual save by construction. The Products page groups rows by family (a family is one row for paging) and adds the selection bar, Link dialog and preview dialogs.

**Tech Stack:** Next.js 16 (app router, read `node_modules/next/dist/docs/` before route/page code), React, Tailwind v4, postgres-js, Supabase Postgres, `node:test` via `tsx` (`npm test`).

**Spec:** `docs/superpowers/specs/2026-12-21-product-families-design.md` — read it alongside this plan. Agreed mockup: `.superpowers/brainstorm/51554-1797841483/content/final-design-dashboard.html` in the main checkout.

## Global Constraints

- Work in this worktree (`.worktrees/product-families`, branch `feat/product-families`, from `origin/development`).
- Develop against `.env.development.local` (local DB). `.env.local` is LIVE PRODUCTION — never use it.
- Local migrations: `supabase migration up`. **Never** `supabase db reset`.
- Prod migrations are applied by the owner in the Supabase SQL editor; do not try to apply them.
- Owner-only routes: `requireSession()` + `requireOwner(session)`, writes inside `withActor(session.user.email, tx => …)`.
- Orders' `unit_price` is never written by anything in this plan.
- Public roles (`invoice_reader`, `catalogue_public`) get no grant on anything new.
- A bulk Reprice must give exactly what opening the edit modal and pressing Save gives.
- "Select all matching" batch cap: **1000** products; above it, refuse with a message, never apply partially.
- UI copy uses the dashboard's terms: Profit Margin, Markup, Flat Fee, Rate, Tier Rate, Target Price, Valas, Store.
- Reuse `components/SelectionActionBar.tsx` and `components/DataGrid.tsx` (`renderExpandedRow`, `canExpandRow`, controlled `rowSelection`); do not fork them.
- Commit after each task with the repo's message style (`feat: …` / `fix: …`, sentence describing behaviour) and the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A product edited between preview and confirm** — Confirm recomputes from the row as it is now; the preview is never replayed. (Test in Task 5.)
2. **Set store price with an empty, zero, negative or non-numeric valas** — refused with a message, nothing written. The input accepts the same formats as the edit modal's Valas field (decimals allowed: EUR 145.5). (Test in Task 5.)
3. **The last variant leaving a family** (unlink or product delete) — the empty family is deleted, so the same family name can be linked again later without a UNIQUE clash. (Test in Task 3.)
4. **Searching by the family name** ("le pliage") when variant names don't contain it — the family and its variants are found. (Test in Task 4.)
5. **"Select all matching" over 1000 products** — clear refusal naming the count; nothing written. (Test in Task 5.)

---

### Task 1: Schema, types and reads

**Files:**
- Create: `supabase/migrations/137_product_families.sql`
- Modify: `lib/db/types.ts` (`ProductRow`), `lib/db/catalog.ts` (`mapProductRow`, `getProduct`, `getProducts`, `getProductsPaginated` select lists)
- Test: `lib/db/product-families.test.ts`

**Interfaces:**
- Produces: table `product_families(id SERIAL PK, name TEXT NOT NULL, store TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ, UNIQUE(name, store))`; `products.family_id INTEGER NULL REFERENCES product_families(id) ON DELETE SET NULL` (indexed `idx_products_family_id`); `products.variant_label TEXT NULL`; audit trigger `audit_product_families` (drop-then-create idiom from `051_pricing_brackets.sql:141-153`).
- Produces: `ProductRow.familyId: number | null`, `ProductRow.variantLabel: string | null`.

- [ ] **Step 1: Write the failing tests** in `lib/db/product-families.test.ts` (pattern: `lib/db/variant.test.ts`, unique `TAG`, clean up in `after`):
  - `test("a product can carry a family and a label")` — insert a family and a product with `family_id`/`variant_label`; `getProduct(id)` returns `familyId === famId`, `variantLabel === "Black"`.
  - `test("deleting a family leaves its products, unlinked")` — delete the family row; product still exists with `family_id IS NULL`.
  - `test("public roles cannot read families or the new columns")` — `has_table_privilege('catalogue_public','product_families','SELECT')` and the same for `invoice_reader` are `false`; `has_column_privilege(<role>,'products','family_id','SELECT')` and `'variant_label'` are `false` for both roles.
- [ ] **Step 2: Run** `npm test` (or `npx tsx --env-file-if-exists=.env.development.local --test lib/db/product-families.test.ts`). Expected: FAIL (relation/column does not exist).
- [ ] **Step 3: Write the migration** (header comment in the repo's explanatory style; no grants — `019`'s default privileges cover the app role; public roles hold column-level grants on `products` per `059`/`099`, so they stay blind). Apply locally: `supabase migration up`.
- [ ] **Step 4: Add the two fields** to `ProductRow` and select `p.family_id, p.variant_label` in every products select in `catalog.ts`; map in `mapProductRow` (`?? null`).
- [ ] **Step 5: Run tests.** Expected: PASS, and the whole suite still passes.
- [ ] **Step 6: Commit** — `feat: a product can belong to a family and carry a variant label`.

---

### Task 2: One save body, one save path

**Files:**
- Create: `lib/product-save-body.ts`, `lib/product-save-body.test.ts`, `lib/product-save-server.ts`
- Modify: `app/dashboard/products/ProductsPageClient.tsx` (`EditProductModal.handleSave`, ~2576), `app/api/sheets/products/[id]/route.ts` (`PUT`)
- Test: `lib/product-save-body.test.ts`, `lib/db/product-families.test.ts` (store guard)

**Interfaces:**
- Produces (`lib/product-save-body.ts`, imports only from `./pricing` and `./tier-fee`):
  ```ts
  export interface SaveDraft {
    name: string; store: string; method: PricingMethod; countryId: number | null
    valas: number; gram: number; profitPct: number; opFee: number; packFee: number
    flatFeeMode: FlatFeeMode; cost: number; profitFixed: number; price: number
  }
  export interface SaveContext {
    row: Pick<ProductRow, "countryId" | "kurs" | "cargoPerKg">
    country: { kurs: number; cargoPerKg: number } | null   // the DRAFT's country
    profitMarginRoundTo: number
  }
  export function draftFromRow(row: ProductRow): SaveDraft
  export function buildProductSaveBody(draft: SaveDraft, ctx: SaveContext): Record<string, unknown>
  ```
  The body is field-for-field what `handleSave` sends today (`ProductsPageClient.tsx` ~2580–2616), including `tierKursCostRate` (keep `row.kurs` for both Rate methods unless the country changed). `price`: `calcAbroadPrice(...).price` with `profitMarginRoundTo` for `overseas`; `ceilTo(calcRupiahFeePrice(cost, profitFixed), RUPIAH_TIER_FEE_ROUND_TO)` for rupiah `tier_fee`; `draft.price` for `target_price`; for the server-authoritative methods, the same client formula the modal's `editCalc` uses (the server ignores it, but keep the modal's body unchanged).
- Produces (`lib/product-save-server.ts`):
  ```ts
  export type ProductUpdate = Parameters<typeof updateProduct>[1]
  export class FamilyStoreError extends Error {}
  export async function resolveProductUpdate(id: number, body: Record<string, unknown>, tx: DBExecutor): Promise<ProductUpdate>
  export async function saveProduct(id: number, body: Record<string, unknown>, tx: DBExecutor): Promise<void>
  ```
  `resolveProductUpdate` is the PUT handler's current logic (`route.ts` ~79–150: keep-if-absent rules, `computeProductPrice`, the `|| 0` coercions) returning the record instead of writing it. `saveProduct` = resolve, then refuse with `FamilyStoreError("<label or name> belongs to the family \"<family>\" (<store>). Unlink it first, or change the store for the whole family from the family's ⋯ menu.")` when the product has a `family_id` and the new `store` differs from the family's, then `updateProduct`.

- [ ] **Step 1: Write failing unit tests** in `lib/product-save-body.test.ts`:
  - `overseas reprice picks up the country's new rate` — row `{countryId:1, kurs:105, cargoPerKg:150000, valas:16500, gram:900, profitPct:20, operationalFee:5000, packingFee:5000}`, country `{kurs:110, cargoPerKg:150000}`, roundTo 5000 → `body.kurs === 110`, `body.price === calcAbroadPrice({valas:16500,kurs:110,gram:900,cargoPerKg:150000,profitPct:20,operationalFee:5000,packingFee:5000,roundTo:5000}).price`.
  - `a Rate product keeps its own cost rate` — `tier_kurs` and `flat_kurs` rows with `kurs:105`, country `kurs:110`, same countryId → `body.kurs === 105`, `body.cargoPerKg === country.cargoPerKg`.
  - `a Rate product moved to another country takes that country's rate` — draft `countryId` ≠ row's → `body.kurs === country.kurs`.
  - `valas-mode Tier Fee sends its saved fee` — `body.profitFixed === row.profitFixed`.
  - `rupiah Tier Fee rounds to 1000` — `cost:101200, profitFixed:15000` → `body.price === 117000`.
  - `Target Price sends its typed price` — `body.price === row.price`.
  - `a rupiah row sends no valas, rate or freight` — `countryId:null` → `valas 0, kurs 0, cargoPerKg 0`.
- [ ] **Step 2: Run them.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement `lib/product-save-body.ts`**; switch `handleSave` to `buildProductSaveBody(<draft as numbers>, { row, country: draftCountry ?? null, profitMarginRoundTo: productDefaults?.profitMarginRoundTo ?? DEFAULT_PRODUCT_DEFAULTS.profitMarginRoundTo })`. The optimistic `onSave` patch keeps reading `editCalc` as today.
- [ ] **Step 4: Implement `lib/product-save-server.ts`**; PUT becomes `withActor(…, tx => saveProduct(id, body, tx))`, mapping `PricingInputError` → 400 (as today) and `FamilyStoreError` → 409 with its message.
- [ ] **Step 5: Add DB tests** to `lib/db/product-families.test.ts`: `a variant's store cannot change on its own` (`saveProduct` with a new store on a family member rejects with `FamilyStoreError`; row unchanged) and `a product outside a family can change store` (succeeds).
- [ ] **Step 6: Run the full suite.** Expected: PASS.
- [ ] **Step 7: Manual check** with `npm run dev` on the local DB: edit and save one product of each pricing method through the modal; the stored row matches what it did before the change (compare with a `SELECT` before/after).
- [ ] **Step 8: Commit** — `refactor: the edit modal and the products PUT build a save from one place`.

---

### Task 3: Family operations

**Files:**
- Create: `lib/db/product-families.ts`, `lib/family-labels.ts`, `lib/family-labels.test.ts`
- Modify: `lib/db.ts` (export), `lib/db/catalog.ts` (`deleteProduct` cleans up an emptied family)
- Test: `lib/db/product-families.test.ts`, `lib/family-labels.test.ts`

**Interfaces:**
- Produces (`lib/family-labels.ts`, pure): `suggestFamily(names: string[]): { familyName: string; labels: string[] }` — longest common prefix **by whole words**, trimmed; each label = the rest of its name, trimmed; a name with nothing left gets its full name.
- Produces (`lib/db/product-families.ts`, all take `db: DBExecutor`):
  ```ts
  export class FamilyError extends Error {}
  export interface FamilySummary { id: number; name: string; store: string; memberIds: number[] }
  export async function linkAsVariants(input: { name: string; members: { id: number; label: string }[] }, db): Promise<FamilySummary>
  export async function updateFamily(id: number, patch: { name?: string; store?: string }, db): Promise<void>
  export async function unlinkFromFamily(productId: number, db): Promise<void>
  export async function deleteFamily(id: number, db): Promise<void>
  export async function setVariantLabel(productId: number, label: string | null, db): Promise<void>
  ```
  `linkAsVariants`: ≥2 members; all members share one store else `FamilyError("Variants must share one store: Longchamp ×4, Longchamp Paris ×1.")` (count per store, most first); if members span >1 existing family, `FamilyError` naming them; if exactly one member is already in a family, the others join it (its name is kept, `input.name` ignored); otherwise create the family with the members' store. `updateFamily` with `store` sets `product_families.store` and every member's `products.store` in one statement pair. `unlinkFromFamily` / `deleteProduct` / `deleteFamily`: a family left with 0 members is deleted.

- [ ] **Step 1: Write failing tests.** `lib/family-labels.test.ts`: `["Le Pliage Medium Black","Le Pliage Medium Navy"]` → `{familyName:"Le Pliage Medium", labels:["Black","Navy"]}`; `["Onitsuka Mexico 66 Yellow 23","Onitsuka Mexico 66 White 24"]` → labels `["Yellow 23","White 24"]`; word boundary: `["Tee Black","Teeshirt Navy"]` → familyName `""`, labels are the full names. DB tests: `linking 5 products makes one family with their labels`; `linking across stores is refused with the per-store count`; `linking a new colour to an existing family joins it`; `products from two families cannot be linked`; `changing the family's store moves every variant`; **`the last variant leaving deletes the family, and the name can be linked again`** (unlink both → family gone → `linkAsVariants` with the same name succeeds) — Review Focus 3; same for `deleteProduct` of the last member.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** both modules and the `deleteProduct` cleanup.
- [ ] **Step 4: Run the full suite.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat: products can be linked as variants of one family`.

---

### Task 4: Products list grouped by family, and the shared filter

**Files:**
- Modify: `lib/db/catalog.ts` (`getProductsPaginated`), `app/api/sheets/products/route.ts` (GET passes through)
- Test: `lib/db/products-grouped.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ProductFilters { search?: string; name?: string; store?: string; type?: string; country?: string; valas?: "filled" | "blank"; gram?: "filled" | "blank" }
  export function buildProductWhere(f: ProductFilters): { where: string; params: (string | number)[] }   // the existing conditions, verbatim, plus: search/name also match lower(f.name)
  export async function getProductIdsMatching(f: ProductFilters, cap: number, db?): Promise<{ ids: number[]; total: number }>
  export interface FamilyMeta { id: number; name: string; store: string; memberIds: number[]; variantCount: number; minPrice: number; maxPrice: number }
  // PaginatedProducts gains:
  families: Record<number, FamilyMeta>   // every family with ≥1 row on this page
  productCount: number                    // matching PRODUCTS (for "select all N matching"); -1 with skipCount
  // totalCount / totalPages now count TOP-LEVEL rows: a family = 1, an unlinked product = 1
  ```
  Query shape: matched products (the WHERE, joined `LEFT JOIN product_families f ON f.id = p.family_id`) → group key `COALESCE('f' || p.family_id, 'p' || p.id)` → order groups by `MIN(sortCol)` for ASC / `MAX(sortCol)` for DESC, then `MIN(p.id)` → LIMIT/OFFSET over groups → return all *matching* products of the page's groups, ordered within a family by `variant_label NULLS LAST, name`. `memberIds`, `variantCount`, `minPrice`, `maxPrice` are over **all** members, matching or not.

- [ ] **Step 1: Write failing tests** (seed a unique store `TAG`): `a family is one row for paging` (family of 3 + 2 loose products, `pageSize: 2` → `totalCount 3`, page 1 holds the family's 3 rows); `a search returns only the matching variants but the family's full member list` ("yellow" → 3 rows, `families[id].memberIds.length === 6`, `productCount === 3`); **`searching by the family name finds its variants`** (variant names without the family words) — Review Focus 4; `getProductIdsMatching returns ids and the true total past the cap`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**; keep the existing type-filter comments with the code.
- [ ] **Step 4: Run the full suite.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat: the products list pages by family`.

---

### Task 5: The bulk price engine

**Files:**
- Create: `lib/db/bulk-price.ts`, `app/api/sheets/products/bulk-price/route.ts`
- Test: `lib/db/bulk-price.test.ts`

**Interfaces:**
- Consumes: `draftFromRow`, `buildProductSaveBody` (Task 2), `resolveProductUpdate` (Task 2), `getProductIdsMatching` (Task 4), `getCountries`, `getProductDefaults`, `updateProduct`.
- Produces:
  ```ts
  export type BulkTarget = { familyId: number } | { ids: number[] } | { filters: ProductFilters }
  export type BulkStatus = "price_changed" | "updated" | "unchanged" | "skipped" | "excluded"
  export interface BulkPriceRow { id: number; name: string; variantLabel: string | null; pricingMethod: PricingMethod; priceBefore: number; priceAfter: number; costBefore: number; costAfter: number; status: BulkStatus; reason?: string }
  export interface BulkPriceResult { rows: BulkPriceRow[]; totals: Record<BulkStatus, number>; currency: string | null }
  export class BulkPriceError extends Error {}
  export async function runBulkPrice(opts: { action: "reprice" | "set_valas"; valas?: number; target: BulkTarget; excludeIds?: number[]; dryRun: boolean }, tx: DBExecutor): Promise<BulkPriceResult>
  ```
  Per product, in one transaction: `body = buildProductSaveBody({ ...draftFromRow(row), ...(set_valas ? { valas } : {}) }, { row, country: countries[row.countryId] ?? null, profitMarginRoundTo })` → `resolveProductUpdate(row.id, body, tx)` → compare with the stored row: `price` differs → `price_changed`; else any of `valas, kurs, cargoPerKg, cost, profitFixed, tieredKurs` differs → `updated`; else `unchanged`. Skipped (same in dry run and apply, never an error): `PricingInputError` (reason = its message), and for `set_valas` a row with no country (`"No country, so no store price in a foreign currency"`). `excludeIds` → `excluded`, not computed. Writes (`dryRun:false`) only `price_changed`/`updated` rows via `updateProduct`; any other thrown error aborts the transaction and is rethrown as `BulkPriceError("<name>: <message>")`. Refusals (`BulkPriceError`, nothing written): target resolves to >1000 products (`"214… is more than 1000 products; narrow the filter"` with the real count); `set_valas` with valas missing, non-finite or ≤0; `set_valas` whose non-skipped rows span more than one currency (`"Pick one country: this selection has EUR and JPY"`). `currency` = the single currency of the priced rows, else null.
- Route `POST /api/sheets/products/bulk-price`, body `{ action, valas?, target, excludeIds?, dryRun }` → `withActor(email, tx => runBulkPrice(…, tx))` → `200 BulkPriceResult`; `BulkPriceError` → 400 `{ error }`. Read the route-handler guide in `node_modules/next/dist/docs/01-app/` first.

- [ ] **Step 1: Write failing tests** in `lib/db/bulk-price.test.ts` (seed one country with a known `kurs`, products of every method, with and without a country):
  - `reprice writes what a manual save writes, for every method` — seed each product as a **twin pair** (same inputs, names `… A` / `… B`); then change the country's `kurs` and `cargo_per_kg` and `product_defaults.profit_margin_round_to`; save twin B through `saveProduct(idB, buildProductSaveBody(draftFromRow(rowB), ctx), tx)` (what the modal's Save sends), bulk-apply Reprice to twin A; every stored column except `id, name, created_at, updated_at` is equal between A and B.
  - `reprice picks up a new country rate for Profit Margin` — independent check: the `overseas` twin's new price `=== calcAbroadPrice({...stored inputs, kurs: newKurs, cargoPerKg: newCargo, roundTo: newRoundTo}).price`.
  - `a Rate product keeps its cost rate on reprice` — `tier_kurs` row's stored `kurs` unchanged after apply.
  - `dry run writes nothing` — rows identical before/after.
  - `set store price moves valas and price for the family, minus the excluded one` — family of 5, exclude one → 4 updated with new valas, excluded row untouched, `totals.excluded === 1`.
  - **`confirm recomputes from the row as it is now`** — dry run, then change one row's `gram`, then apply → stored price reflects the new gram — Review Focus 1.
  - **`set store price refuses empty, zero, negative and NaN valas`** — each throws `BulkPriceError`, nothing written — Review Focus 2.
  - `set store price refuses a selection in two currencies`; `a rupiah row is skipped by set store price`; `a Rate product without a country is skipped, not fatal`.
  - **`more than 1000 matching products is refused`** — seed 1001 under a unique store, `target:{filters:{store}}` → `BulkPriceError` containing `1001`, nothing written — Review Focus 5.
  - `one failing row rolls the whole batch back` — in the test, create a trigger on `products` that raises for one seeded id; apply over 3 ids → `BulkPriceError` naming that product; the other 2 unchanged; drop the trigger in `after`.
  - `orders keep their unit price` — an order on a repriced product has the same `unit_price` after apply.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** `lib/db/bulk-price.ts` (load countries and defaults once per call, not per row) and the route.
- [ ] **Step 4: Run the full suite.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat: reprice or set a store price for many products at once`.

---

### Task 6: Family routes and Duplicate as variant

**Files:**
- Create: `app/api/sheets/product-families/route.ts` (POST link), `app/api/sheets/product-families/[id]/route.ts` (PATCH rename/store, DELETE unlink all)
- Modify: `app/api/sheets/products/[id]/route.ts` (PATCH also accepts `{ variantLabel }` and `{ unlinkFamily: true }`), `lib/db/orders.ts` (`duplicateProductAsVariant`), `app/api/sheets/products/variant/route.ts`, `app/api/sheets/products/route.ts` (POST), `app/dashboard/list-order/DataTable.tsx` (Duplicate as variant form ~725: optional "Variant label" input, sent as `variantLabel`), `app/dashboard/order-requests/OrderRequestsClient.tsx` (its "Duplicate as variant" product POST ~1110: send `variantOf: request.productId` and a `variantLabel` input prefilled with `request.note.trim()`)
- Test: `lib/db/variant.test.ts`

**Interfaces:**
- Consumes: Task 3's functions; map `FamilyError` → 400, UNIQUE (`23505`) → 409 `"A family called <name> already exists in <store>."`.
- Produces: `duplicateProductAsVariant(fromProductId, name, db, variantLabel?: string | null)` copies `family_id` and stores `variantLabel`. `POST /api/sheets/products` accepts optional `variantOf: number` and `variantLabel: string`; when `variantOf` names a product in a family, the new product joins it. `/products/variant` passes `body.variantLabel` through.

- [ ] **Step 1: Write failing tests** in `lib/db/variant.test.ts`: `a variant of a family member joins the family with its label`; `a variant of an unlinked product stays unlinked` (today's behaviour).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the DB change and the routes (thin: parse, guard, call, map errors).
- [ ] **Step 4: Run the full suite and `npm run build`.** Expected: PASS, build succeeds.
- [ ] **Step 5: Commit** — `feat: a duplicate of a variant joins its family`.

---

### Task 7: Products page — families, selection and Link (desktop)

**Files:**
- Create: `app/dashboard/products/FamilyDialogs.tsx` (Link as variants, family ⋯ rename/store/unlink all)
- Modify: `app/dashboard/products/ProductsPageClient.tsx`

**Interfaces:**
- Consumes: GET `families` / `productCount` (Task 4), family routes and product PATCH (Task 6), `suggestFamily` (Task 3).
- Produces: `selectedIds: Set<number>` state in `ProductsPageClient`, and `selectAllMatching: boolean` (true after "Select all N matching products"), both consumed by Task 8.

Behaviour (as the mockup's scenes 1–3 and 6):
- DataGrid `data` = one item per top-level row: a family item is a synthesized `ProductRow`-shaped row with a negative id (`-familyId`), the family's name/store, its first matching variant's method/country/valas/gram, `price` = `minPrice`, plus a `family: FamilyMeta & { rows: ProductRow[] }` field; Name cell shows the "N variants" pill; Price cell shows `minPrice – maxPrice` when they differ; an actions cell holds `↻ Reprice` · `Set store price` · `⋯` (handlers open Task 8's dialog with `{familyId}`).
- `renderExpandedRow` renders the family's matching variants aligned to `layout.widths` with a label chip, `unlink`, and row click opening the edit modal; `canExpandRow` = has `family`. When a search hides variants, a line reads "N variants hidden by the search, not selected".
- Selection: own checkbox column (not DataGrid's `enableRowSelection`, since a family row stands for many ids). Ticking a family adds all `memberIds`; it shows checked when all are selected, indeterminate when some are.
- When all rows on the page are ticked, the banner "All N on this page are selected. Select all M matching products" (M = `productCount`) sets `selectAllMatching`.
- `SelectionActionBar` with actions `Link as variants` (brand), `Reprice` (blue), `Set store price` (green); `Link as variants` disabled when `selectAllMatching` or fewer than 2 selected.
- Link dialog: prefilled from `suggestFamily(selected names)`, editable family name and per-product labels; shows the server's `FamilyError` message inline; on success clears selection and refetches.
- Edit modal: when `row.familyId`, a read-only Family field with `Unlink` and an editable Variant label (saved via product PATCH `{variantLabel}`); the store-change 409 shows in the modal's existing error area.
- Products page Duplicate on a family member: the Add form shows "Add to <family>" (on by default) and a Variant label field; sends `variantOf` + `variantLabel`.

- [ ] **Step 1: Implement** the above; `npm run build` passes.
- [ ] **Step 2: Manual check on the local DB** (`npm run dev`, port 3001): link 5 seeded products; family row shows "5 variants"; expand/collapse; search one colour → only matches shown with the hidden-count line; tick family → all 5 counted in the bar; select-all-matching banner appears and counts products; unlink last two → family gone; change one variant's store → refused with the message; Duplicate a variant → copy joins the family with its label.
- [ ] **Step 3: Commit** — `feat: the products page shows families and links variants`.

---

### Task 8: Products page — Reprice and Set store price dialogs

**Files:**
- Create: `app/dashboard/products/BulkPriceDialog.tsx`
- Modify: `app/dashboard/products/ProductsPageClient.tsx`

**Interfaces:**
- Consumes: `POST /api/sheets/products/bulk-price` (Task 5); target = `{familyId}` from a family row, `{filters}` when `selectAllMatching`, else `{ids:[...selectedIds]}`.
- Produces: `<BulkPriceDialog action target onClose onApplied />`.

Behaviour (mockup scenes 4–5):
- Opens with a dry run. Set store price shows a Valas input first (the edit modal's Valas input and parsing; label `New valas (<currency>)`, current value beside it when all rows share one) and re-runs the dry run 400 ms after typing stops.
- Table: include tick (on by default, unticking adds to `excludeIds` and re-runs), product (label chip + name), Type pill, price `before → after` (after in red when higher, green when lower), cost `before → after`, result pill: Price up / Price down / Cost updated / Unchanged / Left out / Skipped + reason. A Tier Rate row that is unchanged by a country rate change carries "Follows Settings → Rate tiers, not the country rate".
- Totals line, the note "Orders already placed keep the price they were placed at. Only new orders and the catalogue use the new prices.", and Confirm `Save N products` (N = price changed + updated), disabled at 0 or while loading. Server errors show in the dialog. On success: close, clear selection, refetch, toast/inline "Saved N products".

- [ ] **Step 1: Implement**; `npm run build` passes.
- [ ] **Step 2: Manual check on the local DB:** change a seeded country's rate in Settings/Countries, then select-all-matching that country → Reprice → preview shows Profit Margin rows rising and a Tier Rate row unchanged; untick one → excluded on save; Confirm → prices stored equal what opening + saving one of them in the modal gives. Family `Set store price` with `155.5` → stored valas 155.5. Empty / `0` → error, nothing saved. Confirm on a stale preview after editing one row's gram in another tab → saved price reflects the new gram.
- [ ] **Step 3: Commit** — `feat: preview and confirm a bulk reprice from the products page`.

---

### Task 9: Mobile

**Files:**
- Modify: `app/dashboard/products/ProductsPageClient.tsx` (mobile cards + action sheet, ~700–780)

Behaviour: a family card ("Le Pliage Medium · 5 variants", price or range) that expands to variant cards with label chips; long-press or a checkbox mode to select (follow the Ship page's mobile selection pattern); the same `SelectionActionBar` (already mobile-aware); the family's `⋯` actions in the existing `MobileActionSheet`; the dialogs from Tasks 7–8 render as bottom sheets like the edit modal (`items-end md:items-center`).

- [ ] **Step 1: Implement**; `npm run build` passes.
- [ ] **Step 2: Manual check** at 390 px width: expand a family, select variants, Reprice preview scrolls and confirms, Link dialog usable.
- [ ] **Step 3: Commit** — `feat: families and bulk pricing on the mobile products page`.

---

### Task 10: Branch wrap-up

- [ ] **Step 1:** `npm test` (all pass) and `npm run build` (succeeds).
- [ ] **Step 2:** Add a short "Product families" note to `CODEBASE.md` where products are described (tables + the one-save-path rule).
- [ ] **Step 3:** Commit, then hand over: the branch, and that `137_product_families.sql` must be run in the Supabase SQL editor before the deploy that ships it.
