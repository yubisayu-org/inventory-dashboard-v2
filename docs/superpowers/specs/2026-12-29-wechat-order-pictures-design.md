# Product Photos and the Chat Order Picture — Design

**Date:** 2026-12-29
**Branch:** `feat/wechat-order-pictures`, cut from `development`
**Status:** approved by the owner on 2026-12-29. Part 1 built on `feat/wechat-order-pictures`; migration 138 not yet applied to production

## Why

The owner buys in three ways, and only two of them have a tool:

| How she buys | What she works from | State |
|---|---|---|
| From a store — offline, picking by hand, or online | The Shopping List page | exists, "is enough" |
| From a shelf photo with very many items | Group Order's rekap picture | exists |
| By chat (WeChat) with the seller, after she has left | A photo of the bag with the quantity drawn on each colour | **drawn by hand today** |

For the third she has a photo of a bag in its several colours — the photo she
sent the seller when she asked the price. When customers have ordered, she
counts per colour, draws the numbers on that photo by hand and sends it. The
counts already sit in the Shopping List; the photo sits in her phone. Nothing
joins them.

She understands Group Order and Catalogue Posts and does not want a third
feature to learn that is "a bit from here and there". So this is **one feature
with one job**, in her words:

1. A bag comes in several colours. She takes one photo showing all of them.
2. She asks the price in WeChat and types it in when it comes.
3. Customers order, and the orders go in the way they do today.
4. She puts the photo in the system and taps each colour on it.
5. When she orders from the seller, the system gives her the same photo with
   the number to buy on each colour. She sends it in WeChat.

Once a product has a photo, she wants the photo to work elsewhere too:

- **In a store**, a picture on the Shopping List line makes the item faster to
  find on the shelf.
- **For the cargo's manifest**, which sometimes asks for a picture of the goods.

She asked for the whole thing to be seen as one and built in parts: "price
step can be later build is ok, but I want you see as a one." This document
describes the whole; the first build is Part 1 below.

## Goals

1. A photo lives in the system under its store's name, with each product
   marked at the spot where it sits.
2. For a chosen trip, a chat-order photo comes back with the number still to
   buy on each colour, ready to share into WeChat. She draws nothing and
   counts nothing.
3. The numbers are the Shopping List's numbers. The two can never disagree.
4. Every photo carries a label, **Chat Order** or **Store Order**. Added from
   a Shopping List tab it takes that tab's label; added from a product it is
   one tap between two buttons. One button moves it later. A product with no
   photo is a store order, as today.
5. A Shopping List line whose product is marked on a photo shows a small
   picture of that item.
6. The first build is shaped so the later parts are added to it, not rebuilt
   around it.

## Non-goals

- Videos, the NAS, automatic upload from the phone, sharing to Instagram,
  grouping a camera roll by store. That is the parked Store Visits design
  (never approved, never committed — it sits in a git stash made from
  `feat/worker-on-nas`; blocked on the NAS not being reachable from abroad).
  This feature replaces that document's "order picture" section and needs
  none of the rest.
- The seller's prices, invoice totals or payment. Only how many of each colour
  the seller confirmed.
- Names, prices or totals on the picture. A number on a bag needs no
  translation; text would. The one exception is a short size tag she sets
  herself ("37", "M"), which reads the same in any language.
- Any change to Group Order or Catalogue Posts.
- Showing these photos to customers.

## Anti-goals

A failure even if it works:

- A colour counted twice by the seller — because it carried a number on two
  pictures, or because a second picture repeated what the first already
  ordered.
- A number on the picture that differs from the Shopping List's.
- A second *way* of marking goods as bought. The seller's answer (below) is a
  second door onto the same `markProductBought`, never its own bookkeeping.
- The Store Order tab becoming slower or heavier than today's Shopping List.
- Opening the page spending the Supabase egress allowance (free plan, 5 GB a
  month across the organisation).

## What already exists

Every step exists somewhere, never together. Where a part can be shared it is
shared, not copied, and the feature it comes from must behave exactly as
before.

