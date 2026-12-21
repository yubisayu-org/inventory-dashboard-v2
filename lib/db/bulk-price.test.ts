import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import postgres from "postgres"
import sql from "../db-pool"
import { addProduct, getProductsByIds } from "./catalog"
import { getProductDefaults } from "./settings"
import { withActor, type DBExecutor } from "./actor"
import { linkAsVariants } from "./product-families"
import { calcAbroadPrice, calcRupiahFeePrice, ceilTo, toFlatFeeMode, toPricingMethod } from "../pricing"
import { RUPIAH_TIER_FEE_ROUND_TO } from "../tier-fee"
import { computeProductPrice } from "../pricing-server"
import { buildProductSaveBody, draftFromRow } from "../product-save-body"
import { saveProduct } from "../product-save-server"
import { runBulkPrice, BulkPriceError, BULK_PRICE_MAX, type BulkPriceResult } from "./bulk-price"
import { PRODUCT_UPDATE_BATCH } from "./catalog"

// A bulk Reprice must store exactly what opening each product and pressing Save would. The
// twin test is the proof: every product is seeded twice from the same inputs, one twin is
// saved the way the Edit Product modal saves, the other is repriced in bulk, and the two
// stored rows must agree column for column.
//
// Anything that changes shared settings (a country's rate, the rounding step) happens inside
// a transaction that is rolled back, so test files running alongside never see it.

const TAG = "bulktest"
const TWINS = `${TAG}-twins`
const FAM = `${TAG}-fam`
const SOLO = `${TAG}-solo`
const MIX = `${TAG}-mix`
const FAIL = `${TAG}-fail`
const ORD = `${TAG}-ord`
const MANY = `${TAG}-many`
const EVENT = `${TAG}-event`
const CUSTOMER = `${TAG}cust`
const FAIL_FN = "bulktest_fail_fn"

const COUNTRY = { kurs: 110, cargoPerKg: 150000, flatKurs: 115 }
const NEW_RATE = { kurs: 125, cargoPerKg: 170000 }
const RATE_COST_KURS = 105
let countryId = 0
let otherCountryId = 0

type AddBody = Record<string, unknown> & { pricingMethod: string }

function addBodies(cid: number, roundTo: number): Record<string, AddBody> {
  const valasRow = { countryId: cid, valas: 1000, kurs: COUNTRY.kurs, gram: 500, cargoPerKg: COUNTRY.cargoPerKg }
  const rateRow = { ...valasRow, kurs: RATE_COST_KURS, packingFee: 5000 }
  return {
    "overseas": overseasBody(cid, roundTo),
    "tier_fee valas": { pricingMethod: "tier_fee", ...valasRow, profitFixed: 25000 },
    "tier_fee rupiah": {
      pricingMethod: "tier_fee", countryId: null, cost: 101200, profitFixed: 15000,
      price: ceilTo(calcRupiahFeePrice(101200, 15000), RUPIAH_TIER_FEE_ROUND_TO),
    },
    "flat_fee fixed valas": { pricingMethod: "flat_fee", flatFeeMode: "fixed", ...valasRow },
    "flat_fee pct valas": { pricingMethod: "flat_fee", flatFeeMode: "percent", ...valasRow },
    "flat_fee fixed rupiah": { pricingMethod: "flat_fee", flatFeeMode: "fixed", countryId: null, cost: 50000 },
    "flat_kurs": { pricingMethod: "flat_kurs", ...rateRow },
    "tier_kurs": { pricingMethod: "tier_kurs", ...rateRow },
    "target_price valas": { pricingMethod: "target_price", ...valasRow, price: 200000 },
    "target_price rupiah": { pricingMethod: "target_price", countryId: null, cost: 80000, price: 120000 },
  }
}

const OVERSEAS_INPUTS = { valas: 16500, gram: 900, profitPct: 20, operationalFee: 5000, packingFee: 5000 }

function overseasBody(cid: number, roundTo: number, valas = OVERSEAS_INPUTS.valas): AddBody {
  return {
    pricingMethod: "overseas", countryId: cid, ...OVERSEAS_INPUTS, valas, kurs: COUNTRY.kurs,
    cargoPerKg: COUNTRY.cargoPerKg,
    price: calcAbroadPrice({
      ...OVERSEAS_INPUTS, valas, kurs: COUNTRY.kurs, cargoPerKg: COUNTRY.cargoPerKg, roundTo,
    }).price,
  }
}

