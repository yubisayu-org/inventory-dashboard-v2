# Variant auto-link, matcher, and the plain product as family head — design

Follows `2026-12-21-product-families-design.md` (live since 23 Dec 2026).

## Why

The owner's real workflow: the owner adds a **plain** product (`10103 Multi Way Moon Bag`) with its
price; it means "colour decided later". Customers order the plain product. When the colour is
known, the admin uses **Duplicate as variant** on the order (List Order), which creates
`… - Brown` (same price/store/pricing) and moves the order onto it. So the plain product is the
parent and the colours its children.

Families shipped on 23 Dec, but:
- a duplicate joins a family only if its source is already in one, and a family can only be made
  by the owner ticking ≥ 2 products — so every new bag needs a manual link;
- hundreds of existing `X` / `X - Colour` products are unlinked;
- the Link dialog's labels come out as `- Brown`, and the plain product gets its full name as label;
- an expanded family shows the family row AND the plain product with the same name, which reads
  as two products.

## Goals

1. **Auto-link on duplicate.** Duplicate-as-variant (admin, List Order) and add-variant (owner,
   Order Requests) from a product with no family creates a family named after the source, in its
   store; the source joins as the **main** member (no label), the new product with its label.
   A source already in a family: the new product joins it (as today). An empty label is derived
   from the name (`X - Black` from `X` gives `Black`).
2. **Find variants** (one-off matcher, re-runnable): an owner button on the Products page lists
   suggested families from existing names; the owner ticks which to link; nothing changes until
   Link. Rule, within one store: product `X` plus products named `X<sep>rest` where `<sep>` is
   optional spaces + one of `- – — / | :` + optional spaces, `rest` non-empty. Case-insensitive
   prefix. A plain space is not a separator (`Bag` vs `Bag Mini` never match). Only products that
   are not themselves a child can be parents; a child goes to its longest matching parent.
   Children already in a family are skipped; a parent already in a family makes the group join it.
3. **Label suggestion fix** in Link as variants: leftover labels lose leading separators; a product
   with nothing left over gets a blank label (main), not its full name.
4. **Plain product is the family head (B).** A family's main member = the only member named like
   the family; else the only blank-labelled member whose name is not `<family><separator><rest>`;
   else none. When the family has a main member that is in the current page's
   rows: the family row shows the main member's price and figures, clicking the row (name area)
   opens the main member's edit modal, and the expansion lists only the other members. A family
   without a main member behaves as today.

## Non-goals / anti-goals

- No change to ordering, the shopping list, invoices, stock: every order is for one exact product.
- Per-colour prices stay independent (sale on one colour): a save of the main member changes only
  the main member; bulk actions keep their tick-to-include semantics.
- No schema migration. Blank label = null OR blank (`NULLIF(btrim(variant_label), '')`), so
  existing `''` labels from the Link dialog count without a data fix. New writes store blank as NULL.
- No ordering UI for "bag first, colour later" (later, with chat ordering).

## Decisions

- Auto-created family name = source product's trimmed name, or the `X<sep>` prefix the source
  and new name share when the source is a colour with no usable plain product. If a family with that name already
  exists in that store, the source and new product join it (no error).
- Main member listed first in a family, then blank labels, then by label, name, id.
- Matcher is in-app, not a script run against prod: the owner sees and ticks suggestions.
- Matcher apply: one request, one transaction, a savepoint per group; a group that fails
  (e.g. family name clash) is reported and skipped, the rest are linked.
- Selection / tick semantics unchanged: ticking a family row ticks all members including main.

## Approaches considered

- Matcher as a script run on prod vs in-app dialog → in-app (owner reviews; prod DB access from the
  agent is blocked; re-runnable).
- B vs only a `main` chip (A) → owner chose B after confirming the plain product is the
  "colour decided later" parent.
