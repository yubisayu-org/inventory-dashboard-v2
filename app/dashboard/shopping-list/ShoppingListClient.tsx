"use client"

import { displayIg, fmt } from "@/lib/format"
import TableSkeleton from "@/components/TableSkeleton"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { PaidStatus, ShoppingListItem, ShoppingListOrder } from "@/lib/db"
import { useSheetOptions } from "@/hooks/useSheetOptions"
import { allocateFifo } from "@/lib/fifo-fill"
import { fetchJson } from "@/lib/api-fetch"
import PurchaseModal from "./PurchaseModal"
import EventSelect from "@/components/EventSelect"
import SearchInput from "@/components/SearchInput"
import SelectionActionBar from "@/components/SelectionActionBar"
import AddPhotosSheet from "@/components/product-photos/AddPhotosSheet"
import PhotoSheet from "@/components/product-photos/PhotoSheet"
import { LinePicture, PhotosToMark, useStoreOrderPhotos } from "@/components/product-photos/StoreOrderPhotos"
import { chatLines } from "@/lib/chat-order-math"

const INPUT_CLASS =
  "border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"

function computeFill(orders: ShoppingListOrder[], quantityBought: number) {
  const { allocations, unallocated, excess } = allocateFifo(orders, (o) => o.pending, quantityBought)
  return {
    filled: allocations.map(({ item, allocated }) => ({ order: item, allocated })),
    unfilled: unallocated,
    excessUnits: excess,
  }
}

// ─── Grouping helpers ───────────────────────────────────────────────────────

function groupItems(items: ShoppingListItem[]) {
  const map = new Map<string, Map<string, ShoppingListItem[]>>()
  for (const item of items) {
    if (!map.has(item.event)) map.set(item.event, new Map())
    const storeMap = map.get(item.event)!
    const key = item.store || "—"
    if (!storeMap.has(key)) storeMap.set(key, [])
    storeMap.get(key)!.push(item)
  }
  return map
}

/** Stable selection key: event + productId (productId repeats across events). */
function selKey(item: Pick<ShoppingListItem, "event" | "productId">): string {
  return `${item.event}|${item.productId}`
}

type RowDescriptor =
  | { type: "event-collapsed"; event: string; totalItems: number }
  | { type: "store-collapsed"; event: string; store: string; totalItems: number; showEvent: boolean; eventRowSpan?: number }
  | { type: "item"; item: ShoppingListItem; event: string; store: string; showEvent: boolean; showStore: boolean; eventRowSpan?: number; storeRowSpan?: number }

