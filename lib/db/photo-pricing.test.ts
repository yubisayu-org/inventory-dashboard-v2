import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { photoPrice } from "../photo-pricing"
import { deleteProduct } from "./catalog"
import { createPhoto, setMark } from "./product-photos"
import { getProductDefaults } from "./settings"
import {
  getPricingBoard, getPricingCountries, getPricingPhoto, knownStore, pricingStart, priceProductOnPhoto, tieProduct, untieProduct,
  AlreadyTiedError, NameTakenError, PriceRefusedError,
} from "./photo-pricing"

const TAG = "photopricetest"
const RUN = `${TAG}${process.hrtime.bigint()}`
const STORE = `${RUN} store`
let rated = { id: 0, kurs: 0, cargoPerKg: 0 }
let unrated = 0
let count = 0

before(async () => {
  const [a] = await sql<{ id: number }[]>`
    INSERT INTO countries (name, currency, kurs, cargo_per_kg) VALUES (${`${RUN} A`}, 'TST', 2300, 120000) RETURNING id`
  const [b] = await sql<{ id: number }[]>`
    INSERT INTO countries (name, currency, kurs, cargo_per_kg) VALUES (${`${RUN} B`}, 'TSU', 0, 120000) RETURNING id`
  rated = { id: a.id, kurs: 2300, cargoPerKg: 120000 }
  unrated = b.id
})

after(async () => {
  // Photos first: they take their marks and ties with them.
  await sql`DELETE FROM product_photos WHERE created_by = ${TAG}`
  await sql`DELETE FROM products WHERE store LIKE ${`${TAG}%`}`
  await sql`DELETE FROM countries WHERE name LIKE ${`${TAG}%`}`
  await sql.end()
})

function makePhoto(over: { forPricing?: boolean; store?: string } = {}) {
  return createPhoto({
    store: over.store ?? STORE, label: "chat", imagePath: `${TAG}/full.jpg`, thumbPath: `${TAG}/thumb.jpg`,
    width: 1600, height: 1200, createdBy: TAG, forPricing: over.forPricing ?? true,
  })
}

const typed = (over: Partial<Parameters<typeof priceProductOnPhoto>[1]> = {}) => ({
  name: `${RUN} ${count++}`, valas: 198, gram: 600, profitPct: 30, countryId: rated.id, ...over,
})

