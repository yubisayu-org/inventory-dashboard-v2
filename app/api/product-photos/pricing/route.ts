import { NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { getPricingBoard, getPricingCountries } from "@/lib/db"
import { failed } from "../http"

/** The photos added for pricing: those still waiting for a price, and those priced. */
export async function GET() {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const [board, countries] = await Promise.all([getPricingBoard(), getPricingCountries()])
    return NextResponse.json({ ...board, countries }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    return failed("Failed to load the photos", err)
  }
}
