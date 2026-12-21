import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { addProduct, getProduct } from "./catalog"
import { getProductDefaults } from "./settings"
import { withActor } from "./actor"
import { calcAbroadPrice, calcRupiahFeePrice, ceilTo, toFlatFeeMode, toPricingMethod } from "../pricing"
import { RUPIAH_TIER_FEE_ROUND_TO } from "../tier-fee"
import { computeProductPrice } from "../pricing-server"
import { buildProductSaveBody, draftFromRow } from "../product-save-body"
import { saveProduct } from "../product-save-server"

// The bulk Reprice builds its save the same way the Edit Product modal does: the stored row
// as the draft, the shared body builder, the shared server save. So what keeps a Reprice
// honest is that opening a row and saving it unchanged leaves it exactly as it was stored,
// for every pricing method. Anything it rewrites, a Reprice rewrites across the catalogue.
//
// Each row is created through the add path (the POST handler's computeProductPrice +
// addProduct), not through the code under test, from the body the Add form would send under
// the current settings.

const TAG = "savetest"
let countryId = 0
// The country's live rate is 110; the two Rate rows were costed at 105 when added. An
// unchanged save must keep their 105, not re-cost them at 110.
const COUNTRY = { kurs: 110, cargoPerKg: 150000, flatKurs: 115 }
const RATE_COST_KURS = 105

const PRICING_COLUMNS = sql`
  price, gram, country_id, valas, kurs, tiered_kurs, cargo_per_kg, profit_pct,
  operational_fee, packing_fee, cost, profit_fixed, pricing_method, flat_fee_mode`

type AddBody = Record<string, unknown> & { pricingMethod: string }

/** The Add form's body for each case, keyed by label. Built in `before`, which knows the
 *  country id and the rounding step. */
function addBodies(cid: number, profitMarginRoundTo: number): Record<string, AddBody> {
  const valasRow = { countryId: cid, valas: 1000, kurs: COUNTRY.kurs, gram: 500, cargoPerKg: COUNTRY.cargoPerKg }
  // The Add form sends packingFee for the Rate methods (it is part of their price) and for
  // overseas; every other method leaves it to the route's 5000 default.
  const rateRow = { ...valasRow, kurs: RATE_COST_KURS, packingFee: 5000 }
  return {
    "overseas": {
      pricingMethod: "overseas", countryId: cid, valas: 16500, kurs: COUNTRY.kurs, gram: 900,
      cargoPerKg: COUNTRY.cargoPerKg, profitPct: 20, operationalFee: 5000, packingFee: 5000,
      // Profit Margin's price is the browser's; this is the Add form's formula.
      price: calcAbroadPrice({
        valas: 16500, kurs: COUNTRY.kurs, gram: 900, cargoPerKg: COUNTRY.cargoPerKg,
        profitPct: 20, operationalFee: 5000, packingFee: 5000, roundTo: profitMarginRoundTo,
      }).price,
    },
    "tier_fee valas": { pricingMethod: "tier_fee", ...valasRow, profitFixed: 25000 },
    "tier_fee rupiah": {
      pricingMethod: "tier_fee", countryId: null, cost: 101200, profitFixed: 15000,
      price: ceilTo(calcRupiahFeePrice(101200, 15000), RUPIAH_TIER_FEE_ROUND_TO),
    },
    "flat_fee fixed valas": { pricingMethod: "flat_fee", flatFeeMode: "fixed", ...valasRow },
    "flat_fee fixed rupiah": { pricingMethod: "flat_fee", flatFeeMode: "fixed", countryId: null, cost: 50000 },
    "flat_kurs": { pricingMethod: "flat_kurs", ...rateRow },
    "tier_kurs": { pricingMethod: "tier_kurs", ...rateRow },
    "target_price valas": { pricingMethod: "target_price", ...valasRow, price: 200000 },
    "target_price rupiah": { pricingMethod: "target_price", countryId: null, cost: 80000, price: 120000 },
  }
}

/** The POST /api/sheets/products handler's write, minus the session. */
async function addLikePost(name: string, body: AddBody): Promise<number> {
  const pricingMethod = toPricingMethod(body.pricingMethod)
  const flatFeeMode = toFlatFeeMode(body.flatFeeMode)
  const cid = body.countryId != null ? Number(body.countryId) : null
  return withActor(TAG, async (tx) => {
    const priced = await computeProductPrice({ pricingMethod, flatFeeMode, countryId: cid, body, db: tx })
    const { id } = await addProduct({
      name,
      store: "MUJI",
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

const ids = new Map<string, number>()

before(async () => {
  const [c] = await sql<{ id: number }[]>`
    INSERT INTO countries (name, currency, kurs, cargo_per_kg, flat_kurs)
    VALUES (${`${TAG} land`}, 'XTS', ${COUNTRY.kurs}, ${COUNTRY.cargoPerKg}, ${COUNTRY.flatKurs})
    RETURNING id`
  countryId = c.id
  // Real brackets, so Tier Rate has a spread to resolve rather than falling back to cost.
  await sql`
    INSERT INTO country_kurs_tiers (country_id, min_valas, kurs)
    VALUES (${countryId}, 0, 118), (${countryId}, 500, 116)`
  const { profitMarginRoundTo } = await getProductDefaults()
  for (const [label, body] of Object.entries(addBodies(countryId, profitMarginRoundTo))) {
    ids.set(label, await addLikePost(`${TAG} ${label}`, body))
  }
})

after(async () => {
  await sql`DELETE FROM products WHERE name LIKE ${`${TAG}%`}`
  await sql`DELETE FROM countries WHERE id = ${countryId}`
  await sql.end()
})

/** What the modal's Save sends for this row, unchanged, through the shared server save. */
async function saveUnchanged(id: number): Promise<void> {
  const row = await getProduct(id)
  assert.ok(row)
  const { profitMarginRoundTo } = await getProductDefaults()
  const body = buildProductSaveBody(draftFromRow(row), {
    row,
    country: row.countryId != null ? { kurs: COUNTRY.kurs, cargoPerKg: COUNTRY.cargoPerKg } : null,
    profitMarginRoundTo,
  })
  await withActor(TAG, (tx) => saveProduct(id, body, tx))
}

async function pricingColumns(id: number) {
  const [row] = await sql`SELECT ${PRICING_COLUMNS} FROM products WHERE id = ${id}`
  return row
}

test("an unchanged save is a no-op, for every method", async () => {
  assert.equal(ids.size, 9)
  for (const [label, id] of ids) {
    const stored = await pricingColumns(id)
    // A seed that priced to 0 would make the comparison below vacuous.
    assert.ok(Number(stored.price) > 0, `${label} seeded with a price`)
    await saveUnchanged(id)
    assert.deepEqual(await pricingColumns(id), stored, label)
  }
})

test("an unchanged save keeps a Rate row's own cost rate", async () => {
  for (const label of ["tier_kurs", "flat_kurs"]) {
    const id = ids.get(label)!
    await saveUnchanged(id)
    const row = await pricingColumns(id)
    assert.equal(Number(row.kurs), RATE_COST_KURS, `${label} kurs`)
    // And still charged at the rate the country configures, not at cost.
    assert.equal(Number(row.tiered_kurs), label === "tier_kurs" ? 116 : COUNTRY.flatKurs, `${label} charged`)
  }
})
