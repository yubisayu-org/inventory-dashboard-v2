import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { updateFamily, deleteFamily, FamilyError, withActor } from "@/lib/db"

type Params = { params: Promise<{ id: string }> }

function conflict(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505"
}

/** Rename a family and/or move it (and all its members) to another store. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  const { id: idStr } = await params
  const id = Number(idStr)
  if (!Number.isInteger(id) || id < 1) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 })
  }

  try {
    const body = await req.json()
    const patch: { name?: string; store?: string } = {}
    if (typeof body.name === "string") patch.name = body.name
    if (typeof body.store === "string") patch.store = body.store.trim()
    if (patch.name === undefined && patch.store === undefined) {
      return NextResponse.json({ error: "name or store is required" }, { status: 400 })
    }
    await withActor(session.user.email, (tx) => updateFamily(id, patch, tx))
    return NextResponse.json({ success: true })
  } catch (err) {
    if (err instanceof FamilyError) {
      return NextResponse.json({ error: err.message }, { status: 400 })
    }
    if (conflict(err)) {
      return NextResponse.json(
        { error: "A family with that name already exists in this store." },
        { status: 409 },
      )
    }
    console.error("Failed to update family:", err)
    return NextResponse.json({ error: "Failed to update family" }, { status: 500 })
  }
}

/** Unlink every member and delete the family. The products stay. */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const ownerError = requireOwner(session)
  if (ownerError) return ownerError

  const { id: idStr } = await params
  const id = Number(idStr)
  if (!Number.isInteger(id) || id < 1) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 })
  }

  try {
    await withActor(session.user.email, (tx) => deleteFamily(id, tx))
    return NextResponse.json({ success: true })
  } catch (err) {
    console.error("Failed to delete family:", err)
    return NextResponse.json({ error: "Failed to delete family" }, { status: 500 })
  }
}