/** The POST /api/sheets/products handler's write, minus the session. */
async function addLikePost(name: string, store: string, body: AddBody): Promise<number> {
  const pricingMethod = toPricingMethod(body.pricingMethod)
  const flatFeeMode = toFlatFeeMode(body.flatFeeMode)
  const cid = body.countryId != null ? Number(body.countryId) : null
  return withActor(TAG, async (tx) => {
    const priced = await computeProductPrice({ pricingMethod, flatFeeMode, countryId: cid, body, db: tx })
    const { id } = await addProduct({
      name,
      store,
      price: priced.price,
      gram: Number(body.gram) || 0,
      countryId: cid,
      valas: Number(body.valas) || 0,
      kurs: Number(body.kurs) || 0,
      tieredKurs: priced.tieredKurs,
      cargoPerKg: Number(body.cargoPerKg) || 0,
      profitPct: Number(body.profitPct) || 0,
      operationalFee: Number(body.operationalFee ?? 5000),
      packingFee: Number(body.packingFee ?? 5000),
      cost: priced.cost ?? (Number(body.cost) || 0),
      profitFixed: priced.profitFixed ?? (Number(body.profitFixed) || 0),
      pricingMethod,
      flatFeeMode,
    }, tx)
    return id
  })
}

const twins = new Map<string, { a: number; b: number }>()
const famIds: number[] = []
let familyId = 0
let soloId = 0
const mix = { home: 0, away: 0, rupiah: 0, rateNoCountry: 0 }
const failIds: number[] = []
let ordProductId = 0
let roundTo = 0
let manyIds: number[] = []

// A client of its own whose `debug` hook sees every statement actually sent — BEGIN,
// SAVEPOINT, the lot — so a test can count the round trips a bulk action costs. (The main
// pool's instrumentation counts a whole transaction as one call.)
let sent = 0
const counted = postgres(process.env.DATABASE_URL!, {
  max: 1, prepare: false, onnotice: () => {}, debug: () => { sent++ },
})

/** Statements fn sent inside one transaction, which is then rolled back. */
async function countStatements<T>(fn: (tx: DBExecutor) => Promise<T>): Promise<{ result: T; statements: number }> {
  let out: { result: T; statements: number } | undefined
  try {
    await counted.begin(async (tx) => {
      await tx`SELECT set_config('app.actor', ${TAG}, true)`
      sent = 0
      const result = await fn(tx)
      out = { result, statements: sent }
      throw new Rollback()
    })
  } catch (err) {
    if (!(err instanceof Rollback)) throw err
  }
  return out!
}

