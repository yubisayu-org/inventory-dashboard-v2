"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Button from "@/components/Button"
import EventSelect from "@/components/EventSelect"
import { useSheetOptions } from "@/hooks/useSheetOptions"
import { fetchJson } from "@/lib/api-fetch"
import { groupBoard, spotsOf, type BoardPhoto, type Spot } from "@/lib/chat-order-math"
import AddPhotosSheet from "./AddPhotosSheet"
import OrderControls, { ShareButton } from "./OrderControls"
import PhotoSheet from "./PhotoSheet"

/** The photos she orders from by chat, each with how many to buy of what is on it. */
export default function ChatOrderTab({ event, onEventChange }: {
  event: string
  onEventChange: (event: string) => void
}) {
  const options = useSheetOptions()
  // With the trip its numbers are for, so that one trip's are never shown under another's name.
  const [loaded, setLoaded] = useState<{ event: string; photos: BoardPhoto[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<number | null>(null)
  // Only the latest load may fill the page: an earlier one can arrive after it.
  const loads = useRef(0)

  const load = useCallback(async () => {
    const turn = ++loads.current
    try {
      const { photos } = await fetchJson<{ photos: BoardPhoto[] }>(
        `/api/product-photos?event=${encodeURIComponent(event)}&label=chat`)
      if (turn !== loads.current) return
      setLoaded({ event, photos })
      setError(null)
    } catch (err) {
      if (turn === loads.current) setError(err instanceof Error ? err.message : "Failed to load the photos")
    }
  }, [event])

  useEffect(() => {
    void load()
    return () => { loads.current++ }
  }, [load])

  const photos = loaded?.event === event ? loaded.photos : null

  return (
    <>
      <div className="flex items-center gap-2 flex-wrap mb-3">
        <div className="flex-1 min-w-0 sm:flex-none sm:w-[16rem]">
          <EventSelect
            value={event}
            onChange={onEventChange}
            events={options?.events ?? []}
            placeholder="Choose a trip"
            clearable
          />
        </div>
        <Button onClick={() => setAdding(true)} className="shrink-0 min-h-11 md:min-h-0 sm:ml-auto">Add photos</Button>
      </div>

      {!event && <p className="mb-3 text-sm text-muted">Choose a trip to see what to order.</p>}

      {error && (
        <div role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 flex items-center justify-between gap-3 text-sm text-red-700">
          <span className="min-w-0 break-words">{error}</span>
          <Button
            variant="secondary"
            onClick={() => { setError(null); void load() }}
            className="shrink-0 min-h-11 md:min-h-0"
          >
            Try again
          </Button>
        </div>
      )}

      {photos === null ? (
        !error && <p className="text-sm text-faint">Loading…</p>
      ) : photos.length === 0 ? (
        <p className="rounded-xl border border-cream-border bg-white px-4 py-8 text-center text-sm text-faint">
          No photos yet.
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          {groupBoard(photos).map(({ store, photos: own }) => {
            const toShare = own.filter((p) => p.toOrderTotal > 0).map((p) => p.photo.id)
            return (
              <section key={store} aria-label={store}>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h2 className="flex-1 min-w-0 text-base font-semibold text-foreground break-words">{store}</h2>
                  {event && toShare.length > 1 && (
                    <ShareButton photoIds={toShare} event={event}>Share all</ShareButton>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
                  {own.map((board) => (
                    <PhotoCard
                      key={board.photo.id}
                      board={board}
                      event={event}
                      onOpen={() => setOpenId(board.photo.id)}
                      onChanged={load}
                    />
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      )}

      {adding && (
        // It closes itself once every photo is up, and stays open for the ones that failed.
        <AddPhotosSheet label="chat" onAdded={() => void load()} onClose={() => setAdding(false)} />
      )}
      {openId !== null && (
        <PhotoSheet
          key={openId}
          photoId={openId}
          event={event}
          placingProductId={null}
          onChanged={() => void load()}
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  )
}

function PhotoCard({ board, event, onOpen, onChanged }: {
  board: BoardPhoto
  event: string
  onOpen: () => void
  onChanged: () => void
}) {
  const { photo, marks, warnings, toOrderTotal } = board
  const colours = marks.filter((m) => m.toOrder > 0).map((m) => `${m.variantLabel || m.name} ${m.toOrder}`)
  // Without a trip there is nothing to order on any of them, and dimming all would say nothing.
  const dimmed = event !== "" && toOrderTotal === 0

  return (
    <article className="rounded-xl border border-cream-border bg-white p-3 flex flex-col gap-2">
      {/* This box is exactly the picture, with no border or padding of its own: a mark is a
          share of it. */}
      <button
        type="button"
        onClick={onOpen}
        aria-label={marks.length === 0 ? "Tap to mark this photo" : "Open this photo"}
        className="relative block w-full touch-manipulation"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- our own stored photo, behind
            the sign-in; next/image could not fetch it. */}
        <img
          src={`/api/product-photos/${photo.id}/image?size=thumb`}
          width={photo.width}
          height={photo.height}
          loading="lazy"
          alt=""
          className={`block w-full h-auto rounded-lg bg-surface-sunken ${dimmed ? "opacity-40" : ""}`}
        />
        {spotsOf(marks.map((m) => ({ x: m.x, y: m.y, tag: m.tag, count: m.toOrder }))).map((spot) => (
          <SpotBadge key={`${spot.x}|${spot.y}`} spot={spot} />
        ))}
        {marks.length === 0 && (
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="rounded-lg bg-black/60 px-3 py-1.5 text-sm font-semibold text-white">Tap to mark</span>
          </span>
        )}
      </button>

      {event && marks.length > 0 && (
        <p className="text-sm font-semibold text-foreground tabular-nums">{toOrderTotal} to buy</p>
      )}
      {colours.length > 0 && <p className="text-sm text-muted-strong break-words">{colours.join(" · ")}</p>}
      {warnings.map((w) => (
        <p key={w.productId} className="text-sm text-amber-700 break-words">
          {w.pending} pcs ordered on {w.name} — not on any photo
        </p>
      ))}
      <OrderControls board={board} event={event} onChanged={onChanged} />
    </article>
  )
}

/**
 * What the shared picture will show at a spot, laid over the small photo. Like the picture's
 * own badges it is pulled in from the edge, so a number near one is not cut off.
 */
function SpotBadge({ spot }: { spot: Spot }) {
  const lines = spot.lines.map(({ tag, count }) => `${tag} × ${count}`)
  const isNumber = spot.number !== null
  const halfWidth = isNumber ? "0.875rem" : `${(Math.max(...lines.map((l) => l.length)) + 2) / 2}ch`
  const halfHeight = isNumber ? "0.875rem" : `${lines.length * 0.6875}rem`

  return (
    <span
      style={{
        left: `clamp(${halfWidth}, ${spot.x * 100}%, 100% - ${halfWidth})`,
        top: `clamp(${halfHeight}, ${spot.y * 100}%, 100% - ${halfHeight})`,
      }}
      className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 text-xs font-bold text-white tabular-nums"
    >
      {isNumber ? (
        <span className="flex h-7 min-w-7 items-center justify-center rounded-full border-2 border-white bg-red-600 px-1 text-sm shadow">
          {spot.number}
        </span>
      ) : (
        <span className="flex flex-col gap-0.5">
          {lines.map((line) => (
            <span key={line} className="whitespace-nowrap rounded border border-white bg-red-600 px-1.5 text-center leading-[1.125rem] shadow">
              {line}
            </span>
          ))}
        </span>
      )}
    </span>
  )
}
