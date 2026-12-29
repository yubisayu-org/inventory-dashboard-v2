import { readFile } from "node:fs/promises"
import { NextRequest } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { localPostImage } from "@/lib/whatsapp/post-image"
import { badRequest, cachedJpeg, failed, findPhoto, notFound } from "../../http"

type Params = { params: Promise<{ id: string }> }

export async function GET(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  const size = req.nextUrl.searchParams.get("size")
  if (size !== "thumb" && size !== "full") return badRequest("size must be thumb or full")

  try {
    const photo = await findPhoto((await params).id)
    if (!photo) return notFound()
    const file = await localPostImage(size === "thumb" ? photo.thumbPath : photo.imagePath)
    return cachedJpeg(await readFile(file))
  } catch (err) {
    return failed("Failed to load the picture", err)
  }
}
