# Product families + bulk reprice

Date: 2026-12-21 · Status: design, awaiting approval

## Why

One item often comes in several colours and sizes at the same price — a bag in 5
colours, a shoe in 6 sizes. Each colour/size is its own `products` row, and nothing
links them. Two things then cost the owner one open-and-save per row:

1. **A rate goes up** (a country's `kurs`/`cargo_per_kg`, Rate tiers, Flat Fee,
   rounding steps). Products only pick up new settings on their next save
   (see the "applies on a product's next save" tooltips in Settings), so today the
   owner opens every product and saves it without changing anything.
2. **The store's price changes** for a group of variants. The new valas has to be
   typed into each row.

The owner also wants variants **linked**, because a later feature will build on it:
ordering from a seller over chat with one picture of all 5 colours and the quantity
of each. That feature is not part of this build, but the link and a per-variant
label are, so it has something to stand on.

## Goals

- Link products into a **family** (e.g. "Le Pliage Medium") with a short **variant
  label** per product ("Black", "Black / 38").
- **Reprice** many products in one action: produce exactly the price an
  open-and-save with no edits would produce today.
- **Set store price** for many products in one action: a new valas, then reprice.
- Both actions work on a **family** (family row) and on any **ticked selection** on
  the Products page, including "select all N matching" the current filters (e.g.
  every Japan product after a rate hike).
- Every bulk action shows a **preview** (current → new price per product) before it
  writes anything.

## Non-goals

- Ordering from a seller by picture (later; families + labels are its foundation).
- Grouping variants in order pickers, the catalogue, WhatsApp claims, invoices,
  packing/arrival/shopping lists. All of these keep working with individual products,
  unchanged.
- A family photo, family-level descriptions, or any public exposure of families.
- Automatically repricing when Settings or a country's rate is saved (a "reprice N
  products now?" nudge in Settings may come later).

## Anti-goals (a failure even if it works)

- A bulk reprice producing a different price than opening and saving that product
  would. The two must share one code path.
- Any change to orders already placed. `orders.unit_price` is a snapshot and the
  product save path never touches orders; this stays true.
- Breaking any existing picker or page that lists products.

## Approaches considered

- **A. Family groups separate products — chosen.** New `product_families` table;
  each variant stays a full `products` row (own price, gram, method, orders) with a
  `family_id`. Nothing existing changes shape. Variants can differ when needed
  (heavier size, one colour on sale). Small build.
- **B. One parent product, variants as options.** One price on the parent; colours
  are attributes. Rejected: every order/invoice/packing/arrival/shopping/refund
  surface assumes one product = one price and would need to carry a variant too, and
  the existing products and order history would have to be merged and re-pointed on
  live data. Large and risky for no gain the owner needs now.
- **Tick-rows-only, no link.** Covers repricing but gives the future seller-order
  feature nothing to build on. Rejected by the owner.

Mockups shown and agreed: `.superpowers/brainstorm/51554-1797841483/content/`
(`bulk-reprice.html`, `product-family.html`, `compare-a-b.html`).

## Data model

Migration `137_product_families.sql` (next free number):

- `product_families`: `id SERIAL PK`, `name TEXT NOT NULL`, `store TEXT NOT NULL`,
  `created_at`, `updated_at`. `UNIQUE (name, store)`.
- `products.family_id INTEGER NULL REFERENCES product_families(id) ON DELETE SET NULL`,
  indexed.
- `products.variant_label TEXT NULL`.
- Register `product_families` with the audit trigger from `029_audit_log.sql`; the new
  `products` columns are covered by its existing trigger.
- Grant the app role what it needs on the new table/sequence. Do **not** grant the
  public roles (`invoice_reader`, `catalogue_public`) anything; verify with
  `has_column_privilege` since the local public-role URLs are superuser. Both public
  roles hold column-level grants on `products` (migrations 059 and 099), so the new
  columns stay invisible to them without further work.