function buildRows(
  grouped: Map<string, Map<string, ShoppingListItem[]>>,
  collapsedEvents: Set<string>,
  collapsedStores: Set<string>,
): RowDescriptor[] {
  const rows: RowDescriptor[] = []

  for (const [event, storeMap] of grouped) {
    if (collapsedEvents.has(event)) {
      const totalItems = [...storeMap.values()].reduce((s, arr) => s + arr.length, 0)
      rows.push({ type: "event-collapsed", event, totalItems })
      continue
    }

    // Event rowspan = sum of visible rows per store
    let eventRowSpan = 0
    for (const [store, storeItems] of storeMap) {
      eventRowSpan += collapsedStores.has(`${event}|${store}`) ? 1 : storeItems.length
    }

    let firstStoreOfEvent = true
    for (const [store, storeItems] of storeMap) {
      const storeKey = `${event}|${store}`

      if (collapsedStores.has(storeKey)) {
        rows.push({
          type: "store-collapsed",
          event,
          store,
          totalItems: storeItems.length,
          showEvent: firstStoreOfEvent,
          eventRowSpan: firstStoreOfEvent ? eventRowSpan : undefined,
        })
        firstStoreOfEvent = false
        continue
      }

      storeItems.forEach((item, idx) => {
        const showEvent = firstStoreOfEvent && idx === 0
        rows.push({
          type: "item",
          item,
          event,
          store,
          showEvent,
          showStore: idx === 0,
          eventRowSpan: showEvent ? eventRowSpan : undefined,
          storeRowSpan: idx === 0 ? storeItems.length : undefined,
        })
        if (idx === 0) firstStoreOfEvent = false
      })
    }
  }

  return rows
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

type CustomerBadgeOrder = { customer: string; qty: number; paidStatus: PaidStatus }

const PAID_DOT: Record<PaidStatus, string> = {
  paid:    "bg-green-500",
  partial: "bg-yellow-400",
  unpaid:  "bg-divider",
}
const PAID_LABEL: Record<PaidStatus, string> = {
  paid:    "Paid",
  partial: "Partial",
  unpaid:  "Unpaid",
}
// What marking these units out of stock means for the customer's money, keyed by
// how much they've paid. "paid" → now overpaid, so a refund will materialize;
// "partial" → only refunded if their payment now exceeds the lower invoice;
// "unpaid" → no refund, the invoice just shrinks.
const OOS_OUTCOME: Record<PaidStatus, string> = {
  paid:    "→ refund",
  partial: "→ refund if overpaid",
  unpaid:  "→ owes less",
}

function CustomerBadge({ orders }: { orders: CustomerBadgeOrder[] }) {
  const [open, setOpen] = useState(false)
  const [popupStyle, setPopupStyle] = useState<React.CSSProperties>({})
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)

  const entries = useMemo(() => {
    // Orders sharing a customer also share an (event, customer) pair, so they
    // all carry the same paidStatus — keep the first one we see.
    const map = new Map<string, { qty: number; paidStatus: PaidStatus }>()
    for (const o of orders) {
      const prev = map.get(o.customer)
      map.set(o.customer, {
        qty: (prev?.qty ?? 0) + o.qty,
        paidStatus: prev?.paidStatus ?? o.paidStatus,
      })
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([customer, v]) => ({ customer, qty: v.qty, paidStatus: v.paidStatus }))
  }, [orders])

  const paidCount = entries.filter((e) => e.paidStatus === "paid").length
  const totalCount = entries.length
  const allPaid = totalCount > 0 && paidCount === totalCount

  useEffect(() => {
    if (!open) return
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node
      if (!triggerRef.current?.contains(target) && !popupRef.current?.contains(target)) {
        setOpen(false)
      }
    }
    function onScroll(e: Event) {
      // Ignore scrolls inside the popup itself
      if (popupRef.current?.contains(e.target as Node)) return
      setOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    window.addEventListener("scroll", onScroll, true)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      window.removeEventListener("scroll", onScroll, true)
    }
  }, [open])

  function handleToggle() {
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect()
      const POPUP_HEIGHT = 260
      const spaceBelow = window.innerHeight - rect.bottom
      const flipUp = spaceBelow < POPUP_HEIGHT && rect.top > POPUP_HEIGHT
      setPopupStyle({
        position: "fixed",
        top: flipUp ? rect.top - POPUP_HEIGHT - 4 : rect.bottom + 4,
        left: rect.left,
        minWidth: 200,
      })
    }
    setOpen((o) => !o)
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggle}
        title={allPaid ? "All customers paid" : `${paidCount} of ${totalCount} paid`}
        className="inline-flex items-baseline gap-1 text-faint hover:text-brand transition-colors cursor-pointer"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="self-center">
          <circle cx="12" cy="8" r="4" /><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
        </svg>
        <span className="text-xs tabular-nums">{totalCount}</span>
      </button>
      {open && (
        <div
          ref={popupRef}
          style={popupStyle}
          className="z-50 max-h-64 overflow-y-auto rounded-lg border border-cream-border bg-white shadow-lg py-1"
        >
          {entries.map((e) => (
            <div
              key={e.customer}
              className="flex items-center justify-between gap-3 px-3 py-1 text-xs hover:bg-surface-muted whitespace-nowrap"
            >
              <span className="flex items-center gap-2 min-w-0">
                <span
                  className={`inline-block w-2 h-2 rounded-full shrink-0 ${PAID_DOT[e.paidStatus]}`}
                  title={PAID_LABEL[e.paidStatus]}
                  aria-label={PAID_LABEL[e.paidStatus]}
                />
                <span className="text-foreground truncate">{displayIg(e.customer)}</span>
              </span>
              <span className="text-muted tabular-nums shrink-0">{e.qty}×</span>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

// ─── Main component ─────────────────────────────────────────────────────────

/** The event filter is the list's own unless both props are given, when the parent holds it. */
export default function ShoppingListClient({ selectedEvent: givenEvent, onSelectedEventChange }: {
  selectedEvent?: string
  onSelectedEventChange?: (event: string) => void
} = {}) {
  const options = useSheetOptions()
  const [items, setItems] = useState<ShoppingListItem[]>([])
  const [excessByItem, setExcessByItem] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [ownEvent, setOwnEvent] = useState("")
  const selectedEvent = givenEvent ?? ownEvent
  const [search, setSearch] = useState("")
  const [buyingItem, setBuyingItem] = useState<ShoppingListItem | null>(null)
  const [applyingExcessItem, setApplyingExcessItem] = useState<ShoppingListItem | null>(null)
  const [purchaseOpen, setPurchaseOpen] = useState(false)
  const [collapsedEvents, setCollapsedEvents] = useState<Set<string>>(new Set())
  const [collapsedStores, setCollapsedStores] = useState<Set<string>>(new Set())
  // Desktop's own collapse state — separate from the mobile cards' above, which start
  // every store collapsed. Desktop stays fully expanded by default (never seeded), since
  // a spreadsheet-style table reads better open than the phone card list does.
  const [collapsedDesktopEvents, setCollapsedDesktopEvents] = useState<Set<string>>(new Set())
  const [collapsedDesktopStores, setCollapsedDesktopStores] = useState<Set<string>>(new Set())
  // Multi-select for marking several items purchased under one shared receipt.
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [oosConfirmOpen, setOosConfirmOpen] = useState(false)
  const { marks, withSeller, toMark, reloadMarks, reloadStorePhotos, reloadWithSeller } = useStoreOrderPhotos()
  const [addingPhotos, setAddingPhotos] = useState(false)
  const [listingToMark, setListingToMark] = useState(false)
  const [openPhoto, setOpenPhoto] = useState<{ id: number; event: string } | null>(null)
  // Lines marked on a Chat Order photo are listed in that tab. Here they are left out until
  // she asks for them, as when a seller is short and the piece is bought in a store instead.
  // While the marks are loading, or if they cannot be loaded, nothing is known to be one,
  // so every line is listed.
  const [showChat, setShowChat] = useState(false)

  const fetchItems = useCallback((event?: string, silent = false) => {
    if (!silent) setLoading(true)
    setError("")
    const url = event
      ? `/api/sheets/shopping-list?event=${encodeURIComponent(event)}`
      : "/api/sheets/shopping-list"
    fetchJson<{ items: ShoppingListItem[]; excessByItem?: Record<string, number> }>(url)
      .then((data) => {
        const items = data.items ?? []
        setItems(items)
        setExcessByItem(data.excessByItem ?? {})
        // Stores start collapsed (event headers + store headers visible, items
        // hidden). Only on an explicit load — a silent post-mutation refresh
        // leaves whatever the user has expanded alone.
        if (!silent) {
          setCollapsedStores(new Set(items.map((i) => `${i.event}|${i.store || "—"}`)))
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
  function handleBoughtSuccess() {
    fetchItems(selectedEvent || undefined, true)
    void reloadWithSeller()
  }

  // Whether something was saved in the photo sheet that the list has not been loaded since.
  const photoChanged = useRef(false)

  /** The list too when something was saved, since a seller's answer marks pieces as bought. */
  function refreshAfterPhoto() {
    void reloadMarks()
    void reloadStorePhotos()
    void reloadWithSeller()
    if (!photoChanged.current) return
    photoChanged.current = false
    fetchItems(selectedEvent || undefined, true)
  }

  // The sheet can report a change just after it closed, when she may be on another trip
  // already. Through this it always reaches the refresh for the trip that is showing.
  const afterPhoto = useRef({ isOpen: false, refresh: refreshAfterPhoto })
  useEffect(() => { afterPhoto.current = { isOpen: openPhoto !== null, refresh: refreshAfterPhoto } })

  // While the sheet is open the list waits: a refresh that failed would replace the page,
  // and the sheet with it.
  function handlePhotoChanged() {
    photoChanged.current = true
    if (!afterPhoto.current.isOpen) afterPhoto.current.refresh()
  }

  // Resolve selected keys back to live items (off `items`, not `filteredItems`,
  // so a search-hidden selection still submits). Drops anything no longer pending.
  const selectedItems = useMemo(
    () => items.filter((i) => selected.has(selKey(i))),
    [items, selected],
  )

  function toggleSelect(item: ShoppingListItem) {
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

  const chatItems = useMemo(() => chatLines(items, marks), [items, marks])
  const listedItems = useMemo(() => {
    if (showChat || chatItems.length === 0) return items
    const chat = new Set(chatItems)
    return items.filter((i) => !chat.has(i))
  }, [items, chatItems, showChat])

  // Nothing she cannot see is bought by a bulk action: a line that leaves the list, because
  // the switch was turned off or it was just marked on a Chat Order photo, leaves the selection.
  // Not while she is confirming a bulk action, though: the lines she is looking at there would
  // vanish from under her, so they leave once that is closed.
  useEffect(() => {
    if (showChat || chatItems.length === 0 || confirmOpen || oosConfirmOpen) return
    const hidden = new Set(chatItems.map(selKey))
    setSelected((prev) => ([...prev].some((k) => hidden.has(k)) ? new Set([...prev].filter((k) => !hidden.has(k))) : prev))
  }, [chatItems, showChat, confirmOpen, oosConfirmOpen])

  const searched = useCallback((from: ShoppingListItem[]) => {
    if (!search.trim()) return from
    const q = search.toLowerCase()
    return from.filter(
      (i) =>
        i.productName.toLowerCase().includes(q) ||
        i.event.toLowerCase().includes(q) ||
        (i.store ?? "").toLowerCase().includes(q),
    )
  }, [search])

  const filteredItems = useMemo(() => searched(listedItems), [searched, listedItems])
  // A name she searches for is never simply missing: the lines it matches in Chat Order are counted.
  const chatMatches = useMemo(
    () => (showChat || !search.trim() ? 0 : searched(chatItems).length),
    [showChat, search, searched, chatItems],
  )
  // "No items" would be untrue when the only lines are the ones left out.
  const emptyText = !showChat && !search.trim() && chatItems.length > 0
    ? "Nothing to buy in a store. The rest is in Chat Order."
    : "No items"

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
          placeholder="Search shopping list…"
          className="flex-1 min-w-0 sm:min-w-[180px]"
        />
        <div className="w-40 shrink-0 sm:w-[12rem]">
          <EventSelect
            value={selectedEvent}
            onChange={(v) => { setOwnEvent(v); onSelectedEventChange?.(v); clearSelection() }}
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
          onClick={() => setPurchaseOpen(true)}
          // Same weight as Select all beside it: adding a batch is one of the tools on
          // this toolbar, not the thing the screen is for. Filled, it read as the
          // page's headline action.
          className="hidden md:inline-flex items-center gap-1.5 h-[38px] px-4 text-sm rounded-lg border border-cream-border bg-white text-muted-strong hover:border-brand hover:text-brand transition-colors"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
          Add Bulk Purchase
        </button>
        {/* A row of its own on a phone, where it would squeeze the search box to nothing. */}
        <div className="flex items-center gap-3 basis-full sm:basis-auto">
          <button
            type="button"
            onClick={() => setAddingPhotos(true)}
            className="inline-flex items-center shrink-0 h-11 md:h-[38px] px-4 text-sm rounded-lg border border-cream-border bg-white text-muted-strong hover:border-brand hover:text-brand transition-colors"
          >
            Add photos
          </button>
          {toMark.length > 0 && (
            <button
              type="button"
              aria-expanded={listingToMark}
              onClick={() => setListingToMark((open) => !open)}
              className="min-h-11 md:min-h-0 text-sm text-brand hover:underline"
            >
              {toMark.length} photo{toMark.length === 1 ? "" : "s"} to mark
            </button>
          )}
          {chatItems.length > 0 && (
            <label className="inline-flex items-center gap-2 min-h-11 md:min-h-0 text-sm text-muted-strong cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showChat}
                onChange={(e) => setShowChat(e.target.checked)}
                className="w-5 h-5 md:w-4 md:h-4 shrink-0 accent-brand cursor-pointer"
              />
              <span>Show Chat Order items <span className="tabular-nums">({chatItems.length})</span></span>
            </label>
          )}
        </div>
      </div>

      {chatMatches > 0 && (
        <p role="status" className="mb-3 text-sm text-muted-strong">
          {chatMatches} matching item{chatMatches === 1 ? " is" : "s are"} in Chat Order.{" "}
          <button type="button" onClick={() => setShowChat(true)} className="min-h-11 md:min-h-0 text-brand hover:underline">
            Show
          </button>
        </p>
      )}

      {listingToMark && toMark.length > 0 && (
        <PhotosToMark photos={toMark} onOpen={(id) => setOpenPhoto({ id, event: selectedEvent })} />
      )}

      {/* Mobile add FAB */}
      <button
        type="button"
        onClick={() => setPurchaseOpen(true)}
        aria-label="Add bulk purchase"
        className="md:hidden fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 w-14 h-14 rounded-full bg-brand text-white text-3xl leading-none shadow-lg flex items-center justify-center active:bg-brand/90"
      >
        +
      </button>

      {/* Grouped table (desktop) */}
      <div className="hidden md:block rounded-xl border border-cream-border bg-white overflow-hidden">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="border-b border-cream-border bg-surface-muted/80">
              <th className="text-left px-4 py-2.5 font-medium text-muted w-44">Event</th>
              <th className="text-left px-4 py-2.5 font-medium text-muted w-36">Store</th>
              <th className="text-left px-4 py-2.5 font-medium text-muted">Product</th>
              <th className="text-right px-4 py-2.5 font-medium text-muted w-14">Qty</th>
              <th className="px-4 py-2.5 w-10" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="text-center text-faint py-12 text-sm">
                  {emptyText}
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
                  key={`${row.event}|${row.store}|${row.item.productId}`}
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
                      {marks[row.item.productId] && (
                        <LinePicture
                          productId={row.item.productId}
                          name={row.item.productName}
                          mark={marks[row.item.productId]}
                          onOpen={() => setOpenPhoto({ id: marks[row.item.productId].photoId, event: row.item.event })}
                        />
                      )}
                      <div className="flex items-baseline gap-1.5 min-w-0 flex-wrap">
                        <span className="text-foreground">{row.item.productName}</span>
                        <span className="flex items-center gap-1.5 text-xs text-faint tabular-nums">
                          <CustomerBadge
                            orders={row.item.orders.map((o) => ({
                              customer: o.customer,
                              qty: o.pending,
                              paidStatus: o.paidStatus,
                            }))}
                          />
                          {" · "}Rp {fmt(row.item.price)}
                          {row.item.valas > 0 && ` · ${row.item.currency} ${fmt(row.item.valas)}`}
                        </span>
                        {withSeller(row.item) > 0 && (
                          <span className="text-xs text-faint font-normal tabular-nums">{withSeller(row.item)} with seller</span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <span className="tabular-nums font-bold text-foreground">{row.item.totalUnits}</span>
                    {row.item.totalUnits < row.item.totalOriginal && (
                      <span className="text-faint font-normal tabular-nums" title="Partially bought">
                        {" "}/ {row.item.totalOriginal}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center justify-end gap-2">
                      {(excessByItem[row.item.productName] ?? 0) > 0 && (
                        <button
                          onClick={() => setApplyingExcessItem(row.item)}
                          title="Apply excess"
                          className="text-faint hover:text-brand transition-colors"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                            <path d="m9 11 3 3L22 4" />
                          </svg>
                        </button>
                      )}
                      <button
                        onClick={() => setBuyingItem(row.item)}
                        title="Mark purchased"
                        className="text-faint hover:text-green-600 transition-colors"
                      >
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" />
                          <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
                        </svg>
                      </button>
                    </div>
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
          <div className="rounded-xl border border-cream-border bg-white p-8 text-center text-sm text-faint">{emptyText}</div>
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
                        <div key={item.productId} className="flex items-center gap-3 px-4 py-2.5 border-t border-cream-border">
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
                          {marks[item.productId] && (
                            <LinePicture
                              productId={item.productId}
                              name={item.productName}
                              mark={marks[item.productId]}
                              onOpen={() => setOpenPhoto({ id: marks[item.productId].photoId, event: item.event })}
                            />
                          )}
                          <div className="flex-1 min-w-0">
                            <div className="text-xs text-foreground">{item.productName}</div>
                            {/* Same badge as desktop — tap to see who ordered. */}
                            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-faint tabular-nums">
                              <CustomerBadge
                                orders={item.orders.map((o) => ({
                                  customer: o.customer,
                                  qty: o.pending,
                                  paidStatus: o.paidStatus,
                                }))}
                              />
                              {" · "}Rp {fmt(item.price)}
                              {item.valas > 0 && ` · ${item.currency} ${fmt(item.valas)}`}
                            </div>
                            {withSeller(item) > 0 && (
                              <div className="text-[11px] text-faint font-normal tabular-nums">{withSeller(item)} with seller</div>
                            )}
                          </div>
                          {/* Match desktop: bold = remaining to buy, faded "/ total" only when partially bought. */}
                          <div className="text-sm font-bold tabular-nums whitespace-nowrap text-foreground">
                            {item.totalUnits}
                            {item.totalUnits < item.totalOriginal && (
                              <span className="text-faint font-normal" title="Partially bought"> / {item.totalOriginal}</span>
                            )}
                          </div>
                          {(excessByItem[item.productName] ?? 0) > 0 && (
                            <button type="button" onClick={() => setApplyingExcessItem(item)} aria-label="Apply excess" className="w-9 h-9 rounded-lg border border-cream-border text-brand flex items-center justify-center shrink-0 active:bg-blue-50 active:text-blue-700 active:border-blue-200"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><path d="m9 11 3 3L22 4" /></svg></button>
                          )}
                          <button type="button" onClick={() => setBuyingItem(item)} aria-label="Mark purchased" className="w-9 h-9 rounded-lg border border-cream-border text-brand flex items-center justify-center shrink-0 active:bg-green-50 active:text-green-700 active:border-green-200"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" /><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" /></svg></button>
                        </div>
                    ))}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>

      {buyingItem && (
        <BuyModal
          item={buyingItem}
          onClose={() => setBuyingItem(null)}
          onSuccess={() => {
            handleBoughtSuccess()
            setBuyingItem(null)
          }}
        />
      )}

      {applyingExcessItem && (
        <ApplyShoppingExcessModal
          item={applyingExcessItem}
          available={excessByItem[applyingExcessItem.productName] ?? 0}
          onClose={() => setApplyingExcessItem(null)}
          onSuccess={() => {
            handleBoughtSuccess()
            setApplyingExcessItem(null)
          }}
        />
      )}

      {purchaseOpen && (
        <PurchaseModal
          onClose={() => setPurchaseOpen(false)}
          onProcessed={handleBoughtSuccess}
        />
      )}

      {addingPhotos && (
        // It closes itself once every photo is up, and stays open for the ones that failed.
        <AddPhotosSheet label="store" onAdded={() => void reloadStorePhotos()} onClose={() => setAddingPhotos(false)} />
      )}
      {openPhoto && (
        <PhotoSheet
          key={openPhoto.id}
          photoId={openPhoto.id}
          event={openPhoto.event}
          placingProductId={null}
          onChanged={handlePhotoChanged}
          onClose={() => { setOpenPhoto(null); refreshAfterPhoto() }}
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
              label: "Purchased",
              color: "green",
              onClick: () => setConfirmOpen(true),
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ),
            },
            {
              label: "Sold Out",
              color: "red",
              onClick: () => setOosConfirmOpen(true),
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              ),
            },
          ]}
        />
      )}

      {confirmOpen && (
        <ConfirmPurchasePanel
          items={selectedItems}
          onClose={() => setConfirmOpen(false)}
          onSuccess={() => { clearSelection(); setConfirmOpen(false); handleBoughtSuccess() }}
          onPartial={(succeeded) => {
            setSelected((prev) => {
              const next = new Set(prev)
              for (const key of prev) {
                const ev = key.slice(0, key.lastIndexOf("|"))
                if (succeeded.includes(ev)) next.delete(key)
              }
              return next
            })
            handleBoughtSuccess()
          }}
        />
      )}

      {oosConfirmOpen && (
        <ConfirmOutOfStockPanel
          items={selectedItems}
          onClose={() => setOosConfirmOpen(false)}
          onSuccess={() => { clearSelection(); setOosConfirmOpen(false); handleBoughtSuccess() }}
          onPartial={(succeededKeys) => {
            setSelected((prev) => {
              const next = new Set(prev)
              for (const key of succeededKeys) next.delete(key)
              return next
            })
            handleBoughtSuccess()
          }}
        />
      )}
    </>
  )
}

// ─── Confirm multi-purchase panel ────────────────────────────────────────────

function ConfirmPurchasePanel({
  items,
  onClose,
  onSuccess,
  onPartial,
}: {
  items: ShoppingListItem[]
  onClose: () => void
  onSuccess: () => void
  onPartial: (succeededEvents: string[]) => void
}) {
  // Qty per selected item, defaulting to its pending units. Keyed by selKey.
  const [qtys, setQtys] = useState<Record<string, string>>(() => {
    const m: Record<string, string> = {}
    for (const it of items) m[selKey(it)] = String(it.totalUnits)
    return m
  })
  const [receipt, setReceipt] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<string[]>([])

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  // /api/sheets/purchasing is per-event, so group the selection by event.
  const byEvent = useMemo(() => {
    const m = new Map<string, ShoppingListItem[]>()
    for (const it of items) {
      const arr = m.get(it.event) ?? []
      arr.push(it)
      m.set(it.event, arr)
    }
    return m
  }, [items])

  const anyQty = items.some((it) => (Number(qtys[selKey(it)]) || 0) > 0)
  // Title counts units to be purchased (sum of the adjustable qtys), not the
  // number of product lines — "2 products × 5+4 units" reads as "9 items".
  const totalQty = items.reduce((s, it) => s + (Number(qtys[selKey(it)]) || 0), 0)

  async function handleSubmit() {
    if (!anyQty || submitting) return
    setSubmitting(true)
    setErrors([])

    const payloads = [...byEvent.entries()]
      .map(([event, evItems]) => ({
        event,
        items: evItems
          .map((it) => ({ item: it.productName, qty: Number(qtys[selKey(it)]) || 0 }))
          .filter((l) => l.qty > 0),
      }))
      .filter((p) => p.items.length > 0)

    const settled = await Promise.allSettled(
      payloads.map((p) =>
        fetch("/api/sheets/purchasing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event: p.event, items: p.items, receipt: receipt.trim() }),
        }).then(async (res) => {
          const data = await res.json()
          if (!res.ok) throw new Error(data.error ?? `Failed for ${p.event}`)
          return p.event
        }),
      ),
    )

    const succeeded: string[] = []
    const failed: string[] = []
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") succeeded.push(payloads[i].event)
      else failed.push(`${payloads[i].event}: ${r.reason instanceof Error ? r.reason.message : "failed"}`)
    })

    setSubmitting(false)
    if (failed.length === 0) {
      onSuccess()
    } else {
      setErrors(failed)
      if (succeeded.length > 0) onPartial(succeeded)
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
            Mark {totalQty} item{totalQty === 1 ? "" : "s"} purchased
          </h3>
          <p className="text-xs text-muted mt-0.5">Adjust quantities if needed, then add one receipt for all of them.</p>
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
                      <div className="text-sm text-foreground break-words">{it.productName}</div>
                      {it.store && <div className="text-[11px] text-faint">{it.store}</div>}
                    </div>
                    <input
                      type="number"
                      min="1"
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
            <span className="text-xs font-medium text-muted">Receipt (optional)</span>
            <input
              type="text"
              value={receipt}
              onChange={(e) => setReceipt(e.target.value)}
              placeholder="e.g. INV-001"
              className={INPUT_CLASS}
            />
          </label>
          {errors.length > 0 && (
            <div className="text-xs text-red-600">
              <div className="font-medium">Some events failed (others were recorded):</div>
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
              {submitting ? "Saving…" : "Mark purchased"}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Confirm multi out-of-stock panel ───────────────────────────────────────

function ConfirmOutOfStockPanel({
  items,
  onClose,
  onSuccess,
  onPartial,
}: {
  items: ShoppingListItem[]
  onClose: () => void
  onSuccess: () => void
  onPartial: (succeededKeys: string[]) => void
}) {
  // Qty per selected item, defaulting to its pending units. Keyed by selKey.
  const [qtys, setQtys] = useState<Record<string, string>>(() => {
    const m: Record<string, string> = {}
    for (const it of items) m[selKey(it)] = String(it.totalUnits)
    return m
  })
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<string[]>([])

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  const anyQty = items.some((it) => (Number(qtys[selKey(it)]) || 0) > 0)
  const totalQty = items.reduce((s, it) => s + (Number(qtys[selKey(it)]) || 0), 0)

  // /api/sheets/shopping-list's out_of_stock action is per-item (unlike buy's
  // per-event batch /api/sheets/purchasing), so fire one request per item.
  async function handleSubmit() {
    if (!anyQty || submitting) return
    setSubmitting(true)
    setErrors([])

    const targets = items.filter((it) => (Number(qtys[selKey(it)]) || 0) > 0)
    const settled = await Promise.allSettled(
      targets.map((it) =>
        fetch("/api/sheets/shopping-list", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "out_of_stock",
            event: it.event,
            productId: it.productId,
            quantityOutOfStock: Number(qtys[selKey(it)]) || 0,
          }),
        }).then(async (res) => {
          const data = await res.json()
          if (!res.ok) throw new Error(data.error ?? `Failed for ${it.productName}`)
          return selKey(it)
        }),
      ),
    )

    const succeeded: string[] = []
    const failed: string[] = []
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") succeeded.push(r.value)
      else failed.push(`${targets[i].productName}: ${r.reason instanceof Error ? r.reason.message : "failed"}`)
    })

    setSubmitting(false)
    if (failed.length === 0) {
      onSuccess()
    } else {
      setErrors(failed)
      if (succeeded.length > 0) onPartial(succeeded)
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
            Mark {totalQty} item{totalQty === 1 ? "" : "s"} out of stock
          </h3>
          <p className="text-xs text-muted mt-0.5">Adjust quantities if needed. Affected pending orders are refunded if paid.</p>
        </div>

        <div className="px-5 py-4 overflow-y-auto min-h-0 flex flex-col gap-3">
          {items.map((it) => {
            const k = selKey(it)
            return (
              <div key={k} className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-foreground break-words">{it.productName}</div>
                  <div className="text-[11px] text-faint">{it.event}{it.store ? ` · ${it.store}` : ""}</div>
                </div>
                <input
                  type="number"
                  min="1"
                  value={qtys[k] ?? ""}
                  onChange={(e) => setQtys((p) => ({ ...p, [k]: e.target.value }))}
                  className="w-20 shrink-0 border border-cream-border rounded-lg px-2 py-1.5 text-sm text-right bg-white focus:outline-none focus:ring-2 focus:ring-red-300 focus:border-red-400 transition-colors"
                />
                <span className="text-[11px] text-faint w-14 shrink-0">/ {it.totalUnits} left</span>
              </div>
            )
          })}
        </div>

        <div className="px-5 py-4 border-t border-cream-border shrink-0 flex flex-col gap-3">
          {errors.length > 0 && (
            <div className="text-xs text-red-600">
              <div className="font-medium">Some items failed (others were recorded):</div>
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
              className="px-4 py-1.5 rounded-lg bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-50 transition-colors"
            >
              {submitting ? "Saving…" : "Mark sold out"}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Buy Modal ─────────────────────────────────────────────────────────────

function BuyModal({
  item,
  onClose,
  onSuccess,
}: {
  item: ShoppingListItem
  onClose: () => void
  onSuccess: () => void
}) {
  // "buy" = normal purchase; "oos" = supplier is out of stock, so FIFO-reduce
  // the pending order quantities (a refund auto-materializes for paid customers).
  const [mode, setMode] = useState<"buy" | "oos">("buy")
  const [qty, setQty] = useState(String(item.totalUnits))
  const [receipt, setReceipt] = useState("")
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  /**
   * Which lines she has chosen herself, once she has touched any of them.
   *
   * Null means the automatic pick, which is what nearly every shortage wants.
   * The one it cannot answer is the one that takes a week: she asks five people
   * whether they want a swap or their money back, three say refund on Tuesday
   * and the others go quiet, and only those three lines should come off.
   */
  const [chosen, setChosen] = useState<Record<number, number> | null>(null)

  const quantity = Math.max(0, Number(qty) || 0)
  const isOos = mode === "oos"
  // Buying fills highest-priority customers first (item.orders is already paid →
  // partial → unpaid). Out of stock is the mirror: cancel lowest-priority first,
  // so walk the same list reversed. Matches markProductBought / markProductOutOfStock.
  const oosOrder = useMemo(() => [...item.orders].reverse(), [item.orders])
  const preview = computeFill(isOos ? oosOrder : item.orders, quantity)

  // The automatic pick, as a map, so choosing starts from what she was shown
  // rather than from an empty list.
  const autoPicks = useMemo(() => {
    const m: Record<number, number> = {}
    for (const f of computeFill(oosOrder, quantity).filled) m[f.order.id] = f.allocated
    return m
  }, [oosOrder, quantity])

  const picks = chosen ?? autoPicks
  const pickedUnits = Object.values(picks).reduce((n, u) => n + u, 0)
  // What the button will actually do. Automatic follows the number she typed;
  // chosen follows the lines, and the number follows them.
  const oosUnits = chosen ? pickedUnits : Math.min(quantity, item.totalUnits)

  function setPick(orderId: number, units: number) {
    const next = { ...picks }
    if (units <= 0) delete next[orderId]
    else next[orderId] = units
    setChosen(next)
  }

  async function handleSubmit() {
    if (isOos ? oosUnits < 1 : quantity < 1) return
    setSaving(true)
    setSaveError(null)
    try {
      const body = isOos
        ? {
            action: "out_of_stock",
            event: item.event,
            productId: item.productId,
            quantityOutOfStock: oosUnits,
            // Absent unless she picked: the server keeps its own arithmetic for
            // the ordinary case, and does exactly as told for the other.
            ...(chosen ? { allocations: Object.entries(chosen).map(([id, units]) => ({ orderId: Number(id), units })) } : {}),
          }
        : {
            event: item.event,
            productId: item.productId,
            productName: item.productName,
            quantityBought: quantity,
            receipt: receipt.trim(),
          }
      const res = await fetch("/api/sheets/shopping-list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? (isOos ? "Failed to mark out of stock" : "Failed to mark as bought"))
      onSuccess()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : (isOos ? "Failed to mark out of stock" : "Failed to mark as bought"))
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

        {/* Availability tabs */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted">Item availability</span>
          <div className="flex rounded-lg border border-cream-border overflow-hidden text-xs">
            {([
              ["buy", "In stock"],
              ["oos", "Out of stock"],
            ] as const).map(([m, label]) => {
              const active = mode === m
              const activeCls = m === "buy" ? "bg-green-600 text-white" : "bg-red-600 text-white"
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => { setMode(m); setSaveError(null) }}
                  className={`flex-1 px-2 py-1.5 transition-colors ${active ? `${activeCls} font-medium` : "bg-white text-muted-strong hover:bg-cream"}`}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>

        {/* Qty + Receipt inputs */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted">
              {isOos ? "Units out of stock" : "Units bought"} <span className="text-faint">(remaining: {item.totalUnits})</span>
            </label>
            {/* Once she has chosen the lines herself, the lines are the figure:
                a second number that could disagree with them is a question
                nobody can answer. */}
            <input
              type="number"
              min="1"
              max={isOos ? item.totalUnits : undefined}
              value={isOos && chosen ? String(pickedUnits) : qty}
              readOnly={Boolean(isOos && chosen)}
              onChange={(e) => setQty(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); if (e.key === "Escape") onClose() }}
              autoFocus
              className={`border border-cream-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors ${
                isOos && chosen ? "bg-surface-muted text-muted" : "bg-white"
              }`}
            />
          </div>
          {!isOos && (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted">
                Receipt <span className="text-faint font-normal">(optional)</span>
              </label>
              <input
                type="text"
                value={receipt}
                onChange={(e) => setReceipt(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); if (e.key === "Escape") onClose() }}
                placeholder="e.g. INV-001"
                className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
              />
            </div>
          )}
        </div>

        {/* Live preview — buy */}
        {!isOos && quantity > 0 && (
          <div className="flex flex-col gap-2 text-xs">
            {preview.filled.length > 0 && (
              <div>
                <div className="font-medium text-muted mb-1">Will buy ({preview.filled.reduce((s, f) => s + f.allocated, 0)} units):</div>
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

            {preview.excessUnits > 0 && (
              <div className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-amber-50 border border-amber-200">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-amber-600 shrink-0">
                  <path d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                </svg>
                <span className="text-amber-700 font-medium">{preview.excessUnits} excess units → will be added to Inventory</span>
              </div>
            )}
          </div>
        )}

        {/* Live preview — out of stock. Every line she is waiting on, in the
            order the automatic pick would take them, with what each one loses
            hers to change. Two lists became one: "will cancel" and "stays"
            were the same customers sorted by an answer she cannot edit, and
            moving somebody across meant re-typing the quantity until the
            arithmetic happened to land on them. */}
        {isOos && (quantity > 0 || chosen) && (
          <div className="flex flex-col gap-2 text-xs">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium text-muted">
                Will cancel ({oosUnits} unit{oosUnits === 1 ? "" : "s"}):
              </span>
              {chosen && (
                <button
                  type="button"
                  onClick={() => setChosen(null)}
                  className="text-[11px] text-brand hover:underline"
                >
                  Back to automatic
                </button>
              )}
            </div>

            <div className="flex flex-col gap-0.5 max-h-56 overflow-y-auto pr-0.5">
              {oosOrder.map((o) => {
                const taken = picks[o.id] ?? 0
                const on = taken > 0
                return (
                  <div
                    key={o.id}
                    className={`flex items-center justify-between gap-2 px-2 py-1 rounded-lg ${on ? "bg-red-50" : "bg-surface-muted"}`}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`inline-block w-2 h-2 rounded-full shrink-0 ${PAID_DOT[o.paidStatus]}`}
                        title={PAID_LABEL[o.paidStatus]}
                      />
                      <span className={`truncate ${on ? "text-red-800" : "text-muted"}`}>{displayIg(o.customer)}</span>
                      {on && <span className="text-[10px] text-muted shrink-0">{OOS_OUTCOME[o.paidStatus]}</span>}
                    </span>
                    <span className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label={`One unit fewer for ${displayIg(o.customer)}`}
                        disabled={taken <= 0}
                        onClick={() => setPick(o.id, taken - 1)}
                        className="w-5 h-5 grid place-items-center rounded border border-cream-border text-muted-strong hover:border-brand hover:text-brand disabled:opacity-30 disabled:hover:border-cream-border transition-colors"
                      >
                        −
                      </button>
                      <span className={`w-11 text-center tabular-nums font-medium ${on ? "text-red-700" : "text-faint"}`}>
                        {taken}<span className="text-faint font-normal"> / {o.pending}</span>
                      </span>
                      <button
                        type="button"
                        aria-label={`One unit more for ${displayIg(o.customer)}`}
                        disabled={taken >= o.pending}
                        onClick={() => setPick(o.id, taken + 1)}
                        className="w-5 h-5 grid place-items-center rounded border border-cream-border text-muted-strong hover:border-brand hover:text-brand disabled:opacity-30 disabled:hover:border-cream-border transition-colors"
                      >
                        +
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>

            <p className="text-[11px] text-faint">
              {chosen
                ? "These lines, and no others. "
                : "Unpaid customers first, newest order first — change any line to choose them yourself. "}
              The units come off each customer&rsquo;s order and invoice. Customers who already paid are refunded only the amount they&rsquo;ve overpaid (on the Refunds page); unpaid customers simply owe less.
            </p>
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
            disabled={saving || (isOos ? oosUnits < 1 : quantity < 1)}
            className={`px-4 py-1.5 rounded-lg text-white text-sm font-medium disabled:opacity-50 transition-colors ${isOos ? "bg-red-600 hover:bg-red-700" : "bg-green-600 hover:bg-green-700"}`}
          >
            {saving ? "Saving…" : isOos ? "Mark sold out" : "Mark purchased"}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Apply excess (from the Shopping List side) ─────────────────────────────
//
// Mirror of the Inventory page's "Apply Excess": that flow starts from an
// excess row and picks target orders; this starts from a Shopping List item
// and pulls from whichever sellable excess_purchase rows (every reason except
// broken/missing) match its product name, favoring this event's own excess first.

function ApplyShoppingExcessModal({
  item,
  available,
  onClose,
  onSuccess,
}: {
  item: ShoppingListItem
  available: number
  onClose: () => void
  onSuccess: () => void
}) {
  const defaultQty = Math.min(available, item.totalUnits)
  const [qty, setQty] = useState(String(defaultQty))
  const [receipt, setReceipt] = useState("")
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const quantity = Math.max(0, Number(qty) || 0)
  const cap = Math.min(available, item.totalUnits)
  // Buying fills highest-priority customers first (item.orders is already paid
  // → partial → unpaid) — same order applyExcessToShoppingItem fills server-side.
  const preview = computeFill(item.orders, quantity)

  async function handleSubmit() {
    if (quantity < 1) return
    setSaving(true)
    setSaveError(null)
    try {
      const res = await fetch("/api/sheets/shopping-list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_excess",
          event: item.event,
          productId: item.productId,
          productName: item.productName,
          qty: quantity,
          receipt: receipt.trim(),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? "Failed to apply excess")
      onSuccess()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to apply excess")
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

        {/* Qty + Receipt inputs */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted">
              Units to apply <span className="text-faint">(available: {available}, needed: {item.totalUnits})</span>
            </label>
            <input
              type="number"
              min="1"
              max={cap}
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); if (e.key === "Escape") onClose() }}
              autoFocus
              className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted">
              Receipt <span className="text-faint font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={receipt}
              onChange={(e) => setReceipt(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); if (e.key === "Escape") onClose() }}
              placeholder="e.g. INV-001"
              className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
            />
          </div>
        </div>

        {/* Live preview */}
        {quantity > 0 && (
          <div className="flex flex-col gap-2 text-xs">
            {preview.filled.length > 0 && (
              <div>
                <div className="font-medium text-muted mb-1">Will apply ({preview.filled.reduce((s, f) => s + f.allocated, 0)} units):</div>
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
            className="px-4 py-2 rounded-lg text-white text-sm font-medium disabled:opacity-50 transition-colors bg-brand hover:bg-brand-dark"
          >
            {saving ? "Saving…" : "Apply excess"}
          </button>
        </div>
      </div>
    </div>
  )
}
