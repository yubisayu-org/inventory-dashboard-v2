import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { linkAsVariants, FamilyError, withActor } from "@/lib/db"

/** Link products as variants of one family: { name, members: [{ id, label }] }. */
export async function POST(req: NextRequest) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  try {
    const body = await req.json()
    const members: { id: number; label: string }[] = Array.isArray(body.members)
      ? body.members.map((m: { id?: unknown; label?: unknown }) => ({
          id: Number(m?.id),
          label: String(m?.label ?? "").trim(),
        }))
      : []
    if (members.some((m) => !Number.isInteger(m.id) || m.id < 1)) {
      return NextResponse.json({ error: "members must be product ids" }, { status: 400 })
    }
    const name = String(body.name ?? "")
    const family = await withActor(session.user.email, (tx) =>
      linkAsVariants({ name, members }, tx))
    return NextResponse.json({ success: true, family })
  } catch (err) {
    if (err instanceof FamilyError) {
      return NextResponse.json({ error: err.message }, { status: 400 })
    }
    if (typeof err === "object" && err !== null && (err as { code?: string }).code === "23505") {
      return NextResponse.json(
        { error: "A family with that name already exists in this store." },
        { status: 409 },
      )
    }
    console.error("Failed to link products as variants:", err)
    return NextResponse.json({ error: "Failed to link products" }, { status: 500 })
  }
}
