"use client"

import { useId, useMemo, useState } from "react"
import Button from "@/components/Button"
import { useModalDismiss } from "@/hooks/useModalDismiss"
import { useRememberedValue } from "@/hooks/useRememberedValue"
import { useSheetOptions } from "@/hooks/useSheetOptions"
import type { PhotoInfo } from "@/lib/chat-order-math"
import type { PhotoLabel } from "@/lib/db"

type Picked = { file: File; error: string | null }

async function upload(file: File, store: string, label: PhotoLabel): Promise<PhotoInfo> {
  const form = new FormData()
  form.set("file", file)
  form.set("store", store)
  form.set("label", label)
  const res = await fetch("/api/product-photos", { method: "POST", body: form }).catch(() => {
    throw new Error("Could not reach the server")
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? "Failed to add the photo")
  return json.photo
}

/**
 * Adds photos for one store. They go up one at a time, so that over a shop's connection a
 * photo that fails costs only itself: it stays listed with its error, to be tried again.
 *
 * `onAdded` is called after each run with the photos that made it. The sheet closes itself
 * once nothing is left to retry, so `onAdded` should not close it.
 */
export default function AddPhotosSheet({ label, onAdded, onClose }: {
  label: PhotoLabel
  onAdded: (photos: PhotoInfo[]) => void
  onClose: () => void
}) {
  const options = useSheetOptions()
  const [store, setStore, rememberStore] = useRememberedValue("product-photos:store")
  const [picked, setPicked] = useState<Picked[]>([])
  // Which photo of the run is going up, counted from 1; null when none is.
  const [sending, setSending] = useState<number | null>(null)
  const listId = useId()

  const stores = useMemo(
    () => [...new Set((options?.items ?? []).map((item) => item.store.trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b)),
    [options],
  )

  const uploading = sending !== null
  const failed = picked.some((p) => p.error !== null)
  const canUpload = !uploading && picked.length > 0 && store.trim() !== ""

  const close = () => { if (!uploading) onClose() }
  useModalDismiss(close)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!canUpload) return
    const added: PhotoInfo[] = []
    const left: Picked[] = []
    for (const [i, { file }] of picked.entries()) {
      setSending(i + 1)
      try {
        added.push(await upload(file, store.trim(), label))
      } catch (err) {
        left.push({ file, error: err instanceof Error ? err.message : "Failed to add the photo" })
      }
    }
    setSending(null)
    setPicked(left)
    if (added.length > 0) {
      rememberStore(store)
      onAdded(added)
    }
    if (left.length === 0) onClose()
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:px-4"
      onClick={close}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Add photos"
        className="bg-white rounded-t-xl md:rounded-xl border-x border-t border-cream-border md:border shadow-xl w-full max-h-[90vh] overflow-y-auto md:max-w-md"
      >
        <div className="px-5 py-4 border-b border-cream-border">
          <h3 className="text-base md:text-sm font-semibold text-foreground">Add photos</h3>
          <p className="text-xs text-muted mt-0.5">To {label === "chat" ? "Chat Order" : "Store Order"}</p>
        </div>

        <div className="px-5 py-4 flex flex-col gap-4">
          <label className="block">
            <span className="text-sm font-medium text-foreground mb-1.5 block">Store</span>
            <input
              value={store}
              onChange={(e) => setStore(e.target.value)}
              list={listId}
              disabled={uploading}
              placeholder="Which store are these from?"
              className="w-full min-h-11 md:min-h-0 border border-cream-border rounded-lg px-3 py-2 text-base md:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors disabled:opacity-50"
            />
            <datalist id={listId}>
              {stores.map((s) => <option key={s} value={s} />)}
            </datalist>
          </label>

          <label
            className={`relative flex items-center justify-center min-h-11 rounded-lg border border-dashed border-cream-border px-3 py-3 text-sm font-semibold text-brand transition-colors focus-within:ring-2 focus-within:ring-brand/30 ${
              uploading ? "opacity-50" : "cursor-pointer hover:border-brand"
            }`}
          >
            {picked.length > 0 ? "Choose other photos" : "Choose photos"}
            <input
              type="file"
              multiple
              accept="image/*,.heic,.heif"
              disabled={uploading}
              className="sr-only"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? [])
                // Emptied so that choosing the same photo again still counts as a change.
                e.target.value = ""
                if (files.length > 0) setPicked(files.map((file) => ({ file, error: null })))
              }}
            />
          </label>

          {picked.length > 0 && (
            <ul className="rounded-lg border border-cream-border divide-y divide-cream-border text-xs">
              {picked.map(({ file, error }, i) => (
                <li key={`${file.name}-${i}`} className="px-3 py-2 break-words text-muted-strong">
                  {file.name}
                  {error && <span className="block text-red-700">{error}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="px-5 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:py-3 border-t border-cream-border flex items-center justify-end gap-2">
          <span role="status" className="mr-auto text-xs text-muted">
            {uploading ? `Uploading ${sending} of ${picked.length}…` : failed ? `${picked.length} not added` : ""}
          </span>
          <Button type="button" variant="secondary" onClick={close} disabled={uploading} className="min-h-11 md:min-h-0">
            {failed ? "Close" : "Cancel"}
          </Button>
          <Button type="submit" disabled={!canUpload} className="min-h-11 md:min-h-0">
            {failed ? "Try again" : "Upload"}
          </Button>
        </div>
      </form>
    </div>
  )
}
