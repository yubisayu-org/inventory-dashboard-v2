"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { fetchJson } from "@/lib/api-fetch"
import type { BoardPhoto, PhotoInfo } from "@/lib/chat-order-math"

/** Where a product's picture is cut from, and the version of its mark. */
export interface LineMark { photoId: number; v: string }

const NONE_WITH_SELLER = new Map<number, number>()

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
 */
export function useStoreOrderPhotos(event: string) {
  const { marks, reloadMarks } = useLineMarks()
  // With the trip it was loaded for, so that one trip's pieces are never shown under another's.
  const [board, setBoard] = useState<{ event: string; photos: BoardPhoto[] } | null>(null)
  // Only the latest load may be kept: an earlier one can arrive after it.
  const boardLoads = useRef(0)

  const reloadBoard = useCallback(async () => {
    const turn = ++boardLoads.current
    try {
      // A trip's answer covers every photo, so it also says which store photos have no marks.
      const { photos } = await fetchJson<{ photos: BoardPhoto[] }>(
        event ? `/api/product-photos?event=${encodeURIComponent(event)}` : "/api/product-photos?label=store")
      if (turn === boardLoads.current) setBoard({ event, photos })
    } catch (err) {
      console.error("Failed to load the photos for the list:", err)
    }
  }, [event])

  useEffect(() => {
    void reloadBoard()
    return () => { boardLoads.current++ }
  }, [reloadBoard])

  /** Pieces waiting on a seller's answer, by product id. Always empty without a trip. */
  const withSeller = useMemo(() => {
    if (!event || board?.event !== event) return NONE_WITH_SELLER
    return new Map(board.photos.flatMap((p) => p.marks)
      .filter((m) => m.withSeller > 0)
      .map((m) => [m.productId, m.withSeller]))
  }, [board, event])

  const toMark = useMemo(
    () => (board?.photos ?? [])
      .filter((p) => p.photo.label === "store" && p.marks.length === 0)
      .map((p) => p.photo),
    [board],
  )

  return { marks, withSeller, toMark, reloadMarks, reloadBoard }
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
