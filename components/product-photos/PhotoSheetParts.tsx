"use client"

// The parts of the opened photo that are about ordering from it: a menu on the top bar, and
// one list in which a product is written once, with the one main button of the step she is
// at. On a computer the list is beside the photo and the button at its foot; on a phone the
// list is under the photo and the button stays at the bottom of the screen.

import { useEffect, useId, useRef, useState } from "react"
import { createPortal } from "react-dom"
import Button from "@/components/Button"
import { fetchJson } from "@/lib/api-fetch"
import { panelRows, type BoardPhoto, type OpenSent, type PanelRow } from "@/lib/chat-order-math"
import { MARK_COLOURING, type BadgeColours } from "@/lib/mark-colour"
import { downloadPicture, sharePictures } from "@/lib/share-pictures"
import IconButton, { Icon, ICONS } from "./IconButton"
import type { useOrder } from "./OrderControls"

type Order = ReturnType<typeof useOrder>

const MAX_TAG_LENGTH = 12

const messageOf = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong")

// ─── The one main button ────────────────────────────────────────────────────
//
// There is one main button at a time, for the step she is at: the picture (Download on a
// computer, Save on a phone), then Submit, then Purchased. The picture is wanted again after
// its turn, for one that got lost or for what was ordered since; its buttons then stand,
// small, on the photo's corner.

export type Step = "picture" | "submit" | "purchased" | null

/** The step she is at with this photo, or null when there is nothing to do about ordering. */
export function stepOf(board: BoardPhoto, event: string, order: Order): Step {
  if (!event) return null
  if (board.openSent.length > 0) return "purchased"
  if (!order.canShare) return null
  return order.canSend ? "submit" : "picture"
}

/**
 * Getting the picture for the seller out of the page, for whichever button does it.
 *
 * `beforePicture` resolves when everything the picture must show is saved. `onError` is given
 * what went wrong, or null when a new try begins.
 *
 * `take`: "download" puts it in the computer's downloads. "share" offers it to the phone's
 * share sheet. "save" shows it to be pressed and held, as does a share that could not be
 * made or was cancelled: `saved` is that picture, until `done`.
 */
export function usePictureActions({ photoId, event, order, beforePicture, onError }: {
  photoId: number
  event: string
  order: Order
  beforePicture: () => Promise<unknown>
  onError: (message: string | null) => void
}) {
  const [working, setWorking] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)

  // The browser holds the picture in memory until told otherwise.
  useEffect(() => () => { if (saved) URL.revokeObjectURL(saved) }, [saved])

  async function take(how: "download" | "share" | "save") {
    setWorking(true)
    onError(null)
    const picture = {
      url: `/api/product-photos/${photoId}/order-picture?event=${encodeURIComponent(event)}`,
      filename: `order-${photoId}.jpg`,
    }
    try {
      await beforePicture()
      if (how === "download") {
        order.remember(await downloadPicture(picture))
      } else {
        const { toSave, shown } = await sharePictures([picture], how)
        // Submit is offered for what this picture asked for: also when it is left to be
        // saved by hand, since she can still send it.
        order.remember(shown[0])
        setSaved(toSave[0] ?? null)
      }
    } catch (err) {
      onError(messageOf(err))
    } finally {
      setWorking(false)
    }
  }

  return { working, take, saved, done: () => setSaved(null) }
}

type Actions = ReturnType<typeof usePictureActions>

/** The buttons that get the picture: one on a computer, two on a phone. */
function TakePicture({ computer, off, actions }: { computer: boolean; off: boolean; actions: Actions }) {
  if (computer) {
    return (
      <IconButton label="Download picture" look="framed" disabled={off} onClick={() => void actions.take("download")}>
        {ICONS.download}
      </IconButton>
    )
  }
  return (
    <>
      <IconButton label="Share picture" look="framed" disabled={off} onClick={() => void actions.take("share")}>
        {ICONS.share}
      </IconButton>
      <IconButton label="Save picture" look="framed" disabled={off} onClick={() => void actions.take("save")}>
        {ICONS.download}
      </IconButton>
    </>
  )
}

