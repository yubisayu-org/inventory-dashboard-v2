"use client"

import { useState } from "react"
import type { ExcessTransitItem } from "@/lib/db"
import { REASON_LABEL } from "@/app/dashboard/excess-purchase/ExcessTable"
import { stockLabel } from "@/lib/transit-rows"

/**
 * Marking one spare-stock line dispatched or arrived.
 *
 * Stock has no customer to allocate to: the row simply advances its own
 * buy -> dispatch -> arrive stage. Opened from the stock line's own button on
 * the Dispatch and Receiving lists.
 */
export default function MarkStageModal({
  item,
  stage,
  onClose,
  onSuccess,
}: {
  item: ExcessTransitItem
  stage: "dispatch" | "arrive"
  onClose: () => void
  onSuccess: () => void
}) {
  const [qty, setQty] = useState(String(item.pending))
  const [receipt, setReceipt] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Set when the server refuses a count above what the row says. The numbers
  // come back with the refusal so the question can name both. `had` is what the
  // row claimed — units bought at the dispatch stage, units in the box at the
  // arrival one.
  const [overCount, setOverCount] = useState<{ had: number; counted: number; extra: number } | null>(null)
  // Ticked when she counted fewer and nothing more is coming.
  const [closeShort, setCloseShort] = useState(false)

  const quantity = Math.max(0, Number(qty) || 0)
  const actionLabel = stage === "dispatch" ? "Mark dispatched" : "Mark arrived"
  // Only arrivals can close short: at dispatch the goods are in her hands, so
  // packing fewer is simply packing fewer, not a shortfall to write off.
  const short = stage === "arrive" && quantity > 0 && quantity < item.pending

  async function post(extra: { adjust?: boolean; closeShort?: boolean } = {}) {
    setSaving(true)
    setError(null)
    try {
      const body: { qty: number; receipt?: string; adjust?: boolean; closeShort?: boolean } =
        { qty: quantity, ...extra }
      if (stage === "dispatch") body.receipt = receipt.trim()
      const res = await fetch(`/api/sheets/excess-purchase/${item.rowNumber}/${stage}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) {
        // Counted more than the box was carrying: ask rather than refuse.
        if (data.needsAdjust) {
          setOverCount({
            had: stage === "dispatch" ? data.bought : data.dispatched,
            counted: data.counted,
            extra: data.extra,
          })
          return
        }
        throw new Error(data.error ?? "Failed")
      }
      onSuccess()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed")
    } finally {
      setSaving(false)
    }
  }

  async function handleSubmit() {
    if (quantity < 1) return
    await post(short && closeShort ? { closeShort: true } : {})
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-xl border border-cream-border shadow-xl w-full max-w-sm flex flex-col gap-4 p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-sm font-semibold text-foreground">{actionLabel}</div>
        <div>
          <p className="text-sm text-muted-strong">{item.items}{item.event ? ` — ${item.event}` : ""}</p>
          {/* Why these units are stock. The lists mark a stock line with an
              icon and no words, and a phone has no hover to read the icon's
              label by — so the popup is where the reason is always in print. */}
          <p className="text-xs text-muted">{stockLabel(item.reason, REASON_LABEL)}</p>
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Quantity <span className="text-faint">(pending: {item.pending})</span></span>
          {/* No max at either stage. How many spare units were bought is a
              number learnt with the goods in hand — at the hotel while packing,
              or when the parcel is opened — so the count is allowed to disagree
              with the paperwork and the paperwork is what gives way. */}
          <input
            type="number"
            min={1}
            value={qty}
            onChange={(e) => { setQty(e.target.value); setOverCount(null) }}
            autoFocus
            className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
          />
        </label>

        {/* Counted fewer. Offered, not assumed — the rest may simply be on the
            next boat, and a row written down cannot be un-written. */}
        {short && !overCount && (
          <label className="flex items-start gap-2 text-xs text-muted-strong">
            <input
              type="checkbox"
              checked={closeShort}
              onChange={(e) => setCloseShort(e.target.checked)}
              className="mt-0.5 accent-brand"
            />
            <span>
              Nothing more is coming — close this row at {quantity}.
              <span className="block text-faint">
                {item.pending - quantity} unit(s) written off. Otherwise the row keeps them pending.
              </span>
            </span>
          </label>
        )}

        {/* Counted more. The two numbers are named, because this is the one
            place a mistyped quantity would become stock. Same question at both
            stages, so they read as one behaviour at two moments. */}
        {overCount && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 flex flex-col gap-2">
            <p className="text-xs text-amber-800">
              {stage === "dispatch"
                ? <>The row says <b>{overCount.had}</b> were bought. You are packing <b>{overCount.counted}</b>.</>
                : <>The box was carrying <b>{overCount.had}</b>. You counted <b>{overCount.counted}</b>.</>}
              {" "}Record {overCount.extra} more bought{item.receipt ? ` under ${item.receipt}` : ""}?
            </p>
            <button
              type="button"
              onClick={() => post({ adjust: true })}
              disabled={saving}
              className="self-start px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 disabled:opacity-50 transition-colors"
            >
              {saving
                ? "Saving…"
                : stage === "dispatch"
                  ? `Yes, ${overCount.counted} packed`
                  : `Yes, ${overCount.counted} arrived`}
            </button>
          </div>
        )}
        {stage === "dispatch" && (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Dispatch tracking <span className="text-faint font-normal">(optional)</span></span>
            <input
              type="text"
              value={receipt}
              onChange={(e) => setReceipt(e.target.value)}
              placeholder="e.g. TRK-001"
              className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
            />
          </label>
        )}
        {error && <p className="text-xs text-red-500">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="px-4 py-2 rounded-lg border border-cream-border text-muted-strong text-sm hover:border-brand hover:text-brand disabled:opacity-50 transition-colors">
            Cancel
          </button>
          <button type="button" onClick={handleSubmit} disabled={saving || quantity < 1} className="px-4 py-2 rounded-lg bg-brand text-white text-sm font-medium hover:bg-brand-dark disabled:opacity-50 transition-colors">
            {saving ? "Saving…" : actionLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
