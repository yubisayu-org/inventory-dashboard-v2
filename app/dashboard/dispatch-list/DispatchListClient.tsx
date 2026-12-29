"use client"

import { displayIg } from "@/lib/format"
import TableSkeleton from "@/components/TableSkeleton"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { PaidStatus, DispatchListItem, DispatchListOrder, ExcessTransitItem } from "@/lib/db"
import { useSheetOptions } from "@/hooks/useSheetOptions"
import { allocateFifo } from "@/lib/fifo-fill"
import { fetchJson } from "@/lib/api-fetch"
import DispatchModal from "./DispatchModal"
import EventSelect from "@/components/EventSelect"
import SearchInput from "@/components/SearchInput"
import SelectionActionBar from "@/components/SelectionActionBar"
import StockIcon from "@/components/StockIcon"
import MarkStageModal from "@/components/MarkStageModal"
import { groupItems, buildRows, rowKey } from "@/lib/grouped-rows"
import { stockDispatchRow, mergeStockRows, stockSelKey, isStockKey, splitSelection, type WithStock, type CustomerLine } from "@/lib/transit-rows"
import { TRANSIT_COL } from "@/components/transit-columns"

const INPUT_CLASS =
  "border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"

function computeFill(orders: DispatchListOrder[], quantityDispatched: number) {
  const { allocations, unallocated, excess } = allocateFifo(orders, (o) => o.pending, quantityDispatched)
  return {
    filled: allocations.map(({ item, allocated }) => ({ order: item, allocated })),
    unfilled: unallocated,
    excessUnits: excess,
  }
}

// ─── Rows ───────────────────────────────────────────────────────────────────

/**
 * A line of this list: a customer line, or a spare-stock line carrying its
 * mark (see lib/transit-rows). Stock is packed into the same boxes as the
 * orders, so it is listed, searched and ticked alongside them.
 */
type Row = WithStock<DispatchListItem>

/**
 * A line known to be a customer's. Everything below that saves through
 * /api/sheets/dispatch is typed on this, so a row that has not been told apart
 * from stock does not compile there — that endpoint allocates by product name
 * to whoever ordered it.
 */
type CustomerRow = CustomerLine<DispatchListItem>

/**
 * Stable selection key: event + productId (productId repeats across events).
 * A stock line is keyed by its own row instead — it has no product id, and its
 * key must never be readable as a customer line's.
 */
function selKey(item: Pick<Row, "event" | "productId" | "stockRow">): string {
  return item.stockRow != null ? stockSelKey(item.stockRow) : `${item.event}|${item.productId}`
}

function CollapseBtn({ collapsed, onClick }: { collapsed: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="inline-flex items-center justify-center w-4 h-4 rounded border border-cream-border bg-white text-muted hover:text-brand hover:border-brand transition-colors text-xs font-bold shrink-0"
    >
      {collapsed ? "+" : "−"}
    </button>
  )
}

// ─── Main component ─────────────────────────────────────────────────────────