// ─── On the photo ───────────────────────────────────────────────────────────

/**
 * The picture's buttons once they are no longer the main one. And Submit, while a picture is
 * with the seller and another was taken for what was ordered since: the main button is
 * Purchased then.
 */
export function PictureButtons({ step, order, actions, computer }: {
  step: Step
  order: Order
  actions: Actions
  computer: boolean
}) {
  if (step === null || step === "picture") return null
  return (
    // Over the photo, so each has a shadow to stand out from whatever is under it.
    <div className="absolute bottom-2 right-2 z-10 flex items-center gap-2 [&>button]:shadow-md">
      {step === "purchased" && order.canShare && order.canSend && (
        <Button variant="secondary" disabled={order.sending} onClick={() => void order.markSent()} className="shrink-0 h-11 md:h-9 text-foreground!">
          <Icon>{ICONS.send}</Icon>
          {order.sending ? "Saving…" : "Submit"}
        </Button>
      )}
      {/* Off, and still there, when nothing new is to order: it says so. */}
      <TakePicture computer={computer} off={!order.canShare || actions.working} actions={actions} />
    </div>
  )
}

/**
 * The picture for the seller, over the whole screen, to be pressed and held: a page cannot
 * put a picture into a phone's Photos by itself.
 */
export function SavedPicture({ url, onDone }: { url: string; onDone: () => void }) {
  return (
    <div
      role="dialog"
      aria-label="Order picture"
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 bg-black/90 px-5 pt-[calc(1.25rem+env(safe-area-inset-top))] pb-[calc(1.25rem+env(safe-area-inset-bottom))]"
    >
      {/* Not inside a link: pressed and held on a phone, a picture in a link offers what can
          be done with the link, and saving the picture gets lost in it. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- a picture held by the browser,
          which next/image could not fetch. */}
      <img src={url} alt="Order picture" className="block min-h-0 max-w-full max-h-full w-auto h-auto rounded-lg" />
      <p className="shrink-0 text-sm text-white text-center">
        Press and hold the picture, then choose <strong>Save to Photos</strong>.
      </p>
      <Button variant="secondary" onClick={onDone} className="shrink-0 min-h-11 min-w-32 text-foreground!">Done</Button>
    </div>
  )
}

// ─── On the top bar ─────────────────────────────────────────────────────────

/** What is seldom needed: taking a submit back, moving the photo to the other list, deleting it. */
export function SheetMenu({ open, onOpen, openSent, order, otherLabelName, busy, onRelabel, onDelete }: {
  open: boolean
  onOpen: (open: boolean) => void
  openSent: OpenSent[]
  order: Order
  otherLabelName: string
  busy: boolean
  onRelabel: () => void
  onDelete: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function away(e: PointerEvent) {
      if (!ref.current?.contains(e.target as Node)) onOpen(false)
    }
    document.addEventListener("pointerdown", away)
    return () => document.removeEventListener("pointerdown", away)
  }, [open, onOpen])

  async function undo(sent: OpenSent) {
    onOpen(false)
    try {
      await fetchJson(`/api/product-photos/sent/${sent.id}`, { method: "DELETE" })
      order.changed()
    } catch (err) {
      order.failed(sent.id, err)
    }
  }

  const itemCls = "w-full text-left px-3 py-3 md:px-2.5 md:py-2 rounded-md text-base md:text-sm hover:bg-surface-muted disabled:opacity-50 break-words"
  return (
    <div ref={ref} className="relative shrink-0">
      <IconButton label="More" pressed={open} onClick={() => onOpen(!open)}>{ICONS.more}</IconButton>
      {open && (
        <div role="menu" className="absolute right-0 top-12 md:top-10 z-20 w-56 p-1 bg-white border border-cream-border rounded-lg shadow-lg">
          {openSent.map((sent, i) => (
            <button key={sent.id} type="button" role="menuitem" disabled={busy} onClick={() => void undo(sent)} className={`${itemCls} text-foreground`}>
              Undo submit
              {/* Each was a picture of its own, so each is taken back on its own. */}
              {openSent.length > 1 && (
                <span className="block text-xs text-muted">
                  {i + 1} of {openSent.length}: {sent.lines.map((l) => `${l.name} ${l.qtySent}`).join(" · ")}
                </span>
              )}
            </button>
          ))}
          <button type="button" role="menuitem" disabled={busy} onClick={() => { onOpen(false); onRelabel() }} className={`${itemCls} text-foreground`}>
            Move to {otherLabelName}
          </button>
          <button type="button" role="menuitem" disabled={busy} onClick={() => { onOpen(false); onDelete() }} className={`${itemCls} text-red-700`}>
            Delete photo
          </button>
        </div>
      )}
    </div>
  )
}

