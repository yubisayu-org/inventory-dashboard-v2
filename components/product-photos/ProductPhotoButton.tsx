"use client"

import { createContext, useContext, useMemo, useRef, useState } from "react"
import Button from "@/components/Button"
import PhotoSheet from "@/components/product-photos/PhotoSheet"
import { useLineMarks, type LineMark } from "@/components/product-photos/StoreOrderPhotos"
import { useModalDismiss } from "@/hooks/useModalDismiss"
import type { PhotoLabel } from "@/lib/db"

interface Photos {
  marks: Record<number, LineMark>
  /** Opens the file picker for a product that is on no photo yet. */
  add: (productId: number) => void
  open: (photoId: number) => void
}

const PhotosContext = createContext<Photos | null>(null)

async function upload(file: File, productId: number, label: PhotoLabel): Promise<number> {
  const form = new FormData()
  form.set("file", file)
  form.set("productId", String(productId))
  form.set("label", label)
  const res = await fetch("/api/product-photos", { method: "POST", body: form }).catch(() => {
    throw new Error("Could not reach the server")
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? "Failed to add the photo")
  return json.photo.id
}

/**
 * What every photo button on a page shares: one request for which products are on a photo,
 * and one file picker and sheet. These live here and not in the button because a button sits
 * in a table row or a modal, which can be redrawn or closed while its photo is still open.
 */
export function ProductPhotos({ children }: { children: React.ReactNode }) {
  const { marks, reloadMarks } = useLineMarks()
  const input = useRef<HTMLInputElement>(null)
  // The product whose button opened the file picker.
  const asking = useRef<number | null>(null)
  const [picked, setPicked] = useState<{ productId: number; file: File } | null>(null)
  const [sheet, setSheet] = useState<{ photoId: number; placingProductId: number | null } | null>(null)

  const photos = useMemo<Photos>(() => ({
    marks,
    add: (productId) => {
      asking.current = productId
      // Still inside her tap, without which a phone will not open the picker.
      input.current?.click()
    },
    open: (photoId) => setSheet({ photoId, placingProductId: null }),
  }), [marks])

  return (
    <PhotosContext.Provider value={photos}>
      {children}
      <input
        ref={input}
        type="file"
        accept="image/*,.heic,.heif"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          // Emptied so that choosing the same photo again still counts as a change.
          e.target.value = ""
          if (file && asking.current !== null) setPicked({ productId: asking.current, file })
        }}
      />
      {picked && (
        <ChooseLabel
          file={picked.file}
          productId={picked.productId}
          onAdded={(photoId) => {
            setPicked(null)
            // No mark is made by the upload: the next tap on the photo places the product.
            setSheet({ photoId, placingProductId: picked.productId })
          }}
          onClose={() => setPicked(null)}
        />
      )}
      {sheet && (
        <PhotoSheet
          key={sheet.photoId}
          photoId={sheet.photoId}
          // No trip is chosen on this page, so the sheet shows no numbers or order controls.
          event=""
          placingProductId={sheet.placingProductId}
          onChanged={() => void reloadMarks()}
          onClose={() => {
            setSheet(null)
            void reloadMarks()
          }}
        />
      )}
    </PhotosContext.Provider>
  )
}

/** Which tab the new photo belongs to. Choosing one is what sends it. */
function ChooseLabel({ file, productId, onAdded, onClose }: {
  file: File
  productId: number
  onAdded: (photoId: number) => void
  onClose: () => void
}) {
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => { if (!sending) onClose() }
  useModalDismiss(close)

  async function send(label: PhotoLabel) {
    setSending(true)
    setError(null)
    try {
      onAdded(await upload(file, productId, label))
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add the photo")
      setSending(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:px-4"
      onClick={close}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Add a photo"
        className="bg-white rounded-t-xl md:rounded-xl border-x border-t border-cream-border md:border shadow-xl w-full max-h-[90vh] overflow-y-auto md:max-w-sm px-5 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:pb-4 flex flex-col gap-3"
      >
        <div>
          <h3 className="text-base md:text-sm font-semibold text-foreground">Add a photo</h3>
          <p className="text-xs text-muted mt-0.5 break-words">{file.name}</p>
        </div>
        <Button disabled={sending} onClick={() => send("chat")} className="min-h-11 md:min-h-0">Chat Order</Button>
        <Button disabled={sending} onClick={() => send("store")} className="min-h-11 md:min-h-0">Store Order</Button>
        {error && <p role="alert" className="text-sm text-red-700 break-words">{error}</p>}
        <p role="status" className="empty:hidden text-xs text-muted">{sending ? "Uploading…" : ""}</p>
        <Button variant="secondary" disabled={sending} onClick={close} className="min-h-11 md:min-h-0">Cancel</Button>
      </div>
    </div>
  )
}

/**
 * The camera on a product: opens the photo it is on, or starts a new one from it. Belongs
 * inside `ProductPhotos`.
 */
export default function ProductPhotoButton({ productId, disabled, className = "text-faint hover:text-brand transition-colors" }: {
  productId: number
  disabled?: boolean
  className?: string
}) {
  const photos = useContext(PhotosContext)
  if (!photos) return null
  const mark = photos.marks[productId]
  const label = mark ? "Open photo" : "Add photo"
  return (
    <button
      type="button"
      onClick={() => (mark ? photos.open(mark.photoId) : photos.add(productId))}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={className}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2Z" />
        <circle cx="12" cy="13" r="4" />
      </svg>
    </button>
  )
}
