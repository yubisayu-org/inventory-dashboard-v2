"use client"

// The bulk price dialog: Reprice, or Set store price, over a family, a ticked selection or
// every product matching the filter. It opens on a dry run — the server prices every row
// exactly as saving it in the edit modal would, and writes nothing — then Confirm sends those
// same products by id, less the rows the owner unticked. The server recomputes from the
// rows as they are by then, so a stale preview can't store a stale price.
//
// The arithmetic (pills, totals, what Confirm sends and when) is lib/bulk-preview.ts.

import { useEffect, useRef, useState } from "react"
import type { BulkPriceResult, BulkPriceRow, BulkTarget } from "@/lib/db/bulk-price"
import {
  parseValas, resultPill, previewTotals, totalsLine, excludeIdsFor, confirmTarget, previewPage, tickAllState,
  toggleAll, toggleExcluded, canTick, canConfirm, productsLabel, type BulkAction, type PillTone,
} from "@/lib/bulk-preview"
import Button from "@/components/Button"
import { ModalShell, ErrorBox } from "./FamilyDialogs"
import { MethodPill, SelectBox, chipCls } from "./ProductBits"

const fmt = (n: number) => n.toLocaleString("id-ID", { maximumFractionDigits: 2 })

// The edit modal's Valas input, as it is drawn there.
const formInputCls =
  "border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors disabled:opacity-50"
const readOnlyCls =
  "border border-cream-border rounded-lg px-3 py-2 text-sm bg-surface-muted text-muted-strong"

const PILL_TONE: Record<PillTone, string> = {
  up: "bg-red-50 text-red-600",
  down: "bg-green-50 text-green-600",
  cost: "bg-amber-50 text-amber-700",
  neutral: "bg-surface-sunken text-muted-strong",
}

/** Typing stops this long before the store price is priced. */
const VALAS_DEBOUNCE_MS = 400

type Preview = { result: BulkPriceResult; valas: number | undefined }

function BeforeAfter({ before, after, colour, keep }: { before: number; after: number; colour: boolean; keep?: boolean }) {
  if (keep || before === after) return <span className="text-muted-strong">{fmt(before)}</span>
  const tone = !colour ? "text-muted-strong" : after > before ? "font-semibold text-red-600" : "font-semibold text-green-600"
  return (
    <>
      <span className="text-faint">{fmt(before)} →</span> <span className={tone}>{fmt(after)}</span>
    </>
  )
}