async function makeProduct(store = STORE): Promise<number> {
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price) VALUES (${`${RUN} made ${count++}`}, ${store}, 1) RETURNING id`
  return p.id
}

async function where(photoId: number) {
  const board = await getPricingBoard()
  return {
    waiting: board.waiting.some((p) => p.id === photoId),
    priced: board.priced.some((p) => p.id === photoId),
  }
}

test("a photo added for pricing waits until a product is priced on it", async () => {
  const photo = await makePhoto()
  assert.equal(photo.forPricing, true)
  assert.deepEqual(await where(photo.id), { waiting: true, priced: false })

  const made = await sql.begin((tx) => priceProductOnPhoto(photo.id, typed(), tx))
  assert.deepEqual(await where(photo.id), { waiting: false, priced: true })
  const listed = (await getPricingBoard()).priced.find((p) => p.id === photo.id)
  assert.deepEqual(listed?.products, [made])
  assert.deepEqual((await getPricingPhoto(photo.id))?.products, [made])
})

test("a photo added from Chat Order is never in the pricing lists", async () => {
  const photo = await makePhoto({ forPricing: false })
  assert.equal(photo.forPricing, false)
  assert.deepEqual(await where(photo.id), { waiting: false, priced: false })
  assert.equal(await getPricingPhoto(photo.id), null)
  await assert.rejects(sql.begin((tx) => priceProductOnPhoto(photo.id, typed(), tx)), PriceRefusedError)
})

test("a photo for pricing that was marked instead is done: neither waiting nor priced", async () => {
  const photo = await makePhoto()
  await setMark({ photoId: photo.id, productId: await makeProduct(), x: 0.5, y: 0.5 })
  assert.deepEqual(await where(photo.id), { waiting: false, priced: false })
})

test("the product is made the Profit Margin way, at the price the form showed", async () => {
  // A store of its own, so the fees are the Settings ones whatever the other tests made.
  const store = `${RUN} fresh`
  const photo = await makePhoto({ store })
  const start = await pricingStart(store)
  const defaults = await getProductDefaults()
  assert.deepEqual(start, {
    countryId: start.countryId, gram: null, profitPct: Math.round(defaults.profitPct),
    operationalFee: defaults.operationalFee, packingFee: defaults.packingFee, roundTo: defaults.profitMarginRoundTo,
    from: "settings",
  })

  const inputs = typed({ valas: 59.9, gram: 450, profitPct: 25 })
  const made = await sql.begin((tx) => priceProductOnPhoto(photo.id, inputs, tx))
  const expected = photoPrice(inputs, rated, start)
  assert.ok(expected > 0)
  assert.deepEqual(made, { id: made.id, name: inputs.name, price: expected })

  const [row] = await sql`SELECT * FROM products WHERE id = ${made.id}`
  assert.equal(row.store, store)
  assert.equal(row.pricing_method, "overseas")
  assert.equal(row.country_id, rated.id)
  assert.equal(Number(row.valas), 59.9)
  assert.equal(row.gram, 450)
  assert.equal(row.profit_pct, 25)
  assert.equal(Number(row.kurs), rated.kurs)
  assert.equal(row.cargo_per_kg, rated.cargoPerKg)
  assert.equal(row.operational_fee, start.operationalFee)
  assert.equal(row.packing_fee, start.packingFee)
  assert.equal(row.price, expected)
  assert.equal(row.family_id, null)
})

test("the next photo of a store starts on what its last product used", async () => {
  const store = `${RUN} run`
  const first = await makePhoto({ store })
  await sql.begin((tx) => priceProductOnPhoto(first.id, typed({ gram: 700, profitPct: 22 }), tx))
  // Fees are not typed: the store's own are whatever its last product carries.
  await sql`UPDATE products SET operational_fee = 10000, packing_fee = 0 WHERE store = ${store}`

  const start = await pricingStart(store)
  assert.equal(start.countryId, rated.id)
  assert.equal(start.gram, 700)
  assert.equal(start.profitPct, 22)
  assert.equal(start.operationalFee, 10000)
  assert.equal(start.packingFee, 0)
  assert.equal(start.from, "store")

  const second = await makePhoto({ store })
  const inputs = typed()
  const made = await sql.begin((tx) => priceProductOnPhoto(second.id, inputs, tx))
  assert.equal(made.price, photoPrice(inputs, rated, start))
  const [row] = await sql`SELECT operational_fee, packing_fee FROM products WHERE id = ${made.id}`
  assert.deepEqual({ ...row }, { operational_fee: 10000, packing_fee: 0 })
})

test("a start never offers a country without a rate, and only products priced the same way count", async () => {
  const store = `${RUN} odd`
  await sql`
    INSERT INTO products (name, store, price, pricing_method, country_id, gram, profit_pct)
    VALUES (${`${RUN} rupiah`}, ${store}, 1, 'tier_fee', NULL, 111, 11)`
  assert.equal((await pricingStart(store)).gram, null)

  await sql`
    INSERT INTO products (name, store, price, pricing_method, country_id, gram, profit_pct)
    VALUES (${`${RUN} unrated`}, ${store}, 1, 'overseas', ${unrated}, 222, 12)`
  const start = await pricingStart(store)
  assert.equal(start.gram, 222)
  assert.equal(start.profitPct, 12)
  assert.equal(start.countryId, null)

  const countries = await getPricingCountries()
  assert.ok(countries.some((c) => c.id === rated.id && c.currency === "TST" && c.kurs === 2300 && c.cargoPerKg === 120000))
  assert.ok(!countries.some((c) => c.id === unrated))
})

test("a currency without a rate is refused, and nothing is made", async () => {
  const photo = await makePhoto()
  const inputs = typed({ countryId: unrated })
  await assert.rejects(sql.begin((tx) => priceProductOnPhoto(photo.id, inputs, tx)), PriceRefusedError)
  assert.equal((await sql`SELECT id FROM products WHERE name = ${inputs.name}`).length, 0)
  assert.deepEqual(await where(photo.id), { waiting: true, priced: false })
})

test("a failure after the product is made leaves neither the product nor the tie", async () => {
  const photo = await makePhoto()
  const inputs = typed()
  await assert.rejects(sql.begin(async (tx) => {
    await priceProductOnPhoto(photo.id, inputs, tx)
    throw new Error("later in the same request")
  }))
  assert.equal((await sql`SELECT id FROM products WHERE name = ${inputs.name}`).length, 0)
  assert.deepEqual(await where(photo.id), { waiting: true, priced: false })
})

test("a name the store already has is not made twice, and says which product has it", async () => {
  const first = await makePhoto()
  const inputs = typed()
  const made = await sql.begin((tx) => priceProductOnPhoto(first.id, inputs, tx))

  // Tied to the first photo: the second cannot use it.
  const second = await makePhoto()
  await assert.rejects(
    sql.begin((tx) => priceProductOnPhoto(second.id, { ...inputs, valas: 5 }, tx)),
    // With its price, so the form can say that the price she just typed is not used.
    (err: unknown) => err instanceof NameTakenError && err.existing.id === made.id && err.tiedTo === first.id
      && err.existing.price === made.price,
  )
  // Typed in other letters' case it is the same product to her: a phone's keyboard decides
  // the case as often as she does.
  await assert.rejects(
    sql.begin((tx) => priceProductOnPhoto(second.id, { ...inputs, name: inputs.name.toUpperCase() }, tx)),
    (err: unknown) => err instanceof NameTakenError && err.existing.id === made.id && err.existing.name === inputs.name,
  )
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM products WHERE lower(name) = lower(${inputs.name})`
  assert.equal(n, 1)

  // Typed into the Products page before its photo went up: free to use.
  const existing = await makeProduct()
  const [{ name }] = await sql<{ name: string }[]>`SELECT name FROM products WHERE id = ${existing}`
  await assert.rejects(
    sql.begin((tx) => priceProductOnPhoto(second.id, { ...inputs, name }, tx)),
    (err: unknown) => err instanceof NameTakenError && err.existing.id === existing && err.tiedTo === null,
  )
})

