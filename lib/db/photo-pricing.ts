import sql from "../db-pool"
import type { PhotoInfo } from "../chat-order-math"
import { photoPrice, type PriceInputs, type PriceStart, type PricingCountry } from "../photo-pricing"
import type { DBExecutor } from "./actor"
import { addProduct, getCountries } from "./catalog"
import { getProductDefaults } from "./settings"

// A photo added on the Products page waits for its price. Typing the price on it makes the
// plain product and ties the two together (product_photo_products). A tie has no place on
// the photo: where each colour sits is said later, by a mark.
//
// Nothing stores "waiting" or "priced". A photo for pricing with no tie and no mark is
// waiting; with a tie it is priced; marked but never priced, it is neither, because the
// product it shows existed already.

/** A product tied to a photo, as it is now: a price corrected in the Product list shows. */
export interface PricedProduct {
  id: number
  name: string
  price: number
}

/**
 * The store as her products spell it. A store typed "Muji" where the products are in "MUJI"
 * would otherwise be a second store: its photos priced from Settings and not from the
 * store's last product, and a code the store already has made a second time. A store with
 * no products yet is kept as typed.
 */
export async function knownStore(typed: string, db: DBExecutor = sql): Promise<string> {
  const store = typed.trim()
  const [known] = await db<{ store: string }[]>`
    SELECT store FROM products
     WHERE lower(btrim(store)) = lower(${store})
     GROUP BY store
     ORDER BY count(*) DESC, store
     LIMIT 1`
  return known?.store ?? store
}

export interface PricingPhoto extends PhotoInfo {
  products: PricedProduct[]
}

/** The form cannot become a product, or this photo or product cannot be tied. */
export class PriceRefusedError extends Error {}

/** The store already has a product of that name. `tiedTo`: the photo it is tied to, if any. */
export class NameTakenError extends Error {
  constructor(public existing: PricedProduct, public tiedTo: number | null, store: string) {
    super(store ? `${existing.name} already exists in ${store}.` : `${existing.name} already exists.`)
  }
}

export class AlreadyTiedError extends Error {
  constructor(name: string) {
    super(`${name} is already tied to another photo.`)
  }
}

interface PhotoRow extends PhotoInfo { marked: boolean }
type Listed = PricingPhoto & { marked: boolean; pricedAt: number }

async function pricingPhotos(photoId: number | null, db: DBExecutor): Promise<Listed[]> {
  const [photos, ties] = await Promise.all([
    db<PhotoRow[]>`
      SELECT ph.id, ph.store, ph.label, ph.width, ph.height, ph.for_pricing AS "forPricing",
             EXISTS (SELECT 1 FROM product_photo_marks m WHERE m.photo_id = ph.id) AS marked
        FROM product_photos ph
       WHERE ph.for_pricing AND (${photoId}::int IS NULL OR ph.id = ${photoId})
       ORDER BY ph.id DESC`,
    db<(PricedProduct & { photoId: number; tieId: number })[]>`
      SELECT t.photo_id AS "photoId", t.id AS "tieId", p.id, p.name, p.price
        FROM product_photo_products t
        JOIN product_photos ph ON ph.id = t.photo_id
        JOIN products p ON p.id = t.product_id
       WHERE ph.for_pricing AND (${photoId}::int IS NULL OR ph.id = ${photoId})
       ORDER BY t.id`,
  ])
  const byPhoto = new Map<number, (PricedProduct & { tieId: number })[]>()
  for (const tie of ties) byPhoto.set(tie.photoId, [...(byPhoto.get(tie.photoId) ?? []), tie])
  return photos.map((photo) => {
    const own = byPhoto.get(photo.id) ?? []
    return {
      ...photo,
      products: own.map(({ id, name, price }) => ({ id, name, price })),
      // Ties are numbered as they are made: the highest is the last product priced on it.
      pricedAt: Math.max(0, ...own.map((t) => t.tieId)),
    }
  })
}

