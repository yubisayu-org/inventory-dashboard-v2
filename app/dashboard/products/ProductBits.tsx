"use client"

// Small pieces the Products page's grid and its bulk price dialog both draw: the method
// pill, the tick box, the variant label chip. One copy, so the two can't drift.

import { PRICING_METHOD_LABEL, type PricingMethod } from "@/lib/pricing"
import type { CheckState } from "@/lib/product-list-items"

const METHOD_TONE: Record<PricingMethod, string> = {
  overseas: "bg-blue-50 text-blue-600",
  tier_fee: "bg-green-50 text-green-600",
  flat_fee: "bg-amber-50 text-amber-700",
  tier_kurs: "bg-purple-50 text-purple-600",
  // One step from its sibling: the pair reads as a family without the two being
  // mistakable for each other at a glance down the column.
  flat_kurs: "bg-violet-50 text-violet-600",
  // Deliberately outside both families' hues — this is the one method that does not
  // derive its price, so it should not read as a variant of one that does.
  target_price: "bg-rose-50 text-rose-600",
}

export function MethodPill({ method }: { method: PricingMethod }) {
  return (
    <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-medium ${METHOD_TONE[method]}`}>
      {PRICING_METHOD_LABEL[method]}
    </span>
  )
}

/** A tick box that can also show "some of these" — a family with only part of it ticked. */
export function SelectBox({ state, onChange, label, disabled }: {
  state: CheckState
  onChange: () => void
  label: string
  disabled?: boolean
}) {
  return (
    <input
      type="checkbox"
      checked={state === "checked"}
      ref={(el) => { if (el) el.indeterminate = state === "indeterminate" }}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      aria-label={label}
      disabled={disabled}
      className="rounded border-cream-border text-brand focus:ring-brand/30 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
    />
  )
}

/** A variant's label, as a small chip ahead of its name. */
export const chipCls =
  "inline-block shrink-0 px-1.5 py-px rounded border border-cream-border bg-surface-muted text-[11px] font-medium text-muted-strong whitespace-nowrap"
