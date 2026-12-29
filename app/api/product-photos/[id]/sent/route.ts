import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { parseShown } from "@/lib/chat-order-math"
import { markSent, NothingToSendError } from "@/lib/db"
import { badRequest, failed, findPhoto, jsonBody, notFound } from "../../http"

type Params = { params: Promise<{ id: string }> }

export async function POST(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const found = await findPhoto((await params).id)
    if (!found) return notFound()

    const { event, shown: given } = await jsonBody(req)
    if (typeof event !== "string" || !event) return badRequest("An event is required")
    const shown = given === undefined ? undefined : parseShown(given)
    if (shown === null) return badRequest("The picture's numbers could not be read")

    return NextResponse.json(await markSent(found.id, event, session.user.email ?? "", shown))
  } catch (err) {
    if (err instanceof NothingToSendError) return badRequest(err.message)
    return failed("Failed to record the order as sent", err)
  }
}
