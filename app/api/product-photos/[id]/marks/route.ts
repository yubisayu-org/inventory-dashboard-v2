import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { MarkTakenError, setMark, TagNeededError, withActor } from "@/lib/db"
import { badRequest, failed, findPhoto, jsonBody, notFound, parseId, parseTag } from "../../http"

type Params = { params: Promise<{ id: string }> }

/** A position on a photo, as a share of its width or height. */
const isShare = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 1

export async function PUT(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const found = await findPhoto((await params).id)
    if (!found) return notFound()

    const body = await jsonBody(req)
    const productId = parseId(body.productId)
    const { x, y, move } = body
    if (productId === null) return badRequest("No such product")
    if (!isShare(x) || !isShare(y)) return badRequest("x and y must be numbers from 0 to 1")
    // Left out, a mark that is being moved keeps the tag it has.
    let tag: string | undefined
    if (body.tag !== undefined) {
      const parsed = parseTag(body.tag)
      if (parsed.error) return parsed.error
      tag = parsed.tag
    }

    const mark = await withActor(session.user.email, (tx) =>
      setMark({ photoId: found.id, productId, x, y, tag, move: move === true }, tx))
    return NextResponse.json({ mark })
  } catch (err) {
    if (err instanceof MarkTakenError) {
      return NextResponse.json({ error: err.message, takenByPhotoId: err.photoId }, { status: 409 })
    }
    if (err instanceof TagNeededError) return badRequest(err.message)
    // A foreign key refused: the product is not there, or the photo was deleted just now.
    if ((err as { code?: string }).code === "23503") return badRequest("That product or photo no longer exists")
    return failed("Failed to save the mark", err)
  }
}
