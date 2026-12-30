import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { untieProduct, withActor } from "@/lib/db"
import { badRequest, failed, findPhoto, notFound, parseId } from "../../../http"

type Params = { params: Promise<{ id: string; productId: string }> }

/** Takes a product off a photo it was priced on. The product itself stays as it is. */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const { id, productId: given } = await params
    const found = await findPhoto(id)
    if (!found) return notFound()
    const productId = parseId(given)
    if (productId === null) return badRequest("No such product")
    await withActor(session.user.email, (tx) => untieProduct(found.id, productId, tx))
    return NextResponse.json({ success: true })
  } catch (err) {
    return failed("Failed to take the product off the photo", err)
  }
}
