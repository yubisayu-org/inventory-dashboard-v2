import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import {
  deleteProduct, setProductActive, getProduct, setVariantLabel, unlinkFromFamily, withActor,
  ProductMarkedError,
} from "@/lib/db"
import { PricingInputError } from "@/lib/pricing-server"
import { saveProduct, FamilyStoreError } from "@/lib/product-save-server"

type Params = { params: Promise<{ id: string }> }

/** One product's full pricing row — used by order-requests' "Duplicate as
 *  variant" action to copy a matched product's pricing onto a new one. */
export async function GET(_req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  const { id: idStr } = await params
  const id = Number(idStr)
  if (!Number.isInteger(id) || id < 1) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 })
  }

  try {
    const product = await getProduct(id)
    if (!product) return NextResponse.json({ error: "Not found" }, { status: 404 })
    return NextResponse.json({ product }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    console.error("Failed to load product:", err)
    return NextResponse.json({ error: "Failed to load" }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  const { id: idStr } = await params
  const id = Number(idStr)
  if (!Number.isInteger(id) || id < 1) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 })
  }

  try {
    const body = await req.json()
    const hasActive = typeof body.isActive === "boolean"
    const hasLabel = body.variantLabel === null || typeof body.variantLabel === "string"
    const unlink = body.unlinkFamily === true
    if (!hasActive && !hasLabel && !unlink) {
      return NextResponse.json(
        { error: "isActive, variantLabel or unlinkFamily is required" },
        { status: 400 },
      )
    }
    await withActor(session.user.email, async (tx) => {
      if (hasActive) await setProductActive(id, body.isActive, tx)
      if (hasLabel) await setVariantLabel(id, body.variantLabel?.trim() || null, tx)
      if (unlink) await unlinkFromFamily(id, tx)
    })
    return NextResponse.json({ success: true })
  } catch (err) {
    console.error("Failed to update product:", err)
    return NextResponse.json({ error: "Failed to update product" }, { status: 500 })
  }
}

export async function PUT(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  const { id: idStr } = await params
  const id = Number(idStr)
  if (!Number.isInteger(id) || id < 1) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 })
  }

  try {
    const body = await req.json()
    if (!String(body.name ?? "").trim()) {
      return NextResponse.json({ error: "name is required" }, { status: 400 })
    }

    await withActor(session.user.email, (tx) => saveProduct(id, body, tx))

    return NextResponse.json({ success: true })
  } catch (err) {
    // The caller sent pricing inputs that cannot produce a price — a Rate row with no
    // country, say. Their problem, not ours, so 400 with the reason rather than a 500.
    if (err instanceof PricingInputError) {
      return NextResponse.json({ error: err.message }, { status: 400 })
    }
    // A family member's store moving on its own: a conflict with the family, not a bad body.
    if (err instanceof FamilyStoreError) {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    console.error("Failed to update product:", err)
    return NextResponse.json({ error: "Failed to update product" }, { status: 500 })
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  const { id: idStr } = await params
  const id = Number(idStr)
  if (!Number.isInteger(id) || id < 1) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 })
  }

  try {
    await withActor(session.user.email, (tx) => deleteProduct(id, tx))
    return NextResponse.json({ success: true })
  } catch (err) {
    // Marked on a photo: a conflict she can clear, so tell her how.
    if (err instanceof ProductMarkedError) {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    console.error("Failed to delete product:", err)
    return NextResponse.json({ error: "Failed to delete product" }, { status: 500 })
  }
}
