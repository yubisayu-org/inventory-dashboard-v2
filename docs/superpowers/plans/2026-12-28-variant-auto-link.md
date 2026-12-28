# Variant auto-link, Find variants, plain product as family head — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Families form by themselves when the admin duplicates a colour, existing `X` / `X - Colour` products can be linked from a reviewed suggestion list, and the plain product reads as the family head.

**Architecture:** Pure helpers in `lib/` (label derivation, matcher, list items) with node:test unit tests; DB functions in `lib/db/` tested against the local DB; thin routes; UI in `app/dashboard/products/`. No migration.

**Tech Stack:** Next.js 16 (breaking changes — read `node_modules/next/dist/docs/` before touching route conventions; route `params` is a Promise), React, Tailwind v4, postgres-js, node:test via tsx.

**Spec:** `docs/superpowers/specs/2026-12-28-variant-auto-link-design.md` (builds on `docs/superpowers/specs/2026-12-21-product-families-design.md`).

## Global Constraints

- No schema migration. "Main" member: the only member named like the family, else the only
  blank-labelled one that is not `<family><separator><rest>` (revised in final review;
  `lib/db/family-main.ts`). Blank label = `variant_label` NULL or blank: SQL `NULLIF(btrim(variant_label), '') IS NULL`, TS `!label?.trim()`.
- New writes store a blank label as NULL (`label?.trim() || null`).
- Separators for labels and matching: optional spaces + one of `-` `–` `—` `/` `|` `:` + optional spaces. A plain space is NOT a separator.
- Orders, shopping list, invoices, per-product prices: untouched. A save of one product changes only that product.
- Reuse existing pieces: `linkAsVariants`, `FamilyError`, `withActor`, `requireOwner` / `requireRole`, `ModalShell`, `SelectionActionBar`, `chipCls`. Do not fork them.
- Local DB only (`.env.development.local`). Never touch `.env.local` (LIVE PROD). Never `supabase db reset`.
- React keys index-suffixed in lists that may repeat.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Auto-created family name already taken in that store by an unrelated family → products join it, no 500.
2. Duplicate from a product whose family was deleted mid-flight / source missing → existing "no longer exists" error, no orphan family.
3. Matcher on ~9000 products → one query + in-memory match, no N+1; nested names (`Bag`, `Bag - Red`, `Bag - Red - L`) produce one group under `Bag`.
4. Family whose main member is hidden by the search → family row behaves as today (no crash, no wrong edit target).
5. Two blank-label members in one family → no main (behaves as today).

---

### Task 1: Label derivation

**Files:**
- Modify: `lib/family-labels.ts`
- Test: `lib/family-labels.test.ts`

**Interfaces:**
- Produces: `export const LABEL_SEPARATOR: RegExp` (leading-separator matcher), `export function labelFromName(parentName: string, childName: string): string | null` — returns the remainder after `parentName` + separator (case-insensitive prefix, trimmed), `null` when `childName` doesn't start with `parentName` followed by a separator or has no remainder.
- `suggestFamily(names)` keeps its signature; labels: leftover with leading separators stripped; a product with nothing left over gets `""`.

- [ ] Tests first: `labelFromName("10103 Multi Way Moon Bag", "10103 Multi Way Moon Bag - Brown") === "Brown"`; `"…Bag – Ivory"` → `"Ivory"`; `"…Bag/Black"` → `"Black"`; `"…Bag | L"` → `"L"`; case-insensitive prefix (`"10103 multi way moon bag - Navy"` → `"Navy"`); `labelFromName("Bag", "Bag Mini")` → `null`; `labelFromName("Bag", "Bag")` → `null`; `labelFromName("Bag", "Bag - ")` → `null`; `labelFromName("Bag", "Backpack - Red")` → `null`. `suggestFamily(["10103 Multi Way Moon Bag", "10103 Multi Way Moon Bag - Brown", "10103 Multi Way Moon Bag - Ivory"])` → `{ familyName: "10103 Multi Way Moon Bag", labels: ["", "Brown", "Ivory"] }`. Update any existing test that asserted the full-name fallback.
- [ ] Implement; run `npx tsx --test lib/family-labels.test.ts`; commit.

### Task 2: Auto-link on duplicate / add-variant

**Files:**
- Modify: `lib/db/product-families.ts`, `lib/db/orders.ts` (`duplicateProductAsVariant`), `lib/db/catalog.ts` (`addProductToFamilyOf`, family member ordering)
- Test: `lib/db/product-families.test.ts` (or a new `lib/db/variant-auto-link.test.ts`)