| Needed | Exists today | Reusable as it stands? |
|---|---|---|
| How many of a product are still to buy on a trip | `getShoppingList` in `lib/db/shopping-list.ts` — `unit − unit_buy` per event and product, with `store` | Yes |
| Recording that some were bought, paid customers served first | `markProductBought` in `lib/db/shopping-list.ts` (event, product, quantity, optional receipt) | Yes |
| The seller has none left: which customers lose, and their refunds | `markProductOutOfStock`, and the Out of stock mode of the purchase modal in `ShoppingListClient.tsx` | Yes, and it stays where it is |
| A number drawn on a photo at a marked spot | `renderShoppingList` and `badge` in `lib/whatsapp/render.ts` (sharp + SVG) | **No.** `badge` is unexported, typed on `WaSlot`, and always draws the "x of y" pill, the tone colour and a ✓ at zero; `renderShoppingList` loads its own image from a post id. The drawing has to be pulled apart first |
| A square cut from a photo around a marked spot | `renderSlotCrop` in `lib/whatsapp/render.ts` | Same file, same caveat |
| A spot on a photo as a fraction of its width and height | `wa_slots.point_x/.point_y`, `wa_send_codes.point_x/.point_y` | The convention, yes |
| Choose a product, then tap the photo to place it | `app/dashboard/catalogue-posts/ComposerProductStep.tsx` | The interaction, as a pattern |
| iPhone HEIC decoded | `decodable` in `lib/whatsapp/heic.ts` | Yes |
| A photo stored smaller | `storeShelf` in `lib/whatsapp/shelf.ts` | **No.** It needs an event, inserts a `wa_posts` row and writes a public catalogue copy. Only `decodable` and the resize are generic, as `app/api/whatsapp/composer/resize-photo/route.ts` already notes |
| A private bucket served by signed URL | `wa-posts` in `lib/storage.ts` | Yes |
| Handing a JPEG to the phone's share sheet | `app/katalog/[secret]/KatalogClient.tsx` (`navigator.share({ files })`) | The share call only; that page draws its JPEG in the browser |
| The colours of one bag belong together | `product_families`, `products.family_id`, `products.variant_label` (migration 137); the plain bag heads its family (`lib/db/family-main.ts`) | Yes |

How colours come to exist today, which this design keeps: the owner adds the
**plain** bag ("10103 Multi Way Moon Bag") with its price; customers order the
plain one; the admin later uses Duplicate as variant in List Order to create
"… - Brown" and moves the order onto it. The family is made or joined
automatically.

## Approaches considered

- *A button on Catalogue Posts.* A post already has a photo, tagged products
  and a pin per product, and can be saved as a draft. Rejected: a post is for
  customers, its pins belong to a WhatsApp send for one trip, and making one
  hands out order codes. The owner would be using a selling feature to do a
  buying job — the confusion she asked to avoid.
- *One photo column on the family.* Rejected: a bag with one colour has no
  family, and in the later price step the photo exists before any product does.
- **The photo as its own thing, with marks pointing at products; its home is
  the Shopping List.** Chosen. The photo is the centre from the first build, so
  the later parts only add ways in and out of it.

How an item is told apart as chat order or store order:

- *By product or by store.* Rejected: the same bag from the same store is
  picked by hand while she is in the building and ordered by chat once she has
  left.
- *Having a photo means chat order.* Rejected by her next request: store
  items want photos too.
- **A label on the photo**, set by where it was added and moved with one
  button. Chosen.

## How it works

### The whole feature

```
photo added ──► waiting for price ──► priced ──► products marked ──► used
 (store name,     (Part 2, later)    (product)                      ├ Chat Order: numbers, share
  label)                                                            ├ Store Order: picture on the line
                                                                    └ manifest picture (Part 4, later)
```

In Part 1 the middle is skipped: the product is made in Products as today, and
marking points the photo at a product that already exists.

### Part 1 — build now

The Shopping List page gets two tabs. **Store Order** is today's list. **Chat
Order** is new. ("Chat", not "WeChat": her word, and the seller's app may
change.)

