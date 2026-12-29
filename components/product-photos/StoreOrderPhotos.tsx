"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { fetchJson } from "@/lib/api-fetch"
import type { BoardPhoto, PhotoInfo } from "@/lib/chat-order-math"

/** Where a product's picture is cut from, the version of its mark, and the label of its photo. */
export interface LineMark { photoId: number; v: string; label: "chat" | "store" }

const lineKey = (line: { event: string; productId: number }) => `${line.event}|${line.productId}`

/** Which products are on a photo, by product id. A failed load leaves what was there. */
export function useLineMarks() {
  const [marks, setMarks] = useState<Record<number, LineMark>>({})
  // True once a load has come back, with an answer or a failure.
  const [settled, setSettled] = useState(false)
  // Only the latest load may be kept: an earlier one can arrive after it.
  const loads = useRef(0)

  const reloadMarks = useCallback(async () => {
    const turn = ++loads.current
    try {
      const answer = await fetchJson<{ marks: Record<number, LineMark> }>("/api/product-photos/marks")
      if (turn === loads.current) setMarks(answer.marks)
    } catch (err) {
      console.error("Failed to load the pictures for the list:", err)
    }
    if (turn === loads.current) setSettled(true)
  }, [])

  useEffect(() => {
    void reloadMarks()
    return () => { loads.current++ }
  }, [reloadMarks])

  return { marks, settled, reloadMarks }
}

/**
 * What the photos add to the Store Order list. It loads beside the list and never holds it
 * up: when a request here fails, the list is only without its pictures, so nothing is shown.
 * None of it depends on the trip chosen, since the list also shows all trips at once.
 */
export function useStoreOrderPhotos() {
  const { marks, reloadMarks } = useLineMarks()
  const [storePhotos, setStorePhotos] = useState<BoardPhoto[]>([])
  const [sent, setSent] = useState<Map<string, number>>(new Map())
  // Only the latest load may be kept: an earlier one can arrive after it.
  const photoLoads = useRef(0)
  const sentLoads = useRef(0)

  const reloadStorePhotos = useCallback(async () => {
    const turn = ++photoLoads.current
    try {
      const { photos } = await fetchJson<{ photos: BoardPhoto[] }>("/api/product-photos?label=store")
      if (turn === photoLoads.current) setStorePhotos(photos)
    } catch (err) {
      console.error("Failed to load the photos for the list:", err)
    }
  }, [])

  const reloadWithSeller = useCallback(async () => {
    const turn = ++sentLoads.current
    try {
      const { withSeller } = await fetchJson<{ withSeller: { event: string; productId: number; qty: number }[] }>(
        "/api/product-photos/with-seller")
      if (turn === sentLoads.current) setSent(new Map(withSeller.map((s) => [lineKey(s), s.qty])))
    } catch (err) {
      console.error("Failed to load what is with the sellers:", err)
    }
  }, [])

  useEffect(() => {
    void reloadStorePhotos()
    void reloadWithSeller()
    return () => { photoLoads.current++; sentLoads.current++ }
  }, [reloadStorePhotos, reloadWithSeller])

  /** A line's pieces waiting on a seller's answer, never more than it has left to buy, as on the board. */
  const withSeller = (line: { event: string; productId: number; totalUnits: number }) =>
    Math.min(sent.get(lineKey(line)) ?? 0, line.totalUnits)

  const toMark = useMemo(
    () => storePhotos.filter((p) => p.marks.length === 0).map((p) => p.photo),
    [storePhotos],
  )

  return { marks, withSeller, toMark, reloadMarks, reloadStorePhotos, reloadWithSeller }
}

/** The piece of the photo where the product sits. Tapping it opens the whole photo. */
export function LinePicture({ productId, name, mark, onOpen }: {
  productId: number
  name: string
  mark: LineMark
  onOpen: () => void
}) {
  return (
    // The padding makes it easier to hit with a thumb, and the margin gives its room back.
    <button type="button" onClick={onOpen} aria-label={`Open the photo of ${name}`} className="shrink-0 -m-0.5 p-0.5 touch-manipulation">
      {/* eslint-disable-next-line @next/next/no-img-element -- our own stored photo, behind
          the sign-in; next/image could not fetch it. */}
      <img
        src={`/api/product-photos/crop/${productId}?v=${encodeURIComponent(mark.v)}`}
        width={40}
        height={40}
        loading="lazy"
        alt=""
        className="block w-10 h-10 rounded-lg object-cover bg-surface-sunken"
      />
    </button>
  )
}

/** The store photos nothing is marked on yet, to open one and mark it. */
export function PhotosToMark({ photos, onOpen }: { photos: PhotoInfo[]; onOpen: (photoId: number) => void }) {
  return (
    <ul aria-label="Photos to mark" className="mb-3 rounded-xl border border-cream-border bg-white p-3 grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-3">
      {photos.map((photo) => (
        <li key={photo.id} className="min-w-0">
          <button type="button" onClick={() => onOpen(photo.id)} className="block w-full text-left touch-manipulation">
            {/* eslint-disable-next-line @next/next/no-img-element -- as above. */}
            <img
              src={`/api/product-photos/${photo.id}/image?size=thumb`}
              width={photo.width}
              height={photo.height}
              loading="lazy"
              alt=""
              className="block w-full h-auto aspect-square object-cover rounded-lg bg-surface-sunken"
            />
            <span className="mt-1 block text-xs text-muted-strong break-words">{photo.store}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
