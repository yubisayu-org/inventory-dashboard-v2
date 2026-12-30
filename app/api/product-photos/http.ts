import { NextResponse } from "next/server"
import type { PhotoInfo } from "@/lib/chat-order-math"
import { getPhoto, type PhotoLabel, type ProductPhoto } from "@/lib/db"

/** What the routes here have in common. */

const MAX_ID = 2_147_483_647
const MAX_TAG_LENGTH = 12

/** The id in a URL or a body, or null for anything a database id cannot be. */
export function parseId(value: unknown): number | null {
  const id = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value
  return typeof id === "number" && Number.isInteger(id) && id > 0 && id <= MAX_ID ? id : null
}

export function isLabel(value: unknown): value is PhotoLabel {
  return value === "chat" || value === "store"
}

export function badRequest(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 400 })
}

export function notFound(message = "Not found"): NextResponse {
  return NextResponse.json({ error: message }, { status: 404 })
}

/** Logs what went wrong and answers with something that gives nothing away. */
export function failed(message: string, err: unknown): NextResponse {
  console.error(`${message}:`, err)
  return NextResponse.json({ error: message }, { status: 500 })
}

/** The photo a URL names, or null when there is none. */
export async function findPhoto(id: string): Promise<ProductPhoto | null> {
  const photoId = parseId(id)
  return photoId === null ? null : getPhoto(photoId)
}

/** The photo as a screen sees it: where its files are kept stays on the server. */
export function photoInfo({ id, store, label, width, height, forPricing }: ProductPhoto): PhotoInfo {
  return { id, store, label, width, height, forPricing }
}

/** The body as an object. Anything else reads as an empty one, so the field checks refuse it. */
export async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null)
  return body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {}
}

/**
 * A tag as it will be stored, or the refusal of it. The database layer cuts a long one short,
 * which here would silently change what she typed.
 */
export function parseTag(value: unknown): { tag: string; error: null } | { tag: null; error: NextResponse } {
  if (typeof value !== "string") return { tag: null, error: badRequest("A tag must be text") }
  const tag = value.trim()
  if (tag.length > MAX_TAG_LENGTH) {
    return { tag: null, error: badRequest(`A tag can be at most ${MAX_TAG_LENGTH} characters`) }
  }
  return { tag, error: null }
}

/** A photo's pixels never change, so a device need fetch each picture of them only once. */
export function cachedJpeg(image: Buffer): NextResponse {
  return new NextResponse(new Uint8Array(image), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable" },
  })
}
