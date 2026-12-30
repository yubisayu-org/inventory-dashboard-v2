import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { deletePhoto, familySuggestions, getBoard, PhotoBusyError, updatePhoto, withActor, type PhotoLabel } from "@/lib/db"
import { deletePostImage } from "@/lib/storage"
import { badRequest, failed, findPhoto, isLabel, jsonBody, notFound, photoInfo } from "../http"

type Params = { params: Promise<{ id: string }> }

export async function GET(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  const event = req.nextUrl.searchParams.get("event") ?? ""

  try {
    const found = await findPhoto((await params).id)
    if (!found) return notFound()
    const [[photo], suggestions] = await Promise.all([
      getBoard(event, { photoId: found.id }),
      // Every member of the family only when she asked to see all products.
      familySuggestions(found.id, { event, onlyToBuy: req.nextUrl.searchParams.get("all") !== "1" }),
    ])
    // Deleted between the two reads.
    if (!photo) return notFound()
    return NextResponse.json({ photo, suggestions }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    return failed("Failed to load the photo", err)
  }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const found = await findPhoto((await params).id)
    if (!found) return notFound()

    const body = await jsonBody(req)
    const patch: { label?: PhotoLabel; store?: string } = {}
    if (body.label !== undefined) {
      if (!isLabel(body.label)) return badRequest("label must be chat or store")
      patch.label = body.label
    }
    if (body.store !== undefined) {
      const store = typeof body.store === "string" ? body.store.trim() : ""
      if (!store) return badRequest("A store is required")
      patch.store = store
    }
    if (patch.label === undefined && patch.store === undefined) return badRequest("Nothing to change")

    const photo = await withActor(session.user.email, (tx) => updatePhoto(found.id, patch, tx))
    return NextResponse.json({ photo: photoInfo(photo) })
  } catch (err) {
    return failed("Failed to change the photo", err)
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const found = await findPhoto((await params).id)
    if (!found) return notFound()

    const paths = await withActor(session.user.email, (tx) => deletePhoto(found.id, tx))
    // The photo is gone once its row is. A file left behind is only wasted space.
    for (const path of [paths.imagePath, paths.thumbPath]) {
      await deletePostImage(path).catch((err) => console.error(`Failed to delete ${path}:`, err))
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    if (err instanceof PhotoBusyError) return NextResponse.json({ error: err.message }, { status: 409 })
    return failed("Failed to delete the photo", err)
  }
}