Rules (decided):

- A family's variants all share the family's `store`. Linking rows from different
  stores is refused with a clear message.
- A product is in at most one family.
- Changing one variant's store (edit modal or the inline store cell — both go through
  the products PUT) is refused with "unlink it from <family> first". Changing the
  store for the whole family is done from the family's `⋯` → rename/edit, which moves
  `product_families.store` and every variant's `store` together. *(Builder-check call.)*
- Unlinking the last-but-one variant leaves a family of one; that is allowed. Deleting
  a family only unlinks its products (they are never deleted).

## Pricing: one engine for save, Reprice and Set store price

Today the price is worked out in two places: the server for the authoritative
methods (`flat_fee`, `tier_fee` with a country, `flat_kurs`, `tier_kurs`,
`target_price`) and the **browser** for `overseas` (Profit Margin — most products)
and rupiah `tier_fee`, whose price the server takes from the body. The edit modal
also sends the country's *current* `kurs` and `cargo_per_kg` (`draftCountry?.kurs ??
row.kurs`), which is why open-and-save picks up a rate change.

A bulk action has no browser form, so:

1. Extract the edit modal's price computation (`editCalc` and the payload it builds,
   `app/dashboard/products/ProductsPageClient.tsx` ~2390–2580) into a shared,
   import-free function in `lib/` that takes a stored product row + the current
   country + current Settings and returns the same body the modal would PUT.
   The modal calls it; the server bulk path calls it. One source of truth.
2. The bulk path then runs that body through the same `computeProductPrice` +
   `updateProduct` as `PUT /api/sheets/products/[id]`, inside `withActor` so the audit
   log records the owner. Factor the PUT handler's body → update logic into a function
   both use.

Meaning of each action, per product:

- **Reprice** = the body the edit modal would send for the stored row with no field
  touched — the modal's rules, not a new rule. Concretely: `cargo_per_kg` refreshed
  from the country for every method; `kurs` refreshed from the country for the
  methods whose modal does so (`overseas`, valas-mode `flat_fee`/`tier_fee`/
  `target_price`), and **kept** for the two Rate methods (`flat_kurs`, `tier_kurs`),
  whose modal deliberately keeps the row's snapshot cost rate (see the comment above
  `tierKursCostRate`, `ProductsPageClient.tsx` ~2460). A Rate product's *charged* rate
  still re-resolves from the current Rate tiers / flat rate in Settings, which is the
  rate hike the owner means for those products. Settings re-read. *(Builder-check
  call: where the spec and the modal disagreed, the anti-goal wins — match the
  modal.)* Consequences that follow from matching a manual save, and are intended:
  - Tier Fee keeps its saved fee (the modal sends the stored `profitFixed`).
  - Target Price keeps its typed price; only cost and margin move.
  - Rupiah-mode rows (no country) only move if a Settings value they use changed.
  - The Sheets-import guards (keep stored price when the inputs would give 0) apply.
- **Set store price** = Reprice with a new `valas`. Only products with a country have
  a valas; rupiah-mode rows in the selection are shown as skipped. The input is in the
  selection's currency; if a selection spans currencies, the action is refused with a
  message (pick one country).

## API

Owner-only, like the other product routes (`requireSession` + `requireOwner`).

- `POST /api/sheets/products/bulk-price` with
  `{ action: "reprice" | "set_valas", valas?, target }`, where `target` is one of
  `{ familyId }`, `{ ids: number[] }`, or `{ filters }` (the same filter params the
  paginated GET accepts, for "select all N matching"), plus `dryRun: boolean`.
  - `dryRun: true` returns per product: id, name, variant label, current price, new
    price, current/new cost, and a status of `price_changed`, `updated` (price the same
    but another stored field — valas, kurs, cargo_per_kg, cost, profit_fixed — moves),
    `unchanged`, or `skipped` (with a reason), plus totals. *(Builder-check call.)*
  - `excludeIds: number[]` — rows the owner unticked in the preview (see Products page).
  - `dryRun: false` recomputes from scratch (never trusts the preview) and writes every
    non-excluded row whose stored fields differ (`price_changed` and `updated`) in **one
    transaction**; any pricing error rolls the whole batch back and names the product
    that failed.
  - Scope of a `target` is exactly the products it names: `{ filters }` means the
    products matching the filters, not their whole families; `{ familyId }` means every
    variant in the family. The preview lists every product that will be touched, so
    nothing is written to a row the owner did not see. *(Builder-check call.)*
- Families: create (from ids + name + per-id labels), rename, add/remove products,
  delete (unlinks). Exact routes are the builder's call; follow the
  `app/api/sheets/...` conventions.
- The paginated products GET gains family information so the page can group rows.

## Products page

Per the mockups:

- **Selection bar** appears when rows are ticked: `🔗 Link as variants`,
  `↻ Reprice`, `Set store price…`, plus "select all N matching" when every row on
  the page is ticked.
- **Link as variants dialog**: family name (prefilled from the names' longest common
  prefix, trimmed), and per-product label (prefilled with the rest of each name,
  editable). If exactly one of the ticked products is already in a family, the others
  join that family; if more than one family is involved, refuse.
- **Family row**: collapsed by default, `▸ Name` + "N variants" badge, the shared
  price or a range (`1.890.000 – 1.950.000`) when variants differ, and its own
  `↻ Reprice` / `Set store price…` / `⋯` (rename, unlink all). Expanding shows each
  variant as today's row with its label chip, `edit` and `unlink`.
- **Preview dialog** (both actions): current → new per product, each row with an
  include tick (on by default; unticking keeps that product as it is — e.g. a colour
  on sale, as in the agreed `compare-a-b.html` mockup), totals
  ("6 change · 1 price same, cost updated · 1 left out · 1 skipped"), the note that
  existing orders keep their price, and Confirm. Set store price has the valas input
  above the list.
- **Selection semantics**: ticking a family row ticks all its variants, including any
  the current filter hides; "select all N matching" counts and selects matching
  *products*, not families. *(Builder-check call.)*
- **Edit modal** for a variant: shows its family and a `variant_label` field.
- **Mobile** card view gets the same: a family card that expands, the same row actions
  in the action sheet, and the selection actions.
- Pagination counts top-level rows (a family = one row). A search or filter that
  matches a variant shows that variant's family with the matches visible.

## Duplicate as variant

The existing "Duplicate as variant" actions (`app/dashboard/order-requests`,
`app/dashboard/list-order/DataTable.tsx`) and the Products page Duplicate should:
if the source is in a family, put the copy in that family and ask for its label.
If the source is not in a family, behave as today (optionally offer to create one —
builder's call).

## Constraints

- Next.js in this repo has breaking changes vs. common knowledge: read
  `node_modules/next/dist/docs/` before writing route/page code (AGENTS.md).
- Migrations are applied by hand in the Supabase SQL editor (postgres owner) for prod;
  locally with `supabase migration up`, **never** `db reset`.
- Work on a new branch from `development`.
- `.env.local` is live production; develop against `.env.development.local`.

## Left to the builder

- Exact family-management routes and component split.
- The cap on a "select all matching" batch (it must handle a few hundred products,
  e.g. every Japan product, in one go) and how the preview paginates if large.
- Whether the family row's price range ignores inactive variants.
- Visual details within the existing Products page style.

## Verification the builder must show

- For a sample of products of **every** pricing method, with and without a country:
  bulk Reprice (dry run) gives exactly the price that opening and saving in the edit
  modal gives, after changing a country's rate and after changing each relevant
  Settings value.
- A batch with one failing product writes nothing.
- Orders' `unit_price` is unchanged after a bulk apply.
- Public roles cannot read `product_families`, `family_id` or `variant_label`.
