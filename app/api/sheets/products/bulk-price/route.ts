import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { withActor } from "@/lib/db"
import { runBulkPrice, BulkPriceError, type BulkTarget } from "@/lib/db/bulk-price"

/**
 * Reprice many products, or set one store price across them. `dryRun: true` is the preview;
 * `dryRun: false` recomputes from the rows as they are now and writes, in one transaction.
 *
 * Body: { action: "reprice" | "set_valas", valas?, target, excludeIds?, dryRun }
 */
export async function POST(req: NextRequest) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 })
  }

  const { action, target } = body
  if (action !== "reprice" && action !== "set_valas") {
    return NextResponse.json({ error: "action must be reprice or set_valas" }, { status: 400 })
  }
  // Explicit, so a body that forgets it is refused rather than silently written.
  if (typeof body.dryRun !== "boolean") {
    return NextResponse.json({ error: "dryRun (boolean) is required" }, { status: 400 })
  }
  if (body.excludeIds !== undefined && !Array.isArray(body.excludeIds)) {
    return NextResponse.json({ error: "excludeIds must be a list" }, { status: 400 })
  }
  // An empty field reads as missing and anything non-numeric as NaN: the engine refuses both.
  const valas = body.valas == null || body.valas === "" ? undefined : Number(body.valas)

  try {
    const result = await withActor(session.user.email, (tx) => runBulkPrice({
      action,
      valas,
      target: target as BulkTarget,
      excludeIds: ((body.excludeIds as unknown[] | undefined) ?? []).map(Number).filter(Number.isInteger),
      dryRun: body.dryRun as boolean,
    }, tx))
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    if (err instanceof BulkPriceError) {
      return NextResponse.json({ error: err.message }, { status: 400 })
    }
    console.error("Bulk price failed:", err)
    return NextResponse.json({ error: "Failed to price products" }, { status: 500 })
  }
}
