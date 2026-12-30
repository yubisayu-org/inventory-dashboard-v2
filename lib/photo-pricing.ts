// The price typed on a photo: what the form holds, what it must hold before a product is made
// from it, and the Rupiah price it comes to. The browser shows the price with these, and the
// server makes the product with these, so the two cannot disagree.

import { calcAbroadPrice } from "./pricing"

/** The form as typed. */
export interface PriceForm {
  name: string
  valas: string
  gram: string
  profitPct: string
  countryId: number | null
}

/** The form as numbers, once every field holds something a product can be made from. */
export interface PriceInputs {
  name: string
  valas: number
  gram: number
  profitPct: number
  countryId: number
}

/**
 * What the form starts on, and what a product made from it takes without being asked: the
 * fees and the rounding step. From the store's last product, or else from Settings.
 */
export interface PriceStart {
  countryId: number | null
  gram: number | null
  profitPct: number
  operationalFee: number
  packingFee: number
  roundTo: number
  /** Where these came from, for the form to say so: the fees are not hers to type there. */
  from: "store" | "settings"
}

/** A country she can price in: one that has a rate. */
export interface PricingCountry {
  id: number
  name: string
  currency: string
  kurs: number
  cargoPerKg: number
}

export type PriceFormErrors = Partial<Record<keyof PriceForm, string>>

// One mark for the decimals, a dot or a comma: an iPhone set to Indonesian has only the
// comma. Three digits after it is refused, not guessed at, since "1.000" is a thousand as
// often as it is one.
const PRICE = /^\d+([.,]\d{1,2})?$/
const WHOLE = /^\d+$/
// Far above anything she sells, and far below what the columns and the Rupiah price can hold.
const MAX_NAME = 200
const MAX_PRICE = 10_000_000
const MAX_GRAM = 1_000_000

/** The typed form as numbers, or every field that is wrong and why. */
export function readPriceForm(
  form: PriceForm,
): { inputs: PriceInputs; errors: null } | { inputs: null; errors: PriceFormErrors } {
  const errors: PriceFormErrors = {}

  const name = form.name.trim()
  if (!name) errors.name = "Type the product's code or name"
  else if (name.length > MAX_NAME) errors.name = `At most ${MAX_NAME} characters`

  const typedPrice = form.valas.trim()
  const valas = PRICE.test(typedPrice) ? Number(typedPrice.replace(",", ".")) : NaN
  if (!(valas > 0 && valas <= MAX_PRICE)) errors.valas = "A price above 0, with at most two decimals"

  // Whole numbers, as both are stored: a half would be cut off after the price was shown.
  const typedGram = form.gram.trim()
  const gram = WHOLE.test(typedGram) ? Number(typedGram) : NaN
  if (!(gram > 0 && gram <= MAX_GRAM)) errors.gram = "A weight in whole grams, above 0"

  const typedMargin = form.profitPct.trim()
  const profitPct = WHOLE.test(typedMargin) ? Number(typedMargin) : NaN
  if (!(profitPct >= 0 && profitPct <= 99)) errors.profitPct = "A whole number from 0 to 99"

  if (form.countryId === null) errors.countryId = "Choose the currency"

  if (Object.keys(errors).length > 0 || form.countryId === null) return { inputs: null, errors }
  return { inputs: { name, valas, gram, profitPct, countryId: form.countryId }, errors: null }
}

/**
 * The Rupiah price: the Profit Margin method's own formula, with the country's rate and
 * freight. 0 for a country without a rate, which is no price at all.
 */
export function photoPrice(
  inputs: Pick<PriceInputs, "valas" | "gram" | "profitPct">,
  country: Pick<PricingCountry, "kurs" | "cargoPerKg">,
  fees: Pick<PriceStart, "operationalFee" | "packingFee" | "roundTo">,
): number {
  if (!(country.kurs > 0)) return 0
  return calcAbroadPrice({
    valas: inputs.valas,
    gram: inputs.gram,
    profitPct: inputs.profitPct,
    kurs: country.kurs,
    cargoPerKg: country.cargoPerKg,
    operationalFee: fees.operationalFee,
    packingFee: fees.packingFee,
    roundTo: fees.roundTo,
  }).price
}
