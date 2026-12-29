# Chat items leave the Store Order list — design

Status: the owner asked for it on 2026-12-29 ("ok build part 3 chat order"), after seeing
the two ways below in chat. She did not pick between them; Way A is the builder's call.

## Why

Part 1 of chat order pictures is live. An item she marks on a Chat Order photo still shows
as a line in Store Order, so it is in two places. Her rule for the Shopping List, settled
earlier: *each item is in one part only.* This is the Chat Order half of that rule (Part 3
of `2026-12-29-wechat-order-pictures-design.md`).

## Goals

- An item marked on a photo labelled Chat Order is not listed in Store Order.
- She can still buy such an item in a store, for when the seller is short.
- Removing the mark, or moving the photo to Store Order, returns the item to the list.

## Not in this change

- Group Order. Its items stay as they are; she wants to talk that half through later.
- Any change to the Chat Order tab, to buying, or to the database.

## What must not happen

- An item with pieces to buy that she can find in neither tab.
- An item hidden because a request failed. If the list cannot learn which items are on a
  Chat photo, it shows everything, as it did before.

## Approaches

**A. Hide, with a switch (chosen).** Store Order leaves out Chat items. A switch, "Show
Chat Order items (n)", lists them again, and Buy works on them as on any line. Smallest
change; buying stays in one place.

**B. Move, with its own Buy.** Chat items never show in Store Order, and the photo screen
gets a Buy button for each product. A cleaner split, but a second place that buys, to be
kept in step with the first.

**C. Keep both, dim the Chat items.** Rejected: the item is still in two places.

A is chosen because the list she reads in a store gets shorter, the rare case (seller
short, bought elsewhere) costs one tap, and no second way of buying is added. B can follow
later without undoing A.

## Behaviour

- **A Chat item** is a line whose product has a mark on a photo labelled Chat Order. A
  product on a Store Order photo, or on no photo, is not one.
- **Store Order** leaves Chat items out, under one trip and under All Events alike. Trip
  and store headings, and their counts, follow what is listed; a store or trip left with
  nothing is not shown.
- **The switch** appears only when the loaded list has Chat items, and says how many
  lines. It starts off on every visit. While it is on, Chat items are listed where they
  always were, with their picture.
- **Search.** A search that matches Chat items while they are left out says so under the
  search box — "2 matching items are in Chat Order" — with a button that turns the switch
  on. A name she types is never simply missing.
- **Selection.** Turning the switch off takes Chat items out of the bulk selection, so
  nothing unseen is bought by a bulk action.
- **While the marks load**, the list shows every line, and Chat items leave when the
  answer arrives. If the request fails, they stay.
- **While she confirms a bulk action**, the lines in front of her stay; a line that should
  leave the selection leaves when the confirmation is closed.
- **When every line is a Chat item**, the empty list says so instead of "No items".

## Known, left for its own change

Bulk "Purchased" matches orders by product name within a trip, not by product. Two stores
with a product of the same name on one trip can therefore be filled by each other's
purchase. It predates this change, but one of the two lines may now be left out of the
list. Single Buy and Sold Out go by product and are not affected.

## How

- `GET /api/product-photos/marks` also says each mark's photo label. One query with a
  join; the route stays owner-only.
- The rule is a pure function under `lib/`, tested: given the lines and the marks, which
  lines are Chat items.
- `ShoppingListClient` filters with it before search and grouping. Additions only.

## Left to the builder

Wording and placement of the switch within the existing toolbar; the function's name.