test("an existing product can be tied to a photo, once, and only in its own store", async () => {
  const photo = await makePhoto()
  const product = await makeProduct()
  const tied = await sql.begin((tx) => tieProduct(photo.id, product, tx))
  assert.deepEqual(tied, { id: product, name: tied.name, price: 1 })
  assert.deepEqual(await where(photo.id), { waiting: false, priced: true })
  // Again on the same photo changes nothing.
  assert.deepEqual(await sql.begin((tx) => tieProduct(photo.id, product, tx)), tied)

  const other = await makePhoto()
  await assert.rejects(sql.begin((tx) => tieProduct(other.id, product, tx)), AlreadyTiedError)
  await assert.rejects(sql.begin(async (tx) => tieProduct(other.id, await makeProduct(`${RUN} elsewhere`), tx)), PriceRefusedError)
  await assert.rejects(sql.begin((tx) => tieProduct(other.id, 2_000_000_000, tx)), PriceRefusedError)
})

test("untying, or deleting the product, puts the photo back in waiting", async () => {
  const photo = await makePhoto()
  const made = await sql.begin((tx) => priceProductOnPhoto(photo.id, typed(), tx))
  await untieProduct(photo.id, made.id)
  assert.deepEqual(await where(photo.id), { waiting: true, priced: false })
  assert.equal((await sql`SELECT id FROM products WHERE id = ${made.id}`).length, 1)

  await sql.begin((tx) => tieProduct(photo.id, made.id, tx))
  assert.deepEqual(await where(photo.id), { waiting: false, priced: true })
  // A tie, unlike a mark, never stops a product from being deleted.
  await deleteProduct(made.id)
  assert.deepEqual(await where(photo.id), { waiting: true, priced: false })
})

test("a priced photo shows the product's name and price as they are now", async () => {
  const photo = await makePhoto()
  const made = await sql.begin((tx) => priceProductOnPhoto(photo.id, typed(), tx))
  await sql`UPDATE products SET price = 123000, name = ${`${made.name} fixed`} WHERE id = ${made.id}`
  assert.deepEqual((await getPricingPhoto(photo.id))?.products, [{ id: made.id, name: `${made.name} fixed`, price: 123000 }])
})

test("a photo priced for two kinds of bag lists both, in the order they were made", async () => {
  const photo = await makePhoto()
  const a = await sql.begin((tx) => priceProductOnPhoto(photo.id, typed(), tx))
  const b = await sql.begin((tx) => priceProductOnPhoto(photo.id, typed(), tx))
  assert.deepEqual((await getPricingPhoto(photo.id))?.products.map((p) => p.id), [a.id, b.id])
})

test("Priced lists first the photo priced last, whenever it was added", async () => {
  const early = await makePhoto()
  const late = await makePhoto()
  await sql.begin((tx) => priceProductOnPhoto(late.id, typed(), tx))
  await sql.begin((tx) => priceProductOnPhoto(early.id, typed(), tx))
  const mine = (await getPricingBoard()).priced.map((p) => p.id).filter((id) => id === early.id || id === late.id)
  assert.deepEqual(mine, [early.id, late.id])
})

test("a store typed in other letters' case is the store her products are in", async () => {
  const spelled = `${RUN} Spelled`
  for (const store of [spelled.toUpperCase(), spelled.toUpperCase(), spelled]) {
    await sql`INSERT INTO products (name, store, price) VALUES (${`${RUN} made ${count++}`}, ${store}, 1)`
  }
  // The spelling most of its products have, whatever was typed and with the spaces around it gone.
  assert.equal(await knownStore(`  ${spelled.toLowerCase()} `), spelled.toUpperCase())
  assert.equal(await knownStore(spelled), spelled.toUpperCase())
  // A store with no products yet is kept as typed.
  assert.equal(await knownStore(` ${RUN} Brand New `), `${RUN} Brand New`)
})
