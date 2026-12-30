# Price by Photo — Design

Part 2 of the product photos feature. The whole is described in
`2026-12-29-wechat-order-pictures-design.md`; this document replaces that
document's short "Part 2" section, which the owner corrected on 30 Dec 2026.

## Why

The owner walks 20 or more stores a day, each with 2 to 10 bag types. She
photographs a bag in its colours and asks the price in WeChat. The answer
comes hours later, sometimes several prices in one message. By then the photo
is somewhere in her phone's album and she has to work out which photo, which
store, before she can type the product in. Her words: "matching which photo
and which store … to add price into the system … takes long time."

So the photo goes into the system first, with the store's name, and waits.
When the price arrives she opens that store, sees its photos, and types the
price on the photo. The product is made there.

Part 1 put the waiting list inside Shopping List → Chat Order. She corrected
that: "it's a bit wrong to start in chat order, since maybe there will be no
order at all." Pricing happens before any customer has ordered. It belongs
where products are made.

## Goals

- A photo can be added before any product exists, from the Products page.
- Photos without a price are listed together, grouped by store.
- On a waiting photo she types the product's code, the foreign price and the
  weight, sees the Rupiah price, and saves. That makes the plain product.
- The Rupiah price is the one the Products page would give for the same
  numbers.
- A priced bag that nobody has ordered does not appear in Chat Order.
- Adding a photo from Chat Order keeps working as it does today.

## Non-goals

- Making a colour or size variant from the photo. Variants are made when a
  customer orders one, by the admin, through Duplicate as variant; that also
  moves the customer's order onto the variant, which a variant made on the
  photo would not do. The owner agreed to leave this out.
- Pricing methods other than Profit Margin with a foreign price (`overseas`
  with a country). Of the 2,244 products made in the 60 days before this was
  written, 2,165 used it. The others are made in the Products page's own form.
- Changing a product's price from its photo. A product is edited where it is
  edited today.
- The price, the name or any total on the picture sent to the seller.

## Anti-goals

- A Rupiah price that differs from what the Products form computes for the
  same inputs. One formula, shared.
- A photo of her family's or anyone else's: nothing here reads a phone album
  or a NAS. A photo is in the system only because she chose it in the upload
  sheet.
- Chat Order filling with photos that need nothing from her.
- The Products page behaving differently for anyone who never opens the new
  tab.

## What exists

| Needed | Exists today |
|---|---|
| A photo stored privately with a store name | `product_photos`, `POST /api/product-photos`, `AddPhotosSheet` (several photos, one store name, HEIC handled) |
| A product on a spot of a photo | `product_photo_marks`, one photo per product |
| The price formula | `calcAbroadPrice` in `lib/pricing.ts`: landed cost from price × rate + weight × freight, margin, fees, rounded up |
| Making a product | `addProduct`, used by `POST /api/sheets/products` (owner only). For Profit Margin that route stores the price the browser computed; `computeProductPrice` only passes it through |
| A country's currency, rate and freight | `countries` (`currency`, `kurs`, `cargo_per_kg`) |
| Default margin, fees, rounding, country | `product_defaults` via `getProductDefaults` |
| The colours of one bag belong together | `products.family_id`; the plain bag heads its family. A product has **no family** until its first variant is made |
| Which family a photo is about | Only through its marks: the board in `lib/db/chat-orders.ts` and `familySuggestions` read the families of the marked products |

The last row is the gap. A priced photo has a product but no mark yet, so
nothing ties the two together.

## Approaches

**Where the price is typed.**

- *A — a small form on the photo* (chosen by the owner): code, price with its
  currency, weight, margin. Fits one phone screen with the photo.
- *B — the Products page's full form, opened from the photo.* All six methods,
  every field. Long on a phone, and the form is 1,400 lines inside a 3,700-line
  file; lifting it out is a large change to the page she uses most.
- *C — a link from the photo to the Products page.* Least to build, but she is
  back to typing in one place while looking at another.

**How a priced photo knows its product.**

- *A link of its own* (chosen): a small table, photo ↔ product. No position.
- *A mark put at the middle of the photo.* No new table, but the plain bag's
  orders would then be drawn as a number in the middle of the picture the
  seller gets, where today they are a warning that no colour has been chosen.
