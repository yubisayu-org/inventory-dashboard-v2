"use client"

import EventSelect from "@/components/EventSelect"
import SearchInput from "@/components/SearchInput"

export type ShoppingView = "store" | "chat"

const VIEWS = [
  { key: "store", label: "Store Order" },
  { key: "chat", label: "Chat Order" },
] as const

const toolCls =
  "inline-flex items-center gap-1.5 shrink-0 rounded-lg border border-cream-border h-11 md:h-[38px] text-sm text-muted-strong bg-white hover:border-brand hover:text-brand transition-colors disabled:border-dashed disabled:bg-surface-muted disabled:text-faint disabled:hover:border-cream-border disabled:hover:text-faint disabled:cursor-not-allowed"

/**
 * The one bar above the Shopping List, the same in both of its views: search, trip, which
 * view, and the tools. A tool a view has no use for is passed as null and stays in its
 * place, greyed out, so nothing moves when she changes view.
 */
export default function ShoppingListBar({
  search, onSearch, searchPlaceholder,
  event, onEvent, events,
  view, onView,
  selectAll, onBulkPurchase, onAddPhotos,
  children,
}: {
  search: string
  onSearch: (search: string) => void
  searchPlaceholder: string
  event: string
  onEvent: (event: string) => void
  events: string[]
  view: ShoppingView
  onView: (view: ShoppingView) => void
  /** Null where there is nothing to select. */
  selectAll: { all: boolean; onToggle: () => void } | null
  /** Null where a batch cannot be added. */
  onBulkPurchase: (() => void) | null
  onAddPhotos: () => void
  /** What only one view has, after the tools. */
  children?: React.ReactNode
}) {
  const allLabel = selectAll?.all ? "Deselect all" : "Select all"
  return (
    <div className="flex items-center gap-2 flex-wrap mb-3">
      <SearchInput
        value={search}
        onChange={onSearch}
        placeholder={searchPlaceholder}
        className="flex-1 min-w-0 sm:min-w-[180px]"
      />
      <div className="w-40 shrink-0 sm:w-[12rem]">
        <EventSelect value={event} onChange={onEvent} events={events} placeholder="All Events" clearable />
      </div>

      {/* A line of its own on a phone, where it is the thing she reaches for most. */}
      <div className="basis-full sm:basis-auto flex items-center gap-1 rounded-lg border border-cream-border bg-white p-1">
        {VIEWS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            aria-pressed={view === key}
            onClick={() => onView(key)}
            className={`flex-1 sm:flex-none h-9 md:h-[28px] px-3 rounded-md text-sm font-medium whitespace-nowrap transition-colors ${
              view === key ? "bg-brand text-white" : "text-muted hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <button
        type="button"
        disabled={selectAll === null}
        onClick={selectAll?.onToggle}
        aria-label={selectAll ? allLabel : "Select all (not used in Chat Order)"}
        title={selectAll ? allLabel : "Not used in Chat Order"}
        className={`${toolCls} px-3`}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 11l3 3L22 4" />
          <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
        </svg>
        {selectAll?.all && <span className="w-1.5 h-1.5 rounded-full bg-brand" />}
      </button>
      <button
        type="button"
        disabled={onBulkPurchase === null}
        onClick={onBulkPurchase ?? undefined}
        title={onBulkPurchase ? undefined : "Not used in Chat Order"}
        className={`${toolCls} px-4`}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
          <path d="M12 5v14M5 12h14" />
        </svg>
        Add Bulk Purchase
      </button>
      <button type="button" onClick={onAddPhotos} className={`${toolCls} px-4`}>
        Add photos
      </button>
      {children}
    </div>
  )
}