const withoutMarked = ({ marked: _marked, pricedAt: _pricedAt, ...photo }: Listed): PricingPhoto => photo

/**
 * Waiting: newest photo first. Priced: the photo priced last first, whenever it was added,
 * because prices come back from sellers in no order and she looks for the one she just did.
 */
export async function getPricingBoard(
  db: DBExecutor = sql,
): Promise<{ waiting: PricingPhoto[]; priced: PricingPhoto[] }> {
  const photos = await pricingPhotos(null, db)
  return {
    waiting: photos.filter((p) => p.products.length === 0 && !p.marked).map(withoutMarked),
    priced: photos.filter((p) => p.products.length > 0).sort((a, b) => b.pricedAt - a.pricedAt).map(withoutMarked),
  }
}

/** A photo that was added for pricing, with its products; null for any other photo. */
export async function getPricingPhoto(photoId: number, db: DBExecutor = sql): Promise<PricingPhoto | null> {
  const [photo] = await pricingPhotos(photoId, db)
  return photo ? withoutMarked(photo) : null
}

/** The countries a price can be typed in: those that have a rate. */
export async function getPricingCountries(db: DBExecutor = sql): Promise<PricingCountry[]> {
  return (await getCountries(db))
    .filter((c) => c.kurs > 0)
    .map(({ id, name, currency, kurs, cargoPerKg }) => ({ id, name, currency, kurs, cargoPerKg }))
}

/**
 * What the form starts on for a store, and the fees and rounding a product made there takes.
 *
 * From the store's newest product priced the Profit Margin way with a country, because a run
 * of bags from one shop is priced alike; a store without one starts on the Settings values
 * and no weight. A country that has no rate is not offered: the form then starts with no
 * currency chosen.
 */
