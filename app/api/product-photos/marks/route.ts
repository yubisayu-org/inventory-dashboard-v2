import { NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { getMarksByProduct } from "@/lib/db"
import { failed } from "../http"

/** Which products have a picture, for the lines of a list to show one. */
export async function GET() {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const marks = Object.fromEntries(
      Object.entries(await getMarksByProduct()).map(([productId, { photoId, v }]) => [productId, { photoId, v }]),
    )
    return NextResponse.json({ marks }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    return failed("Failed to load the marks", err)
  }
}