**Interfaces:**
- Consumes: `labelFromName` (Task 1).
- Produces: `export async function ensureFamilyFor(productId: number, db: DBExecutor): Promise<number>` — returns the product's family id; when it has none, finds or creates `product_families(name = trimmed product name, store = product store)` and sets the product's `family_id` (label untouched — main when blank). Throws `FamilyError("The product this order is on no longer exists")`-style error if the product is missing (keep `duplicateProductAsVariant`'s existing message for that path).
- `duplicateProductAsVariant(fromProductId, name, db, variantLabel)` — same signature and return; inserts with `family_id = ensureFamilyFor(source)` and `variant_label = variantLabel?.trim() || labelFromName(source.name, name)`.
- `addProductToFamilyOf(productId, sourceId, label, db)` — same signature; always links (calls `ensureFamilyFor(sourceId)`), label fallback as above.
- `linkAsVariants` / `setVariantLabel`: store blank labels as NULL.
- Family member order everywhere members are listed (`getProductsPaginated` rows ORDER BY and `member_ids` array_agg, catalog.ts ~L402/~L413): `NULLIF(btrim(p.variant_label), '') NULLS FIRST, p.name, p.id` (main first).

- [ ] Tests first (local DB): duplicate from an unlinked product → both in one new family named after the source, source label NULL, new label `"Brown"` derived from `"X - Brown"`; explicit label wins over derived; duplicate from a product already in a family → joins it, no new family; a family named like the source already exists in that store → joins it, no error, no duplicate family; second duplicate from the same plain source → same family; addProductToFamilyOf from an unlinked source → family created; linkAsVariants with label `"  "` stores NULL; member order puts the blank-label member first.
- [ ] Implement; `npx tsx --test` the touched test files; commit.

### Task 3: Plain product as family head (B)

**Files:**
- Modify: `lib/db/catalog.ts` (`FamilyMeta`), `lib/product-list-items.ts`, `app/dashboard/products/ProductsPageClient.tsx` (desktop family row + mobile family card)
- Test: `lib/product-list-items.test.ts`, the existing grouped-products DB test

**Interfaces:**
- `FamilyMeta` gains `mainId: number | null` — the id of the single member whose label is null/blank across ALL members; `null` when zero or ≥ 2 such members.
- `FamilyItem` gains `main: ProductRow | null` — the main member when `mainId` is among the matched rows; `rows` then EXCLUDES it.
- `buildListItems`: when `main` is present, the synthesized family row spreads `main` (its price, method, figures) instead of the first row, keeps `id: -familyId`, `name: meta.name`, `family`. Without `main`: unchanged.
- `hiddenVariantCount(family)` stays correct: counts members hidden by the search, excluding a present main from both sides.
- UI: on a family row with `main`, clicking the name area opens the edit modal for `main` (desktop and mobile); the expand caret still expands; the count reads `+N variants` (N = members other than main); price cell shows `main.price`. Without `main`: exactly as today. Selection unchanged (family tick = all memberIds, main included).

- [ ] Tests first: `buildListItems` with a main present → family row price = main price, `family.rows` excludes main, `family.main.id === mainId`; main hidden by search → `main === null`, behaves as before; two blank members → `mainId` null from the server (DB test) and no main; `familyCheckState` / `bulkTarget` unchanged for a family with main (still includes main id).
- [ ] Implement; tests, `npx tsc --noEmit`, `npm run build`; write an owner click-through checklist (desktop + 390 px) in the report; commit.

### Task 4: Find variants (matcher)

**Files:**
- Create: `lib/variant-matcher.ts`, `lib/variant-matcher.test.ts`, `app/api/sheets/product-families/suggestions/route.ts`, `app/dashboard/products/FindVariantsDialog.tsx`
- Modify: `lib/db/product-families.ts` (load + apply), `lib/db.ts` exports, `ProductsPageClient.tsx` (button, desktop toolbar + mobile)
- Test: `lib/variant-matcher.test.ts`, a DB test for apply

**Interfaces:**
- Consumes: `labelFromName` (Task 1), `linkAsVariants` (existing; with Task 2's blank→NULL).
- `export interface MatchInput { id: number; name: string; store: string; familyId: number | null; variantLabel: string | null }`
- `export interface VariantGroup { parentId: number; parentName: string; store: string; familyId: number | null; children: { id: number; name: string; label: string }[] }`
- `export function matchVariantGroups(products: MatchInput[]): VariantGroup[]` — per store; a product is a child if some other product in the store is a separator-prefix of it (`labelFromName` non-null); parents = non-child products; each child → its LONGEST matching parent; children already in a family are dropped; groups with no children dropped; `familyId` = parent's family if any. Sorted by store, parentName. Pure; O(n log n)-ish (sort names per store, or index by lowercased name — no O(n²) over 9000 products).
- `export async function getVariantSuggestions(db?): Promise<VariantGroup[]>` — one SELECT of id, name, store, family_id, variant_label, then `matchVariantGroups`.
- `export async function applyVariantGroups(groups: { parentId: number; childIds: number[] }[], db: DBExecutor): Promise<{ linked: number; failed: { parentId: number; error: string }[] }>` — re-derives each group from current DB state (never trusts client labels/names), then per group under a savepoint: `linkAsVariants({ name: parent name, members: [parent (keep its label if in a family else ""), ...children with derived labels] })`; a `FamilyError` or unique violation fails only that group.
- Route `GET /api/sheets/product-families/suggestions` → `{ groups }`; `POST` `{ groups: [{ parentId, childIds }] }` → result. Owner-only (`requireOwner`), `withActor` for POST.
- `FindVariantsDialog`: `ModalShell` (bottom sheet on mobile); lists groups (parent name + store, child chips with labels), a tick per group (all ticked by default), "Select all / none", count; Link button → POST → shows "Linked N families" and failures; refreshes the list on close. Paged or scrollable for hundreds of groups.

- [ ] Tests first (pure): the 3-bag example → one group, labels Brown/Ivory; `Bag` + `Bag Mini` → no group; nested `Bag`, `Bag - Red`, `Bag - Red - L` → one group under `Bag` with labels `Red`, `Red - L`; different stores never mix; child already in a family skipped; parent in a family → `familyId` set; case-insensitive prefix. DB test: apply links a group, re-running suggestions no longer lists it; a group whose family name clashes is reported in `failed` while another group links; client-sent childIds that no longer match are ignored.
- [ ] Implement; tests, tsc, build; click-through checklist in report; commit.

### Task 5: Wrap-up

- [ ] `npm test` all pass; `npx tsc --noEmit`; `npm run build`.
- [ ] Update CODEBASE.md "Product Families" section: auto-link on duplicate, main member, Find variants.
- [ ] Commit; hand over (no migration needed).
