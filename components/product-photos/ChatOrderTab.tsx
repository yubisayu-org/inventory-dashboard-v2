"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Button from "@/components/Button"
import ShoppingListBar, { type ShoppingView } from "@/components/ShoppingListBar"
import { useSheetOptions } from "@/hooks/useSheetOptions"
import { fetchJson } from "@/lib/api-fetch"
import { groupBoard, needsHer, searchBoard, spotTotals, type BoardPhoto } from "@/lib/chat-order-math"
import { coverPoint } from "@/lib/photo-tap"
import AddPhotosSheet from "./AddPhotosSheet"
import { SentAllButton, ShareButton } from "./OrderControls"
import PhotoSheet from "./PhotoSheet"
import SpotBadge from "./SpotBadge"
import { usePhotoColours } from "./usePhotoColours"

/** A photo that is here only for its open order is bought from the list, not sent to a seller. */
const toBeOrdered = (board: BoardPhoto) => board.photo.label === "chat" && board.toOrderTotal > 0

function DownloadIcon() {
  return (
    <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v12" />
      <path d="M7 10l5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  )
}

/** The photos she orders from by chat, each with how many to buy of what is on it. */
export default function ChatOrderTab({ event, onEventChange, search, onSearchChange, onViewChange }: {
  event: string
  onEventChange: (event: string) => void
  search: string
  onSearchChange: (search: string) => void
  onViewChange: (view: ShoppingView) => void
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
        // And any moved to Store Order while its order waits, or that could not be answered here.
        `/api/product-photos?event=${encodeURIComponent(event)}&label=chat&open=1`)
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
  // Only the photos that need her are listed: a trip has hundreds, and most of them show
  // bags nobody has ordered. The rest are one press away, and hidden again on every visit.
  // Asked for one trip: another trip's photos start hidden again.
  const [shownFor, setShownFor] = useState<string | null>(null)
  const showAll = shownFor === event
  // A photo she has opened stays listed until she leaves the page. Otherwise the first mark
  // on a photo of five bags, of a bag nobody has ordered, would take the photo away from
  // under her with four still to mark.
  const [kept, setKept] = useState<ReadonlySet<number>>(new Set())
  // With no trip chosen nothing has a number, so "needs her" would hide every photo she has
  // marked. Those stay listed, as they always were; only a photo that waits for its price
  // on the Products page is left out.
  const stays = (p: BoardPhoto) => needsHer(p) || kept.has(p.photo.id) || (!event && p.marks.length > 0)
  const rest = photos ? photos.filter((p) => !stays(p)).length : 0
  // A search looks through every photo, the hidden ones too: she is looking for one thing,
  // and "not found" must mean it is on no photo, not that it is on one with nothing to buy.
  const searching = search.trim() !== ""
  const found = photos ? searchBoard(photos, search) : null
  const listed = !photos ? null : searching ? found : showAll ? photos : photos.filter(stays)
  // What a search found, in every store, that has something to order on it. Only while she
  // is searching: without a search that is every photo of the trip, drawn in one go.
  const foundToSave = searching && found ? found.filter(toBeOrdered).map((p) => p.photo.id) : []
  function open(id: number) {
    setKept((current) => new Set(current).add(id))
    setOpenId(id)
  }

  return (
    <>
      {/* The same bar as Store Order. Nothing is selected or bought in a batch here, so
          those two stay in their place and cannot be pressed. */}
      <ShoppingListBar
        search={search}
        onSearch={onSearchChange}
        searchPlaceholder="Search photos by product, code or store…"
        event={event}
        onEvent={onEventChange}
        events={options?.events ?? []}
        view="chat"
        onView={onViewChange}
        selectAll={null}
        onBulkPurchase={null}
        onAddPhotos={() => setAdding(true)}
      >
        {event && foundToSave.length > 0 && (
          <ShareButton
            // A new search is a new set of pictures: what was shown for the last one goes.
            key={foundToSave.join(",")}
            photoIds={foundToSave}
            event={event}
            how="save"
            variant="secondary"
            onSentAll={() => void load()}
            label={`Save the ${foundToSave.length === 1 ? "picture" : `${foundToSave.length} pictures`} found`}
            className="shrink-0 h-11 md:h-[38px] px-3 font-normal"
          >
            <DownloadIcon />
            <span className="text-sm tabular-nums">{foundToSave.length}</span>
          </ShareButton>
        )}
      </ShoppingListBar>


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

      {photos === null || listed === null ? (
        !error && <p className="text-sm text-faint">Loading…</p>
      ) : photos.length === 0 ? (
        <p className="rounded-xl border border-cream-border bg-white px-4 py-8 text-center text-sm text-faint">
          No photos yet.
        </p>
      ) : searching && listed.length === 0 ? (
        <p className="rounded-xl border border-cream-border bg-white px-4 py-8 text-center text-sm text-faint">
          No photo carries “{search.trim()}”. A product is found once it is marked on a photo.
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          {listed.length === 0 && (
            <p className="rounded-xl border border-cream-border bg-white px-4 py-8 text-center text-sm text-faint">
              {event ? "Nothing to order on this trip." : "No photos waiting to be marked."}
            </p>
          )}
          {groupBoard(listed).map(({ store, photos: own }) => {
            const toShare = own.filter(toBeOrdered).map((p) => p.photo.id)
            return (
              <section key={store} aria-label={store}>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h2 className="flex-1 min-w-0 text-base font-semibold text-foreground break-words">{store}</h2>
                  {event && toShare.length > 1 && (
                    <ShareButton
                      photoIds={toShare}
                      event={event}
                      how="save"
                      variant="secondary"
                      label={`Save the ${toShare.length} pictures of ${store}`}
                      className="shrink-0 px-3"
                    >
                      <DownloadIcon />
                    </ShareButton>
                  )}
                  {/* On the row, not among the saved pictures: it lands right under them, and it
                      is still here when she is back from the chat app and the phone has
                      dropped this page. What she saved is remembered, the pictures on the
                      page are not. */}
                  {event && (
                    <SentAllButton
                      photoIds={own.map((p) => p.photo.id)}
                      event={event}
                      onSent={() => void load()}
                      className="shrink-0"
                    />
                  )}
                </div>
                {/* Small, because a trip has hundreds of them: three across on a phone, six
                    or eight on a computer. What is done with a photo is done inside it. */}
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8 gap-2 md:gap-3 items-start">
                  {own.map((board) => (
                    <PhotoCard
                      key={board.photo.id}
                      board={board}
                      event={event}
                      onOpen={() => open(board.photo.id)}
                    />
                  ))}
                </div>
              </section>
            )
          })}
          {!searching && rest > 0 && (
            <button
              type="button"
              aria-expanded={showAll}
              onClick={() => setShownFor(showAll ? null : event)}
              className="self-start min-h-11 md:min-h-0 text-sm text-brand hover:underline"
            >
              {showAll
                ? "Hide the photos with nothing to buy"
                : `Show ${rest} ${rest === 1 ? "photo" : "photos"} with nothing to buy`}
            </button>
          )}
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

function PhotoCard({ board, event, onOpen }: {
  board: BoardPhoto
  event: string
  onOpen: () => void
}) {
  const { photo, marks, warnings, openSent, toOrderTotal } = board
  // Without a trip there is nothing to order on any of them, and dimming all would say nothing.
  const dimmed = event !== "" && toOrderTotal === 0
  const unplaced = warnings.reduce((sum, w) => sum + w.pending, 0)
  const colours = usePhotoColours()

  return (
    <article className="min-w-0 rounded-lg border border-cream-border bg-white p-1.5 flex flex-col gap-1">
      {/* Every card the same square, whatever shape its photo is, so the cards line up with
          no gaps: the photo fills it and loses its sides, or its top and bottom. The whole
          photo is one tap away, and the picture that is shared is never cropped. */}
      <button
        type="button"
        onClick={onOpen}
        aria-label={marks.length === 0 ? "Tap to mark this photo" : "Open this photo"}
        className="relative block w-full aspect-square overflow-hidden rounded-md bg-surface-sunken touch-manipulation"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- our own stored photo, behind
            the sign-in; next/image could not fetch it. */}
        <img
          ref={colours.ref}
          onLoad={colours.onLoad}
          src={`/api/product-photos/${photo.id}/image?size=thumb`}
          width={photo.width}
          height={photo.height}
          loading="lazy"
          alt=""
          className={`absolute inset-0 block w-full h-full object-cover ${dimmed ? "opacity-40" : ""}`}
        />
        {/* One number a spot, its sizes added up: a list of sizes cannot be read at this size,
            and the opened photo has it. A number follows its mark to where the crop put it; one
            whose mark was cut away is pulled back to the edge by the badge itself. */}
        {spotTotals(marks.map((m) => ({ x: m.x, y: m.y, count: m.toOrder }))).map((spot) => (
          <SpotBadge
            key={`${spot.x}|${spot.y}`}
            spot={{ ...spot, ...coverPoint(spot, photo.width, photo.height) }}
            // Of where the mark is on the photo, not of where the crop left its number: one
            // whose mark was cut away keeps the colour of its product.
            colours={colours.colourAt(spot.x, spot.y)}
          />
        ))}
        {marks.length === 0 && (
          <span className="absolute inset-0 flex items-center justify-center p-1">
            <span className="rounded-md bg-black/60 px-2 py-1 text-xs font-semibold text-white">Tap to mark</span>
          </span>
        )}
      </button>

      {/* Only what says whether the photo needs her. Sharing, Sent to seller, the seller's
          answer and which product a warning is about are in the opened photo. */}
      {event && marks.length > 0 && (
        <p className={`text-xs font-semibold tabular-nums ${toOrderTotal > 0 ? "text-foreground" : "text-faint"}`}>
          {toOrderTotal} to buy
        </p>
      )}
      {openSent.length > 0 && <p className="text-xs font-medium text-brand">With seller</p>}
      {unplaced > 0 && <p className="text-xs text-amber-700">{unplaced} pcs not on a photo</p>}
      {photo.label === "store" && <p className="text-xs text-muted">In Store Order</p>}
    </article>
  )
}
