import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { searchProductsToMark } from "@/lib/db"
import { failed } from "../http"

/** The products a photo's search offers to mark. */
export async function GET(req: NextRequest) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const { searchParams } = req.nextUrl
    const found = await searchProductsToMark(searchParams.get("q") ?? "", {
      event: searchParams.get("event") ?? "",
      onlyToMark: searchParams.get("only") === "tobuy",
    })
    return NextResponse.json(found, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    return failed("Failed to search the products", err)
  }
}