export async function pricingStart(store: string, db: DBExecutor = sql): Promise<PriceStart> {
  const [[last], defaults, countries] = await Promise.all([
    db<{ countryId: number; gram: number; profitPct: number; operationalFee: number; packingFee: number }[]>`
      SELECT country_id AS "countryId", gram, profit_pct AS "profitPct",
             operational_fee AS "operationalFee", packing_fee AS "packingFee"
        FROM products
       WHERE store = ${store} AND pricing_method = 'overseas' AND country_id IS NOT NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    getProductDefaults(db),
    getPricingCountries(db),
  ])
  const rated = (id: number | null) => (id !== null && countries.some((c) => c.id === id) ? id : null)
  const roundTo = defaults.profitMarginRoundTo
  if (last) {
    return {
      countryId: rated(last.countryId),
      gram: last.gram > 0 ? last.gram : null,
      profitPct: last.profitPct,
      operationalFee: last.operationalFee,
      packingFee: last.packingFee,
      roundTo,
      from: "store",
    }
  }
  return {
    countryId: rated(defaults.defaultCountryId),
    gram: null,
    // The Settings margin may carry decimals; a product's is a whole number.
    profitPct: Math.round(defaults.profitPct),
    operationalFee: defaults.operationalFee,
    packingFee: defaults.packingFee,
    roundTo,
    from: "settings",
  }
}

/** Held until the transaction ends, so two saves on one photo take their turn. */
async function lockPricingPhoto(photoId: number, db: DBExecutor): Promise<{ store: string }> {
  const [photo] = await db<{ store: string; forPricing: boolean }[]>`
    SELECT store, for_pricing AS "forPricing" FROM product_photos WHERE id = ${photoId} FOR UPDATE`
  if (!photo) throw new PriceRefusedError("This photo is gone.")
  if (!photo.forPricing) throw new PriceRefusedError("This photo was not added for pricing.")
  return { store: photo.store }
}

/**
 * Makes the plain product a photo shows and ties it to the photo. Run inside a transaction:
 * the product and the tie are made together or not at all.
 *
 * The price is worked out here, from the country's rate and freight as they are now and the
 * fees of `pricingStart`, with the same function the form previews it with. Nothing the
 * browser computed is taken.
 */
export async function priceProductOnPhoto(
  photoId: number,
  inputs: PriceInputs,
  db: DBExecutor,
): Promise<PricedProduct> {
  const { store } = await lockPricingPhoto(photoId, db)

  // One save at a time for a store, until this transaction ends: two photos of one store
  // saved in the same moment with one name would each find it free. The table's own rule
  // catches that only when the letters' case is the same too.
  await db`SELECT pg_advisory_xact_lock(hashtext(${`price-by-photo:${store.toLowerCase()}`}))`

  // Asked first, because the answer is hers to act on: the insert's own refusal would only
  // say that something clashed. Whatever the letters' case: the table would take "34510a"
  // beside "34510A" as a second product, and to her they are one.
  const [existing] = await db<(PricedProduct & { tiedTo: number | null })[]>`
    SELECT p.id, p.name, p.price,
           (SELECT t.photo_id FROM product_photo_products t WHERE t.product_id = p.id) AS "tiedTo"
      FROM products p
     WHERE lower(p.name) = lower(${inputs.name}) AND p.store = ${store}
     ORDER BY (p.name = ${inputs.name}) DESC, p.id
     LIMIT 1`
  if (existing) {
    throw new NameTakenError({ id: existing.id, name: existing.name, price: existing.price }, existing.tiedTo, store)
  }

  const country = (await getPricingCountries(db)).find((c) => c.id === inputs.countryId)
  if (!country) throw new PriceRefusedError("That currency has no rate. Set it in Currencies first.")

  const start = await pricingStart(store, db)
  const price = photoPrice(inputs, country, start)
  // Above what the price column holds is no price either.
  if (!(price > 0 && price <= 2_000_000_000)) throw new PriceRefusedError("These numbers do not come to a price.")

  const { id } = await addProduct({
    name: inputs.name,
    store,
    price,
    gram: inputs.gram,
    countryId: country.id,
    valas: inputs.valas,
    // Kept on the product, as the Products form keeps them: a later change of the rate
    // does not move a price that was already quoted.
    kurs: country.kurs,
    tieredKurs: null,
    cargoPerKg: country.cargoPerKg,
    pricingMethod: "overseas",
    flatFeeMode: "fixed",
    profitPct: inputs.profitPct,
    operationalFee: start.operationalFee,
    packingFee: start.packingFee,
    cost: 0,
    profitFixed: 0,
  }, db)
  await db`INSERT INTO product_photo_products (photo_id, product_id) VALUES (${photoId}, ${id})`
  return { id, name: inputs.name, price }
}

/**
 * Ties a product that already exists to a photo, changing nothing on the product. For a bag
 * that was typed into the Products page before its photo went up. Run inside a transaction.
 */
export async function tieProduct(photoId: number, productId: number, db: DBExecutor): Promise<PricedProduct> {
  const { store } = await lockPricingPhoto(photoId, db)
  const [product] = await db<(PricedProduct & { store: string; tiedTo: number | null })[]>`
    SELECT p.id, p.name, p.price, p.store,
           (SELECT t.photo_id FROM product_photo_products t WHERE t.product_id = p.id) AS "tiedTo"
      FROM products p WHERE p.id = ${productId}`
  if (!product) throw new PriceRefusedError("That product is gone.")
  if (product.store.trim() !== store.trim()) {
    throw new PriceRefusedError(`${product.name} is in another store than this photo.`)
  }
  if (product.tiedTo !== null && product.tiedTo !== photoId) throw new AlreadyTiedError(product.name)
  if (product.tiedTo === null) {
    await db`INSERT INTO product_photo_products (photo_id, product_id) VALUES (${photoId}, ${productId})`
  }
  return { id: product.id, name: product.name, price: product.price }
}

/** The product stays as it is. A photo left with no product and no mark waits again. */
export async function untieProduct(photoId: number, productId: number, db: DBExecutor = sql): Promise<void> {
  await db`DELETE FROM product_photo_products WHERE photo_id = ${photoId} AND product_id = ${productId}`
}