before(async () => {
  const [c] = await sql<{ id: number }[]>`
    INSERT INTO countries (name, currency, kurs, cargo_per_kg, flat_kurs)
    VALUES (${`${TAG} land`}, 'XTB', ${COUNTRY.kurs}, ${COUNTRY.cargoPerKg}, ${COUNTRY.flatKurs})
    RETURNING id`
  countryId = c.id
  await sql`
    INSERT INTO country_kurs_tiers (country_id, min_valas, kurs)
    VALUES (${countryId}, 0, 118), (${countryId}, 500, 116)`
  const [o] = await sql<{ id: number }[]>`
    INSERT INTO countries (name, currency, kurs, cargo_per_kg, flat_kurs)
    VALUES (${`${TAG} other land`}, 'XTC', 90, 120000, 95)
    RETURNING id`
  otherCountryId = o.id
  ;({ profitMarginRoundTo: roundTo } = await getProductDefaults())

  for (const [label, body] of Object.entries(addBodies(countryId, roundTo))) {
    twins.set(label, {
      a: await addLikePost(`${TAG} ${label} A`, TWINS, body),
      b: await addLikePost(`${TAG} ${label} B`, TWINS, body),
    })
  }

  for (let i = 1; i <= 5; i++) famIds.push(await addLikePost(`${TAG} tote ${i}`, FAM, overseasBody(countryId, roundTo)))
  familyId = (await withActor(TAG, (tx) => linkAsVariants({
    name: `${TAG} tote`, members: famIds.map((id, i) => ({ id, label: `Size ${i + 1}` })),
  }, tx))).id

  soloId = await addLikePost(`${TAG} solo`, SOLO, overseasBody(countryId, roundTo))

  mix.home = await addLikePost(`${TAG} home`, MIX, overseasBody(countryId, roundTo))
  mix.away = await addLikePost(`${TAG} away`, MIX, overseasBody(otherCountryId, roundTo))
  mix.rupiah = await addLikePost(`${TAG} rupiah`, MIX, {
    pricingMethod: "target_price", countryId: null, cost: 80000, price: 120000,
  })
  // The add path refuses a Rate product with no country, but older rows can be in that state.
  const [r] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, gram, country_id, valas, kurs, pricing_method)
    VALUES (${`${TAG} rate no country`}, ${MIX}, 150000, 500, NULL, 1000, 105, 'tier_kurs')
    RETURNING id`
  mix.rateNoCountry = r.id

  for (let i = 1; i <= 3; i++) failIds.push(await addLikePost(`${TAG} fail ${i}`, FAIL, overseasBody(countryId, roundTo)))
  ordProductId = await addLikePost(`${TAG} ordered`, ORD, overseasBody(countryId, roundTo))
  // Stale prices, so a Reprice has something to write.
  await sql`UPDATE products SET price = 1 WHERE store IN (${FAIL}, ${ORD})`

  await sql`INSERT INTO events (name, warehouse_id) SELECT ${EVENT}, id FROM warehouses ORDER BY id LIMIT 1`
  await sql`INSERT INTO customers (instagram_id) VALUES (${CUSTOMER})`
  await sql`
    INSERT INTO orders (event, customer, product_id, unit_price, unit)
    VALUES (${EVENT}, ${CUSTOMER}, ${ordProductId}, 77777, 1)`

  await sql`
    INSERT INTO products (name, store, price, gram, country_id, valas, kurs, cargo_per_kg, packing_fee, pricing_method)
    SELECT ${`${TAG} many `} || g, ${MANY}, 1, 500, ${countryId}, 1000, 105, 150000, 5000, 'tier_kurs'
    FROM generate_series(1, ${BULK_PRICE_MAX + 1}::int) g`
  manyIds = (await sql<{ id: number }[]>`SELECT id FROM products WHERE store = ${MANY} ORDER BY id`).map((r) => r.id)
})

async function dropFailTrigger() {
  await sql.unsafe(`DROP TRIGGER IF EXISTS ${FAIL_FN} ON products`)
  await sql.unsafe(`DROP FUNCTION IF EXISTS ${FAIL_FN}()`)
}

after(async () => {
  await dropFailTrigger()
  await sql`DELETE FROM orders WHERE event = ${EVENT}`
  await sql`DELETE FROM events WHERE name = ${EVENT}`
  await sql`DELETE FROM customers WHERE instagram_id = ${CUSTOMER}`
  await sql`DELETE FROM products WHERE store LIKE ${`${TAG}-%`}`
  await sql`DELETE FROM product_families WHERE store LIKE ${`${TAG}-%`}`
  await sql`DELETE FROM country_kurs_tiers WHERE country_id IN (${countryId}, ${otherCountryId})`
  await sql`DELETE FROM countries WHERE id IN (${countryId}, ${otherCountryId})`
  await sql.end()
  await counted.end()
})

class Rollback extends Error {}

/** Run fn in a transaction that is always rolled back. */
async function rolledBack(fn: (tx: DBExecutor) => Promise<void>): Promise<void> {
  try {
    await withActor(TAG, async (tx) => {
      await fn(tx)
      throw new Rollback()
    })
  } catch (err) {
    if (!(err instanceof Rollback)) throw err
  }
}

/** Inside a rolled-back transaction: the country's rate and freight move, and so does the
 *  Profit Margin rounding step. */
async function withNewRates(fn: (tx: DBExecutor, newRoundTo: number) => Promise<void>): Promise<void> {
  const newRoundTo = roundTo === 5000 ? 2000 : 5000
  await rolledBack(async (tx) => {
    await tx`UPDATE countries SET kurs = ${NEW_RATE.kurs}, cargo_per_kg = ${NEW_RATE.cargoPerKg} WHERE id = ${countryId}`
    await tx`UPDATE product_defaults SET profit_margin_round_to = ${newRoundTo} WHERE id = 1`
    await fn(tx, newRoundTo)
  })
}

async function storedRows(ids: number[], db: DBExecutor = sql) {
  return db`SELECT * FROM products WHERE id IN ${db(ids)} ORDER BY id`
}

function withoutIdentity(row: Record<string, unknown>) {
  const { id: _id, name: _name, created_at: _c, updated_at: _u, ...rest } = row
  return rest
}

function statusOf(result: BulkPriceResult, id: number) {
  const row = result.rows.find((r) => r.id === id)
  assert.ok(row, `row ${id} in the result`)
  return row
}

test("reprice writes what a manual save writes, for every method", async () => {
  const aIds = [...twins.values()].map((t) => t.a)
  // With nothing changed, a dry run finds nothing to do: the comparison is not noisy.
  const idle = await withActor(TAG, (tx) => runBulkPrice({ action: "reprice", target: { ids: aIds }, dryRun: true }, tx))
  assert.equal(idle.totals.unchanged, aIds.length, JSON.stringify(idle.rows.filter((r) => r.status !== "unchanged")))

  await withNewRates(async (tx, newRoundTo) => {
    for (const { b } of twins.values()) {
      const [rowB] = await getProductsByIds([b], tx)
      const body = buildProductSaveBody(draftFromRow(rowB), {
        row: rowB,
        country: rowB.countryId != null ? NEW_RATE : null,
        profitMarginRoundTo: newRoundTo,
      })
      await saveProduct(b, body, tx)
    }
    const result = await runBulkPrice({ action: "reprice", target: { ids: aIds }, dryRun: false }, tx)
    assert.ok(result.totals.price_changed > 0, "the new rate moved at least one price")
    assert.equal(statusOf(result, twins.get("overseas")!.a).status, "price_changed")

    for (const [label, { a, b }] of twins) {
      const [rowA, rowB] = await storedRows([a, b], tx)
      assert.deepEqual(withoutIdentity(rowA), withoutIdentity(rowB), label)
    }
  })
})

test("reprice picks up a new country rate for Profit Margin", async () => {
  const { a } = twins.get("overseas")!
  await withNewRates(async (tx, newRoundTo) => {
    const result = await runBulkPrice({ action: "reprice", target: { ids: [a] }, dryRun: false }, tx)
    const [row] = await storedRows([a], tx)
    const expected = calcAbroadPrice({
      ...OVERSEAS_INPUTS, kurs: NEW_RATE.kurs, cargoPerKg: NEW_RATE.cargoPerKg, roundTo: newRoundTo,
    }).price
    assert.equal(row.price, expected)
    assert.equal(statusOf(result, a).priceAfter, expected)
    assert.equal(Number(row.kurs), NEW_RATE.kurs)
    assert.equal(row.cargo_per_kg, NEW_RATE.cargoPerKg)
  })
})

test("a Rate product keeps its cost rate on reprice", async () => {
  await withNewRates(async (tx) => {
    for (const label of ["tier_kurs", "flat_kurs"]) {
      const { a } = twins.get(label)!
      await runBulkPrice({ action: "reprice", target: { ids: [a] }, dryRun: false }, tx)
      const [row] = await storedRows([a], tx)
      assert.equal(Number(row.kurs), RATE_COST_KURS, label)
    }
  })
})

test("dry run writes nothing", async () => {
  const aIds = [...twins.values()].map((t) => t.a)
  await withNewRates(async (tx) => {
    const before = await storedRows(aIds, tx)
    const result = await runBulkPrice({ action: "reprice", target: { ids: aIds }, dryRun: true }, tx)
    assert.ok(result.totals.price_changed > 0, "the dry run found prices to change")
    assert.deepEqual(await storedRows(aIds, tx), before)
  })
})

test("set store price moves valas and price for the family, minus the excluded one", async () => {
  const excluded = famIds[2]
  const before = await storedRows(famIds)
  const result = await withActor(TAG, (tx) => runBulkPrice({
    action: "set_valas", valas: 2000, target: { familyId }, excludeIds: [excluded], dryRun: false,
  }, tx))
  assert.equal(result.rows.length, 5)
  assert.equal(result.totals.excluded, 1)
  assert.equal(result.totals.price_changed, 4)
  assert.equal(result.currency, "XTB")
  const expected = calcAbroadPrice({
    ...OVERSEAS_INPUTS, valas: 2000, kurs: COUNTRY.kurs, cargoPerKg: COUNTRY.cargoPerKg, roundTo,
  }).price
  for (const row of await storedRows(famIds)) {
    if (row.id === excluded) {
      assert.deepEqual(row, before.find((b) => b.id === excluded))
    } else {
      assert.equal(Number(row.valas), 2000)
      assert.equal(row.price, expected)
    }
  }
  assert.equal(statusOf(result, excluded).status, "excluded")
  assert.equal(statusOf(result, famIds[0]).variantLabel, "Size 1")
})

test("confirm recomputes from the row as it is now", async () => {
  const preview = await withActor(TAG, (tx) => runBulkPrice({ action: "reprice", target: { ids: [soloId] }, dryRun: true }, tx))
  await sql`UPDATE products SET gram = 2000 WHERE id = ${soloId}`
  const applied = await withActor(TAG, (tx) => runBulkPrice({ action: "reprice", target: { ids: [soloId] }, dryRun: false }, tx))
  const expected = calcAbroadPrice({
    ...OVERSEAS_INPUTS, gram: 2000, kurs: COUNTRY.kurs, cargoPerKg: COUNTRY.cargoPerKg, roundTo,
  }).price
  assert.notEqual(statusOf(preview, soloId).priceAfter, expected)
  assert.equal(statusOf(applied, soloId).priceAfter, expected)
  const [row] = await storedRows([soloId])
  assert.equal(row.price, expected)
})

test("set store price refuses empty, zero, negative and NaN valas", async () => {
  const before = await storedRows(famIds)
  for (const valas of [undefined, 0, -5, NaN, Infinity]) {
    await assert.rejects(
      withActor(TAG, (tx) => runBulkPrice({ action: "set_valas", valas, target: { familyId }, dryRun: false }, tx)),
      BulkPriceError,
      String(valas),
    )
  }
  assert.deepEqual(await storedRows(famIds), before)
})

test("set store price refuses a selection in two currencies", async () => {
  const ids = [mix.home, mix.away]
  const before = await storedRows(ids)
  await assert.rejects(
    withActor(TAG, (tx) => runBulkPrice({ action: "set_valas", valas: 2000, target: { ids }, dryRun: false }, tx)),
    (err: unknown) => err instanceof BulkPriceError && err.message === "Pick one country: this selection has XTB and XTC",
  )
  assert.deepEqual(await storedRows(ids), before)
})

test("a rupiah row is skipped by set store price", async () => {
  for (const dryRun of [true, false]) {
    await rolledBack(async (tx) => {
      const result = await runBulkPrice({ action: "set_valas", valas: 2000, target: { ids: [mix.rupiah, mix.home] }, dryRun }, tx)
      const rupiah = statusOf(result, mix.rupiah)
      assert.equal(rupiah.status, "skipped")
      assert.equal(rupiah.reason, "No country, so no store price in a foreign currency")
      assert.equal(statusOf(result, mix.home).status, "price_changed")
      assert.equal(result.currency, "XTB")
    })
  }
})

test("a Rate product without a country is skipped, not fatal", async () => {
  for (const dryRun of [true, false]) {
    await rolledBack(async (tx) => {
      const result = await runBulkPrice({ action: "reprice", target: { ids: [mix.rateNoCountry, mix.home] }, dryRun }, tx)
      const rate = statusOf(result, mix.rateNoCountry)
      assert.equal(rate.status, "skipped")
      assert.equal(rate.reason, "Rate products need a country")
      assert.equal(rate.priceAfter, rate.priceBefore)
      assert.equal(statusOf(result, mix.home).status, "unchanged")
      assert.equal(result.totals.skipped, 1)
    })
  }
})

test("more than the cap of matching products is refused", async () => {
  const snapshot = () => sql`SELECT id, price, updated_at FROM products WHERE store = ${MANY} ORDER BY id`
  const before = await snapshot()
  assert.equal(before.length, BULK_PRICE_MAX + 1)
  await assert.rejects(
    withActor(TAG, (tx) => runBulkPrice({ action: "reprice", target: { filters: { store: MANY } }, dryRun: false }, tx)),
    (err: unknown) => err instanceof BulkPriceError &&
      err.message === `${BULK_PRICE_MAX + 1} is more than ${BULK_PRICE_MAX} products; narrow the filter`,
  )
  assert.deepEqual(await snapshot(), before)
})

test("a dry run costs the same few queries however many products it prices", async () => {
  // ~210 products across every method and mode, one country plus rupiah rows.
  const ids = [...manyIds.slice(0, 200), ...[...twins.values()].map((t) => t.a), mix.home]
  const { result, statements } = await countStatements((tx) =>
    runBulkPrice({ action: "reprice", target: { ids }, dryRun: true }, tx))
  assert.equal(result.rows.length, ids.length)
  assert.equal(result.totals.price_changed, 200)
  console.log(`# dry run over ${ids.length} products: ${statements} statements`)
  assert.ok(statements <= 10, `${statements} statements`)
})