export default function DispatchListClient() {
  const options = useSheetOptions()
  const [items, setItems] = useState<DispatchListItem[]>([])
  const [excessPending, setExcessPending] = useState<ExcessTransitItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [selectedEvent, setSelectedEvent] = useState("")
  const [search, setSearch] = useState("")
  const [dispatchingItem, setDispatchingItem] = useState<CustomerRow | null>(null)
  /** The stock line whose own popup is open. */
  const [stockMarking, setStockMarking] = useState<ExcessTransitItem | null>(null)
  const [dispatchModalOpen, setDispatchModalOpen] = useState(false)
  const [collapsedEvents, setCollapsedEvents] = useState<Set<string>>(new Set())
  const [collapsedStores, setCollapsedStores] = useState<Set<string>>(new Set())
  // Desktop's own collapse state — separate from the mobile cards' above, which start
  // every store collapsed. Desktop stays fully expanded by default (never seeded), since
  // a spreadsheet-style table reads better open than the phone card list does.
  const [collapsedDesktopEvents, setCollapsedDesktopEvents] = useState<Set<string>>(new Set())
  const [collapsedDesktopStores, setCollapsedDesktopStores] = useState<Set<string>>(new Set())
  // Multi-select for marking several items dispatched under one shared tracking ref.
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)

  const fetchItems = useCallback((event?: string, silent = false) => {
    if (!silent) setLoading(true)
    setError("")
    const url = event
      ? `/api/sheets/dispatch?event=${encodeURIComponent(event)}`
      : "/api/sheets/dispatch"
    fetchJson<{ items: DispatchListItem[]; excessPending?: ExcessTransitItem[] }>(url)
      .then((data) => {
        const items = data.items ?? []
        const stock = data.excessPending ?? []
        setItems(items)
        setExcessPending(stock)
        // Stores start collapsed (event headers + store headers visible, items
        // hidden). Only on an explicit load — a silent post-mutation refresh
        // leaves whatever the user has expanded alone.
        if (!silent) {
          // Stock too: a store holding only spare stock is a group like any
          // other. Dressed first, so the key is built from the trip the line
          // is actually grouped under (stock on no trip sits under "—").
          setCollapsedStores(new Set([...items, ...stock.map(stockDispatchRow)].map((i) => `${i.event}|${i.store || "—"}`)))
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load"))
      .finally(() => { if (!silent) setLoading(false) })
  }, [])

  useEffect(() => {
    fetchItems(selectedEvent || undefined)
  }, [fetchItems, selectedEvent])

  // Partial fills change multiple orders' pending qty in non-trivial ways.
  // Refetching is simpler and more correct than incremental local state updates.
  // Silent so the open modal isn't unmounted by the TableSkeleton fallback.
  function handleDispatchedSuccess() {
    fetchItems(selectedEvent || undefined, true)
  }

  // One list. Each stock line is placed under the customer line for the same
  // product, so a search for what is in her hand shows everything of it at once.
  const allRows = useMemo<Row[]>(
    () => mergeStockRows<Row>(items, excessPending.map(stockDispatchRow)),
    [items, excessPending],
  )

  // Resolve selected keys back to live items (off `allRows`, not `filteredItems`,
  // so a search-hidden selection still submits). Drops anything no longer pending.
  const selectedItems = useMemo(
    () => allRows.filter((i) => selected.has(selKey(i))),
    [allRows, selected],
  )
  // Cancelling refunds people. A stock line has nobody to refund, so that
  // action only ever sees the customer part of what is ticked.
  const selection = useMemo(() => splitSelection<DispatchListItem>(selectedItems), [selectedItems])

  function toggleSelect(item: Row) {
    setSelected((prev) => {
      const next = new Set(prev)
      const k = selKey(item)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  }
  function clearSelection() { setSelected(new Set()) }

  function toggleEvent(event: string) {
    setCollapsedEvents((prev) => {
      const next = new Set(prev)
      next.has(event) ? next.delete(event) : next.add(event)
      return next
    })
  }

  function toggleStore(event: string, store: string) {
    const key = `${event}|${store}`
    setCollapsedStores((prev) => {
      const next = new Set(prev)
      next.has(key) ? next.delete(key) : next.add(key)
      return next
    })
  }

  function toggleDesktopEvent(event: string) {
    setCollapsedDesktopEvents((prev) => {
      const next = new Set(prev)
      next.has(event) ? next.delete(event) : next.add(event)
      return next
    })
  }

  function toggleDesktopStore(event: string, store: string) {
    const key = `${event}|${store}`
    setCollapsedDesktopStores((prev) => {
      const next = new Set(prev)
      next.has(key) ? next.delete(key) : next.add(key)
      return next
    })
  }

  const filteredItems = useMemo(() => {
    if (!search.trim()) return allRows
    const q = search.toLowerCase()
    return allRows.filter(
      (i) =>
        i.productName.toLowerCase().includes(q) ||
        i.event.toLowerCase().includes(q) ||
        (i.store ?? "").toLowerCase().includes(q),
    )
  }, [allRows, search])

  const grouped = useMemo(() => groupItems(filteredItems), [filteredItems])
  // Desktop-only state (see above) — mobile's own render loop reads collapsedEvents/
  // collapsedStores directly, not through `rows`.
  const rows = useMemo(
    () => buildRows(grouped, collapsedDesktopEvents, collapsedDesktopStores),
    [grouped, collapsedDesktopEvents, collapsedDesktopStores],
  )

  // Select-all over the currently-visible (search-filtered) items.
  const allSelected = filteredItems.length > 0 && filteredItems.every((i) => selected.has(selKey(i)))
  const toggleSelectAll = () => setSelected(() => (allSelected ? new Set() : new Set(filteredItems.map(selKey))))

  if (loading) return <TableSkeleton />

  if (error) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700 flex items-center justify-between gap-3">
        <span>{error}</span>
        <button
          onClick={() => fetchItems(selectedEvent || undefined)}
          className="text-xs px-3 py-1.5 rounded-lg border border-red-300 text-red-700 hover:bg-red-100 transition-colors shrink-0"
        >
          Retry
        </button>
      </div>
    )
  }

  return (
    <>
      {/* Toolbar */}
      <div className="flex items-center gap-2 flex-wrap mb-3">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search dispatch list…"
          className="flex-1 min-w-0 sm:min-w-[180px]"
        />
        <div className="w-40 shrink-0 sm:w-[12rem]">
          <EventSelect
            value={selectedEvent}
            onChange={(v) => { setSelectedEvent(v); clearSelection() }}
            events={options?.events ?? []}
            placeholder="All Events"
            clearable
          />
        </div>
        {/* Select-all toggle, right of the event filter (both layouts). */}
        <button
          type="button"
          onClick={toggleSelectAll}
          aria-label={allSelected ? "Deselect all" : "Select all"}
          title={allSelected ? "Deselect all" : "Select all"}
          className="inline-flex items-center gap-1.5 shrink-0 rounded-lg border border-cream-border h-[38px] px-3 text-sm text-muted-strong bg-white hover:border-brand hover:text-brand transition-colors"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 11l3 3L22 4" />
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
          </svg>
          {allSelected && <span className="w-1.5 h-1.5 rounded-full bg-brand" />}
        </button>
        <button
          onClick={() => setDispatchModalOpen(true)}
          // Same weight as Select all beside it: adding a batch is one of the tools on
          // this toolbar, not the thing the screen is for. Filled, it read as the
          // page's headline action.
          className="hidden md:inline-flex items-center gap-1.5 h-[38px] px-4 text-sm rounded-lg border border-cream-border bg-white text-muted-strong hover:border-brand hover:text-brand transition-colors"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
          Add Bulk Dispatch
        </button>
      </div>

      {/* Mobile add FAB */}
      <button
        type="button"
        onClick={() => setDispatchModalOpen(true)}
        aria-label="Add bulk dispatch"
        className="md:hidden fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 w-14 h-14 rounded-full bg-brand text-white text-3xl leading-none shadow-lg flex items-center justify-center active:bg-brand/90"
      >
        +
      </button>

      {/* Grouped table (desktop) */}
      <div className="hidden md:block rounded-xl border border-cream-border bg-white overflow-hidden">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="border-b border-cream-border bg-surface-muted/80">
              <th className={`text-left px-4 py-2.5 font-medium text-muted ${TRANSIT_COL.group}`}>Event</th>
              <th className={`text-left px-4 py-2.5 font-medium text-muted ${TRANSIT_COL.store}`}>Store</th>
              <th className="text-left px-4 py-2.5 font-medium text-muted">Product</th>
              <th className={`text-right px-4 py-2.5 font-medium text-muted ${TRANSIT_COL.qty}`}>Qty</th>
              <th className={`px-4 py-2.5 ${TRANSIT_COL.action}`} />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="text-center text-faint py-12 text-sm">
                  No items
                </td>
              </tr>
            )}
            {rows.map((row) => {
              if (row.type === "event-collapsed") {
                return (
                  <tr key={`${row.event}~collapsed`} className="border-b border-cream-border">
                    <td colSpan={5} className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <CollapseBtn collapsed onClick={() => toggleDesktopEvent(row.event)} />
                        <span className="font-medium text-foreground">{row.event}</span>
                        <span className="text-xs text-faint">{row.totalItems} items</span>
                      </div>
                    </td>
                  </tr>
                )
              }

              if (row.type === "store-collapsed") {
                return (
                  <tr key={`${row.event}|${row.store}~collapsed`} className="border-b border-cream-border">
                    {row.showEvent && (
                      <td rowSpan={row.eventRowSpan} className="px-4 py-2.5 align-top border-r border-cream-border">
                        <div className="flex items-center gap-2 pt-0.5">
                          <CollapseBtn collapsed={false} onClick={() => toggleDesktopEvent(row.event)} />
                          <span className="font-medium text-foreground">{row.event}</span>
                        </div>
                      </td>
                    )}
                    <td colSpan={4} className="px-4 py-2.5 bg-surface-muted/40">
                      <div className="flex items-center gap-2">
                        <CollapseBtn collapsed onClick={() => toggleDesktopStore(row.event, row.store)} />
                        <span className="text-muted-strong">{row.store}</span>
                        <span className="text-xs text-faint">{row.totalItems} items</span>
                      </div>
                    </td>
                  </tr>
                )
              }

              return (
                <tr
                  key={rowKey(row.event, row.store, row.item)}
                  className="border-b border-cream-border hover:bg-surface-muted/50 transition-colors"
                >
                  {row.showEvent && (
                    <td rowSpan={row.eventRowSpan} className="px-4 py-2.5 align-top border-r border-cream-border">
                      <div className="flex items-center gap-2 pt-0.5">
                        <CollapseBtn collapsed={false} onClick={() => toggleDesktopEvent(row.event)} />
                        <span className="font-medium text-foreground">{row.event}</span>
                      </div>
                    </td>
                  )}
                  {row.showStore && (
                    <td rowSpan={row.storeRowSpan} className="px-4 py-2.5 align-top border-r border-cream-border">
                      <div className="flex items-center gap-2 pt-0.5">
                        <CollapseBtn collapsed={false} onClick={() => toggleDesktopStore(row.event, row.store)} />
                        <span className="text-muted-strong">{row.store}</span>
                      </div>
                    </td>
                  )}
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      {row.item.totalUnits > 0 && (
                        <input
                          type="checkbox"
                          checked={selected.has(selKey(row.item))}
                          onChange={() => toggleSelect(row.item)}
                          className="w-4 h-4 shrink-0 accent-brand cursor-pointer"
                          aria-label={`Select ${row.item.productName}`}
                        />
                      )}
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-foreground">{row.item.productName}</span>
                        {row.item.stock && <StockIcon reason={row.item.stock.reason} />}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <span className="tabular-nums font-bold text-foreground">{row.item.totalUnits}</span>
                    {row.item.totalUnits < row.item.totalOriginal && (
                      <span className="text-faint font-normal tabular-nums" title="Partially dispatched">
                        {" "}/ {row.item.totalOriginal}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <button
                      onClick={() => (row.item.stock ? setStockMarking(row.item.stock) : setDispatchingItem(row.item))}
                      title="Mark dispatched"
                      className="text-faint hover:text-green-600 transition-colors"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="22" y1="2" x2="11" y2="13" />
                        <polygon points="22 2 15 22 11 13 2 9 22 2" />
                      </svg>
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Grouped cards (mobile) */}
      <div className="md:hidden flex flex-col gap-2.5">
        {grouped.size === 0 && (
          <div className="rounded-xl border border-cream-border bg-white p-8 text-center text-sm text-faint">No items</div>
        )}
        {[...grouped.entries()].map(([event, storeMap]) => {
          const allItems = [...storeMap.values()].flat()
          const eventCollapsed = collapsedEvents.has(event)
          return (
            <div key={event} className="rounded-xl border border-cream-border bg-white overflow-hidden">
              <button type="button" onClick={() => toggleEvent(event)} className="w-full flex items-center gap-2.5 px-4 py-3 border-l-[3px] border-brand text-left">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={`text-faint transition-transform ${eventCollapsed ? "-rotate-90" : ""}`}><path d="m6 9 6 6 6-6" /></svg>
                <span className="font-bold text-sm text-foreground">{event}</span>
                <span className="ml-auto text-xs text-faint">{allItems.length} items</span>
              </button>
              {!eventCollapsed && [...storeMap.entries()].map(([store, storeItems]) => {
                const storeKey = `${event}|${store}`
                const storeCollapsed = collapsedStores.has(storeKey)
                return (
                  <div key={storeKey}>
                    <button type="button" onClick={() => toggleStore(event, store)} className="w-full flex items-center gap-2 px-4 py-2.5 bg-surface-muted/60 border-t border-cream-border text-left">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={`text-faint transition-transform ${storeCollapsed ? "-rotate-90" : ""}`}><path d="m6 9 6 6 6-6" /></svg>
                      <span className="text-xs font-bold text-muted-strong">{store}</span>
                      <span className="ml-auto text-[11px] text-faint">{storeItems.length}</span>
                    </button>
                    {!storeCollapsed && storeItems.map((item) => (
                        <div key={selKey(item)} className="flex items-center gap-3 px-4 py-2.5 border-t border-cream-border">
                          {/* Checkbox gated on remaining > 0, mirroring desktop. */}
                          {item.totalUnits > 0 && (
                            <input
                              type="checkbox"
                              checked={selected.has(selKey(item))}
                              onChange={() => toggleSelect(item)}
                              className="w-5 h-5 shrink-0 accent-brand"
                              aria-label={`Select ${item.productName}`}
                            />
                          )}
                          <div className="flex-1 min-w-0">
                            <div className="text-xs text-foreground">
                              {item.productName}
                              {item.stock && <span className="inline-block align-middle ml-1.5"><StockIcon reason={item.stock.reason} size={14} /></span>}
                            </div>
                            {/* Same badge as desktop — tap to see who ordered. */}
                            <div className="mt-0.5">
                            </div>
                          </div>
                          {/* Match desktop: bold = remaining to dispatch, faded "/ total" only when partially dispatched. */}
                          <div className="text-sm font-bold tabular-nums whitespace-nowrap text-foreground">
                            {item.totalUnits}
                            {item.totalUnits < item.totalOriginal && (
                              <span className="text-faint font-normal" title="Partially dispatched"> / {item.totalOriginal}</span>
                            )}
                          </div>
                          <button type="button" onClick={() => (item.stock ? setStockMarking(item.stock) : setDispatchingItem(item))} aria-label="Mark dispatched" className="w-9 h-9 rounded-lg border border-cream-border text-brand flex items-center justify-center shrink-0 active:bg-green-50 active:text-green-700 active:border-green-200"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg></button>
                        </div>
                    ))}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>

      {stockMarking && (
        <MarkStageModal
          item={stockMarking}
          stage="dispatch"
          onClose={() => setStockMarking(null)}
          onSuccess={() => { setStockMarking(null); handleDispatchedSuccess() }}
        />
      )}

      {dispatchingItem && (
        <DispatchItemModal
          item={dispatchingItem}
          onClose={() => setDispatchingItem(null)}
          onSuccess={() => {
            handleDispatchedSuccess()
            setDispatchingItem(null)
          }}
        />
      )}

      {dispatchModalOpen && (
        <DispatchModal
          onClose={() => setDispatchModalOpen(false)}
          onProcessed={handleDispatchedSuccess}
        />
      )}

      {/* Multi-select action bar */}
      {selected.size > 0 && (
        <SelectionActionBar
          reserveFab
          count={selected.size}
          onClear={clearSelection}
          actions={[
            {
              label: "Dispatched",
              color: "green",
              onClick: () => setConfirmOpen(true),
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ),
            },
            // Offered only when a customer line is ticked: there is nothing to
            // cancel or refund on spare stock.
            ...(selection.customer.length === 0 ? [] : [{
              label: "Cancelled",
              color: "red" as const,
              onClick: () => setCancelOpen(true),
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M15 9l-6 6M9 9l6 6" />
                </svg>
              ),
            }]),
          ]}
        />
      )}

      {confirmOpen && (
        <ConfirmDispatchPanel
          items={selectedItems}
          onClose={() => setConfirmOpen(false)}
          onSuccess={() => { clearSelection(); setConfirmOpen(false); handleDispatchedSuccess() }}
          onPartial={(succeededEvents, succeededStockRows) => {
            setSelected((prev) => {
              const next = new Set(prev)
              for (const key of prev) {
                // A stock key names a row, not a trip: it is unticked by its
                // own save below, never because its trip's orders went through.
                if (isStockKey(key)) continue
                const ev = key.slice(0, key.lastIndexOf("|"))
                if (succeededEvents.includes(ev)) next.delete(key)
              }
              for (const row of succeededStockRows) next.delete(stockSelKey(row))
              return next
            })
            handleDispatchedSuccess()
          }}
        />
      )}

      {cancelOpen && (
        <ConfirmCancelPanel
          items={selection.customer}
          skippedStock={selection.stock.length}
          onClose={() => setCancelOpen(false)}
          onSuccess={() => { clearSelection(); setCancelOpen(false); handleDispatchedSuccess() }}
        />
      )}

    </>
  )
}

// ─── Confirm multi-dispatch panel ───────────────────────────────────────────

function ConfirmDispatchPanel({
  items,
  onClose,
  onSuccess,
  onPartial,
}: {
  items: Row[]
  onClose: () => void
  onSuccess: () => void
  onPartial: (succeededEvents: string[], succeededStockRows: number[]) => void
}) {
  // Qty per selected item, defaulting to its pending units. Keyed by selKey.
  const [qtys, setQtys] = useState<Record<string, string>>(() => {
    const m: Record<string, string> = {}
    for (const it of items) m[selKey(it)] = String(it.totalUnits)
    return m
  })
  const [tracking, setTracking] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<string[]>([])

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  // Shown grouped by event; /api/sheets/dispatch is per-event too.
  const byEvent = useMemo(() => {
    const m = new Map<string, Row[]>()
    for (const it of items) {
      const arr = m.get(it.event) ?? []
      arr.push(it)
      m.set(it.event, arr)
    }
    return m
  }, [items])

  // A stock line cannot be raised above what is pending here. Packing more
  // than the row says was bought is a question — "record N more bought?" — that
  // the line's own popup asks properly; a bulk panel has no room to ask it.
  const qtyOf = (it: Row) => {
    const n = Number(qtys[selKey(it)]) || 0
    return it.stock ? Math.min(n, it.totalUnits) : n
  }
  const anyQty = items.some((it) => qtyOf(it) > 0)
  // Title counts units to be dispatched (sum of the adjustable qtys), not the
  // number of product lines — "2 products × 5+4 units" reads as "9 items".
  const totalQty = items.reduce((s, it) => s + qtyOf(it), 0)

  async function handleSubmit() {
    if (!anyQty || submitting) return
    setSubmitting(true)
    setErrors([])

    // Parted before anything is sent. /api/sheets/dispatch takes a product
    // name and allocates the units to whoever ordered it — a stock line sent
    // there would be handed to customers. Stock saves through its own row.
    const rows = items.filter((it) => qtyOf(it) > 0)
    const { customer, stock } = splitSelection<DispatchListItem>(rows)
    const receipt = tracking.trim()

    const events = [...new Set(customer.map((it) => it.event))]
    const customerSaves = events.map((event) => ({
      label: event,
      run: () =>
        fetch("/api/sheets/dispatch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event,
            items: customer
              .filter((it) => it.event === event)
              .map((it) => ({ item: it.productName, qty: qtyOf(it) })),
            receipt,
          }),
        }),
    }))
    // With the tracking number, so the stock lands on the same box — and the
    // same manifest — as the orders it was packed with.
    const stockSaves = stock.map((st) => ({
      label: st.items,
      run: () =>
        fetch(`/api/sheets/excess-purchase/${st.rowNumber}/dispatch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ qty: Math.min(Number(qtys[stockSelKey(st.rowNumber)]) || 0, st.pending), receipt }),
        }),
    }))

    const saves = [...customerSaves, ...stockSaves]
    const settled = await Promise.allSettled(
      saves.map((sv) =>
        sv.run().then(async (res) => {
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(data.error ?? "failed")
        }),
      ),
    )

    const succeededEvents: string[] = []
    const succeededStockRows: number[] = []
    const failed: string[] = []
    settled.forEach((r, i) => {
      if (r.status === "rejected") {
        failed.push(`${saves[i].label}: ${r.reason instanceof Error ? r.reason.message : "failed"}`)
      } else if (i < customerSaves.length) {
        succeededEvents.push(events[i])
      } else {
        succeededStockRows.push(stock[i - customerSaves.length].rowNumber)
      }
    })

    setSubmitting(false)
    if (failed.length === 0) {
      onSuccess()
    } else {
      setErrors(failed)
      if (succeededEvents.length + succeededStockRows.length > 0) onPartial(succeededEvents, succeededStockRows)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4 py-6" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-xl border border-cream-border w-full max-w-lg flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="px-5 py-4 border-b border-cream-border shrink-0">
          <h3 className="text-sm font-semibold text-foreground">
            Mark {totalQty} item{totalQty === 1 ? "" : "s"} dispatched
          </h3>
          <p className="text-xs text-muted mt-0.5">Adjust quantities if needed, then add one dispatch tracking ref for all of them.</p>
        </div>

        <div className="px-5 py-4 overflow-y-auto min-h-0 flex flex-col gap-4">
          {[...byEvent.entries()].map(([event, evItems]) => (
            <div key={event} className="flex flex-col gap-2">
              <div className="text-xs font-semibold text-muted">{event}</div>
              {evItems.map((it) => {
                const k = selKey(it)
                return (
                  <div key={k} className="flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm text-foreground break-words">
                        {it.productName}
                        {it.stock && <span className="inline-block align-middle ml-1.5"><StockIcon reason={it.stock.reason} size={14} /></span>}
                      </div>
                      {it.store && <div className="text-[11px] text-faint">{it.store}</div>}
                    </div>
                    <input
                      type="number"
                      min="1"
                      max={it.stock ? it.totalUnits : undefined}
                      value={qtys[k] ?? ""}
                      onChange={(e) => setQtys((p) => ({ ...p, [k]: e.target.value }))}
                      className="w-20 shrink-0 border border-cream-border rounded-lg px-2 py-1.5 text-sm text-right bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
                    />
                    <span className="text-[11px] text-faint w-14 shrink-0">/ {it.totalUnits} left</span>
                  </div>
                )
              })}
            </div>
          ))}
        </div>

        <div className="px-5 py-4 border-t border-cream-border shrink-0 flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Dispatch tracking (optional)</span>
            <input
              type="text"
              value={tracking}
              onChange={(e) => setTracking(e.target.value)}
              placeholder="e.g. TRK-001"
              className={INPUT_CLASS}
            />
          </label>
          {errors.length > 0 && (
            <div className="text-xs text-red-600">
              <div className="font-medium">Some of these failed (the others were recorded):</div>
              <ul className="list-disc pl-4">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-3 py-1.5 rounded-lg border border-cream-border text-muted-strong text-sm hover:border-brand hover:text-brand disabled:opacity-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || !anyQty}
              className="px-4 py-1.5 rounded-lg bg-green-600 text-white text-sm font-medium hover:bg-green-700 disabled:opacity-50 transition-colors"
            >
              {submitting ? "Saving…" : "Mark dispatched"}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Confirm multi-cancel panel ─────────────────────────────────────────────

function ConfirmCancelPanel({
  items,
  skippedStock,
  onClose,
  onSuccess,
}: {
  /** Customer lines only — see `selection` in the page. */
  items: CustomerRow[]
  /** How many ticked stock lines were left out, so the panel can say so. */
  skippedStock: number
  onClose: () => void
  onSuccess: () => void
}) {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  const byEvent = useMemo(() => {
    const m = new Map<string, DispatchListItem[]>()
    for (const it of items) {
      const arr = m.get(it.event) ?? []
      arr.push(it)
      m.set(it.event, arr)
    }
    return m
  }, [items])

  const orderIds = useMemo(() => items.flatMap((it) => it.orderIds), [items])

  async function handleSubmit() {
    if (orderIds.length === 0 || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch("/api/sheets/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", orderIds }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? "Failed to cancel")
      onSuccess()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel")
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4 py-6" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-xl border border-cream-border w-full max-w-lg flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="px-5 py-4 border-b border-cream-border shrink-0">
          <h3 className="text-sm font-semibold text-foreground">
            Cancel {items.length} item{items.length === 1 ? "" : "s"}?
          </h3>
          <p className="text-xs text-red-600 mt-0.5">
            Cancels only the un-dispatched units and refunds anyone who paid for them. Already-dispatched units stay. Nothing is added to Inventory. This can&rsquo;t be undone.
          </p>
          {skippedStock > 0 && (
            <p className="text-xs text-muted mt-1">
              {skippedStock} inventory line{skippedStock === 1 ? "" : "s"} left out — nothing to cancel or refund.
            </p>
          )}
        </div>

        <div className="px-5 py-4 overflow-y-auto min-h-0 flex flex-col gap-4">
          {[...byEvent.entries()].map(([event, evItems]) => (
            <div key={event} className="flex flex-col gap-2">
              <div className="text-xs font-semibold text-muted">{event}</div>
              {evItems.map((it) => (
                <div key={selKey(it)} className="flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-foreground break-words">{it.productName}</div>
                    {it.store && <div className="text-[11px] text-faint">{it.store}</div>}
                  </div>
                  <span className="text-[11px] text-faint shrink-0">
                    {it.customerCount} customer{it.customerCount === 1 ? "" : "s"}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>

        <div className="px-5 py-4 border-t border-cream-border shrink-0 flex flex-col gap-3">
          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-3 py-1.5 rounded-lg border border-cream-border text-muted-strong text-sm hover:border-brand hover:text-brand disabled:opacity-50 transition-colors"
            >
              Keep
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || orderIds.length === 0}
              className="px-4 py-1.5 rounded-lg bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-50 transition-colors"
            >
              {submitting ? "Cancelling…" : "Cancel orders"}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Dispatch item modal (single product, per-row action) ──────────────────

function DispatchItemModal({
  item,
  onClose,
  onSuccess,
}: {
  item: CustomerRow
  onClose: () => void
  onSuccess: () => void
}) {
  const [qty, setQty] = useState(String(item.totalUnits))
  const [tracking, setTracking] = useState("")
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const quantity = Math.max(0, Number(qty) || 0)
  // Fills highest-priority customers first (item.orders is already paid →
  // partial → unpaid). Matches the server-side allocation in /api/sheets/dispatch.
  const preview = computeFill(item.orders, quantity)

  async function handleSubmit() {
    if (quantity < 1) return
    setSaving(true)
    setSaveError(null)
    try {
      const res = await fetch("/api/sheets/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: item.event,
          items: [{ item: item.productName, qty: quantity }],
          receipt: tracking.trim(),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? "Failed to mark as dispatched")
      onSuccess()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to mark as dispatched")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl border border-cream-border shadow-xl w-full max-w-sm flex flex-col gap-5 p-6 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-foreground">{item.productName}</div>
            <div className="text-xs text-faint mt-0.5">
              {item.event}{item.store ? ` · ${item.store}` : ""}
            </div>
          </div>
          <button onClick={onClose} className="text-faint hover:text-brand transition-colors shrink-0">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Qty + Dispatch tracking inputs */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted">
              Units to dispatch <span className="text-faint">(remaining: {item.totalUnits})</span>
            </label>
            <input
              type="number"
              min="1"
              max={item.totalUnits}
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); if (e.key === "Escape") onClose() }}
              autoFocus
              className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted">
              Dispatch tracking <span className="text-faint font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={tracking}
              onChange={(e) => setTracking(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); if (e.key === "Escape") onClose() }}
              placeholder="e.g. TRK-001"
              className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
            />
          </div>
        </div>

        {/* Live preview */}
        {quantity > 0 && (
          <div className="flex flex-col gap-2 text-xs">
            {preview.filled.length > 0 && (
              <div>
                <div className="font-medium text-muted mb-1">Will dispatch ({preview.filled.reduce((s, f) => s + f.allocated, 0)} units):</div>
                <div className="flex flex-col gap-0.5 max-h-48 overflow-y-auto pr-0.5">
                  {preview.filled.map((f) => (
                    <div key={f.order.id} className="flex items-center justify-between px-2 py-1 rounded-lg bg-green-50">
                      <span className="text-green-800 truncate">{displayIg(f.order.customer)}</span>
                      <span className="text-green-700 font-medium ml-2 shrink-0 tabular-nums">
                        {f.allocated}×
                        {f.allocated < f.order.pending && (
                          <span className="text-green-600/70 font-normal"> of {f.order.pending}</span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {preview.unfilled.length > 0 && (
              <div>
                <div className="font-medium text-muted mb-1">Stays in list ({preview.unfilled.reduce((s, o) => s + o.pending, 0)} units):</div>
                <div className="flex flex-col gap-0.5 max-h-48 overflow-y-auto pr-0.5">
                  {preview.unfilled.map((o) => (
                    <div key={o.id} className="flex items-center justify-between px-2 py-1 rounded-lg bg-surface-muted">
                      <span className="text-muted truncate">{displayIg(o.customer)}</span>
                      <span className="text-faint font-medium ml-2 shrink-0 tabular-nums">{o.pending}×</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-end gap-2">
          {saveError && <p className="text-xs text-red-500 mr-auto">{saveError}</p>}
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-3 py-1.5 rounded-lg border border-cream-border text-muted-strong text-sm hover:border-brand hover:text-brand disabled:opacity-50 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={saving || quantity < 1}
            className="px-4 py-1.5 rounded-lg text-white text-sm font-medium disabled:opacity-50 transition-colors bg-green-600 hover:bg-green-700"
          >
            {saving ? "Saving…" : "Mark dispatched"}
          </button>
        </div>
      </div>
    </div>
  )
}
