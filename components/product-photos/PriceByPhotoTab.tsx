"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Button from "@/components/Button"
import { fetchJson } from "@/lib/api-fetch"
import type { PricingPhoto } from "@/lib/db"
import { fmt } from "@/lib/format"
import AddPhotosSheet from "./AddPhotosSheet"
import PricePhotoSheet from "./PricePhotoSheet"

interface Board { waiting: PricingPhoto[]; priced: PricingPhoto[] }

/** How many priced photos are listed before she asks for more: the newest are the ones she checks. */
const PRICED_STEP = 60

const GRID = "grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8 gap-2 md:gap-3"

/** The photos of one store together, stores from A to Z, each store's photos in the order given. */
function byStore(photos: PricingPhoto[]): { store: string; photos: PricingPhoto[] }[] {
  const groups = new Map<string, PricingPhoto[]>()
  for (const photo of photos) groups.set(photo.store, [...(groups.get(photo.store) ?? []), photo])
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([store, own]) => ({ store, photos: own }))
}

/**
 * Photos of bags whose price she has asked the seller for. A photo waits here until she
 * types the price under it, which makes the product; nothing needs to have been ordered.
 */
export default function PriceByPhotoTab() {
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [opened, setOpened] = useState<number | null>(null)
  const [shown, setShown] = useState(PRICED_STEP)
  // Only the latest load may fill the lists: an earlier one can arrive after it.
  const loads = useRef(0)

  const load = useCallback(async () => {
    const turn = ++loads.current
    try {
      const next = await fetchJson<Board>("/api/product-photos/pricing")
      if (turn !== loads.current) return
      setBoard(next)
      setError(null)
    } catch (err) {
      if (turn === loads.current) setError(err instanceof Error ? err.message : "Failed to load the photos")
    }
  }, [])

  useEffect(() => {
    void load()
    return () => { loads.current++ }
  }, [load])

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 min-w-48 text-sm text-muted">
          Add the photo you asked the seller about. When the price comes, type it under the photo.
        </p>
        <Button onClick={() => setAdding(true)} className="min-h-11 md:min-h-0">Add photos</Button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700 break-words">{error}</div>
      )}

      {board === null ? (
        !error && <p className="text-sm text-faint">Loading…</p>
      ) : (
        <>
          <section className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold text-foreground">
              Waiting for price <span className="font-normal text-muted tabular-nums">{board.waiting.length}</span>
            </h2>
            {board.waiting.length === 0 ? (
              <p className="rounded-xl border border-cream-border bg-white px-4 py-6 text-center text-sm text-faint">
                No photo is waiting for a price.
              </p>
            ) : (
              byStore(board.waiting).map(({ store, photos }) => (
                <div key={store} className="flex flex-col gap-2">
                  <StoreHeading store={store} count={photos.length} />
                  <div className={GRID}>
                    {photos.map((photo) => (
                      <PhotoCard key={photo.id} photo={photo} onOpen={() => setOpened(photo.id)} />
                    ))}
                  </div>
                </div>
              ))
            )}
          </section>

          {board.priced.length > 0 && (
            <section className="flex flex-col gap-3">
              <h2 className="text-sm font-semibold text-foreground">
                Priced <span className="font-normal text-muted tabular-nums">{board.priced.length}</span>
              </h2>
              {/* The ones priced last, then by store like the waiting ones. */}
              {byStore(board.priced.slice(0, shown)).map(({ store, photos }) => (
                <div key={store} className="flex flex-col gap-2">
                  <StoreHeading store={store} count={photos.length} />
                  <div className={GRID}>
                    {photos.map((photo) => (
                      <PhotoCard key={photo.id} photo={photo} onOpen={() => setOpened(photo.id)} />
                    ))}
                  </div>
                </div>
              ))}
              {board.priced.length > shown && (
                <button
                  type="button"
                  onClick={() => setShown(shown + PRICED_STEP)}
                  className="self-start min-h-11 md:min-h-0 text-sm text-brand hover:underline"
                >
                  Show more ({board.priced.length - shown} priced earlier)
                </button>
              )}
            </section>
          )}
        </>
      )}

      {adding && (
        <AddPhotosSheet label="chat" forPricing onAdded={() => void load()} onClose={() => setAdding(false)} />
      )}
      {opened !== null && (
        <PricePhotoSheet
          key={opened}
          photoId={opened}
          onChanged={() => void load()}
          onClose={() => setOpened(null)}
        />
      )}
    </div>
  )
}

/** As the store is spelled: two spellings of one store must not look like one. */
function StoreHeading({ store, count }: { store: string; count: number }) {
  return (
    <h3 className="text-xs font-semibold text-muted-strong break-words">
      {store} <span className="font-normal tabular-nums">{count}</span>
    </h3>
  )
}

function PhotoCard({ photo, onOpen }: { photo: PricingPhoto; onOpen: () => void }) {
  const priced = photo.products.length > 0
  return (
    <article className="min-w-0 rounded-lg border border-cream-border bg-white p-1.5 flex flex-col gap-1">
      {/* The same square as a Chat Order card; the whole photo is one tap away. */}
      <button
        type="button"
        onClick={onOpen}
        aria-label={priced ? "Open this photo" : "Set the price of this photo"}
        className="relative block w-full aspect-square overflow-hidden rounded-md bg-surface-sunken touch-manipulation"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- our own stored photo, behind
            the sign-in; next/image could not fetch it. */}
        <img
          src={`/api/product-photos/${photo.id}/image?size=thumb`}
          width={photo.width}
          height={photo.height}
          loading="lazy"
          alt=""
          className="absolute inset-0 block w-full h-full object-cover"
        />
        {!priced && (
          <span className="absolute inset-x-0 bottom-0 flex justify-center p-1">
            <span className="rounded-md bg-black/60 px-2 py-0.5 text-xs font-semibold text-white">Set price</span>
          </span>
        )}
      </button>
      {priced && (
        <div className="min-w-0">
          {photo.products.map((p) => (
            <p key={p.id} className="text-xs text-foreground leading-snug">
              <span className="block truncate">{p.name}</span>
              <span className="block font-semibold tabular-nums">Rp {fmt(p.price)}</span>
            </p>
          ))}
        </div>
      )}
    </article>
  )
}
