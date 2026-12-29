import { NextRequest, NextResponse } from "next/server"
import { requireSession, requireOwner } from "@/lib/api"
import { renderOrderPicture } from "@/lib/chat-order-picture"
import { getBoard } from "@/lib/db"
import { localPostImage } from "@/lib/whatsapp/post-image"
import { badRequest, failed, findPhoto, notFound } from "../../http"

type Params = { params: Promise<{ id: string }> }

/** Drawn on every request: what there is to order changes as the day goes on. */
export async function GET(req: NextRequest, { params }: Params) {
  const { session, error: authError } = await requireSession()
  if (authError) return authError
  const roleError = requireOwner(session)
  if (roleError) return roleError

  const event = req.nextUrl.searchParams.get("event")
  if (!event) return badRequest("An event is required")

  try {
    const found = await findPhoto((await params).id)
    if (!found) return notFound()
    const [board] = await getBoard(event, { photoId: found.id })
    if (!board) return notFound()

    const image = await renderOrderPicture(
      await localPostImage(found.imagePath),
      // A mark with nothing to order has a count of 0, which the drawing leaves out.
      board.marks.map((m) => ({ x: m.x, y: m.y, tag: m.tag, count: m.toOrder })),
    )
    // What this picture asks for, which Sent to seller hands back: by then there may be more.
    const shown = Object.fromEntries(
      board.marks.filter((m) => m.toOrder > 0).map((m) => [m.productId, m.toOrder]))
    return new NextResponse(new Uint8Array(image), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "no-store",
        "Content-Disposition": `inline; filename="order-${found.id}.jpg"`,
        "X-Order-Shown": JSON.stringify(shown),
      },
    })
  } catch (err) {
    return failed("Failed to draw the order picture", err)
  }
}