```
Shopping List                         Trip: [LSCN202612 ▾]
[ Store Order ]  [ Chat Order ]

Bai Yun 3F-21
┌───────────────────────────┐
│   👜②     👜①     👜④   │   7 to buy
└───────────────────────────┘
Brown 2 · Black 1 · Ivory 4            [Share]
⚠ 3 pcs ordered on the plain bag — no colour yet

[+ Add photos]
```

**Adding a photo from a product.** This is where she expected it ("I thought
photo added from the products"), and it is where she already is when she has
just typed a bag's price. On a product — its card on the phone, its row and
form on the computer — **Add photo** takes one photo, uses the product's own
store name, asks Chat Order or Store Order with two buttons, and opens the
photo with that product already chosen, waiting for the tap that says where
it sits. Its family's other colours are offered straight after. A product
that is already on a photo shows that photo instead of the button.

**Adding photos from the Shopping List.** From either tab, for several at
once: she picks the photos and types the store name once for the batch; the
field offers the store names products already use and starts on the last one
typed. Each photo gets the label of the tab she is in. Nothing else is asked.

Both doors make the same thing. A photo is not owned by the product it was
added from.

**The label.** Chat Order or Store Order, on the photo, covering everything
marked on it. A button on the photo moves it to the other. The Chat Order tab
lists the photos labelled Chat Order; a Store Order photo serves the list's
lines (below). An item is never in both: a product is marked on one photo
only, and a photo has one label.

**Marking, changed on the day it went live (2026-12-29).** After her first use the owner
asked for the place first: "i like pin first for chat order". She taps where a product
sits, and then chooses the product for that spot; a hollow ring shows the place while she
chooses. Choosing first and tapping after still works, and is how a mark is moved from the
list. The search she chooses from looks for each word on its own, in the name or the
store, and lists first the products with pieces still to buy that are on no photo yet —
in a store of 407 products the first 20 by name never held the one she wanted. A size
guessed from the name is shown for her to confirm before a place-first mark is saved,
since it is drawn on the picture the seller gets.

**Marking.** She opens a photo, chooses a product, then taps where it sits.
Choosing is a search over products, narrowed first to the photo's store; once
one colour of a family is marked, the family's other members are offered as
one-tap chips, because they are almost certainly next. A mark can be moved
(choose it, tap again) or removed. One photo is normally one bag in its
colours, but nothing forbids marking products of two bags on one photo.

**Sizes: several products at one spot.** Shoes come in colour *and* size:
Red 37 and Red 38 are two products but one shoe in the photo. So marks may
share a spot. Tapping on an existing mark while placing another product joins
that spot instead of making a new one beside it, and each mark at a shared
spot carries a short **tag** — the size — pre-filled from the product's name
or label ("… Red 37" → "37") and editable. A mark alone at its spot needs no
tag; marks sharing a spot must all have one.

On the picture a lone untagged mark is the plain number, as for a bag. A spot
with tags is a small list on the item, one line per size with something to
order:

```
 [red shoe]      [black shoe]
  37 × 2          36 × 1
  38 × 1          41 × 3
```

A size with nothing to order is left off; a spot where nothing is to be
ordered shows nothing.

**One product, one photo.** A product can be marked on only one photo. Marking
it on a second asks whether to move it.

**The number** on a mark is what the Shopping List shows for that product on
the chosen trip — ordered minus already bought, from the same query — less
whatever is already with the seller and not yet answered (see Sent). A mark
with nothing to order carries no number. A photo is not tied to a trip — the bag
is still the bag next trip — so the trip chosen at the top decides only the
numbers. The Chat Order tab follows the trip the Shopping List is on, and asks
for one when none is chosen, since a picture for "all trips" is not an order.

**Order of photos in Chat Order.** Grouped by store. Photos with something to
buy come first; photos with nothing to buy on this trip sink to the bottom,
dimmed, and offer no Share. A photo with no marks yet shows "tap to mark".

**The warning.** Orders that have no place on any picture are named under the
photo, never drawn: for every family with a member marked on this photo, any
other member that has something to buy on this trip and is **not marked on
any photo** — in practice the plain bag, whose customers have not been moved
to a colour yet. (A family spread over two photos therefore warns on
neither.) The fix is the existing one — the admin moves the order — not
something done here.

**Share.** Draws the picture — the photo and a number badge on each mark,
nothing else — and hands it to the phone's share sheet, where she picks
WeChat. Where the browser cannot share files, the picture opens to be saved.
A store with several photos can share them all in one go.

**Sent, and the seller's answer.** She marks goods as bought when the
seller's invoice comes, not when the picture goes out, and the invoice is
often short: she sends red 3, black 2, white 4; the invoice says red 2,
black 2, white 2. Two things follow.

- *Sent.* After sharing she presses **Sent to seller**. The photo remembers
  what that picture asked for, per colour, for that trip, and shows it:
  "Waiting for seller — Red 3 · Black 2 · White 4". Those pieces leave the
  numbers, so if customers order more before the seller answers, the next
  picture carries only the new ones. Pressing it is deliberate rather than
  assumed from Share, because a share sheet can be closed without sending.
  It can be undone.
- *The seller's answer.* On the photo, one form lists the colours that were
  sent, each with the quantity sent, to be overtyped with what the invoice
  says, and an optional receipt reference. Saving records the confirmed
  pieces as bought through `markProductBought` — exactly what Buy on the
  Store Order line does, paid customers first — and closes the wait. The
  shortfall (red 1, white 2) simply returns to "to buy": it shows on the next
  picture, to be asked for again or from another seller.

If the seller has none left for good, that is the existing **Out of stock**
on the item's Store Order line, with its choice of which customers lose and
its automatic refunds. It is not rebuilt on the photo.

**What is drawn when.** In the list, the numbers are laid over a small copy of
the photo by the page itself. The real picture is drawn on the server only
when she presses Share, from live numbers, and is not stored. This is the
egress constraint: opening the tab must not download every full-size photo.

**The drawing.** The rekap's drawing is pulled apart so the two can share
what is common, and the rekap must come out exactly as before — capture a
reference image of it before touching the code, since none is known to exist.
Here the badge is the number alone — no "2 of 5" line, which is for her, not a
seller — and sized for a photo of a few bags, not a dense shelf.

**In the Store Order tab**, a line whose product is marked on a photo — of
either label — shows a small picture of that item, cut from the photo around
its mark. Tapping it opens the whole photo with its numbers. Store Order
photos that have no marks yet are reachable from the top of the tab ("2
photos to mark"), since they have no line to sit on. The pictures must be
tiny and loaded lazily; the list must not get slower.

**Buy and Out of stock stay on the Store Order line**, for every product, as
today — including the ones on Chat Order photos, which in Part 1 are still
lines in this list. Bought there or through the seller's answer, it is the
same record, and the number on the picture drops by itself. A Store Order
line shows when some of its pieces are waiting for a seller.

**Who.** Whoever can open the Shopping List, which today is the owner only
(`canAccessRoute`, `requireOwner`).

### Part 2 — later: the price on the photo

Not built now; described so Part 1 leaves room for it.

A photo added without any mark is "waiting for price" and is listed first,
grouped by store — so when a WeChat reply arrives she finds that store at
once. On the photo she types a name, the foreign price and the weight; the
system makes the plain product with its Rupiah price through the same pricing
the product form uses, for the country of the chosen trip. Marking a colour
can then also create it: tap a spot, type "Brown", and a variant of that bag
is made at the same price, through the same road Duplicate as variant takes.

What this needs from Part 1: a photo can exist with no marks and no product;
the store name is on the photo, not borrowed from a product; nothing assumes a
photo has a family.

### Part 3 — later: three parts, each item in one

The owner's idea for the Shopping List as a whole: **Store Order**, **Chat
Order**, **Group Order** — one place, split by how she buys. Settled with her:
*each item is in one part only.* Marked on a shelf photo → Group Order. Marked
on a photo labelled Chat Order → Chat Order. Everything else → Store Order.
Today a Group Order item is both on its rekap picture and a text line in the
list, and so, in Part 1, is a chat order item.

This is later because moving an item out of the Store Order list takes its
"mark as bought" button with it, so the other two parts each need their own
first.

### Part 4 — later: a picture for the cargo's manifest

The cargo sometimes asks for pictures with the manifest. A marked product
already has one — the cut around its mark. What the cargo wants to receive,
and in what file, has not been asked yet.

## Data

One migration, numbered 138, written to be pasted into the Supabase SQL editor
as the `postgres` owner (the app role cannot run DDL) and granting the app
role what it needs. Audited like other tables.

- **Photo** — store name, label (chat order / store order), the stored image
  and its small copy, width and height, who added it and when.
- **Sent order** — photo, trip, when it was sent, when it was answered; and
  per product the quantity sent and the quantity the seller confirmed. Open
  until answered or undone. What is "with the seller" for a product on a trip
  is the sum of its open sent quantities, never more than is still to buy.
- **Mark** — photo, product, x and y as fractions of the photo, and an
  optional short tag. Several marks may share one spot. A product
  appears at most once across all marks. Removing a photo removes its marks.
  Deleting a product that is marked is **refused, with a message that says
  why** — as `orders` and `wa_send_codes` refuse it, but not with today's
  generic "Failed to delete product".

## Storage

Private, never public: a new private bucket or a prefix in an existing private
one, served by signed URL. Two sizes per photo — a small one for lists and the
one marks are placed on and pictures are drawn from — plus whatever the
per-item picture needs. HEIC is decoded on the way in.

## Left to the builder

- Table, column, route and component names; whether the tab is a query
  parameter or state.
- The stored sizes and quality (the rekap is drawn 900 px wide; a few bags
  need no more than about twice that), and the badge's size.
- New bucket or a prefix.
- Whether the per-item picture is cut in the browser from the small copy or
  stored as its own tiny file.
- How "move this product to this photo?" is asked.
- Whether the marking screen is a page or a sheet over the tab.
- How the trip is chosen when the Shopping List shows all trips.
- Replacing a photo's image while keeping its marks, if it is cheap.

## Constraints from the project

- `AGENTS.md`: this Next.js version differs from the usual; read
  `node_modules/next/dist/docs/` before writing code.
- `.env.local` holds live production credentials; development uses the local
  Supabase stack and it must never be reset (`migration up`, not `db reset`).
- The dashboard runs on Railway from `main`; work branches from `development`.
- `lib/storage.ts` uses the service-role key and must never be imported into
  client or public code.
- API routes are not covered by the middleware; each checks the session and
  role itself, as the Shopping List's own routes do.
- The phone is where this is used. On the phone the Products page shows no
  family tools by the owner's choice; this feature must not depend on them,
  and Add photo on a product card must not bring them back.

## Settled with the owner

- The five steps under Why are the feature. "Yes for now, is correct."
- One feature, built in parts; the price step may come later.
- The tabs are called **Store Order** and **Chat Order**.
- Store Order covers offline and online stores alike.
- A photo also serves the store list and, later, the cargo's manifest.
- A photo can be added from the product.
- The Shopping List in three parts with each item in one part only — agreed,
  and "not urgent".
- Shoes: a colour has sizes, so several products share one spot on the photo
  and the picture lists "size × number" there. She raised this herself.
- Sellers answer short: the invoice can confirm fewer than the picture asked
  for. She raised this herself; it is why Sent and the seller's answer exist.

## Calls made without asking her

- A product can be marked on only one photo.
- Photos can be added from the Shopping List tabs as well as from a product.
- Added from a product, the label is asked with two buttons rather than
  defaulted, so a photo never lands in the tab she was not expecting.
- Orders on a family member marked on no photo are a warning, not a number.
- A photo belongs to a store, not to a trip, and is reused next trip.
- Photos with nothing to buy stay listed in Chat Order, at the bottom.
- A marked product cannot be deleted until its mark is removed.
- "Sent to seller" is its own press, not implied by Share.
- A shortfall goes back to "to buy" by itself; declaring it out of stock stays
  a separate, existing step.
