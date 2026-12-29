import { randomUUID } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { createPhoto, getBoard, getProduct, withActor } from "@/lib/db"
import { prepareProductPhoto } from "@/lib/product-photo-image"
import { deletePostImage, uploadPostImage } from "@/lib/storage"
import { badRequest, failed, isLabel, parseId, photoInfo } from "./http"

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024

export async function GET(req: NextRequest) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  const event = req.nextUrl.searchParams.get("event") ?? ""
  const label = req.nextUrl.searchParams.get("label") || undefined
  if (label !== undefined && !isLabel(label)) return badRequest("label must be chat or store")

  try {
    const photos = await getBoard(event, { label })
    return NextResponse.json({ photos }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    return failed("Failed to load the photos", err)
  }
}

/** An iPhone's HEIC can arrive with no type at all, so it is known by its name. */
function isImage(file: File): boolean {
  return file.type ? file.type.startsWith("image/") : /\.(heic|heif)$/i.test(file.name)
}

/** One photo per request, so that over a shop's connection only the one that failed is retried. */
export async function POST(req: NextRequest) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  const form = await req.formData().catch(() => null)
  const file = form?.get("file")
  if (!form || !(file instanceof File)) return badRequest("A photo is required")
  if (!isImage(file)) return badRequest("That file is not a photo")
  if (file.size > MAX_UPLOAD_BYTES) return badRequest("That photo is over 25 MB")

  const label = form.get("label")
  if (!isLabel(label)) return badRequest("label must be chat or store")
  const given = form.get("productId")
  const productId = given ? parseId(given) : null
  if (given && productId === null) return badRequest("No such product")

  try {
    let store = String(form.get("store") ?? "").trim()
    // A photo added from a product belongs to that product's store, whatever the form says.
    // The mark itself is made by the tap that follows.
    if (productId !== null) {
      const product = await getProduct(productId)
      if (!product) return badRequest("No such product")
      store = product.store
    } else if (!store) {
      return badRequest("A store is required")
    }

    let prepared
    try {
      prepared = await prepareProductPhoto(Buffer.from(await file.arrayBuffer()))
    } catch (err) {
      console.error("Failed to read an uploaded photo:", err)
      return badRequest("That file could not be read as a photo")
    }
    const { full, thumb, width, height } = prepared

    const name = `product-photos/${randomUUID()}`
    const imagePath = `${name}.jpg`
    const thumbPath = `${name}-thumb.jpg`
    try {
      await uploadPostImage(imagePath, full, "image/jpeg")
      await uploadPostImage(thumbPath, thumb, "image/jpeg")
      const photo = await withActor(session.user.email, (tx) => createPhoto({
        store, label, imagePath, thumbPath, width, height, createdBy: session.user.email ?? "",
      }, tx))
      return NextResponse.json({ photo: photoInfo(photo) })
    } catch (err) {
      // Nothing points at these files now, so nothing else would ever remove them.
      for (const path of [imagePath, thumbPath]) {
        await deletePostImage(path).catch((e) => console.error(`Failed to delete ${path}:`, e))
      }
      throw err
    }
  } catch (err) {
    return failed("Failed to add the photo", err)
  }
}
