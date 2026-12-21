import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { getProduct } from "./catalog"
import { getProductDefaults } from "./settings"
import { withActor } from "./actor"
import { buildProductSaveBody, draftFromRow } from "../product-save-body"
import { saveProduct } from "../product-save-server"

// The bulk Reprice builds its save the same way the Edit Product modal does: the stored row
// as the draft, the shared body builder, the shared server save. So the property that keeps
// a Reprice honest is that this path is stable — saving a row and saving it again changes
// nothing — for every pricing method.

const TAG = "savetest"
let countryId = 0
const COUNTRY = { kurs: 110, cargoPerKg: 150000, flatKurs: 115 }

const PRICING_COLUMNS = sql`
  price, gram, country_id, valas, kurs, tiered_kurs, cargo_per_kg, profit_pct,
  operational_fee, packing_fee, cost, profit_fixed, pricing_method, flat_fee_mode`

type Seed = {
  label: string
  method: string
  withCountry: boolean
  valas?: number; kurs?: number; gram?: number; cargoPerKg?: number
  profitPct?: number; cost?: number; profitFixed?: number; price?: number
  flatFeeMode?: string
}

const SEEDS: Seed[] = [
  { label: "overseas", method: "overseas", withCountry: true,
    valas: 16500, kurs: 105, gram: 900, cargoPerKg: 150000, profitPct: 20 },
  { label: "tier_fee valas", method: "tier_fee", withCountry: true,
    valas: 1000, kurs: 105, gram: 500, cargoPerKg: 150000, profitFixed: 25000 },
  { label: "tier_fee rupiah", method: "tier_fee", withCountry: false,
    cost: 101200, profitFixed: 15000, price: 117000 },
  { label: "flat_fee fixed valas", method: "flat_fee", withCountry: true,
    valas: 1000, kurs: 105, gram: 500, cargoPerKg: 150000, flatFeeMode: "fixed" },
  { label: "flat_fee fixed rupiah", method: "flat_fee", withCountry: false,
    cost: 50000, flatFeeMode: "fixed" },
  { label: "flat_kurs", method: "flat_kurs", withCountry: true,
    valas: 1000, kurs: 105, gram: 500, cargoPerKg: 150000 },
  { label: "tier_kurs", method: "tier_kurs", withCountry: true,
    valas: 1000, kurs: 105, gram: 500, cargoPerKg: 150000 },
  { label: "target_price valas", method: "target_price", withCountry: true,
    valas: 1000, kurs: 105, gram: 500, cargoPerKg: 150000, price: 200000 },
  { label: "target_price rupiah", method: "target_price", withCountry: false,
    cost: 80000, price: 120000 },
]

const ids = new Map<string, number>()

before(async () => {
  const [c] = await sql<{ id: number }[]>`
    INSERT INTO countries (name, currency, kurs, cargo_per_kg, flat_kurs)
    VALUES (${`${TAG} land`}, 'XTS', ${COUNTRY.kurs}, ${COUNTRY.cargoPerKg}, ${COUNTRY.flatKurs})
    RETURNING id`
  countryId = c.id
  for (const s of SEEDS) {
    const [p] = await sql<{ id: number }[]>`
      INSERT INTO products (name, store, price, gram, country_id, valas, kurs, cargo_per_kg,
        profit_pct, operational_fee, packing_fee, cost, profit_fixed, pricing_method,
        flat_fee_mode)
      VALUES (${`${TAG} ${s.label}`}, 'MUJI', ${s.price ?? 0}, ${s.gram ?? 0},
        ${s.withCountry ? countryId : null}, ${s.valas ?? 0}, ${s.kurs ?? 0},
        ${s.cargoPerKg ?? 0}, ${s.profitPct ?? 0}, 5000, 5000, ${s.cost ?? 0},
        ${s.profitFixed ?? 0}, ${s.method}, ${s.flatFeeMode ?? "fixed"})
      RETURNING id`
    ids.set(s.label, p.id)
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
  for (const s of SEEDS) {
    const id = ids.get(s.label)!
    await saveUnchanged(id)
    const first = await pricingColumns(id)
    await saveUnchanged(id)
    const second = await pricingColumns(id)
    assert.deepEqual(second, first, s.label)
    // A seeded row with real inputs must not save to a zero price either — that would make
    // the no-op above vacuous.
    assert.ok(Number(first.price) > 0, `${s.label} priced`)
    assert.equal(first.pricing_method, s.method, `${s.label} method`)
  }
})
