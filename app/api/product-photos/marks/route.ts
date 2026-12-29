import { NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { getLineMarks } from "@/lib/db"
import { failed } from "../http"

/** Which products have a picture, and on which kind of photo, for the lines of a list. */
export async function GET() {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    return NextResponse.json({ marks: await getLineMarks() }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    return failed("Failed to load the marks", err)
  }
}
