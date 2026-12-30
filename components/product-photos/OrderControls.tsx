"use client"

import { useEffect, useState, useSyncExternalStore } from "react"
import Button from "@/components/Button"
import { fetchJson, HttpError } from "@/lib/api-fetch"
import { overtaken, type BoardPhoto, type OpenSent } from "@/lib/chat-order-math"
import { sharePictures } from "@/lib/share-pictures"
import SellerAnswerForm from "./SellerAnswerForm"

const buttonCls = "min-h-11 md:min-h-0"

const messageOf = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong")

/** Whether the server turned it down. After anything else it may have been saved all the same. */
const wasRefused = (err: unknown) => err instanceof HttpError && err.status < 500

// ─── What the pictures shared and not yet marked sent asked for ─────────────
//
// Kept outside the components because a picture can be shared from the list, from the open
// photo or with a whole store, and Sent to seller belongs in all of those places after it.
// Kept in the browser as well because a phone may drop this page while she is in the chat app.

/** By product id. Empty when the picture had no numbers, null when the server did not say. */
type Shown = Record<number, number> | null

const SHARED_KEY = "product-photos:shared"
let shared: Map<string, Shown> | null = null
const listeners = new Set<() => void>()

const sharedKey = (photoId: number, event: string) => `${photoId}|${event}`

function sharedMap(): Map<string, Shown> {
  if (!shared) {
    try {
      shared = new Map<string, Shown>(JSON.parse(sessionStorage.getItem(SHARED_KEY) ?? "[]"))
    } catch {
      shared = new Map()
    }
  }
  return shared
}

function saveShared() {
  try { sessionStorage.setItem(SHARED_KEY, JSON.stringify([...sharedMap()])) } catch { /* not essential */ }
  for (const notify of listeners) notify()
}

function rememberShared(photoIds: number[], event: string, shown: Shown[]) {
  photoIds.forEach((id, i) => sharedMap().set(sharedKey(id, event), shown[i]))
  saveShared()
}

function forgetShared(photoId: number, event: string) {
  sharedMap().delete(sharedKey(photoId, event))
  saveShared()
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

/** What the photo's last shared picture asked for, or undefined when none is waiting on Sent. */
function useShared(photoId: number, event: string): Shown | undefined {
  return useSyncExternalStore(subscribe, () => sharedMap().get(sharedKey(photoId, event)), () => undefined)
}

/** A picture that was drawn with no numbers asked the seller for nothing. */
const asksForSomething = (shown: Shown | undefined) =>
  shown !== undefined && (shown === null || Object.keys(shown).length > 0)

/** Of these photos, the ones whose picture was shared or saved and is not marked sent yet. */
function useWaitingSent(photoIds: number[], event: string): number[] {
  // As text, because the store is asked on every render and must answer the same thing
  // until something changes.
  const waiting = useSyncExternalStore(
    subscribe,
    () => photoIds.filter((id) => asksForSomething(sharedMap().get(sharedKey(id, event)))).join(","),
    () => "",
  )
  return waiting ? waiting.split(",").map(Number) : []
}

// ─── Sent to seller, for many photos at once ────────────────────────────────

/**
 * Marks as sent every one of these photos whose picture she has shared or saved, in one
 * press: with sixteen pictures of a store saved, opening sixteen photos to say so is a chore.
 * Shows nothing while none of them is waiting to be marked.
 *
 * One after the other, not all at once: each is its own order, and one that cannot be
 * recorded must not take the others with it. What could not be recorded stays waiting, so
 * the same button tries those again.
 */
export function SentAllButton({ photoIds, event, onSent, className = "" }: {
  photoIds: number[]
  event: string
  onSent: () => void
  className?: string
}) {
  const waiting = useWaitingSent(photoIds, event)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send() {
    setBusy(true)
    setError(null)
    let failed = 0
    let why = ""
    for (const id of waiting) {
      const shown = sharedMap().get(sharedKey(id, event))
      try {
        await fetchJson(`/api/product-photos/${id}/sent`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The picture's own numbers, since more may have been ordered after it was drawn.
          body: JSON.stringify({ event, ...(shown && { shown }) }),
        })
        forgetShared(id, event)
      } catch (err) {
        // Nothing left to send (bought, or marked from the photo itself), or the photo is
        // gone: the picture is spent, and trying again would say the same.
        if (err instanceof HttpError && (err.status === 400 || err.status === 404)) forgetShared(id, event)
        else { failed++; why = messageOf(err) }
      }
    }
    if (failed > 0) {
      setError(`${failed} of ${waiting.length} could not be recorded: ${why}. Press again to try ${failed === 1 ? "it" : "them"} again.`)
    }
    setBusy(false)
    onSent()
  }

  if (waiting.length === 0 && !error) return null
  return (
    <>
      {waiting.length > 0 && (
        <Button variant="secondary" disabled={busy} onClick={send} className={`${buttonCls} ${className}`}>
          {busy ? "Saving…" : `Sent to seller${waiting.length > 1 ? ` (${waiting.length})` : ""}`}
        </Button>
      )}
      {error && <p role="alert" className="basis-full text-sm text-red-700 break-words">{error}</p>}
    </>
  )
}