export default function BulkPriceDialog({ action, target, currentValas = null, knownCurrency = null, onClose, onApplied }: {
  action: BulkAction
  target: BulkTarget
  /** The store price every product of the target has now, when the page knows they share one. */
  currentValas?: number | null
  /** Their one currency, when the page knows it; a dry run's answer takes over once there is one. */
  knownCurrency?: string | null
  onClose: () => void
  /** After a save: the server's result, its totals what was really written. */
  onApplied: (result: BulkPriceResult) => void
}) {
  const setValas = action === "set_valas"
  const [valasInput, setValasInput] = useState("")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [loading, setLoading] = useState(!setValas)
  // A store price typed and not yet priced: Confirm waits for it.
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Unticked rows. Local: other rows don't depend on it, so no new dry run. Kept across the
  // re-runs a new store price triggers.
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set())
  const [page, setPage] = useState(0)
  const [saving, setSaving] = useState(false)
  // A ref as well as the state: two clicks inside one frame both see saving=false.
  const savingRef = useRef(false)
  // Only the latest dry run may land; an older one that answers late is dropped.
  const seqRef = useRef(0)

  async function dryRun(valas: number | undefined) {
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await fetch("/api/sheets/products/bulk-price", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, target, ...(valas !== undefined ? { valas } : {}), dryRun: true }),
      })
      const json = await res.json().catch(() => ({}))
      if (seq !== seqRef.current) return
      if (!res.ok) throw new Error(json.error ?? "Failed to preview the prices")
      setPreview({ result: json as BulkPriceResult, valas })
    } catch (err) {
      if (seq !== seqRef.current) return
      setPreview(null)
      setError(err instanceof Error ? err.message : "Failed to preview the prices")
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }

  // Reprice: one dry run on open. `target` and `action` are fixed for the dialog's life.
  useEffect(() => {
    if (!setValas) dryRun(undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Set store price: a dry run 400 ms after typing stops. Nothing to price → no request, and
  // the old preview goes, so Confirm can't save a store price that is no longer in the box.
  useEffect(() => {
    if (!setValas) return
    const t = setTimeout(() => {
      setPending(false)
      const v = parseValas(valasInput)
      if (v == null) {
        seqRef.current++ // drop any dry run still in flight
        setLoading(false)
        setPreview(null)
        setError(valasInput.trim() ? "Enter a store price above 0" : null)
        return
      }
      dryRun(v)
    }, VALAS_DEBOUNCE_MS)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valasInput])

  const rows: BulkPriceRow[] = preview?.result.rows ?? []
  const totals = previewTotals(rows, excluded)
  const shown = previewPage(rows, page)
  const allState = tickAllState(rows, excluded)
  const valasMatches = !setValas || (preview != null && preview.valas === parseValas(valasInput))
  const confirmable = canConfirm({
    hasPreview: preview != null, valasMatches, loading, pending, saving, saveCount: totals.saveCount,
  })

  async function confirm() {
    if (savingRef.current || !confirmable || !preview) return
    savingRef.current = true
    setSaving(true)
    setError(null)
    try {
      const res = await fetch("/api/sheets/products/bulk-price", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The products the preview showed (not the filter again), its valas, and the unticked rows.
        body: JSON.stringify({
          action,
          target: confirmTarget(rows),
          ...(preview.valas !== undefined ? { valas: preview.valas } : {}),
          excludeIds: excludeIdsFor(rows, excluded),
          dryRun: false,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? "Failed to save the prices")
      // The parent closes the dialog; savingRef stays set so nothing can send again.
      onApplied(json as BulkPriceResult)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the prices")
      savingRef.current = false
      setSaving(false)
    }
  }

  const count = preview ? rows.length : null
  const title = setValas ? "Set store price" : count != null ? `Reprice ${productsLabel(count)}` : "Reprice products"
  const currency = preview?.result.currency ?? knownCurrency

  return (
    <ModalShell onClose={saving ? () => {} : onClose} width="md:max-w-4xl">
      <div className="flex items-center justify-between -mx-6 px-6 border-b border-cream-border pb-3 md:mx-0 md:px-0 md:border-b-0 md:pb-0">
        <span className="text-base md:text-sm font-semibold text-foreground">{title}</span>
        <span className="text-xs text-faint">
          {[currency, setValas && count != null ? productsLabel(count) : null].filter(Boolean).join(" · ")}
        </span>
      </div>

      {setValas ? (
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">New valas{currency ? ` (${currency})` : ""}</span>
            <input
              value={valasInput}
              onChange={(e) => {
                // Only a real change: the same value re-runs nothing, so it must not leave
                // Confirm waiting on a dry run that never comes.
                const v = e.target.value
                if (v === valasInput) return
                setValasInput(v)
                setPending(true)
              }}
              type="number"
              step="any"
              min="0"
              autoFocus
              disabled={saving}
              className={formInputCls}
            />
          </label>
          {currentValas != null && (
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Current</span>
              <div className={readOnlyCls}>{fmt(currentValas)}</div>
            </div>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted -mt-2">
          Each price is worked out again with today&apos;s rates and Settings, exactly as opening and saving it would.
        </p>
      )}

      {preview ? (
        <div className="rounded-xl border border-cream-border overflow-x-auto">
          <table className={`w-full text-sm ${loading ? "opacity-60" : ""}`}>
            <thead>
              <tr className="text-left text-xs text-muted border-b border-cream-border bg-surface-muted/80 uppercase">
                <th className="pl-4 pr-2 py-3 w-10">
                  <SelectBox
                    state={allState}
                    onChange={() => setExcluded(toggleAll(rows, excluded))}
                    label="Include every product"
                    disabled={saving}
                  />
                </th>
                <th className="px-4 py-3 font-bold whitespace-nowrap">Product</th>
                <th className="px-4 py-3 font-bold whitespace-nowrap">Type</th>
                <th className="px-4 py-3 font-bold whitespace-nowrap text-right">Price</th>
                <th className="px-4 py-3 font-bold whitespace-nowrap text-right">Cost</th>
                <th className="px-4 py-3 font-bold whitespace-nowrap">Result</th>
              </tr>
            </thead>
            <tbody>
              {shown.rows.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-faint text-sm">No products to price</td></tr>
              )}
              {shown.rows.map((r, i) => {
                const out = excluded.has(r.id) || r.status === "excluded"
                const pill = resultPill(r, excluded, { action })
                return (
                  <tr key={`${r.id}-${i}`} className={`border-b border-cream-border last:border-b-0 ${out ? "opacity-60" : ""}`}>
                    <td className="pl-4 pr-2 py-3">
                      {canTick(r) && (
                        <SelectBox
                          state={out ? "unchecked" : "checked"}
                          onChange={() => setExcluded(toggleExcluded(excluded, r.id))}
                          label={`Include ${r.name}`}
                          disabled={saving}
                        />
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {r.variantLabel && <span className={`${chipCls} mr-1.5`}>{r.variantLabel}</span>}
                      {r.name}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap"><MethodPill method={r.pricingMethod} /></td>
                    <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                      <BeforeAfter before={r.priceBefore} after={r.priceAfter} colour keep={out} />
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                      {!out && r.costAfter !== r.costBefore
                        ? <BeforeAfter before={r.costBefore} after={r.costAfter} colour={false} />
                        : <span className="text-faint">—</span>}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap ${PILL_TONE[pill.tone]}`}>
                        {pill.label}
                      </span>
                      {pill.note && <span className="text-[11px] text-muted block mt-0.5">{pill.note}</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : loading ? (
        <div className="rounded-xl border border-cream-border px-4 py-8 text-center text-sm text-faint">Working out the prices…</div>
      ) : setValas && !error ? (
        <div className="rounded-xl border border-cream-border px-4 py-8 text-center text-sm text-faint">
          Type the new store price to see what each product will cost.
        </div>
      ) : null}

      {preview && shown.pageCount > 1 && (
        <div className="flex items-center justify-between gap-3 -mt-2">
          <button type="button" disabled={shown.page === 0} onClick={() => setPage(shown.page - 1)} className="px-3 py-1.5 rounded-lg border border-cream-border text-sm text-muted-strong disabled:opacity-40">Prev</button>
          <span className="text-xs text-faint">{shown.from}–{shown.to} of {rows.length}</span>
          <button type="button" disabled={shown.page >= shown.pageCount - 1} onClick={() => setPage(shown.page + 1)} className="px-3 py-1.5 rounded-lg border border-cream-border text-sm text-muted-strong disabled:opacity-40">Next</button>
        </div>
      )}

      {preview && rows.length > 0 && (
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-strong">
          {totalsLine(totals).map((p) => (
            <span key={p.label}><b className="text-foreground">{p.count}</b> {p.label}</span>
          ))}
        </div>
      )}

      <div className="rounded-lg border border-cream-border bg-surface-muted px-4 py-2.5 text-xs text-muted-strong">
        Orders already placed keep the price they were placed at. Only new orders and the catalogue use the new prices.
      </div>

      <ErrorBox message={error} />

      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button onClick={confirm} disabled={!confirmable}>
          {saving ? "Saving…" : `Save ${productsLabel(totals.saveCount)}`}
        </Button>
      </div>
    </ModalShell>
  )
}
