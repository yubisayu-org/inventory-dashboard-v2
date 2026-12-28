import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { getVariantSuggestions, applyVariantGroups, withActor } from "@/lib/db"

/** The families the product names suggest ("Find variants"). Reads only. */
export async function GET() {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  try {
    const groups = await getVariantSuggestions()
    return NextResponse.json({ groups }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    console.error("Failed to find variants:", err)
    return NextResponse.json({ error: "Failed to find variants" }, { status: 500 })
  }
}

/** One POST is one transaction, so it is kept short; the dialog sends its groups in runs. */
const MAX_GROUPS = 200

const isId = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0

/** Link the ticked suggestions: { groups: [{ parentId, childIds }] }. */
export async function POST(req: NextRequest) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  try {
    const body = await req.json().catch(() => null)
    const groups: { parentId: number; childIds: number[] }[] | null = Array.isArray(body?.groups)
      ? body.groups.map((g: { parentId?: unknown; childIds?: unknown }) => ({
          parentId: g?.parentId,
          childIds: Array.isArray(g?.childIds) ? g.childIds : [],
        }))
      : null
    if (!groups || !groups.every((g) => isId(g.parentId) && g.childIds.length > 0 && g.childIds.every(isId))) {
      return NextResponse.json({ error: "groups must be product ids" }, { status: 400 })
    }
    if (groups.length > MAX_GROUPS) {
      return NextResponse.json({ error: `Link at most ${MAX_GROUPS} groups at a time` }, { status: 400 })
    }
    const result = await withActor(session.user.email, (tx) => applyVariantGroups(groups, tx))
    return NextResponse.json(result)
  } catch (err) {
    console.error("Failed to link variants:", err)
    return NextResponse.json({ error: "Failed to link variants" }, { status: 500 })
  }
}
