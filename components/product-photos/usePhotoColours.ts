"use client"

import { useCallback, useState } from "react"
import { MARK_COLOURING, coloursFor, sampleSpot, type BadgeColours, type Pixels } from "@/lib/mark-colour"

/** Shorter side of the small copy the colours are read from. */
const SIDE = 120

/**
 * The colour for a mark laid over a photo on the page: that of the photo under it, as on the
 * picture drawn for the seller.
 *
 * Give `ref` and `onLoad` to the photo's `<img>`. Until it has loaded, and if the browser
 * will not let the page read it, `colourAt` answers the red of before.
 *
 * `colourAt` takes a place on the whole photo, as a mark is stored, also where the photo is
 * shown cut to a square.
 */
export function usePhotoColours(): {
  ref: (img: HTMLImageElement | null) => void
  onLoad: (e: { currentTarget: HTMLImageElement }) => void
  colourAt: (x: number, y: number) => BadgeColours
} {
  const [pixels, setPixels] = useState<Pixels | null>(null)

  const read = useCallback((img: HTMLImageElement) => {
    if (MARK_COLOURING !== "spot" || !img.naturalWidth || !img.naturalHeight) return
    try {
      const scale = Math.min(1, SIDE / Math.min(img.naturalWidth, img.naturalHeight))
      const width = Math.max(1, Math.round(img.naturalWidth * scale))
      const height = Math.max(1, Math.round(img.naturalHeight * scale))

      const canvas = document.createElement("canvas")
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext("2d", { willReadFrequently: true })
      if (!context) return
      context.drawImage(img, 0, 0, width, height)
      setPixels({ data: context.getImageData(0, 0, width, height).data, width, height, channels: 4 })
    } catch {
      // The marks stay red: better than no marks.
    }
  }, [])

  // A photo the browser already had is complete before React can hear it load.
  const ref = useCallback((img: HTMLImageElement | null) => {
    if (img?.complete) read(img)
  }, [read])
  const onLoad = useCallback((e: { currentTarget: HTMLImageElement }) => read(e.currentTarget), [read])
  const colourAt = useCallback(
    (x: number, y: number) => coloursFor(pixels ? sampleSpot(pixels, x, y) : null),
    [pixels],
  )

  return { ref, onLoad, colourAt }
}
