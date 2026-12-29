import type { ExcessReason } from "@/lib/db"
import { REASON_LABEL } from "@/app/dashboard/excess-purchase/ExcessTable"
import { stockLabel } from "@/lib/transit-rows"

/**
 * The mark of a spare-stock line on the Dispatch and Receiving lists: a small
 * grey storage box after the product name, and nothing else.
 *
 * Deliberately quiet — no words, no pill, no tinted row. A stock line is a line
 * like its neighbours, packed into the same box; it only has to be tellable
 * from the customer line for the same product sitting directly above it. Why
 * the units are stock is in the hover label here and in print in the popup.
 *
 * Not the parcel cube: Receiving already uses that for "mark arrived".
 */
export default function StockIcon({ reason, size = 15 }: { reason: ExcessReason; size?: number }) {
  const label = stockLabel(reason, REASON_LABEL)
  return (
    <span role="img" title={label} aria-label={label} className="inline-flex shrink-0 text-muted">
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="3" width="20" height="5" rx="1" />
        <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
        <path d="M10 12h4" />
      </svg>
    </span>
  )
}
