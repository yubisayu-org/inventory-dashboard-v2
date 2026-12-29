import { NextRequest } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { renderMarkCrop } from "@/lib/chat-order-picture"
import { getMarksByProduct, getPhoto } from "@/lib/db"
import { localPostImage } from "@/lib/whatsapp/post-image"
import { cachedJpeg, failed, notFound, parseId } from "../../http"

type Params = { params: Promise<{ productId: string }> }

/**
 * The piece of the photo around a product's mark. It is cached for good because whoever asks
 * puts the mark's `v` in the URL, which changes when the mark moves.
 */
export async function GET(_req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  try {
    const productId = parseId((await params).productId)
    if (productId === null) return notFound()
    const mark = (await getMarksByProduct())[productId]
    const photo = mark && await getPhoto(mark.photoId)
    if (!photo) return notFound()

    // The small copy is plenty for a 160px cut.
    return cachedJpeg(await renderMarkCrop(await localPostImage(photo.thumbPath), mark.x, mark.y))
  } catch (err) {
    return failed("Failed to cut the picture", err)
  }
}
