import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { AlreadyAnsweredError, AnswerTooLargeError, answerSent } from "@/lib/db"
import { badRequest, failed, jsonBody, notFound, parseId } from "../../../http"

type Params = { params: Promise<{ chatOrderId: string }> }

export async function POST(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const chatOrderId = parseId((await params).chatOrderId)
    if (chatOrderId === null) return notFound()

    const { confirmed, receipt = "" } = await jsonBody(req)
    if (confirmed === null || typeof confirmed !== "object") {
      return badRequest("Fill in how many the seller confirmed")
    }
    if (typeof receipt !== "string") return badRequest("The receipt must be text")

    return NextResponse.json(await answerSent(
      chatOrderId,
      { confirmed: confirmed as Record<number, number>, receipt },
      session.user.email ?? "",
    ))
  } catch (err) {
    if (err instanceof AlreadyAnsweredError) {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    if (err instanceof AnswerTooLargeError) return badRequest(err.message)
    // The two other refusals she can act on come as plain errors, told apart by their words.
    if (err instanceof Error && err.message.startsWith("This order was not found")) {
      return notFound(err.message)
    }
    if (err instanceof Error && err.message.startsWith("Fill in how many")) {
      return badRequest(err.message)
    }
    return failed("Failed to save the seller's answer", err)
  }
}