- *A column on the photo.* One product a photo; a shelf photo with two bag
  types could then be priced only once.

## How it works

### Where it lives

The Products page gets two tabs under its header: **Product list** (the page
as it is today, and the default) and **Price by photo**. The tab is a query
parameter, as the Shopping List's is, so a link or a reload lands on the same
tab. Owner only: the tab is not shown to staff, and its routes refuse them.

### Price by photo

```
Products
[ Product list ] [ Price by photo ]                    [ Add photos ]

Waiting for price (3)
  STORE A        [photo] [photo]
  STORE B        [photo]

Priced
  STORE A        [photo]      [photo]      [photo]
                  34510        34511        34512
                  Rp 986.000   Rp 742.000   Rp 1.120.000
```

- **Add photos** opens the upload sheet that exists: several photos, one store
  name. Photos added here are marked as added for pricing and get the label
  Chat Order (she can move one to Store Order from the opened photo, as today).
- **Waiting for price**: photos added for pricing that have no product yet and
  no mark. Grouped by store, stores A to Z, newest first inside a store.
- **Priced**: photos added for pricing that have a product. Same grouping,
  newest first. Under each, its products' names and Rupiah prices. The 60
  newest are shown, with a "Show more" for the rest.
- Cards are small squares, the same grid as Chat Order.

### The price form

Tapping a waiting photo opens it with the form under it:

```
[ the photo, whole ]

Code / name   [ 34510        ]
Price         [ 198  ] [ CNY ▾ ]      Weight  [ 600 ] gram
Margin        [ 30 ] %
Selling price   Rp 986.000
Fees 10.000 + 0, as on this store's last product
                                             [ Save product ]
```

- **Code / name** becomes the product's name. The store is the photo's.
- **Currency** is a list of the countries that have a rate, shown by currency
  and name. Choosing one chooses the country, and with it the rate and the
  freight per kilo.
- **Margin** is typed per product: within one store hers range from 10% to 30%.
- **Fees** are not on the form, by her choice. They are shown as one faint line.
- **What the fields start on**: the country, weight, margin and both fees of
  the newest Profit Margin product with a country in the same store (exact
  store name; inactive products count). A store with none starts on the
  Settings defaults (margin, fees, default country) and an empty weight. A
  country that has no rate, or no default country, leaves the currency
  unchosen, which Save refuses.
- **Selling price** is computed as she types, with `calcAbroadPrice`, the
  country's current rate and freight, and the Settings rounding step.
- **Save product** is refused, with the reason beside the field, when the name
  is empty, the price or the weight is not above zero, the margin is not from
  0 to under 100, or no country is chosen.

Saving makes the product (method Profit Margin, with the country's rate and
freight kept on it as the Products form keeps them), ties it to the photo, and
moves the photo to Priced. The sheet stays open showing what was made, with
**Price another product on this photo** for a photo that shows two bag types,
and **Done**.

A name already used in that store is not made twice. The form says so and
offers **Use the existing "34510" for this photo**, which ties that product to
the photo and changes nothing on the product. This is the way out when the bag
was typed into the Products page before its photo went up. It is refused when
that product is already tied to another photo.

Numbers: the price takes two decimals; the weight and the margin are whole
numbers, as they are stored, so the preview and the saved product agree.

Opening a priced photo shows its products with their **current** names and
prices, read from the products (a price corrected in the Product list shows
here), the same button to price another, and Delete photo. Deleting a photo
works as it does today: it is refused only while an order on it is with the
seller, it removes the photo's marks, and it leaves every product as it is.

### What the server does

One request makes the product and ties it to the photo, or does neither. The
server works out the Rupiah price itself, calling `calcAbroadPrice` with the
typed numbers, the country's rate and freight, the fees of the store's last
product (or the defaults) and the rounding step; unlike the Products route it
does not take a price from the browser. The form's
preview uses the same function and the same inputs, so the two agree. If the
rate changed between the preview and the save, the saved price is the server's
and the sheet shows it.

### Chat Order

Chat Order lists a photo only when it needs her:

- it has something to buy on the chosen trip, or
- an order on it is with the seller, or
- pieces were ordered, on the chosen trip, on one of **its products** that is
  on no photo, or
- it was added from Chat Order and has no mark yet ("Tap to mark").

Everything else is behind one line at the bottom, "Show n photos with nothing
to buy", which lists them dimmed as today. That includes photos still waiting
for a price. With no trip chosen nothing is counted as ordered, so only
unmarked photos added from Chat Order show, under the existing "Choose a trip"
line; an order with the seller belongs to a trip and shows once that trip is
chosen, as before this change. A photo she has opened stays listed until she
leaves the page, so that marking the first of several bags on it does not
take it away.

**A photo's products** are: the products marked on it, the products tied to it
by pricing, and every member of the families of both. The tied product counts
by itself, because a bag that was just priced has no family yet. So:

- A customer orders the plain "34510" before any colour exists, or the bag
  comes in one colour only. The priced photo appears in Chat Order with
  "3 pcs not on a photo", and the opened photo offers 34510 to place.
- A customer orders "34510 - Red" and the admin makes that variant. The photo
  appears the same way and offers 34510 - Red. She taps where the red one sits.

From there on it is Part 1. The offer in the opened photo is the existing
"From the same family" row, which now also lists the tied products themselves.

A product can be marked on a different photo from the one it was priced on;
the two ties are independent, and the priced photo stays under Priced.

A photo added for pricing that gets a mark without ever getting a price (the
product existed already and she placed it from Chat Order) is done as far as
pricing goes: it leaves Waiting for price. Removing its last mark puts it back.

## Data

Migration 140, written to be applied by hand in the Supabase SQL editor as
`postgres`, as every migration is.

- `product_photos.for_pricing BOOLEAN NOT NULL DEFAULT FALSE`. True for photos
  added from Price by photo. Never changed afterwards.
- `product_photo_products (photo_id → product_photos ON DELETE CASCADE,
  product_id → products ON DELETE CASCADE, UNIQUE (product_id), created_at)`.
  A product is tied to at most one photo; a photo to any number of products.
  Deleting the product unties it, and a photo left with none and no mark is
  waiting for a price again.
- The audit trigger, as on the other photo tables. No grant to the public
  roles (`invoice_reader`, `catalogue_public`).

Nothing stored says "waiting" or "priced": both are read from whether the
photo has a product tied to it or a mark.

## Left to the builder

- Route, component and helper names; whether the form's starting values come
  with the photo or from their own request.
- How "Show more" pages the Priced list.
- Whether the Priced list is loaded with the tab or when scrolled to.
- The exact wording of refusals.

## Constraints from the project

As in the Part 1 document: read `node_modules/next/dist/docs/` before writing
Next.js code; develop against the local database only and never reset it; work
branches from `development`; `lib/storage.ts` stays on the server; every route
checks the session and the role itself.

- The Products page's list, its add form and its edit modal are not changed.
  The only edit to `ProductsPageClient.tsx` is the tab switch around the list.
- `ProductSearchPicker`, `AddPhotosSheet` and the photo routes are shared with
  Part 1 and Catalogue Posts; anything added to them is optional and defaults
  to today's behaviour.

## Settled with the owner

- Pricing starts on the Products page, not in Chat Order.
- The small form, not the full Products form.
- Fees are not on the form.
- The currency can be changed on the form.
- Setting the price makes the plain product; marking in Chat Order places the
  colours and sizes.
- Photos can still be added from Chat Order.

## Calls made without asking her

- Two tabs on the Products page rather than a page or menu item of its own.
- Fees, weight, margin and currency start on the store's last Profit Margin
  product, then on the Settings defaults.
- Photos added for pricing get the label Chat Order.
- A photo can be priced for more than one product.
- Chat Order hides photos that need nothing, behind a "Show n photos" line,
  rather than listing them dimmed at the bottom.
- Deleting a priced product puts its photo back in Waiting for price.
- A name that already exists in the store can be tied to the photo instead of
  being refused.
- An order on the priced product itself brings its photo into Chat Order.
- A photo added for pricing that was marked but never priced counts as done.
- Deleting a photo keeps today's rules.
- Only Profit Margin with a foreign price; no variants from the photo.
