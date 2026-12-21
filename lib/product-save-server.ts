// The one server path that saves an existing product: the products PUT handler and the bulk
// Reprice both go through saveProduct, so a Reprice stores exactly what the Edit Product
// modal's Save would have. The body itself is built by lib/product-save-body.ts.

import { getProductPricingContext, updateProduct, type ProductPricingContext } from "./db/catalog"
import type { DBExecutor } from "./db/actor"
import { computeProductPrice, type PricingInputsCache } from "./pricing-server"
import { toFlatFeeMode, toPricingMethod } from "./pricing"

export type ProductUpdate = Parameters<typeof updateProduct>[1]

/** A save that would move one member of a family to another store on its own. A family
 *  lives in one store, so the store changes for the whole family or not at all. */
export class FamilyStoreError extends Error {}

/**
 * What a batch caller already holds, so resolving N products does not read the database N
 * times: the stored row's pricing context, and one settings cache shared across the batch.
 */
export interface ResolvePreload {
  current: ProductPricingContext
  inputs: PricingInputsCache
}

/**
 * The full row to store for this body, resolved against the stored row. Throws
 * PricingInputError (from computeProductPrice) when the inputs cannot produce a price.
 *
 * Without `preload` (a single save) it reads the stored context and the settings itself.
 * With it, `preload.current` MUST be the row as it stands in this transaction.
 */
export async function resolveProductUpdate(
  id: number,
  body: Record<string, unknown>,
  tx: DBExecutor,
  preload?: ResolvePreload,
): Promise<ProductUpdate> {
  const current = preload?.current ?? await getProductPricingContext(id, tx)

  // This is a FULL-ROW update, and several callers rebuild the whole payload
  // just to change one field (e.g. the inline store editor). Treat an absent
  // pricingMethod or countryId as "leave it alone" so those callers can't
  // accidentally reclassify a product or strip its country; an explicit null
  // still clears the country.
  //
  // countryId matters especially for Tier Kurs, whose rate is DERIVED from it:
  // treating absent as null would find no brackets, collapse the spread to 0,
  // and silently reprice the product down to bare cost with no error.
  const pricingMethod =
    body.pricingMethod === undefined
      ? current.pricingMethod
      : toPricingMethod(body.pricingMethod)
  // Same keep-if-absent rule as pricingMethod: a caller that rebuilds the row to change
  // one field must not silently flip a percent-mode Flat Fee row back to fixed.
  const flatFeeMode =
    body.flatFeeMode === undefined
      ? current.flatFeeMode
      : toFlatFeeMode(body.flatFeeMode)
  const countryId =
    body.countryId === undefined
      ? current.countryId
      : body.countryId != null
        ? Number(body.countryId)
        : null

  const priced = await computeProductPrice({
    pricingMethod,
    flatFeeMode,
    countryId,
    body,
    db: tx,
    current: { price: current.price, tieredKurs: current.tieredKurs, profitFixed: current.profitFixed },
    inputs: preload?.inputs,
  })

  return {
    name: String(body.name).trim(),
    store: String(body.store ?? "").trim(),
    price: priced.price,
    gram: Number(body.gram) || 0,
    // The resolved countryId, not the raw body value: otherwise country_id
    // could go NULL while tiered_kurs was resolved from the old country, and
    // the row would contradict itself.
    countryId,
    valas: Number(body.valas) || 0,
    kurs: Number(body.kurs) || 0,
    tieredKurs: priced.tieredKurs,
    cargoPerKg: Number(body.cargoPerKg) || 0,
    profitPct: Number(body.profitPct) || 0,
    operationalFee: Number(body.operationalFee ?? 5000),
    packingFee: Number(body.packingFee ?? 5000),
    // priced.cost is non-null only for the two valas fee modes, where cost is landed
    // cost rather than a typed figure and the server resolves it.
    //
    // `|| 0` inside the parens rather than a third `??` — see the POST handler: NaN is
    // neither null nor undefined, so `??` would let it through to an INTEGER column.
    cost: priced.cost ?? (Number(body.cost) || 0),
    // Server-resolved for flat_fee, the body's own value otherwise.
    profitFixed: priced.profitFixed ?? (Number(body.profitFixed) || 0),
    pricingMethod,
    flatFeeMode,
  }
}

/**
 * Resolve and store a save of an existing product. Refuses, with FamilyStoreError, to change
 * a family member's store on its own.
 */
export async function saveProduct(
  id: number,
  body: Record<string, unknown>,
  tx: DBExecutor,
): Promise<void> {
  const update = await resolveProductUpdate(id, body, tx)

  const [family] = await tx<{
    name: string; store: string; variant_label: string | null; family_name: string; family_store: string
  }[]>`
    SELECT p.name, p.store, p.variant_label, f.name AS family_name, f.store AS family_store
    FROM products p
    JOIN product_families f ON f.id = p.family_id
    WHERE p.id = ${id}
  `
  // Against the product's OWN stored store, not the family's: only an actual change is
  // refused. A member whose store already drifted from its family's must still save, or every
  // unrelated edit to it would be blocked by a mismatch the edit did not make.
  // Trimmed on both sides: update.store is, and an untrimmed stored value would otherwise
  // refuse every save of a row whose store did not change.
  if (family && update.store !== family.store.trim()) {
    const who = family.variant_label?.trim() || family.name
    throw new FamilyStoreError(
      `${who} belongs to the family "${family.family_name}" (${family.family_store}). ` +
      `Unlink it first, or change the store for the whole family from the family's ⋯ menu.`,
    )
  }

  await updateProduct(id, update, tx)
}
