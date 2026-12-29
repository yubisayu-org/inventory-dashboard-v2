import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { removeMark, setMarkTag, TagNeededError, withActor } from "@/lib/db"
import { badRequest, failed, findPhoto, jsonBody, notFound, parseId, parseTag } from "../../../http"

type Params = { params: Promise<{ id: string; productId: string }> }

export async function PATCH(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const { id, productId: rawProductId } = await params
    const found = await findPhoto(id)
    const productId = parseId(rawProductId)
    if (!found || productId === null) return notFound()

    const parsed = parseTag((await jsonBody(req)).tag)
    if (parsed.error) return parsed.error

    const mark = await withActor(session.user.email, (tx) => setMarkTag(found.id, productId, parsed.tag, tx))
    return NextResponse.json({ mark })
  } catch (err) {
    if (err instanceof TagNeededError) return badRequest(err.message)
    if (err instanceof Error && err.message === "Mark not found.") return notFound()
    return failed("Failed to save the tag", err)
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const { id, productId: rawProductId } = await params
    const found = await findPhoto(id)
    const productId = parseId(rawProductId)
    if (!found || productId === null) return notFound()

    await withActor(session.user.email, (tx) => removeMark(found.id, productId, tx))
    return NextResponse.json({ success: true })
  } catch (err) {
    return failed("Failed to remove the mark", err)
  }
}