test("an apply adds one statement per batch of writes", async () => {
  const ids = [...manyIds.slice(0, 2 * PRODUCT_UPDATE_BATCH), ...[...twins.values()].map((t) => t.a)]
  const { result, statements } = await countStatements(async (tx) => {
    const r = await runBulkPrice({ action: "reprice", target: { ids }, dryRun: false }, tx)
    const [{ n }] = await tx<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM products WHERE id IN ${tx(ids)} AND price = 1`
    assert.equal(n, 0, "every stale row was written")
    // Batched, but still one audit entry per product, attributed to the actor.
    const [{ audited }] = await tx<{ audited: number }[]>`
      SELECT COUNT(*)::int AS audited FROM audit.audit_log
      WHERE table_name = 'products' AND action = 'UPDATE' AND actor = ${TAG}
        AND txid = txid_current() AND row_id IN ${tx(ids.slice(0, 2 * PRODUCT_UPDATE_BATCH).map(String))}`
    assert.equal(audited, 2 * PRODUCT_UPDATE_BATCH)
    return r
  })
  // Minus the two check queries above.
  const engine = statements - 2
  assert.equal(result.totals.price_changed, 2 * PRODUCT_UPDATE_BATCH)
  console.log(`# apply writing ${2 * PRODUCT_UPDATE_BATCH} products: ${engine} statements`)
  assert.ok(engine <= 10 + 2, `${engine} statements`)
})

/** A trigger that refuses any UPDATE of this one product, for the length of fn. */
async function withFailingProduct(id: number, fn: () => Promise<void>): Promise<void> {
  try {
    await sql.unsafe(`
      CREATE OR REPLACE FUNCTION ${FAIL_FN}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = ${Number(id)} THEN RAISE EXCEPTION 'bulktest says no'; END IF;
        RETURN NEW;
      END $$`)
    await sql.unsafe(`CREATE TRIGGER ${FAIL_FN} BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION ${FAIL_FN}()`)
    await fn()
  } finally {
    await dropFailTrigger()
  }
}

test("one failing row rolls the whole batch back", async () => {
  // The middle one: the write before it must be undone, the one after it never lands.
  await withFailingProduct(failIds[1], () => assert.rejects(
    withActor(TAG, (tx) => runBulkPrice({ action: "reprice", target: { ids: failIds }, dryRun: false }, tx)),
    (err: unknown) => err instanceof BulkPriceError && err.message === `${TAG} fail 2: bulktest says no`,
  ))
  for (const row of await storedRows(failIds)) assert.equal(row.price, 1, `product ${row.id} untouched`)
})

test("a failure in a later batch undoes the earlier batches too", async () => {
  const ids = manyIds.slice(0, PRODUCT_UPDATE_BATCH + 50)
  const culprit = ids[PRODUCT_UPDATE_BATCH + 30]
  await withFailingProduct(culprit, () => assert.rejects(
    withActor(TAG, (tx) => runBulkPrice({ action: "reprice", target: { ids }, dryRun: false }, tx)),
    (err: unknown) => err instanceof BulkPriceError &&
      err.message === `${TAG} many ${PRODUCT_UPDATE_BATCH + 31}: bulktest says no`,
  ))
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM products WHERE id IN ${sql(ids)} AND price = 1`
  assert.equal(n, ids.length, "no row of the batch kept its write")
})

test("a 1000-product reprice applies in one go", async () => {
  const ids = manyIds.slice(0, 1000)
  const started = performance.now()
  const result = await withActor(TAG, (tx) => runBulkPrice({ action: "reprice", target: { ids }, dryRun: false }, tx))
  const ms = Math.round(performance.now() - started)
  console.log(`# 1000-product reprice applied in ${ms} ms`)
  assert.equal(result.totals.price_changed, 1000)
  const [{ n }] = await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM products WHERE id IN ${sql(ids)} AND price = 1`
  assert.equal(n, 0)
  assert.ok(ms < 20000, `took ${ms} ms`)
})

test("a reprice at the cap applies in one go", async () => {
  await sql`DELETE FROM products WHERE id = ${manyIds[manyIds.length - 1]}`
  const started = performance.now()
  const result = await withActor(TAG, (tx) => runBulkPrice({ action: "reprice", target: { filters: { store: MANY } }, dryRun: false }, tx))
  const ms = Math.round(performance.now() - started)
  console.log(`# ${BULK_PRICE_MAX}-product reprice applied in ${ms} ms`)
  assert.equal(result.rows.length, BULK_PRICE_MAX)
  // The first 1000 were repriced by the test above; the rest were stale.
  assert.equal(result.totals.unchanged, 1000)
  assert.equal(result.totals.price_changed, BULK_PRICE_MAX - 1000)
  assert.ok(ms < 30000, `took ${ms} ms`)
})

test("orders keep their unit price", async () => {
  const result = await withActor(TAG, (tx) => runBulkPrice({ action: "reprice", target: { ids: [ordProductId] }, dryRun: false }, tx))
  assert.equal(statusOf(result, ordProductId).status, "price_changed")
  const [order] = await sql<{ unit_price: number }[]>`SELECT unit_price FROM orders WHERE product_id = ${ordProductId}`
  assert.equal(order.unit_price, 77777)
})

// ── final-review fixes ────────────────────────────────────────────────────

/** A product inserted inside the caller's (rolled-back) transaction. */
async function insertRaw(
  tx: DBExecutor,
  name: string,
  f: { method: string; countryId: number | null; valas: number; kurs: number; price: number; gram?: number },
): Promise<number> {
  const [r] = await tx<{ id: number }[]>`
    INSERT INTO products (name, store, price, gram, country_id, valas, kurs, cargo_per_kg, pricing_method)
    VALUES (${name}, ${MIX}, ${f.price}, ${f.gram ?? 500}, ${f.countryId}, ${f.valas}, ${f.kurs}, 150000, ${f.method})
    RETURNING id`
  return r.id
}

test("confirm with the dry run's ids leaves a product that appeared since untouched", async () => {
  await rolledBack(async (tx) => {
    const dry = await runBulkPrice({ action: "reprice", target: { filters: { store: MIX } }, dryRun: true }, tx)
    const seen = dry.rows.map((r) => r.id)
    const late = await insertRaw(tx, `${TAG} late`, { method: "overseas", countryId, valas: 1000, kurs: COUNTRY.kurs, price: 1 })
    const applied = await runBulkPrice({ action: "reprice", target: { ids: seen }, dryRun: false }, tx)
    assert.deepEqual(applied.rows.map((r) => r.id), seen)
    const [row] = await tx`SELECT price FROM products WHERE id = ${late}`
    assert.equal(row.price, 1)
  })
})

test("an id deleted since the preview is ignored, not fatal", async () => {
  await rolledBack(async (tx) => {
    const gone = await insertRaw(tx, `${TAG} gone`, { method: "overseas", countryId, valas: 1000, kurs: COUNTRY.kurs, price: 1 })
    await tx`DELETE FROM products WHERE id = ${gone}`
    const result = await runBulkPrice({ action: "reprice", target: { ids: [gone, mix.home] }, dryRun: false }, tx)
    assert.deepEqual(result.rows.map((r) => r.id), [mix.home])
  })
})

test("a row with no store price is skipped, not collapsed to its fees", async () => {
  const note = "No store price (valas) — open it to fix"
  for (const dryRun of [true, false]) {
    await rolledBack(async (tx) => {
      const noCountry = await insertRaw(tx, `${TAG} nocountry`, { method: "overseas", countryId: null, valas: 0, kurs: 0, price: 385000 })
      const noValas = await insertRaw(tx, `${TAG} novalas`, { method: "overseas", countryId, valas: 0, kurs: COUNTRY.kurs, price: 385000 })
      const feeNoValas = await insertRaw(tx, `${TAG} feenovalas`, { method: "tier_fee", countryId, valas: 0, kurs: COUNTRY.kurs, price: 385000 })
      const ownRate = await insertRaw(tx, `${TAG} ownrate`, { method: "overseas", countryId: null, valas: 50, kurs: 110, price: 1 })
      const ids = [noCountry, noValas, feeNoValas, ownRate, mix.rupiah, mix.home]
      const result = await runBulkPrice({ action: "reprice", target: { ids }, dryRun }, tx)
      for (const id of [noCountry, noValas, feeNoValas]) {
        const r = statusOf(result, id)
        assert.equal(r.status, "skipped")
        assert.equal(r.reason, note)
        assert.equal(r.priceAfter, 385000)
      }
      assert.equal(statusOf(result, ownRate).status, "price_changed")
      assert.notEqual(statusOf(result, mix.rupiah).status, "skipped")
      assert.notEqual(statusOf(result, mix.home).status, "skipped")
      const stored = await tx`SELECT id, price FROM products WHERE id IN ${tx([noCountry, noValas, feeNoValas])}`
      for (const s of stored) assert.equal(s.price, 385000)
    })
  }
})

test("an overseas row with a store price but no rate is skipped too", async () => {
  await rolledBack(async (tx) => {
    const id = await insertRaw(tx, `${TAG} norate`, { method: "overseas", countryId: null, valas: 50, kurs: 0, price: 385000 })
    const result = await runBulkPrice({ action: "reprice", target: { ids: [id] }, dryRun: true }, tx)
    assert.equal(statusOf(result, id).status, "skipped")
    assert.equal(statusOf(result, id).reason, "No rate — open it to fix")
  })
})

test("the store price is rounded to the cent before it is priced", async () => {
  const home = (await getProductsByIds([mix.home]))[0]
  const priceAt = (v: number) => calcAbroadPrice({
    valas: v, kurs: COUNTRY.kurs, gram: home.gram, cargoPerKg: COUNTRY.cargoPerKg,
    profitPct: home.profitPct, operationalFee: home.operationalFee, packingFee: home.packingFee, roundTo,
  }).price
  // A raw valas whose price differs from its cent-rounded neighbour's.
  let raw = 0
  for (let v = 100; v < 20000 && !raw; v += 0.013) {
    const r = Math.round(v * 100) / 100
    if (Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6 && priceAt(v) !== priceAt(r)) raw = Math.round(v * 1000) / 1000
  }
  assert.ok(raw, "found a valas that straddles a rounding step")
  const cents = Math.round(raw * 100) / 100
  await rolledBack(async (tx) => {
    const a = await runBulkPrice({ action: "set_valas", valas: raw, target: { ids: [mix.home] }, dryRun: true }, tx)
    const b = await runBulkPrice({ action: "set_valas", valas: cents, target: { ids: [mix.home] }, dryRun: true }, tx)
    assert.equal(statusOf(a, mix.home).priceAfter, statusOf(b, mix.home).priceAfter)
    await runBulkPrice({ action: "set_valas", valas: raw, target: { ids: [mix.home] }, dryRun: false }, tx)
    const [row] = await tx`SELECT price, valas FROM products WHERE id = ${mix.home}`
    assert.equal(Number(row.valas), cents)
    assert.equal(row.price, priceAt(cents))
  })
})
