"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Button from "@/components/Button"
import ProductSearchPicker from "@/components/ProductSearchPicker"
import OrderControls from "@/components/product-photos/OrderControls"
import SpotBadge from "@/components/product-photos/SpotBadge"
import { usePhotoColours } from "@/components/product-photos/usePhotoColours"
import { useModalDismiss } from "@/hooks/useModalDismiss"
import { guessTag, spotsOf, type BoardMark, type BoardPhoto } from "@/lib/chat-order-math"
import { nearestSpot, sharedSpot, spotsWithin, tapToPoint } from "@/lib/photo-tap"

/** How near a dot a tap must land to mean that dot, in screen pixels: about a fingertip. */
const JOIN_REACH = 28
const MAX_TAG_LENGTH = 12

const LABEL_NAMES = { chat: "Chat Order", store: "Store Order" } as const

const tagInputCls =
  "min-h-11 md:min-h-0 border border-cream-border rounded-lg px-2 py-1.5 text-base md:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"

interface Product { id: number; name: string; variantLabel: string | null }

interface Point { x: number; y: number }

/** A tap that landed on a dot, waiting for the tags that will tell the products there apart. */
interface Joining {
  product: Product
  /** The dot's own position, which the mark takes when it joins. */
  point: Point
  /** Where she tapped, for a product that is only close to the dot and not on it. */
  tapped: Point
  tag: string
  /** The mark already there, when it has no tag yet. */
  untagged: { product: Product; tag: string } | null
}

const productOf = (mark: BoardMark): Product =>
  ({ id: mark.productId, name: mark.name, variantLabel: mark.variantLabel })

const messageOf = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong")

