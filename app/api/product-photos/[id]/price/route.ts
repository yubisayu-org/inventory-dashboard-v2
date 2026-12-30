import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import {
  getPricingCountries, getPricingPhoto, pricingStart, priceProductOnPhoto, tieProduct, withActor,
  AlreadyTiedError, NameTakenError, PriceRefusedError,
} from "@/lib/db"
import { readPriceForm } from "@/lib/photo-pricing"
import { badRequest, failed, findPhoto, jsonBody, notFound, parseId } from "../../http"

type Params = { params: Promise<{ id: string }> }

/** A field as it was typed: the form sends text, and a number is read the same way. */
const typed = (value: unknown) =>
  typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : ""

/** A photo waiting for its price or already priced, with what its form starts on. */
export async function GET(_req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const found = await findPhoto((await params).id)
    if (!found) return notFound()
    const [photo, start, countries] = await Promise.all([
      getPricingPhoto(found.id),
      pricingStart(found.store),
      getPricingCountries(),
    ])
    // Not one that was added for pricing, or deleted between the reads.
    if (!photo) return notFound()
    return NextResponse.json({ photo, start, countries }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    return failed("Failed to load the photo", err)
  }
}

/**
 * Makes the product the photo shows from the typed price, or with `useExisting` ties a
 * product that is already there. The price is worked out on the server.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const found = await findPhoto((await params).id)
    if (!found) return notFound()
    const body = await jsonBody(req)

    if (body.useExisting !== undefined) {
      const productId = parseId(body.useExisting)
      if (productId === null) return badRequest("No such product")
      const product = await withActor(session.user.email, (tx) => tieProduct(found.id, productId, tx))
      return NextResponse.json({ product })
    }

    const read = readPriceForm({
      name: typed(body.name),
      valas: typed(body.valas),
      gram: typed(body.gram),
      profitPct: typed(body.profitPct),
      countryId: parseId(body.countryId),
    })
    if (read.errors) {
      return NextResponse.json({ error: "Some fields need another look", fields: read.errors }, { status: 400 })
    }
    const product = await withActor(session.user.email, (tx) => priceProductOnPhoto(found.id, read.inputs, tx))
    return NextResponse.json({ product })
  } catch (err) {
    if (err instanceof PriceRefusedError) return badRequest(err.message)
    if (err instanceof NameTakenError) {
      // Which photo holds it stays here; the form only needs to know whether it is free.
      const tied = err.tiedTo === null ? "none" : String(err.tiedTo) === (await params).id ? "here" : "elsewhere"
      return NextResponse.json({ error: err.message, existing: err.existing, tied }, { status: 409 })
    }
    if (err instanceof AlreadyTiedError) return NextResponse.json({ error: err.message }, { status: 409 })
    // Two at the same moment, where the second finds out only as it writes: two photos
    // taking one product, or two saves of one name.
    if (typeof err === "object" && err !== null && (err as { code?: string }).code === "23505") {
      const tie = (err as { constraint_name?: string }).constraint_name === "product_photo_products_one_photo"
      return NextResponse.json(
        { error: tie ? "That product was just tied to another photo." : "That product was just made. Open the photo again." },
        { status: 409 },
      )
    }
    return failed("Failed to save the product", err)
  }
}