// ─── Share ──────────────────────────────────────────────────────────────────

/**
 * Draws the order pictures of these photos and opens the share sheet with them. Where that
 * is not possible, or she closed it, the pictures are shown below to be saved.
 *
 * `how="save"`: no share sheet. The pictures are drawn and shown below, to be pressed and
 * held and saved to Photos, which is the only way a picture gets from this page into WeChat.
 *
 * `label`: for a button that shows a picture and no words. It is what the button is called,
 * and while the pictures are drawn the button turns a wheel in place of "Preparing…".
 *
 * `onSentAll`: given where the photos have no Sent to seller of their own beside the button
 * (a store's row, the bar). Below the pictures there is then one Sent to seller for all of
 * them; it is called when that has been pressed, to load the list again.
 *
 * Belongs in a row that wraps: what it shows below the button takes the full width.
 * `beforeShare` is waited for before anything is drawn; if it rejects, nothing is shared.
 */
export function ShareButton({ photoIds, event, beforeShare, how = "share", variant, label, className = "", onSentAll, children }: {
  photoIds: number[]
  event: string
  beforeShare?: () => Promise<void>
  how?: "share" | "save"
  variant?: "primary" | "secondary"
  label?: string
  className?: string
  onSentAll?: () => void
  children: React.ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string[]>([])

  // The browser holds each picture in memory until told otherwise.
  useEffect(() => () => saved.forEach((url) => URL.revokeObjectURL(url)), [saved])

  async function share() {
    setBusy(true)
    setError(null)
    setSaved([])
    try {
      await beforeShare?.()
      const { toSave, shown } = await sharePictures(photoIds.map((id) => ({
        url: `/api/product-photos/${id}/order-picture?event=${encodeURIComponent(event)}`,
        filename: `order-${id}.jpg`,
      })), how)
      setSaved(toSave)
      // Also when they are left to be saved, since she can still send those by hand.
      rememberShared(photoIds, event, shown)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button
        variant={variant}
        disabled={busy}
        onClick={share}
        aria-label={label}
        title={label}
        aria-busy={busy}
        className={`${buttonCls} ${className}`}
      >
        {!busy ? children : label
          ? <span aria-hidden className="inline-block w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
          : "Preparing…"}
      </Button>
      {error && <p role="alert" className="basis-full text-sm text-red-700 break-words">{error}</p>}
      {saved.length > 0 && (
        <div className="basis-full flex flex-col gap-2 rounded-lg border border-cream-border bg-surface-muted p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-strong">
              Press and hold {saved.length === 1 ? "the picture" : "each picture"}, then choose Save to Photos.
              Send {saved.length === 1 ? "it" : "them"} to the seller from Photos.
            </p>
            <Button variant="secondary" onClick={() => setSaved([])} className={`shrink-0 ${buttonCls}`}>Close</Button>
          </div>
          {saved.map((url, i) => (
            <div key={url} className="flex flex-col gap-1">
              {/* Not inside a link: pressed and held on a phone, a picture in a link offers
                  what can be done with the link, and saving the picture gets lost in it. */}
              {/* eslint-disable-next-line @next/next/no-img-element -- a picture held by the
                  browser, which next/image could not fetch. */}
              <img src={url} alt={`Order picture ${i + 1} of ${saved.length}`} className="block w-full h-auto rounded-lg" />
              {/* On a computer there is nothing to press and hold. */}
              <a href={url} download={`order-${photoIds[i]}.jpg`} className="hidden md:inline self-start text-xs text-brand hover:underline">
                Download
              </a>
            </div>
          ))}
          {onSentAll && (
            // At the foot: she saves the pictures going down, and says so when she is done.
            <div className="flex flex-wrap items-center gap-2">
              <SentAllButton photoIds={photoIds} event={event} onSent={onSentAll} />
            </div>
          )}
        </div>
      )}
    </>
  )
}

// ─── An order waiting for the seller ────────────────────────────────────────

function OpenOrder({ order, board, onChanged, onFailed }: {
  order: OpenSent
  board: BoardPhoto
  onChanged: () => void
  onFailed: (err: unknown) => void
}) {
  const [answering, setAnswering] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Named as on the photo. A product since moved to another photo has only its full name here.
  const labels = new Map(board.marks.map((m) => [m.productId, m.variantLabel || m.name]))
  const lines = order.lines.map((l) => `${labels.get(l.productId) ?? l.name} ${l.qtySent}`).join(" · ")

  async function undo() {
    setBusy(true)
    setError(null)
    try {
      await fetchJson(`/api/product-photos/sent/${order.id}`, { method: "DELETE" })
      onChanged()
    } catch (err) {
      setError(messageOf(err))
      onFailed(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-cream-border bg-surface-muted p-3">
      <p className="text-sm text-foreground break-words">Waiting for seller{lines && ` — ${lines}`}</p>
      {overtaken(order, board.marks) && (
        <p className="text-sm text-amber-700 break-words">
          Some of these look bought on the list already. Undo this, or save the seller&apos;s answer, so new orders show on the picture again.
        </p>
      )}
      {answering ? (
        <SellerAnswerForm
          order={order}
          onSaved={() => { setAnswering(false); onChanged() }}
          onFailed={onFailed}
          onCancel={() => setAnswering(false)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => { setError(null); setAnswering(true) }} className={buttonCls}>
            Seller&apos;s answer
          </Button>
          <Button variant="secondary" disabled={busy} onClick={undo} className={buttonCls}>Undo</Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-700 break-words">{error}</p>}
    </div>
  )
}

// ─── All of it, for one photo ───────────────────────────────────────────────

/**
 * What can be done about ordering from one photo on one trip: share its picture, record that
 * it went to the seller, and record the answer. Nothing at all when no trip is chosen.
 *
 * `board` must be the photo as loaded for `event`. `onChanged` is called for the caller to
 * load the photo again: after every saved change, and after a failed one too, since the
 * server may have saved it and only the reply been lost. `beforeShare` as on ShareButton.
 */
export default function OrderControls({ board, event, beforeShare, onChanged }: {
  board: BoardPhoto
  event: string
  beforeShare?: () => Promise<void>
  onChanged: () => void
}) {
  const photoId = board.photo.id
  const shown = useShared(photoId, event)
  const [sending, setSending] = useState(false)
  // `orderId` is the sent order it was about, or null when it was about Sent itself.
  const [failure, setFailure] = useState<{ orderId: number | null; message: string; refused: boolean } | null>(null)
  // The orders that were open when a Sent failed, until it is known whether it went through.
  const [openBefore, setOpenBefore] = useState<number[] | null>(null)

  // An order that was not open before means the failed Sent was saved after all. The picture
  // is spent then: Sent again would record what was ordered since, which it never showed.
  // What went wrong with it is no longer true either.
  useEffect(() => {
    if (!openBefore || !board.openSent.some((o) => !openBefore.includes(o.id))) return
    forgetShared(photoId, event)
    setOpenBefore(null)
    setFailure((current) => (current?.orderId === null ? null : current))
  }, [openBefore, board, photoId, event])

  function changed() {
    setFailure(null)
    onChanged()
  }

  function failed(orderId: number | null, err: unknown) {
    setFailure({ orderId, message: messageOf(err), refused: wasRefused(err) })
    onChanged()
  }

  // An order still open shows its own failure, beside what she pressed. Once it is gone from
  // the photo there are two cases. Refused, it was closed from somewhere else, and this is the
  // only place left to say so. Otherwise what she pressed was saved and only the reply was
  // lost, so there is no error to show.
  const message = failure && (failure.orderId === null
    || (failure.refused && !board.openSent.some((o) => o.id === failure.orderId)))
    ? failure.message
    : null

  // A Store Order photo is bought from the list, not asked for by chat. One moved there while
  // its order was open still shows that order, or it could never be answered.
  const canShare = board.photo.label === "chat" && board.toOrderTotal > 0

  // A picture that was drawn with no numbers asked the seller for nothing, whatever has been
  // ordered since.
  const canSend = asksForSomething(shown)

  async function markSent() {
    setSending(true)
    setFailure(null)
    try {
      await fetchJson(`/api/product-photos/${photoId}/sent`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The picture's own numbers, since more may have been ordered after it was shared.
        body: JSON.stringify({ event, ...(shown && { shown }) }),
      })
      // What is ordered from now on goes on a new picture, which has to be shared first.
      forgetShared(photoId, event)
      changed()
    } catch (err) {
      setOpenBefore(board.openSent.map((o) => o.id))
      failed(null, err)
    } finally {
      setSending(false)
    }
  }

  if (!event || (!canShare && board.openSent.length === 0 && !message)) return null

  return (
    <div className="flex flex-col gap-3">
      {board.openSent.map((order) => (
        <OpenOrder
          key={order.id}
          order={order}
          board={board}
          onChanged={changed}
          onFailed={(err) => failed(order.id, err)}
        />
      ))}
      {canShare && (
        <div className="flex flex-wrap gap-2">
          <ShareButton photoIds={[photoId]} event={event} beforeShare={beforeShare}>Share</ShareButton>
          <ShareButton photoIds={[photoId]} event={event} beforeShare={beforeShare} how="save" variant="secondary">Save</ShareButton>
          {canSend && (
            <Button variant="secondary" disabled={sending} onClick={markSent} className={buttonCls}>
              {sending ? "Saving…" : "Sent to seller"}
            </Button>
          )}
        </div>
      )}
      {message && <p role="alert" className="text-sm text-red-700 break-words">{message}</p>}
    </div>
  )
}
