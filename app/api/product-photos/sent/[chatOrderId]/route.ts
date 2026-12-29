import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { AlreadyAnsweredError, undoSent } from "@/lib/db"
import { failed, notFound, parseId } from "../../http"

type Params = { params: Promise<{ chatOrderId: string }> }

/** Undo: the order is forgotten, as if the picture was never sent. */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const chatOrderId = parseId((await params).chatOrderId)
    if (chatOrderId === null) return notFound()

    await undoSent(chatOrderId, session.user.email ?? "")
    return NextResponse.json({ success: true })
  } catch (err) {
    if (err instanceof AlreadyAnsweredError) {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    // Most likely undone already, from another screen.
    if (err instanceof Error && err.message.startsWith("This order was not found")) {
      return notFound(err.message)
    }
    return failed("Failed to undo the order", err)
  }
}