async function call(url: string, method = "GET", body?: unknown) {
  const res = await fetch(url, {
    method,
    cache: "no-store",
    ...(body !== undefined && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  }).catch(() => {
    throw new Error("Could not reach the server")
  })
  return { ok: res.ok, status: res.status, json: await res.json().catch(() => ({})) }
}

async function callOrThrow(url: string, method?: string, body?: unknown) {
  const { ok, json } = await call(url, method, body)
  if (!ok) throw new Error(json.error ?? "Something went wrong")
  return json
}

/**
 * One photo and the products on it. A product is marked by tapping where it sits and then
 * choosing it, or the other way round: choosing it first and then tapping. A mark is moved
 * either way too.
 *
 * `placingProductId` opens the sheet with that product already chosen. `onChanged` is called
 * after every saved change, and before `onClose` when the photo was deleted. It can also come
 * just after `onClose`, for a tag that was still being typed when the sheet was closed.
 */
export default function PhotoSheet({ photoId, event, placingProductId, onChanged, onClose }: {
  photoId: number
  event: string
  placingProductId: number | null
  onChanged: () => void
  onClose: () => void
}) {
  const [board, setBoard] = useState<BoardPhoto | null>(null)
  const [suggestions, setSuggestions] = useState<Product[]>([])
  const [image, setImage] = useState<"loading" | "ready" | "failed">("loading")
  const [imageTries, setImageTries] = useState(0)
  const [searching, setSearching] = useState(false)
  // The search lists only what is on the shopping list, so it stays short; this lists the rest too.
  const [allProducts, setAllProducts] = useState(false)
  const [armed, setArmed] = useState<Product | null>(null)
  // What she made of the armed product's size, or null while it is still the guess.
  const [typedSize, setTypedSize] = useState<string | null>(null)
  const [joining, setJoining] = useState<Joining | null>(null)
  // A place she tapped with no product chosen yet, and the spots of marks her fingertip
  // covered, nearest first. It stays until the product for it is saved, or she cancels: a
  // product chosen for it can still be changed for another. Never set while one is armed.
  const [pin, setPin] = useState<{ tapped: Point; near: Point[] } | null>(null)
  // A product about to go on the place alone, with a guessed size she has not seen yet.
  const [sizing, setSizing] = useState<{ product: Product; point: Point; tag: string } | null>(null)
  const pickerRef = useRef<HTMLDivElement>(null)
  // What a product fetched after a pick must go by: she may have moved on meanwhile.
  const now = useRef({ open: true, busy: false, hasPlace: false, forming: false, choose: (_: Product) => {} })
  // Counts her choices and cancels, so a product that arrives late can tell it was overtaken.
  const turn = useRef(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const colours = usePhotoColours()
  // Only the latest load may fill the sheet: an earlier one can arrive after it.
  const loads = useRef(0)
  // Tags on their way to the server, which a picture drawn now would be without.
  const tagSaves = useRef(new Set<Promise<unknown>>())

  const url = `/api/product-photos/${photoId}`

  const load = useCallback(async () => {
    const turn = ++loads.current
    try {
      const json = await callOrThrow(`/api/product-photos/${photoId}?event=${encodeURIComponent(event)}${allProducts ? "&all=1" : ""}`)
      if (turn !== loads.current) return
      setBoard(json.photo)
      setSuggestions(json.suggestions)
    } catch (err) {
      if (turn === loads.current) setError(messageOf(err))
    }
  }, [photoId, event, allProducts])

  useEffect(() => {
    void load()
    return () => { loads.current++ }
  }, [load])

  // A save that began before she switched between the short list and all products must
  // reload with the switch as it is now, not as it was when the save began.
  const latestLoad = useRef(load)
  useEffect(() => { latestLoad.current = load }, [load])

  useEffect(() => {
    if (placingProductId === null) return
    let live = true
    fetchProduct(placingProductId)
      .then((product) => {
        if (!live) return
        const { hasPlace, busy, forming, choose } = now.current
        // She tapped a place while it was loading, so it goes there; unless she has chosen
        // another product for that place meanwhile, even one still loading, which this one
        // must not push aside.
        if (hasPlace) {
          if (!busy && !forming && turn.current === 0) choose(product)
          return
        }
        setArmed((current) => current ?? product)
      })
      .catch((err) => { if (live) setError(messageOf(err)) })
    return () => { live = false }
  }, [placingProductId])

  const marks = board?.marks ?? []
  const armedMark = marks.find((m) => m.productId === armed?.id)
  const size = typedSize ?? (armed ? guessTag(armed.name, armed.variantLabel) : "")

  // The numbers the shared picture would show. The other spots, and all of them without a
  // trip, keep a plain dot.
  const badges = event ? spotsOf(marks.map((m) => ({ x: m.x, y: m.y, tag: m.tag, count: m.toOrder }))) : []
  const isAt = (a: Point, b: Point) => a.x === b.x && a.y === b.y
  // Where the ring is drawn: the spot a tag form is about, else the place she tapped.
  const pending: Point | null = joining?.point ?? sizing?.point ?? pin?.near[0] ?? pin?.tapped ?? null

  function close() {
    // On an iPhone tapping a button leaves the cursor where it was, and a tag is saved when
    // the cursor leaves its field.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    onClose()
  }

  function disarm() {
    turn.current++
    setArmed(null)
    setTypedSize(null)
    setJoining(null)
    setPin(null)
    setSizing(null)
  }

  // Escape steps back out of placing before it closes the sheet.
  useModalDismiss(() => { if (armed || pin || joining || sizing) disarm(); else close() })

  // The list of products sits below the photo on a phone, and the next tap belongs on it.
  useEffect(() => {
    if (pin) pickerRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })
  }, [pin])

  function arm(product: Product) {
    setArmed(product)
    setTypedSize(null)
    setJoining(null)
    setPin(null)
    setSizing(null)
    setSearching(false)
    setError(null)
    // The list sits below the photo on a phone, and the next tap belongs on the photo.
    imageRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })
  }

  /** She chose a product: onto the place she tapped, if she tapped first; else the next tap places it. */
  function choose(product: Product) {
    turn.current++
    if (pin) settle(product, pin.tapped, pin.near, null)
    else arm(product)
  }

  useEffect(() => {
    now.current = { open: true, busy, hasPlace: pin !== null, forming: joining !== null || sizing !== null, choose }
    return () => { now.current.open = false }
  })

  /** A product picked from the search, which is fetched first: by then she may have moved on. */
  async function pick(id: number) {
    if (now.current.busy) return
    setError(null)
    const mine = ++turn.current
    try {
      const product = await fetchProduct(id)
      // Nothing is placed after the sheet closed, during another save, or once she has
      // chosen another product or cancelled while this one was loading. A tap that only
      // moved the place does not count: the product goes where the ring now is.
      if (!now.current.open || now.current.busy || mine !== turn.current) return
      now.current.choose(product)
    } catch (err) {
      if (now.current.open) setError(messageOf(err))
    }
  }

  async function changed() {
    onChanged()
    await latestLoad.current()
  }

  /** One change at a time, with whatever refuses it shown to her. */
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  /** Without a tag, a mark that is only moved keeps the one it has. */
  async function putMark(productId: number, { x, y }: Point, tag: string | undefined) {
    const body = { productId, x, y, tag }
    let answer = await call(`${url}/marks`, "PUT", body)
    if (answer.status === 409) {
      if (!window.confirm("It is on another photo. Move it here?")) {
        disarm()
        return
      }
      answer = await call(`${url}/marks`, "PUT", { ...body, move: true })
    }
    if (!answer.ok) throw new Error(answer.json.error ?? "Failed to save the mark")
    disarm()
    // Back to the photo, where the next product is tapped.
    imageRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })
    await changed()
  }

  function tapPhoto(e: React.MouseEvent<HTMLImageElement>) {
    if (joining || sizing || busy || image !== "ready") return
    const box = e.currentTarget.getBoundingClientRect()
    const point = tapToPoint(e.clientX, e.clientY, box)

    if (!armed) {
      // The place first: the product for it is chosen next. A second tap moves the place.
      const near = spotsWithin(e.clientX, e.clientY, box, marks, JOIN_REACH).map(({ x, y }) => ({ x, y }))
      setError(null)
      setPin({ tapped: point, near })
      setSearching(true)
      return
    }

    const others = marks.filter((m) => m.productId !== armed.id)
    const spot = nearestSpot(e.clientX, e.clientY, box, others, JOIN_REACH)
    settle(armed, point, spot ? [spot] : [], size)
  }

  /**
   * Puts a product on a place: beside the products already on a spot her fingertip covered
   * (`near`, nearest first), or alone. `shownSize` is the size she saw in the banner before
   * tapping, or null when the place came first and she has seen none yet. A place that came
   * first stays pending until the save went through, so a refused save can be tried again.
   */
  function settle(product: Product, tapped: Point, near: Point[], shownSize: string | null) {
    const own = marks.find((m) => m.productId === product.id)
    const guess = guessTag(product.name, product.variantLabel)
    // The nearest spot another product is on: a spot that holds only this product's own
    // mark is no one to share with.
    const shared = near.map((spot) => sharedSpot(product.id, spot, marks)).find((spot) => spot !== null) ?? null
    setError(null)
    // A choice made for the place before this one gives way to it.
    setJoining(null)
    setSizing(null)

    if (shared) {
      // Marks that already share a spot all have tags, so at most one here is without.
      const untagged = marks.find((m) => m.productId !== product.id && m.x === shared.x && m.y === shared.y && !m.tag)
      setJoining({
        product,
        point: shared,
        tapped,
        tag: own?.tag || (shownSize ?? guess),
        untagged: untagged
          ? { product: productOf(untagged), tag: guessTag(untagged.name, untagged.variantLabel) }
          : null,
      })
      return
    }

    // A size is drawn on the picture the seller gets, so a guessed one is shown to her first.
    if (shownSize === null && !own && guess) {
      setSizing({ product, point: tapped, tag: guess })
      return
    }

    placeAlone(product, tapped, shownSize ?? "")
  }

  /** `tag` is what the screen shows as its size. A mark that is only moved keeps its own. */
  function placeAlone(product: Product, point: Point, tag: string) {
    const moving = marks.some((m) => m.productId === product.id)
    void run(() => putMark(product.id, point, moving ? undefined : tag.trim()))
  }

  function join(e: React.FormEvent) {
    e.preventDefault()
    if (!joining || busy) return
    const { product, point, tag, untagged } = joining
    void run(async () => {
      if (untagged) {
        // First, because the server refuses to put a second mark beside one without a tag.
        await patchTag(untagged.product.id, untagged.tag.trim())
        void changed()
      }
      await putMark(product.id, point, tag.trim())
    })
  }

  function patchTag(productId: number, tag: string) {
    const save = callOrThrow(`${url}/marks/${productId}`, "PATCH", { tag })
      .finally(() => { tagSaves.current.delete(save) })
    tagSaves.current.add(save)
    return save
  }

  /** Resolves once every tag she typed is saved, and rejects if one of them was refused. */
  async function tagsSaved() {
    // On an iPhone tapping Share leaves the cursor in the field, so its tag is not even on
    // its way yet. Leaving the field starts that at once.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
    await Promise.all(tagSaves.current)
  }

  /** Whether it was saved. The field it came from puts the old tag back when it was not. */
  async function saveTag(productId: number, tag: string): Promise<boolean> {
    setError(null)
    try {
      await patchTag(productId, tag)
    } catch (err) {
      setError(messageOf(err))
      return false
    }
    await changed()
    return true
  }

  function removeMark(productId: number) {
    void run(async () => {
      await callOrThrow(`${url}/marks/${productId}`, "DELETE")
      if (armed?.id === productId) disarm()
      await changed()
    })
  }

  function relabel(label: "chat" | "store") {
    void run(async () => {
      await callOrThrow(url, "PATCH", { label })
      await changed()
    })
  }

  function deletePhoto() {
    if (!window.confirm("Delete this photo and its marks? This can't be undone.")) return
    void run(async () => {
      await callOrThrow(url, "DELETE")
      onChanged()
      onClose()
    })
  }

  const photo = board?.photo
  const otherLabel = photo?.label === "chat" ? "store" : "chat"

  return (
    <div
      className="fixed inset-0 z-50 flex bg-black/40 md:items-center md:justify-center md:p-6"
      onClick={close}
    >
      <div
        className="bg-white w-full h-full flex flex-col overflow-hidden md:h-auto md:max-h-[90vh] md:max-w-4xl md:rounded-xl md:border md:border-cream-border md:shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Photo"
      >
        <div className="shrink-0 flex items-center gap-2 pl-5 pr-2 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))] md:pt-2 border-b border-cream-border">
          <div className="flex-1 min-w-0">
            <h3 className="text-base md:text-sm font-semibold text-foreground truncate">{photo?.store ?? "Photo"}</h3>
            {photo && <p className="text-xs text-muted">{LABEL_NAMES[photo.label]}</p>}
          </div>
          <IconButton label="Close" onClick={close}>
            <path d="M18 6 6 18M6 6l12 12" />
          </IconButton>
        </div>

        {/* Outside the part that scrolls, so it is in view wherever she is in the list, and
            above the keyboard when it asks for a tag. */}
        {joining ? (
          <form onSubmit={join} className="shrink-0 px-5 py-3 border-b border-cream-border bg-brand-light flex flex-col gap-2">
            <p className="text-xs text-muted-strong">These share a spot, so each needs a tag, such as its size.</p>
            {joining.untagged && (
              <JoinTag
                name={joining.untagged.product.name}
                value={joining.untagged.tag}
                onChange={(tag) => setJoining({ ...joining, untagged: { ...joining.untagged!, tag } })}
              />
            )}
            <JoinTag
              name={joining.product.name}
              value={joining.tag}
              onChange={(tag) => setJoining({ ...joining, tag })}
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" disabled={busy} onClick={disarm} className="min-h-11 md:min-h-0">Cancel</Button>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => placeAlone(joining.product, joining.tapped, joining.tag)}
                className="min-h-11 md:min-h-0"
              >
                Place separately
              </Button>
              <Button
                type="submit"
                disabled={busy || !joining.tag.trim() || (joining.untagged !== null && !joining.untagged.tag.trim())}
                className="min-h-11 md:min-h-0"
              >
                {busy ? "Saving…" : "Save"}
              </Button>
            </div>
          </form>
        ) : sizing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy) placeAlone(sizing.product, sizing.point, sizing.tag)
            }}
            className="shrink-0 px-5 py-3 border-b border-cream-border bg-brand-light flex flex-col gap-2"
          >
            <JoinTag name={sizing.product.name} value={sizing.tag} onChange={(tag) => setSizing({ ...sizing, tag })} />
            <p className="text-xs text-muted-strong">The size is drawn on the picture the seller gets. Empty it for none.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" disabled={busy} onClick={disarm} className="min-h-11 md:min-h-0">Cancel</Button>
              <Button type="submit" disabled={busy} className="min-h-11 md:min-h-0">{busy ? "Saving…" : "Save"}</Button>
            </div>
          </form>
        ) : pin ? (
          <div className="shrink-0 pl-5 pr-3 py-2 border-b border-cream-border bg-brand-light flex flex-wrap items-center gap-2">
            <p role="status" className="flex-1 min-w-0 text-sm text-foreground break-words">
              {busy ? "Saving…" : "Choose the product for this spot"}
            </p>
            <Button variant="secondary" disabled={busy} onClick={disarm} className="shrink-0 min-h-11 md:min-h-0">Cancel</Button>
          </div>
        ) : armed && (
          <div className="shrink-0 pl-5 pr-3 py-2 border-b border-cream-border bg-brand-light flex flex-wrap items-center gap-2">
            <p role="status" className="flex-1 min-w-0 text-sm text-foreground break-words">
              {busy ? "Saving…"
                : image === "loading" ? "Loading the photo…"
                : image === "failed" ? "The photo could not be loaded"
                : <>Tap the photo where <strong>{armed.name}</strong> sits</>}
            </p>
            <Button variant="secondary" disabled={busy} onClick={disarm} className="shrink-0 min-h-11 md:min-h-0">Cancel</Button>
            {/* Shown before the tap, because it is drawn on the picture the seller gets. A tap
                on the photo works while the cursor is still in here. */}
            {board && !armedMark && (
              <label className="basis-full flex items-center gap-3">
                <span className="text-sm text-muted-strong">Size on the picture</span>
                <input
                  value={size}
                  onChange={(e) => setTypedSize(e.target.value)}
                  disabled={busy}
                  maxLength={MAX_TAG_LENGTH}
                  placeholder="None"
                  className={`w-24 shrink-0 ${tagInputCls}`}
                />
              </label>
            )}
          </div>
        )}
        {error && (
          <div role="alert" className="shrink-0 px-5 py-2.5 border-b border-red-200 bg-red-50 text-sm text-red-700">{error}</div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto px-5 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          {!board || !photo ? (
            !error && <p className="text-sm text-faint">Loading…</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
              <div className="flex flex-col gap-4 min-w-0">
                {/* This box is exactly the picture, with no border or padding of its own:
                    a mark is a share of it, both when it is tapped and when it is drawn. */}
                <div className={image === "failed" ? "hidden" : "relative"}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- our own stored
                      photo, behind the sign-in; next/image could not fetch it. */}
                  <img
                    ref={imageRef}
                    // A new address each try, or the browser may not ask for it again.
                    src={`${url}/image?size=full${imageTries > 0 ? `&try=${imageTries}` : ""}`}
                    width={photo.width}
                    height={photo.height}
                    alt=""
                    onLoad={(e) => { setImage("ready"); colours.onLoad(e) }}
                    onError={() => setImage("failed")}
                    onClick={tapPhoto}
                    className={`block w-full h-auto rounded-xl bg-surface-sunken touch-manipulation ${
                      image !== "ready" ? "" : armed || pin ? "cursor-crosshair ring-2 ring-brand" : "cursor-crosshair"
                    }`}
                  />
                  {pending && (
                    // The place waiting for its product: hollow, so it is not taken for a mark.
                    <span
                      style={{ left: `${pending.x * 100}%`, top: `${pending.y * 100}%` }}
                      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full border-[3px] border-brand bg-white/80 shadow"
                    />
                  )}
                  {badges.map((spot) => (
                    <SpotBadge
                      key={`${spot.x}|${spot.y}`}
                      spot={spot}
                      selected={armedMark !== undefined && isAt(armedMark, spot)}
                      colours={colours.colourAt(spot.x, spot.y)}
                    />
                  ))}
                  {marks.filter((m) => !badges.some((spot) => isAt(m, spot))).map((m) => {
                    // The one being moved keeps its own look, so it is told from the rest.
                    const moving = m.productId === armed?.id
                    const { fill, ink } = colours.colourAt(m.x, m.y)
                    return (
                      <span
                        key={m.productId}
                        style={{
                          left: `${m.x * 100}%`,
                          top: `${m.y * 100}%`,
                          ...(!moving && { backgroundColor: fill, borderColor: ink }),
                        }}
                        // Never in the way of a tap, which the photo under it must get.
                        className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 shadow ${
                          moving ? "z-10 border-white bg-foreground ring-2 ring-brand" : ""
                        }`}
                      />
                    )
                  })}
                </div>
                {image === "failed" && (
                  <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 flex items-center justify-between gap-3 text-sm text-red-700">
                    The photo could not be loaded.
                    <Button
                      variant="secondary"
                      onClick={() => { setImage("loading"); setImageTries(imageTries + 1) }}
                      className="shrink-0 min-h-11 md:min-h-0"
                    >
                      Try again
                    </Button>
                  </div>
                )}

                {/* The card is too small to name them. */}
                {board.warnings.map((w) => (
                  <p key={w.productId} className="text-sm text-amber-700 break-words">
                    {w.pending} pcs ordered on {w.name} — not on any photo
                  </p>
                ))}
              </div>

              <div className="flex flex-col gap-4 min-w-0">
                {/* First in this column, not under the picture: on a computer the picture is
                    tall and this column short, so the seller's answer sat below the fold with
                    blank space beside the picture. On a phone the columns are stacked, and it
                    still comes right after the picture. */}
                <section aria-label="Order" className="empty:hidden">
                  <OrderControls
                    board={board}
                    event={event}
                    beforeShare={tagsSaved}
                    onChanged={() => void changed()}
                  />
                </section>
                <div>
                  <h4 className="text-sm font-semibold text-foreground">Products on this photo</h4>
                  {marks.length === 0 ? (
                    <p className="text-xs text-faint mt-1">None yet. Tap the photo where a product sits, then choose it.</p>
                  ) : (
                    <ul className="mt-1 divide-y divide-cream-border">
                      {marks.map((m) => (
                        <li key={m.productId} className="flex items-center gap-1 py-1.5">
                          <span className="flex-1 min-w-0 text-sm text-foreground break-words">{m.name}</span>
                          {/* Keyed by the tag as well, so that a tag changed elsewhere shows here. */}
                          <TagField key={m.tag} mark={m} onSave={(tag) => saveTag(m.productId, tag)} />
                          <IconButton
                            label={`Move ${m.name}`}
                            pressed={m.productId === armed?.id}
                            disabled={busy}
                            onClick={() => (m.productId === armed?.id ? disarm() : choose(productOf(m)))}
                          >
                            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0Z" />
                            <circle cx="12" cy="10" r="3" />
                          </IconButton>
                          <IconButton label={`Remove ${m.name}`} disabled={busy} onClick={() => removeMark(m.productId)}>
                            <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6" />
                          </IconButton>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {suggestions.length > 0 && (
                  <div>
                    <h4 className="text-xs font-medium text-muted mb-1.5">From the same family</h4>
                    <div className="flex flex-wrap gap-2">
                      {suggestions.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          disabled={busy}
                          title={s.name}
                          aria-pressed={s.id === armed?.id}
                          onClick={() => choose(s)}
                          className={`min-h-11 md:min-h-0 max-w-full px-3 py-1.5 rounded-lg border text-sm text-left break-words transition-colors disabled:opacity-50 ${
                            s.id === armed?.id
                              ? "bg-brand text-white border-brand"
                              : "border-cream-border text-muted-strong hover:border-brand hover:text-brand"
                          }`}
                        >
                          {s.variantLabel || s.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-2">
                  <Button
                    variant="secondary"
                    aria-expanded={searching}
                    onClick={() => setSearching(!searching)}
                    className="min-h-11 md:min-h-0"
                  >
                    {searching ? "Close search" : "Add product"}
                  </Button>
                  {searching && (
                    // The picker is sized for a mouse; here it is used with a thumb.
                    <div
                      ref={pickerRef}
                      // Tall from the start on a phone: scrolled into view while it is still
                      // only its box, the products found a moment later would be out of sight.
                      className="min-h-80 md:min-h-0 [&_button]:shrink-0 [&_button]:min-h-11 md:[&_button]:min-h-0 [&_input]:min-h-11 md:[&_input]:min-h-0 [&_input]:text-base md:[&_input]:text-sm"
                    >
                      <p className="mb-2 flex flex-wrap items-center gap-x-2 text-xs text-muted-strong">
                        {allProducts ? "All products." : "Only products on the shopping list, not on a photo yet."}
                        <button
                          type="button"
                          onClick={() => setAllProducts(!allProducts)}
                          className="text-brand hover:underline"
                        >
                          {allProducts ? "Only the shopping list" : "Show all products"}
                        </button>
                      </p>
                      <ProductSearchPicker
                        // The photo's store, beside an empty box: what she types narrows that
                        // store down, since each word is looked for on its own.
                        scope={photo.store}
                        searchUrl={`/api/product-photos/products?event=${encodeURIComponent(event)}${allProducts ? "" : "&only=tobuy"}`}
                        stacked
                        emptyText={allProducts ? "No product matches." : "Nothing on the shopping list matches."}
                        alreadyAddedIds={new Set(marks.map((m) => m.productId))}
                        onPick={({ id }) => pick(id)}
                      />
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-2 pt-4 border-t border-cream-border">
                  <Button variant="secondary" disabled={busy} onClick={() => relabel(otherLabel)} className="min-h-11 md:min-h-0">
                    Move to {LABEL_NAMES[otherLabel]}
                  </Button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={deletePhoto}
                    className="min-h-11 md:min-h-0 px-4 py-2 rounded-lg border border-red-200 text-sm font-semibold text-red-600 disabled:opacity-50"
                  >
                    Delete photo
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** The search leaves out the variant label, which is where a product's size is read from. */
async function fetchProduct(id: number): Promise<Product> {
  const { product } = await callOrThrow(`/api/sheets/products/${id}`)
  return { id: product.id, name: product.name, variantLabel: product.variantLabel }
}

function IconButton({ label, pressed, disabled, onClick, children }: {
  label: string
  pressed?: boolean
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`shrink-0 w-11 h-11 md:w-9 md:h-9 inline-flex items-center justify-center rounded-lg transition-colors disabled:opacity-50 ${
        pressed ? "bg-brand text-white" : "text-muted hover:text-brand"
      }`}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </button>
  )
}

function JoinTag({ name, value, onChange }: { name: string; value: string; onChange: (tag: string) => void }) {
  return (
    <label className="flex items-center gap-3">
      <span className="flex-1 min-w-0 text-sm text-foreground break-words">{name}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={MAX_TAG_LENGTH}
        placeholder="Tag"
        className={`w-24 shrink-0 ${tagInputCls}`}
      />
    </label>
  )
}

/** Saved when she leaves the field or presses Enter. */
function TagField({ mark, onSave }: { mark: BoardMark; onSave: (tag: string) => Promise<boolean> }) {
  const [tag, setTag] = useState(mark.tag)

  async function commit() {
    const next = tag.trim()
    if (next === mark.tag) setTag(next)
    else if (!(await onSave(next))) setTag(mark.tag)
  }

  return (
    <input
      value={tag}
      onChange={(e) => setTag(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }}
      maxLength={MAX_TAG_LENGTH}
      placeholder="Tag"
      aria-label={`Tag for ${mark.name}`}
      className={`w-20 shrink-0 ${tagInputCls}`}
    />
  )
}