// ─── Beside the photo ───────────────────────────────────────────────────────

const headCls = "px-1 md:px-1.5 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-muted whitespace-nowrap border-b border-cream-border"
const cellCls = "px-1 md:px-1.5 py-1 border-b border-cream-border align-middle"

/**
 * Every product of the photo once: what is to buy of it, what was submitted, and its mark.
 * And the main button of the step she is at; with Purchased, the receipt. On a computer it
 * is at the foot of the list. On a phone it goes into `bar`, which the caller keeps at the
 * bottom of the screen.
 *
 * `children` is what adds a product: it stands under the list.
 */
export function ProductTable({
  board, event, step, order, actions, computer, bar, colourAt, armedId, busy, onMove, onPlace, onRemove, onSaveTag, children,
}: {
  board: BoardPhoto
  event: string
  step: Step
  order: Order
  actions: Actions
  computer: boolean
  bar: HTMLElement | null
  colourAt: (x: number, y: number) => BadgeColours
  armedId: number | null
  busy: boolean
  /** The pin of a product on the photo: its mark is to be moved, or no longer. */
  onMove: (row: PanelRow) => void
  /** The pin of a product that is not on the photo: it is to be put there. */
  onPlace: (row: PanelRow) => void
  onRemove: (productId: number) => void
  onSaveTag: (productId: number, tag: string) => Promise<boolean>
  children: React.ReactNode
}) {
  const { rows, order: sent, waiting } = panelRows(board)
  // The button and the receipt may stand outside the form, and still be its own.
  const form = useId()
  // What she typed, by order and product, so that it outlives the photo being loaded again.
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [receipts, setReceipts] = useState<Record<number, string>>({})
  const [saving, setSaving] = useState(false)

  const answerOf = (row: PanelRow) => typed[`${sent?.id}|${row.productId}`] ?? String(row.typed ?? "")

  async function purchased(e: React.FormEvent) {
    e.preventDefault()
    if (!sent || saving) return
    setSaving(true)
    // An emptied box is sent as no answer, which the server refuses by name. Number("") is 0,
    // which would quietly record that the seller had none.
    const confirmed = Object.fromEntries(rows.filter((row) => row.sent !== null).map((row) => {
      const value = answerOf(row).trim()
      return [row.productId, value ? Number(value) : null]
    }))
    try {
      await fetchJson(`/api/product-photos/sent/${sent.id}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmed, receipt: (receipts[sent.id] ?? "").trim() }),
      })
      order.changed()
    } catch (err) {
      order.failed(sent.id, err)
    } finally {
      setSaving(false)
    }
  }

  const buttonCls = "shrink-0 h-11 md:h-9"
  const main = step === "purchased" && sent ? (
    <>
      <input
        form={form}
        value={receipts[sent.id] ?? ""}
        onChange={(e) => setReceipts({ ...receipts, [sent.id]: e.target.value })}
        disabled={saving}
        placeholder="Receipt (optional)"
        aria-label="Receipt"
        className="flex-1 min-w-0 h-11 md:h-9 border border-cream-border rounded-lg px-3 text-base md:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
      />
      <Button type="submit" form={form} disabled={saving || busy} className={buttonCls}>
        <Icon>{ICONS.check}</Icon>
        {saving ? "Saving…" : "Purchased"}
      </Button>
    </>
  ) : step === "submit" ? (
    <Button type="button" disabled={order.sending} onClick={() => void order.markSent()} className={`${buttonCls} flex-1 md:flex-none`}>
      <Icon>{ICONS.send}</Icon>
      {order.sending ? "Saving…" : "Submit"}
    </Button>
  ) : step === "picture" ? (
    computer ? (
      <Button type="button" disabled={actions.working} onClick={() => void actions.take("download")} className={buttonCls}>
        <Icon>{ICONS.download}</Icon>
        {actions.working ? "Drawing…" : "Download"}
      </Button>
    ) : (
      <>
        {/* WeChat takes no picture from the share sheet, so saving is the main way. */}
        <IconButton label="Share picture" look="framed" disabled={actions.working} onClick={() => void actions.take("share")}>
          {ICONS.share}
        </IconButton>
        <Button type="button" disabled={actions.working} onClick={() => void actions.take("save")} className={`${buttonCls} flex-1`}>
          <Icon>{ICONS.download}</Icon>
          {actions.working ? "Drawing…" : "Save picture"}
        </Button>
      </>
    )
  ) : null

  return (
    // As tall as the photo beside it, so the main button is at the foot of the box.
    <form id={form} onSubmit={purchased} noValidate className="flex flex-col min-w-0 h-full">
      {rows.length === 0 ? (
        <p className="text-sm text-faint pb-2">No product yet. {computer ? "Click" : "Tap"} the photo where one sits, then choose it.</p>
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={headCls}>Product</th>
              {event && <th className={`${headCls} text-right`}>To buy</th>}
              {sent && (
                <th className={`${headCls} text-right`}>
                  Submitted
                  {waiting > 1 && <span className="ml-1 normal-case tracking-normal font-medium text-faint">1 of {waiting}</span>}
                </th>
              )}
              <th className={headCls}><span className="sr-only">Mark</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.productId} className={row.unplaced ? "bg-amber-50/50" : ""}>
                <td className={`${cellCls} w-full`}>
                  <span className="flex items-center gap-2 min-w-0">
                    <Dot row={row} colourAt={colourAt} />
                    {/* The label follows the name as a word of it does, and goes to the next
                        line with it: a narrow screen has no room for it beside the name. */}
                    <span className="min-w-0 text-sm leading-snug text-foreground break-words">
                      {row.name}{" "}
                      {row.mark ? (
                        // Keyed by the tag as well, so that a tag changed elsewhere shows here.
                        <TagChip key={row.mark.tag} name={row.name} tag={row.mark.tag} onSave={(tag) => onSaveTag(row.productId, tag)} />
                      ) : (
                        <span className={`inline-block px-2 rounded-full border text-xs whitespace-nowrap ${
                          row.unplaced ? "border-amber-200 bg-amber-50 text-amber-800" : "border-cream-border bg-surface-muted text-muted-strong"
                        }`}>
                          {row.unplaced ? "not on a photo" : "not on this photo"}
                        </span>
                      )}
                    </span>
                  </span>
                </td>
                {event && (
                  <td className={`${cellCls} text-right text-sm tabular-nums ${row.toBuy > 0 ? "font-bold text-foreground" : "text-faint"}`}>
                    {row.toBuy > 0 ? row.toBuy : "–"}
                  </td>
                )}
                {sent && (
                  <td className={`${cellCls} text-right whitespace-nowrap`}>
                    {row.sent === null ? <span className="text-sm text-faint">–</span> : (
                      <>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          value={answerOf(row)}
                          onChange={(e) => setTyped({ ...typed, [`${sent.id}|${row.productId}`]: e.target.value })}
                          disabled={saving}
                          aria-label={`${row.name}: how many were bought`}
                          // Not smaller than 16px on a phone, or it zooms the page in when tapped.
                          className="w-11 h-9 md:w-12 md:h-7 border border-cream-border rounded-lg text-center text-base md:text-sm font-bold bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                        />
                        <span className="ml-1 md:ml-1.5 text-xs text-muted">of {row.sent}</span>
                      </>
                    )}
                  </td>
                )}
                <td className={`${cellCls} whitespace-nowrap`}>
                  <span className="flex justify-end">
                    {row.onPhoto ? (
                      <>
                        <IconButton label={`Move ${row.name}`} dense pressed={row.productId === armedId} disabled={busy} onClick={() => onMove(row)}>
                          {ICONS.pin}
                        </IconButton>
                        <IconButton label={`Remove ${row.name}`} dense disabled={busy} onClick={() => onRemove(row.productId)}>
                          {ICONS.bin}
                        </IconButton>
                      </>
                    ) : (
                      <IconButton
                        label={`Place ${row.name} on this photo`} dense
                        look={row.unplaced ? "urgent" : "plain"}
                        pressed={row.productId === armedId}
                        disabled={busy}
                        onClick={() => onPlace(row)}
                      >
                        {ICONS.pin}
                      </IconButton>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {children}

      {computer
        ? step !== null && <div className="mt-auto pt-3 flex items-center justify-end gap-2">{main}</div>
        : bar && createPortal(main, bar)}
    </form>
  )
}

/** The colour of the product's mark, so the row is found on the photo at a glance. */
function Dot({ row, colourAt }: { row: PanelRow; colourAt: (x: number, y: number) => BadgeColours }) {
  if (!row.mark) {
    return <span className="shrink-0 w-3 h-3 rounded-full border-[1.5px] border-dashed border-faint" />
  }
  // With every mark the same red, a dot would tell nothing apart.
  if (MARK_COLOURING !== "spot") return null
  return (
    <span
      style={{ backgroundColor: colourAt(row.mark.x, row.mark.y).fill }}
      className="shrink-0 w-3 h-3 rounded-full border border-black/25"
    />
  )
}

/** The tag as a small label; clicked, it is typed over. Saved on Enter or when she leaves it. */
function TagChip({ name, tag, onSave }: { name: string; tag: string; onSave: (tag: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(tag)
  // A browser may tell a field it lost the cursor as it is taken away: that is not a save.
  const cancelled = useRef(false)

  async function commit() {
    if (cancelled.current) return
    const next = value.trim()
    setEditing(false)
    if (next !== tag && !(await onSave(next))) setValue(tag)
    else setValue(next)
  }

  if (editing) {
    return (
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur() }
          if (e.key === "Escape") {
            // Only out of the tag, not out of the photo.
            e.stopPropagation()
            e.nativeEvent.stopImmediatePropagation()
            cancelled.current = true
            setValue(tag)
            setEditing(false)
          }
        }}
        maxLength={MAX_TAG_LENGTH}
        placeholder="Size"
        aria-label={`Tag for ${name}`}
        className="inline-block align-middle w-20 h-8 md:h-6 px-2 border border-brand rounded-full text-base md:text-xs bg-white focus:outline-none focus:ring-2 focus:ring-brand/30"
      />
    )
  }
  return (
    <button
      type="button"
      onClick={() => { cancelled.current = false; setEditing(true) }}
      aria-label={`Tag for ${name}${tag ? `: ${tag}` : ""}`}
      title="Size drawn on the picture"
      className={`inline-block px-2 py-0.5 md:py-0 rounded-full border text-xs whitespace-nowrap hover:border-brand hover:text-brand ${
        tag ? "border-cream-border bg-surface-muted text-muted-strong" : "border-dashed border-cream-border text-faint"
      }`}
    >
      {tag || "+ size"}
    </button>
  )
}
