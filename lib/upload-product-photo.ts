import type { PhotoInfo } from "@/lib/chat-order-math"
import type { PhotoLabel } from "@/lib/db"

/**
 * Sends one photo from the browser. It belongs to the store named, or else to the store of
 * the product named. Throws with what to show her.
 */
export async function uploadPhoto(
  file: File,
  label: PhotoLabel,
  from: { store: string } | { productId: number },
): Promise<PhotoInfo> {
  const form = new FormData()
  form.set("file", file)
  if ("store" in from) form.set("store", from.store)
  else form.set("productId", String(from.productId))
  form.set("label", label)
  const res = await fetch("/api/product-photos", { method: "POST", body: form }).catch(() => {
    throw new Error("Could not reach the server")
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? "Failed to add the photo")
  return json.photo
}
