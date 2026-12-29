"use client"

import { useState } from "react"
import Button from "@/components/Button"
import { fetchJson } from "@/lib/api-fetch"
import type { OpenSent } from "@/lib/chat-order-math"

const inputCls =
  "min-h-11 md:min-h-0 border border-cream-border rounded-lg px-2 py-1.5 text-base md:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"

/**
 * What the seller's invoice says of one sent picture. Each quantity starts at what was sent,
 * so only the short ones need typing.
 *
 * An answer is saved whole or not at all, so after a refusal the form stays as she filled it
 * in, to be corrected and saved again. `onFailed` is told of it too, because the answer may
 * have been saved and only the reply lost.
 */
export default function SellerAnswerForm({ order, onSaved, onFailed, onCancel }: {
  order: OpenSent
  onSaved: () => void
  onFailed: (message: string) => void
  onCancel: () => void
}) {
  const [quantities, setQuantities] = useState<Record<number, string>>(
    () => Object.fromEntries(order.lines.map((line) => [line.productId, String(line.qtySent)])),
  )
  const [receipt, setReceipt] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError(null)
    // An emptied field is sent as no answer, which the server refuses by name. Number("") is
    // 0, which would quietly record that the seller had none.
    const confirmed = Object.fromEntries(order.lines.map(({ productId }) => {
      const typed = quantities[productId]?.trim()
      return [productId, typed ? Number(typed) : null]
    }))
    try {
      await fetchJson(`/api/product-photos/sent/${order.id}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmed, receipt: receipt.trim() }),
      })
      onSaved()
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to save the seller's answer"
      setError(message)
      setSaving(false)
      onFailed(message)
    }
  }

  return (
    // Not validated by the browser: the server knows both limits, and says which was passed.
    <form onSubmit={save} noValidate aria-label="Seller's answer" className="flex flex-col gap-2">
      {order.lines.map(({ productId, name, qtySent }) => (
        <label key={productId} className="flex items-center gap-2">
          <span className="flex-1 min-w-0 text-sm text-foreground break-words">{name}</span>
          <span className="shrink-0 text-xs text-muted tabular-nums">{qtySent} sent</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={qtySent}
            value={quantities[productId] ?? ""}
            onChange={(e) => setQuantities({ ...quantities, [productId]: e.target.value })}
            onFocus={(e) => {
              const field = e.target
              // After the tap that focused it, which would put the cursor back.
              setTimeout(() => field.select())
            }}
            aria-label={`${name}: how many the seller confirmed`}
            className={`w-20 shrink-0 tabular-nums ${inputCls}`}
          />
        </label>
      ))}
      <label className="flex items-center gap-2">
        <span className="shrink-0 text-sm text-foreground">Receipt</span>
        <input
          value={receipt}
          onChange={(e) => setReceipt(e.target.value)}
          placeholder="Optional"
          className={`flex-1 min-w-0 ${inputCls}`}
        />
      </label>
      {error && <p role="alert" className="text-sm text-red-700 break-words">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" disabled={saving} onClick={onCancel} className="min-h-11 md:min-h-0">Cancel</Button>
        <Button type="submit" disabled={saving} className="min-h-11 md:min-h-0">{saving ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  )
}
