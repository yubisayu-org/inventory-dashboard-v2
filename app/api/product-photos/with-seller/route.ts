import { NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { openSentByProduct } from "@/lib/db"
import { failed } from "../http"

/** How many pieces wait on a seller's answer, by trip and product, for the lines of a list. */
export async function GET() {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const withSeller = await openSentByProduct()
    return NextResponse.json({ withSeller }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    return failed("Failed to load what is with the sellers", err)
  }
}
