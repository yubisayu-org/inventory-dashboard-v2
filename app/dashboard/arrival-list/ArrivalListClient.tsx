"use client"

import { displayIg, fmt } from "@/lib/format"
import TableSkeleton from "@/components/TableSkeleton"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ArrivalListItem, ArrivalListOrder, ExcessTransitItem } from "@/lib/db"
import { useSheetOptions } from "@/hooks/useSheetOptions"
import { allocateFifo } from "@/lib/fifo-fill"
import { fetchJson } from "@/lib/api-fetch"
import ArriveBulkModal from "./ArriveBulkModal"
import EventSelect from "@/components/EventSelect"
import SearchableSelect from "@/components/SearchableSelect"
import SearchInput from "@/components/SearchInput"
import { FALLBACK_ROUTES, routeOf, daysInTransit, transitStatus, type DispatchRoute, type TransitStatus } from "@/lib/dispatch-modes"
import SelectionActionBar from "@/components/SelectionActionBar"
import StockIcon from "@/components/StockIcon"
import MarkStageModal from "@/components/MarkStageModal"
import { stockArrivalRow, mergeStockRows, stockSelKey, splitSelection, type WithStock, type CustomerLine } from "@/lib/transit-rows"
import { groupItems, buildRows, rowKey } from "@/lib/grouped-rows"
import { TRANSIT_COL } from "@/components/transit-columns"

function computeFill(orders: ArrivalListOrder[], quantityArrived: number) {
  const { allocations, unallocated, excess } = allocateFifo(orders, (o) => o.pending, quantityArrived)
  return {
    filled: allocations.map(({ item, allocated }) => ({ order: item, allocated })),
    unfilled: unallocated,
    unassignedUnits: excess,
  }
}

// ─── Grouping helpers ───────────────────────────────────────────────────────

/**
 * An item as this screen holds it. `parcel` is set only while a route tab is
 * selected: the row then describes one box rather than the whole item, and the
 * top level of the table groups by that box instead of by trip.
 */
type ListRow = ArrivalListItem & { parcel?: string; parcelSentOn?: string }

/**
 * A line known to be a customer's. Everything below that saves through
 * /api/sheets/arrival-list is typed on this, so a row that has not been told
 * apart from stock does not compile there — that endpoint assigns units by
 * product to whoever is waiting.
 */
type CustomerRow = CustomerLine<ListRow>

/**
 * A line of this list: a customer line, or a spare-stock line carrying its
 * mark (see lib/transit-rows). Stock comes home in the same boxes as the
 * orders, so it is listed under the same box and counted in alongside them.
 */
type ArrivalRow = WithStock<ListRow>

/**
 * Stable selection key: event + productId, and the parcel too when one is in
 * play. Without the parcel, a product split between the air box and the sea box
 * would share a key, so ticking the air row would silently tick the sea one.
 */
function selKey(item: Pick<ArrivalRow, "event" | "productId"> & { parcel?: string; stockRow?: number }): string {
  // A stock line is keyed by its own row: it has no product id, and its key
  // must never be readable as a customer line's.
  if (item.stockRow != null) return stockSelKey(item.stockRow, item.parcel)
  return `${item.event}|${item.productId}${item.parcel ? `|${item.parcel}` : ""}`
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


/**
 * A parcel's departure date, in a clock coloured by how the journey is going:
 * green while it is within the usual window for its route, amber once it is
 * worth chasing, red when it is a problem.
 *
 * The date sits inside the chip rather than beside it, so a row carrying two
 * parcels reads as two objects rather than a run of numbers.
 */
const TRANSIT_TONE: Record<TransitStatus, string> = {
  // Grey says "nothing to judge by" — no date, or a code on no known route.
  unknown: "border-cream-border bg-surface-muted text-faint",
  ontime: "border-green-200 bg-green-50 text-green-800",
  warn: "border-amber-200 bg-amber-50 text-amber-800",
  late: "border-red-200 bg-red-50 text-red-700",
}

function ScheduleChip({ receipt, sentOn, routes }: { receipt: string; sentOn: string; routes: DispatchRoute[] }) {
  const route = routeOf(receipt, routes)
  const days = daysInTransit(sentOn)
  const status = transitStatus(route, sentOn)
  const label = route?.label ?? "Unknown route"

  // Everything the clock means, in words, on hover. The chip itself stays a
  // colour and a shape: a column of dates is a column of numbers to read, and
  // the point of the clock is that a late box is visible without reading.
  const title = days === null
    ? `${receipt} · ${label} — dispatched before departure dates were recorded`
    : !route
      ? `${receipt} — sent ${sentOn}, ${days} day${days === 1 ? "" : "s"} ago. No route code, so there is no window to judge it by.`
      : [
        `${receipt} · ${label}`,
        `Sent ${sentOn} — ${days} day${days === 1 ? "" : "s"} ago`,
        !route
          ? null
          : status === "late"
            ? `Overdue: past ${route.lateDays} days for this route`
            : status === "warn"
              ? `Running late: past ${route.warnDays} days, chase after ${route.lateDays}`
              : `Normal so far — this route usually lands within ${route.warnDays} days`,
      ].filter(Boolean).join("\n")

  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      {/* Upper-cased on screen, not in the data. Codes typed while packing come
          out as "Box 2" beside an "HC-3101", and a column of parcels reads as
          one kind of thing when they all look alike. What was typed is what is
          stored — matching a route already ignores case. */}
      <span className="text-muted-strong uppercase">{receipt}</span>
      <span
        title={title}
        aria-label={title}
        className={`inline-flex items-center justify-center rounded-full border w-5 h-5 cursor-help ${TRANSIT_TONE[status]}`}
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      </span>
    </span>
  )
}


/**
 * The parcel's code, editable in place.
 *
 * Packing runs ahead of paperwork — a box goes out as "MNC - box 1" and the
 * courier's number arrives later — so the header is where that correction
 * belongs, next to the thing being corrected.
 *
 * It warns before a rename that would change the route, because the route is
 * read from the prefix: replacing "MNC - box 1" with a bare courier number
 * moves the parcel off the Sea tab and into Other. Warned rather than
 * forbidden — it is the owner's box and the owner's naming.
 */
function ParcelEditor({
  receipt, sentOn, routes, onRename,
}: {
  receipt: string
  sentOn: string
  routes: DispatchRoute[]
  onRename: (from: string, to: string) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(receipt)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  const nextRoute = routeOf(value, routes)
  const movesRoute = value.trim() !== "" && nextRoute?.key !== routeOf(receipt, routes)?.key

  async function save() {
    const to = value.trim()
    if (!to || to === receipt) { setEditing(false); setValue(receipt); return }
    setBusy(true); setError("")
    try {
      await onRename(receipt, to)
      setEditing(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rename")
    } finally {
      setBusy(false)
    }
  }

  if (!editing) {
    // The code itself is the control. A pencil beside it would be a second
    // thing to aim at for the same job, and this cell is already narrow.
    return (
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setValue(receipt); setEditing(true) }}
        title="Click to rename — for when the tracking number arrives later"
        className="flex items-center gap-1.5 rounded-lg -mx-1 px-1 py-0.5 hover:bg-surface-sunken transition-colors text-left"
      >
        <ScheduleChip receipt={receipt} sentOn={sentOn} routes={routes} />
      </button>
    )
  }

  return (
    // Stacked, not squeezed: the column is 40 units wide and a field plus two
    // buttons on one line does not fit inside it — they ended up under the
    // Store heading. The field takes the width it has, the actions sit beneath.
    <span className="flex flex-col gap-1 max-w-full" onClick={(e) => e.stopPropagation()}>
      <input
        autoFocus
        value={value}
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save()
          if (e.key === "Escape") { setEditing(false); setValue(receipt); setError("") }
        }}
        placeholder="Tracking no."
        className="w-full min-w-0 border border-cream-border rounded-lg px-2 py-1 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
      />
      <span className="flex items-center gap-2">
        <button
          type="button" onClick={save} disabled={busy}
          className="text-xs font-semibold text-brand disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={() => { setEditing(false); setValue(receipt); setError("") }}
          className="text-xs text-faint hover:text-muted"
        >
          Cancel
        </button>
      </span>
      {movesRoute && (
        <span className="text-[11px] text-amber-700 leading-tight">
          Moves to {nextRoute?.label ?? "Other"}
        </span>
      )}
      {error && <span className="text-[11px] text-red-600 leading-tight">{error}</span>}
    </span>
  )
}

export default function ArrivalListClient() {
  const options = useSheetOptions()
  const [items, setItems] = useState<ArrivalListItem[]>([])
  const [excessPending, setExcessPending] = useState<ExcessTransitItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [selectedEvent, setSelectedEvent] = useState("")
  const [search, setSearch] = useState("")
  /**
   * Which route to show, read off each line's dispatch receipt — HC by
   * suitcase, CJI by air, MNC by sea. A parcel arrives as one box, and this
   * is how the bench sees what should have been in it.
   */
  // Air cargo by default. "All" is every parcel still in transit across every
  // event, which is the largest view and rarely the one you opened the page for.
  const [route, setRoute] = useState<string>("air")
  /**
   * The routes as Settings has them. Falls back to the built-in three until
   * the fetch lands, so the tabs never flash empty; a changed prefix simply
   * appears a moment later.
   */
  const [routes, setRoutes] = useState<DispatchRoute[]>(FALLBACK_ROUTES)

  useEffect(() => {
    fetch("/api/sheets/dispatch-routes", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { routes?: DispatchRoute[] }) => { if (d.routes?.length) setRoutes(d.routes) })
      // A failed load leaves the fallback in place: filing parcels under the
      // usual codes beats an empty screen.
      .catch(() => {})
  }, [])

  /** All / one per configured route / Other, which hides itself while empty. */
  const routeTabs = useMemo(
    () => [
      { key: "all", label: "All" },
      ...routes.map((r) => ({ key: r.key, label: r.label })),
      { key: "other", label: "Other" },
    ],
    [routes],
  )
  const [arrivingItem, setArrivingItem] = useState<CustomerRow | null>(null)
  /** The stock line whose own popup is open. */
  const [stockMarking, setStockMarking] = useState<ExcessTransitItem | null>(null)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [collapsedEvents, setCollapsedEvents] = useState<Set<string>>(new Set())
  const [collapsedStores, setCollapsedStores] = useState<Set<string>>(new Set())
  // Desktop's own collapse state — separate from the mobile cards' above, which start
  // every store collapsed. Desktop stays fully expanded by default (never seeded), since
  // a spreadsheet-style table reads better open than the phone card list does.
  const [collapsedDesktopEvents, setCollapsedDesktopEvents] = useState<Set<string>>(new Set())
  const [collapsedDesktopStores, setCollapsedDesktopStores] = useState<Set<string>>(new Set())
  // Multi-select for marking several items received.
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [receiveOpen, setReceiveOpen] = useState(false)
  /** Said after a save went through — a box that held more than its paperwork. */
  const [notice, setNotice] = useState("")
  const [notReceivedOpen, setNotReceivedOpen] = useState(false)

  /**
   * Which load is the newest. A reply from an older one must not repaint the
   * list, or marking an item shows it still pending: the refresh fired after
   * the mark can land BEFORE a slower one issued before it, and the older
   * answer -- which predates the mark -- wins. Pressing again looked like the
   * only way to make it stick, when the write had succeeded the first time.
   */
  const loadSeq = useRef(0)

  const fetchItems = useCallback((event?: string, route?: string, silent = false) => {
    const seq = ++loadSeq.current
    if (!silent) setLoading(true)
    setError("")
    // The route goes to the server now. Filtering in the browser meant every
    // tab downloaded every parcel still in transit and then showed a tenth of
    // them; asking for one route fetches one route.
    const params = new URLSearchParams()
    if (event) params.set("event", event)
    if (route && route !== "all") params.set("route", route)
    const qs = params.toString()
    const url = qs ? `/api/sheets/arrival-list?${qs}` : "/api/sheets/arrival-list"
    fetchJson<{ items: ArrivalListItem[]; excessPending?: ExcessTransitItem[] }>(url)
      .then((data) => {
        if (seq !== loadSeq.current) return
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
          setCollapsedStores(new Set([...items, ...stock.map(stockArrivalRow)].map((i) => `${i.event}|${i.store || "—"}`)))
        }
      })
      .catch((err) => {
        if (seq !== loadSeq.current) return
        setError(err instanceof Error ? err.message : "Failed to load")
      })
      .finally(() => { if (!silent && seq === loadSeq.current) setLoading(false) })
  }, [])

  useEffect(() => {
    fetchItems(selectedEvent || undefined, route)
  }, [fetchItems, selectedEvent, route])

  // Partial fills change multiple orders' pending qty in non-trivial ways.
  // Refetching is simpler and more correct than incremental local state updates.
  // Silent so the open modal isn't unmounted by the TableSkeleton fallback.
  function handleArrivedSuccess(notice?: string) {
    if (notice) setNotice(notice)
    fetchItems(selectedEvent || undefined, route, true)
  }

  // Resolve selected keys back to live items (off `items`, not `filteredItems`,
  // so a search-hidden selection still appears in the document). Drops anything
  // no longer pending after a refresh.

  function toggleSelect(item: ArrivalRow) {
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

  // One list. Each stock line is placed under the customer line for the same
  // product. The server has already narrowed stock to this route, exactly as
  // it has the orders.
  const allRows = useMemo<ArrivalRow[]>(
    () => mergeStockRows<ArrivalRow>(items, excessPending.map(stockArrivalRow)),
    [items, excessPending],
  )

  /** How many lines are waiting on each route, for the counts on the tabs. */
  const filteredItems = useMemo<ArrivalRow[]>(() => {
    const q = search.trim().toLowerCase()
    const matchesSearch = (i: ArrivalRow) => !q
      || i.productName.toLowerCase().includes(q)
      || i.event.toLowerCase().includes(q)
      || (i.store ?? "").toLowerCase().includes(q)
      || i.orders.some((o) => o.dispatchReceipt.toLowerCase().includes(q))

    if (route === "all") return allRows.filter(matchesSearch)

    // One row per box, not per item: a route can hold several parcels, and a
    // product may sit in two of them. The server has already narrowed the
    // quantities to this route — nine units of which five flew arrive here as
    // five — and splitting per parcel is what lets the table group by receipt
    // below.
    return allRows.reduce<ArrivalRow[]>((out, item) => {
      const byParcel = new Map<string, typeof item.orders>()
      for (const o of item.orders) {
        // No route check: the server returned this route's orders and nothing
        // else. Re-testing here would use the browser's copy of the routes,
        // which is FALLBACK_ROUTES until Settings loads — and that copy knows
        // MNC but not MU, so it would drop parcels the server had rightly sent.
        const key = o.dispatchReceipt || "—"
        byParcel.set(key, [...(byParcel.get(key) ?? []), o])
      }
      for (const [parcel, orders] of byParcel) {
        const projected: ArrivalRow = {
          ...item,
          parcel,
          // A receipt is one box that left once, so any of its lines carries
          // the date; the first is as good as another.
          parcelSentOn: orders[0]?.dispatchedAt ?? "",
          orders,
          totalPending: orders.reduce((n, o) => n + o.pending, 0),
          totalBought: orders.reduce((n, o) => n + o.unitBuy, 0),
        }
        if (matchesSearch(projected)) out.push(projected)
      }
      return out
    }, [])
  }, [allRows, search, route])

  /**
   * Resolved against the rows on screen, not the raw list.
   *
   * Under a route those rows are projected onto one parcel and their selection
   * key carries it, so matching against `items` — which has no parcel — found
   * nothing and the bulk dialogs opened over zero items with no quantities to
   * adjust. Selecting acts on what you can see, which is also what makes
   * receiving apply to that box alone.
   */
  const selectedItems = useMemo(
    () => filteredItems.filter((i) => selected.has(selKey(i))),
    [filteredItems, selected],
  )
  // "Not received" refunds the people waiting on a line. A stock line has
  // nobody waiting, so that action only ever sees the customer part.
  const selection = useMemo(() => splitSelection<ListRow>(selectedItems), [selectedItems])

  const grouped = useMemo(
    () => groupItems(filteredItems, route === "all" ? undefined : (i) => i.parcel ?? "—"),
    [filteredItems, route],
  )

  /** The date each parcel left, so a group header can carry its clock. */
  const parcelDates = useMemo(() => {
    const m = new Map<string, string>()
    for (const i of filteredItems) if (i.parcel && !m.has(i.parcel)) m.set(i.parcel, i.parcelSentOn ?? "")
    return m
  }, [filteredItems])

  /**
   * What the first column says. Under "All" that is the trip; under a route it
   * is the box — receipt and clock — because the question there is "what is in
   * this parcel", and the trip is a detail of the lines inside it.
   */
  const groupLabel = (key: string) =>
    route === "all"
      ? <span className="font-medium text-foreground">{key}</span>
      : <ParcelEditor receipt={key} sentOn={parcelDates.get(key) ?? ""} routes={routes} onRename={renameParcel} />

  /**
   * Rename a whole parcel. Refetches rather than patching state: the rename
   * moves every line of the box at once, and may move the box to another tab
   * if the new code reads as a different route.
   */
  const renameParcel = useCallback(async (from: string, to: string) => {
    await fetchJson("/api/sheets/arrival-list", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rename_receipt", from, to }),
    }).catch((e) => {
      throw new Error(e instanceof Error ? e.message : "Could not rename")
    })
    clearSelection()
    fetchItems(selectedEvent || undefined, route, true)
  }, [fetchItems, selectedEvent, route])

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
          onClick={() => fetchItems(selectedEvent || undefined, route)}
          className="text-xs px-3 py-1.5 rounded-lg border border-red-300 text-red-700 hover:bg-red-100 transition-colors shrink-0"
        >
          Retry
        </button>
      </div>
    )
  }

  return (
    <>
      {notice && (
        <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-start gap-3">
          <span className="flex-1">{notice}</span>
          <button onClick={() => setNotice("")} className="shrink-0 underline hover:no-underline">
            Dismiss
          </button>
        </div>
      )}
      {/* Which parcel to check in. The route is read off each line's dispatch
          receipt, so picking one shows exactly what should have travelled
          together — the hand-carried suitcase, the air cargo, the sea box.
          Same segmented bar as the Payments type filter, so the two screens
          are operated the same way. */}
      <div className="flex items-center gap-1 w-full rounded-xl border border-cream-border bg-white p-1 mb-3 overflow-x-auto">
        {routeTabs.map(({ key, label }) => {
          // No count beside the label any more: the browser holds one route's
          // parcels, so it has nothing to count the others with. "Other" is
          // always offered — it is where an unrecognised code lands, and it
          // cannot hide itself when empty without also hiding itself when the
          // server simply has not been asked.
          const active = route === key
          return (
            <button
              key={key}
              type="button"
              // The collapse sets are keyed by whatever the first column groups
              // by, and that changes with the tab: trip codes under "All",
              // receipt codes under a route. Carrying the old keys over means
              // they match nothing, so every group silently reopens — and
              // collapses again when you switch back. Reset with the tab.
              onClick={() => {
                setRoute(key)
                clearSelection()
                setCollapsedDesktopEvents(new Set())
                setCollapsedDesktopStores(new Set())
              }}
              className={`flex-1 shrink-0 flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
                active ? "bg-brand text-white" : "text-muted hover:text-foreground"
              }`}
            >
              {label}
            </button>
          )
        })}
      </div>

      <div className="flex items-center gap-2 flex-wrap mb-3">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search receiving list…"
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
          onClick={() => setBulkOpen(true)}
          // Same weight as Select all beside it: adding a batch is one of the tools on
          // this toolbar, not the thing the screen is for. Filled, it read as the
          // page's headline action.
          className="hidden md:inline-flex items-center gap-1.5 h-[38px] px-4 text-sm rounded-lg border border-cream-border bg-white text-muted-strong hover:border-brand hover:text-brand transition-colors"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
          Add Bulk Arrival
        </button>
      </div>

      {/* Mobile add FAB */}
      <button
        type="button"
        onClick={() => setBulkOpen(true)}
        aria-label="Add bulk arrival"
        className="md:hidden fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 w-14 h-14 rounded-full bg-brand text-white text-3xl leading-none shadow-lg flex items-center justify-center active:bg-brand/90"
      >
        +
      </button>

      {/* Grouped table (desktop) */}
      <div className="hidden md:block rounded-xl border border-cream-border bg-white overflow-hidden">
        {/* table-fixed: locks Event/Store/Receipt/Qty/action to their declared
            widths regardless of content, so Receipt's truncate actually clips
            (it silently didn't under auto layout) and Qty/action never get
            pushed out of view — no horizontal scroll, no wrap. Product takes
            what's left, and clips: table-fixed sizes a cell but does not clip
            it, so a long name painted straight over the Receipt column until
            the cell got overflow-hidden and the name got truncate. */}
        <table className="w-full text-sm border-collapse table-fixed">
          <thead>
            <tr className="border-b border-cream-border bg-surface-muted/80">
              {/* The first column is the trip under "All" and the parcel under a
                  route — a trip name like POCN202603, or a receipt plus its
                  clock. One width for both, wide enough for either: sizing it
                  per tab slid every other column sideways on a tab switch. */}
              <th className={`text-left px-4 py-2.5 font-medium text-muted ${TRANSIT_COL.group}`}>
                {route === "all" ? "Event" : "Parcel"}
              </th>
              <th className={`text-left px-4 py-2.5 font-medium text-muted ${TRANSIT_COL.store}`}>Store</th>
              <th className="text-left px-4 py-2.5 font-medium text-muted">Product</th>
              {/* One width for both views — a receipt with its clock under
                  "All", a whole trip code under a route. Switching tabs should
                  not shift the columns under your eye. */}
              <th className={`text-left px-4 py-2.5 font-medium text-muted ${TRANSIT_COL.detail}`}>
                {route === "all" ? "Receipt" : "Event"}
              </th>
              <th className={`text-right px-4 py-2.5 font-medium text-muted ${TRANSIT_COL.qty}`}>Qty</th>
              <th className={`px-4 py-2.5 ${TRANSIT_COL.action}`} />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="text-center text-faint py-12 text-sm">
                  No items pending arrival
                </td>
              </tr>
            )}
            {rows.map((row) => {
              if (row.type === "event-collapsed") {
                return (
                  <tr key={`${row.event}~collapsed`} className="border-b border-cream-border">
                    <td colSpan={6} className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <CollapseBtn collapsed onClick={() => toggleDesktopEvent(row.event)} />
                        {groupLabel(row.event)}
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
                          {groupLabel(row.event)}
                        </div>
                      </td>
                    )}
                    <td colSpan={5} className="px-4 py-2.5 bg-surface-muted/40">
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
                        {groupLabel(row.event)}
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
                  <td className="px-4 py-2.5 overflow-hidden">
                    <div className="flex items-center gap-2">
                      {row.item.totalPending > 0 && (
                        <input
                          type="checkbox"
                          checked={selected.has(selKey(row.item))}
                          onChange={() => toggleSelect(row.item)}
                          className="w-4 h-4 shrink-0 accent-brand cursor-pointer"
                          aria-label={`Select ${row.item.productName}`}
                        />
                      )}
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-foreground truncate">{row.item.productName}</span>
                        {row.item.stock && <StockIcon reason={row.item.stock.reason} />}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-muted">
                    {(() => {
                      // Under a route the parcel is the group header, so
                      // repeating it here would say the same thing twice; the
                      // trip is the useful detail instead. Under "All" a row
                      // can span parcels, and each carries its own date and
                      // verdict — a box that flew is overdue long before one
                      // on a boat is.
                      if (route !== "all") {
                        return <span className="block whitespace-nowrap">{row.item.event}</span>
                      }
                      const parcels = new Map<string, string>()
                      for (const o of row.item.orders) {
                        if (o.dispatchReceipt && !parcels.has(o.dispatchReceipt)) {
                          parcels.set(o.dispatchReceipt, o.dispatchedAt ?? "")
                        }
                      }
                      if (parcels.size === 0) return <span className="block truncate">—</span>
                      return (
                        <div className="flex flex-col gap-1">
                          {[...parcels].map(([receipt, sentOn]) => (
                            <ScheduleChip key={receipt} receipt={receipt} sentOn={sentOn} routes={routes} />
                          ))}
                        </div>
                      )
                    })()}
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <span className="tabular-nums font-bold text-foreground">{row.item.totalPending}</span>
                    {row.item.totalPending < row.item.totalBought && (
                      <span className="text-faint font-normal tabular-nums" title="Partially arrived">
                        {" "}/ {row.item.totalBought}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <button
                      onClick={() => (row.item.stock ? setStockMarking(row.item.stock) : setArrivingItem(row.item))}
                      title="Mark as arrived"
                      className="text-faint hover:text-blue-600 transition-colors"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
                        <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                        <line x1="12" y1="22.08" x2="12" y2="12" />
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
          <div className="rounded-xl border border-cream-border bg-white p-8 text-center text-sm text-faint">No items pending arrival</div>
        )}
        {[...grouped.entries()].map(([event, storeMap]) => {
          const allItems = [...storeMap.values()].flat()
          const eventCollapsed = collapsedEvents.has(event)
          return (
            <div key={event} className="rounded-xl border border-cream-border bg-white overflow-hidden">
              <button type="button" onClick={() => toggleEvent(event)} className="w-full flex items-center gap-2.5 px-4 py-3 border-l-[3px] border-brand text-left">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={`text-faint transition-transform ${eventCollapsed ? "-rotate-90" : ""}`}><path d="m6 9 6 6 6-6" /></svg>
                {route === "all"
                  ? <span className="font-bold text-sm text-foreground">{event}</span>
                  : <ScheduleChip receipt={event} sentOn={parcelDates.get(event) ?? ""} routes={routes} />}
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
                      <div key={rowKey(event, store, item)} className="flex items-center gap-3 px-4 py-2.5 border-t border-cream-border">
                        {item.totalPending > 0 && (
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
                          <div className="mt-0.5">
                          </div>
                        </div>
                        <div className="text-sm font-bold tabular-nums whitespace-nowrap text-foreground">
                          {item.totalPending}
                          {item.totalPending < item.totalBought && (
                            <span className="text-faint font-normal" title="Partially arrived"> / {item.totalBought}</span>
                          )}
                        </div>
                        <button type="button" onClick={() => (item.stock ? setStockMarking(item.stock) : setArrivingItem(item))} aria-label="Mark as arrived" className="w-9 h-9 rounded-lg border border-cream-border text-brand flex items-center justify-center shrink-0 active:bg-blue-50 active:text-blue-700 active:border-blue-200">
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
                            <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                            <line x1="12" y1="22.08" x2="12" y2="12" />
                          </svg>
                        </button>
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
          stage="arrive"
          onClose={() => setStockMarking(null)}
          onSuccess={() => { setStockMarking(null); handleArrivedSuccess() }}
        />
      )}

      {arrivingItem && (
        <ArriveModal
          item={arrivingItem}
          receipt={arrivingItem.parcel}
          itemOptions={(options?.items ?? []).map((it) => ({ value: it.name, label: it.name, meta: `Rp ${fmt(it.price)}` }))}
          onClose={() => setArrivingItem(null)}
          onSuccess={() => {
            handleArrivedSuccess()
            setArrivingItem(null)
          }}
        />
      )}

      {bulkOpen && (
        <ArriveBulkModal
          onClose={() => setBulkOpen(false)}
          onProcessed={handleArrivedSuccess}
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
              label: "Received",
              color: "blue",
              onClick: () => setReceiveOpen(true),
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
                  <path d="m3.3 7 8.7 5 8.7-5" />
                  <path d="M12 22V12" />
                </svg>
              ),
            },
            // Offered only when a customer line is ticked. A stock line that
            // came up short is closed from its own popup.
            ...(selection.customer.length === 0 ? [] : [{
              label: "Not Received",
              color: "amber" as const,
              onClick: () => setNotReceivedOpen(true),
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
                  <line x1="12" y1="9" x2="12" y2="13" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
              ),
            }]),
          ]}
        />
      )}

      {receiveOpen && (
        <ConfirmReceivePanel
          items={selectedItems}
          route={route}
          onClose={() => setReceiveOpen(false)}
          onSuccess={() => { clearSelection(); setReceiveOpen(false); handleArrivedSuccess() }}
          onPartial={(succeededKeys) => {
            setSelected((prev) => {
              const next = new Set(prev)
              for (const k of succeededKeys) next.delete(k)
              return next
            })
            handleArrivedSuccess()
          }}
        />
      )}

      {notReceivedOpen && (
        <NotReceivedPanel
          items={selection.customer}
          skippedStock={selection.stock.length}
          itemOptions={(options?.items ?? []).map((it) => ({ value: it.name, label: it.name, meta: `Rp ${fmt(it.price)}` }))}
          onClose={() => setNotReceivedOpen(false)}
          onSuccess={() => { clearSelection(); setNotReceivedOpen(false); handleArrivedSuccess() }}
          onPartial={(succeededKeys) => {
            setSelected((prev) => {
              const next = new Set(prev)
              for (const k of succeededKeys) next.delete(k)
              return next
            })
            handleArrivedSuccess()
          }}
        />
      )}
    </>
  )
}

// ─── Confirm multi-receive panel ─────────────────────────────────────────────

function ConfirmReceivePanel({
  items,
  route,
  onClose,
  onSuccess,
  onPartial,
}: {
  items: ArrivalRow[]
  /** Unused directly: each row carries the box it is shown under. */
  route: string
  onClose: () => void
  onSuccess: () => void
  onPartial: (succeededKeys: string[]) => void
}) {
  // Qty per selected item, defaulting to its pending units. Keyed by selKey.
  const [qtys, setQtys] = useState<Record<string, string>>(() => {
    const m: Record<string, string> = {}
    for (const it of items) m[selKey(it)] = String(it.totalPending)
    return m
  })
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  /**
   * One delivery for everything ticked, like the bulk form asks once a batch.
   *
   * Counting several rows in is one trip to the table with one stack of
   * paperwork, so the code is asked for once. When every row ticked belongs to
   * the same box and that box already knows its delivery, the answer is shown
   * back rather than asked for again.
   */
  const [cargo, setCargo] = useState("")
  const [inheritedFrom, setInheritedFrom] = useState("")

  // The delivery is asked for the customer lines only: counting stock in
  // records no cargo, so a stock line neither needs the answer nor decides it.
  const customerRows = useMemo(() => splitSelection<ListRow>(items).customer, [items])
  const boxes = [...new Set(customerRows.map((it) => it.parcel).filter(Boolean))]
  const oneBox = boxes.length === 1 ? boxes[0] : ""
  useEffect(() => {
    let live = true
    async function decide() {
      if (oneBox) {
        try {
          const d = await fetchJson<{ cargo: string | null }>(
            `/api/sheets/arrival-list?boxCargo=${encodeURIComponent(oneBox)}`)
          if (!live) return
          if (d.cargo) { setCargo(d.cargo); setInheritedFrom(oneBox); return }
        } catch {
          // Fall through to the last one used: not knowing the box's delivery
          // is no reason to make her retype the one she just typed.
        }
      }
      if (!live) return
      setInheritedFrom("")
      try {
        const last = localStorage.getItem("yubisayu.lastCargo")
        if (last) setCargo(last)
      } catch {
        // A browser that refuses storage still counts stock in.
      }
    }
    void decide()
    return () => { live = false }
  }, [oneBox])

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  // Group by event for display, mirroring the shopping list's purchase panel.
  const byEvent = useMemo(() => {
    const m = new Map<string, ArrivalRow[]>()
    for (const it of items) {
      const arr = m.get(it.event) ?? []
      arr.push(it)
      m.set(it.event, arr)
    }
    return m
  }, [items])

  // A stock line cannot be raised above what is pending here. A box holding
  // more than its paperwork is a question — "record N more?" — that the line's
  // own popup asks properly; a bulk panel has no room to ask it.
  const qtyOf = (it: ArrivalRow) => {
    const n = Number(qtys[selKey(it)]) || 0
    return it.stock ? Math.min(n, it.totalPending) : n
  }
  const totalQty = items.reduce((s, it) => s + qtyOf(it), 0)
  const anyQty = totalQty > 0

  async function handleSubmit() {
    if (!anyQty || submitting) return
    setSubmitting(true)
    setErrors([])

    // Parted before anything is sent. The arrival API takes a product and
    // assigns the units to whoever is waiting — a stock line sent there would
    // be handed to customers. Stock is counted in through its own row.
    const rows = items.filter((it) => qtyOf(it) > 0)
    const trimmedCargo = cargo.trim()

    // The arrival API is per-product, so fire one request per selected item.
    const customerTargets = splitSelection<ListRow>(rows).customer.map((it) => ({
      key: selKey(it),
      name: it.productName,
      run: () =>
        fetch("/api/sheets/arrival-list", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event: it.event, productId: it.productId, quantityArrived: qtyOf(it),
            // The box this row is shown under, when a route tab is open.
            receipt: it.parcel, cargo: trimmedCargo,
          }),
        }),
    }))
    const stockTargets = rows.flatMap((it) => (it.stock ? [{
      key: selKey(it),
      name: it.productName,
      run: () =>
        fetch(`/api/sheets/excess-purchase/${it.stock!.rowNumber}/arrive`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ qty: qtyOf(it) }),
        }),
    }] : []))
    const targets = [...customerTargets, ...stockTargets]

    if (trimmedCargo && customerTargets.length > 0) {
      try { localStorage.setItem("yubisayu.lastCargo", trimmedCargo) } catch { /* not essential */ }
    }

    const settled = await Promise.allSettled(
      targets.map((t) =>
        t.run().then(async (res) => {
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(data.error ?? `Failed for ${t.name}`)
          return t.key
        }),
      ),
    )

    const succeeded: string[] = []
    const failed: string[] = []
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") succeeded.push(targets[i].key)
      else failed.push(`${targets[i].name}: ${r.reason instanceof Error ? r.reason.message : "failed"}`)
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
            Mark {totalQty} item{totalQty === 1 ? "" : "s"} received
          </h3>
          <p className="text-xs text-muted mt-0.5">Adjust quantities if needed. Units are assigned to waiting customers, highest-priority first.</p>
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
                      max={it.stock ? it.totalPending : undefined}
                      value={qtys[k] ?? ""}
                      onChange={(e) => setQtys((p) => ({ ...p, [k]: e.target.value }))}
                      className="w-20 shrink-0 border border-cream-border rounded-lg px-2 py-1.5 text-sm text-right bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
                    />
                    <span className="text-[11px] text-faint w-16 shrink-0">/ {it.totalPending} pending</span>
                  </div>
                )
              })}
            </div>
          ))}
        </div>

        <div className="px-5 py-4 border-t border-cream-border shrink-0 flex flex-col gap-3">
          {/* One cargo for everything ticked. Optional: a handcarry has none,
              and refusing the arrival for want of a code would stop the
              counting rather than improve the records. */}
          {customerRows.length > 0 && (
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-muted">
              Cargo <span className="text-faint font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={cargo}
              onChange={(e) => { setCargo(e.target.value.toUpperCase()); setInheritedFrom("") }}
              placeholder="e.g. CJI-9981 — the delivery these came in"
              disabled={submitting}
              className="w-full border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
            />
            <span className="text-[11px] text-faint">
              {inheritedFrom
                ? `Already recorded for ${inheritedFrom}.`
                : boxes.length > 1
                  ? `Applied to all ${customerRows.length} customer lines, across ${boxes.length} boxes.`
                  : customerRows.length < items.length
                    ? `Applied to the ${customerRows.length} customer line${customerRows.length === 1 ? "" : "s"}. Inventory records no cargo.`
                    : `Applied to all ${items.length} lines.`}
            </span>
          </div>
          )}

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
              className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              {submitting ? "Saving…" : "Mark received"}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Arrive Modal ──────────────────────────────────────────────────────────

function ArriveModal({
  item,
  itemOptions,
  receipt,
  onClose,
  onSuccess,
}: {
  item: CustomerRow
  itemOptions: { value: string; label: string; meta?: string }[]
  /** The box being unpacked, when a route tab is showing one. Not a restriction
   *  on who may be filled — see markProductArrived — but the box whose debt goes
   *  down, so whoever is still waiting moves to the boxes that still owe them. */
  receipt?: string
  onClose: () => void
  /** `notice` is said after a successful save, never instead of one. */
  onSuccess: (notice?: string) => void
}) {
  const [qty, setQty] = useState(String(item.totalPending))
  // "arrive" = normal receipt; "wrong" = different SKU sent; "broken" = arrived
  // damaged/unsellable; "missing" = never turned up. All three are delivery
  // problems: they cancel + refund the picked orders, and wrong additionally
  // logs the received SKU as ready stock.
  //
  // A customer changing her mind is not a delivery problem and no longer lives
  // here -- the invoice line's own Cancel does that, where the shipped guard,
  // the quantity, the notice and the returned stock all sit together.
  const [mode, setMode] = useState<"arrive" | "wrong" | "broken" | "missing">("arrive")
  const [receivedItem, setReceivedItem] = useState("")
  // Which waiting customer orders to cancel on a wrong/broken delivery —
  // default all of them (the expected item won't be fulfilled).
  const [cancelIds, setCancelIds] = useState<Set<number>>(() => new Set(item.orders.map((o) => o.id)))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  /**
   * The delivery these units came in.
   *
   * A box that already knows its cargo says so and asks nothing; otherwise the
   * last cargo used is offered, because a delivery is unpacked over an
   * afternoon and typing it per item is what made recording it feel like work.
   */
  const [cargo, setCargo] = useState("")
  const [inherited, setInherited] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    async function load() {
      if (receipt) {
        try {
          const d = await fetchJson<{ cargo: string | null }>(
            `/api/sheets/arrival-list?boxCargo=${encodeURIComponent(receipt)}`)
          if (live && d.cargo) { setInherited(d.cargo); setCargo(d.cargo); return }
        } catch { /* fall through to the remembered one */ }
      }
      try {
        const last = localStorage.getItem("yubisayu.lastCargo")
        if (live && last) setCargo(last)
      } catch { /* a remembered code is a convenience, never a requirement */ }
    }
    void load()
    return () => { live = false }
  }, [receipt])

  const quantityArrived = Math.max(0, Number(qty) || 0)
  const preview = computeFill(item.orders, quantityArrived)

  // Wrong-product needs a received SKU that differs from the expected one.
  const wrongValid = receivedItem.trim() !== "" && receivedItem !== item.productName

  async function handleSubmit() {
    setSaving(true)
    setSaveError(null)
    let notice: string | undefined
    try {
      if (mode === "wrong") {
        if (quantityArrived < 1) { setSaveError("Enter how many units arrived."); return }
        if (!wrongValid) {
          setSaveError(
            receivedItem === item.productName
              ? "Received item must differ from the expected one."
              : "Pick the item the supplier actually sent.",
          )
          return
        }
        // Log the received SKU to ready stock and cancel the chosen customer
        // orders. Their invoices drop, so overpayment refunds auto-materialize
        // for anyone who already paid (overseas — the expected item can't be
        // re-ordered).
        await fetchJson("/api/sheets/arrival-list", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "wrong_product",
            productId: item.productId,
            event: item.event,
            expectedItem: item.productName,
            receivedItem,
            qty: quantityArrived,
            cancelOrderIds: [...cancelIds],
          }),
        }).catch((e) => {
          throw new Error(e instanceof Error ? e.message : "Failed to log wrong product")
        })
      } else if (mode === "broken") {
        if (quantityArrived < 1) { setSaveError("Enter how many units arrived broken."); return }
        // Broken on arrival: log the broken units to Inventory (flagged broken,
        // never assignable to orders) and cancel the chosen customer orders,
        // refunding whoever had paid for them.
        await fetchJson("/api/sheets/arrival-list", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "broken",
            event: item.event,
            productId: item.productId,
            productName: item.productName,
            qty: quantityArrived,
            cancelOrderIds: [...cancelIds],
          }),
          }).catch((e) => {
            throw new Error(e instanceof Error ? e.message : "Failed to record broken units")
          })
      } else if (mode === "missing") {
        if (cancelIds.size === 0) { setSaveError("Pick at least one order to cancel."); return }
        // Item never arrived: cancel the chosen orders, log nothing to Inventory.
        await fetchJson("/api/sheets/arrival-list", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "missing",
            event: item.event,
            productId: item.productId,
            // Nothing is logged to Inventory for a missing item, but the refund
            // note still has to say what went astray.
            productName: item.productName,
            // The figure the modal shows: what is still owed on the orders that
            // were checked, and nothing beyond them.
            qty: item.orders.filter((o) => cancelIds.has(o.id)).reduce((sum, o) => sum + o.pending, 0),
            cancelOrderIds: [...cancelIds],
          }),
          }).catch((e) => {
            throw new Error(e instanceof Error ? e.message : "Failed to record missing units")
          })
      } else {
        if (quantityArrived < 1) { setSaveError("Enter how many units arrived."); return }
        const res = await fetchJson<{ boxExpected?: number; markedBeyondBox?: number }>(
          "/api/sheets/arrival-list", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              event: item.event,
              productId: item.productId,
              quantityArrived,
              receipt,
              cargo: cargo.trim(),
            }),
          }).catch((e) => {
            throw new Error(e instanceof Error ? e.message : "Failed to mark as arrived")
          })
        // Saved either way — a box really can hold more than the list said. But
        // the other explanation is a miscount, and that only shows up weeks
        // later as a unit nobody is waiting for, so say it now.
        try {
          if (cargo.trim()) localStorage.setItem("yubisayu.lastCargo", cargo.trim())
        } catch { /* ignore */ }
        if (receipt && res?.markedBeyondBox) {
          notice =
            `${item.productName}: ${receipt} was carrying ${res.boxExpected} on paper, ` +
            `and you marked ${quantityArrived} — ${res.markedBeyondBox} more than it owed. ` +
            `If the box really held more, nothing to do. If it was a miscount, the extra ` +
            `turns up later as stock nobody is waiting for.`
        }
      }
      onSuccess(notice)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed")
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
        className="bg-white rounded-xl border border-cream-border shadow-xl w-full max-w-sm flex flex-col gap-4 p-6 h-[min(37rem,90vh)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 shrink-0">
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

        {/* Fixed-height dialog: this is the only scrollable region, so the
            modal itself is always the same height no matter which tab (and
            its content length) is active. */}
        <div className="flex-1 overflow-y-auto min-h-0 flex flex-col gap-5 -mr-2 pr-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted">What happened?</span>
          <div className="flex rounded-lg border border-cream-border overflow-hidden text-xs">
            {([
              ["arrive", "Arrived"],
              ["wrong", "Wrong"],
              ["broken", "Broken"],
              ["missing", "Missing"],
            ] as const).map(([m, label]) => {
              const active = mode === m
              const activeCls = m === "arrive" ? "bg-blue-600 text-white" : "bg-yellow-500 text-white"
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m)
                    setSaveError(null)
                    setCancelIds(new Set(item.orders.map((o) => o.id)))
                  }}
                  className={`flex-1 px-2 py-1.5 whitespace-nowrap transition-colors ${active ? `${activeCls} font-medium` : "bg-white text-muted-strong hover:bg-cream"}`}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>

        {/* The delivery it came in. Only for a plain arrival: a wrong item, a
            broken one or one that never turned up are not deliveries being
            recorded, they are problems with one. */}
        {mode === "arrive" && (
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted">
              Cargo <span className="text-faint">(optional)</span>
            </label>
            {inherited ? (
              <div className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-cream/50 text-muted-strong">
                {inherited}{" "}
                <span className="text-faint">— from {receipt}, already recorded</span>
              </div>
            ) : (
              <>
                <input
                  type="text"
                  value={cargo}
                  onChange={(e) => setCargo(e.target.value)}
                  placeholder="e.g. CJI-9981"
                  className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
                />
                <span className="text-[11px] text-faint">
                  {receipt
                    ? `The first units counted into ${receipt} decide its cargo; the rest inherit it.`
                    : "Left blank, these units show as having no cargo."}
                </span>
              </>
            )}
          </div>
        )}

        {/* Missing derives its qty from the checked orders below (pending)
            instead of a typed count — shown here read-only
            so the row layout matches Wrong/Broken/Arrived OK. */}
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-muted">
            {mode === "wrong" ? "Units received (wrong product)" : mode === "broken" ? "Units broken" : mode === "missing" ? "Units missing" : "Units arrived"}{" "}
            <span className="text-faint">(pending: {item.totalPending})</span>
          </label>
          {mode === "missing" ? (
            <div className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-cream/50 text-muted tabular-nums">
              {item.orders.filter((o) => cancelIds.has(o.id)).reduce((s, o) => s + o.pending, 0)}{" "}
              <span className="text-faint">(from checked orders below)</span>
            </div>
          ) : (
            <input
              type="number"
              min="1"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); if (e.key === "Escape") onClose() }}
              autoFocus
              className="border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
            />
          )}
        </div>

        {mode !== "arrive" && (
          <>
            {/* Reserved even outside "wrong" mode (just hidden) so switching
                tabs doesn't change the modal's height. */}
            <div className={`flex flex-col gap-1.5 ${mode === "wrong" ? "" : "invisible"}`} aria-hidden={mode !== "wrong"}>
              <label className="text-xs font-medium text-yellow-700">Received item (what supplier sent)</label>
              <SearchableSelect
                value={receivedItem}
                onChange={(v) => { setReceivedItem(v); setSaveError(null) }}
                options={itemOptions}
                placeholder="Search item…"
              />
              <p className="text-[11px] text-faint">Logged to Inventory as ready stock.</p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-yellow-700">Affected orders</label>
              <div className="flex flex-col gap-0.5 max-h-40 overflow-y-auto pr-0.5">
                {item.orders.map((o) => (
                  <label key={o.id} className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-surface-muted cursor-pointer">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={cancelIds.has(o.id)}
                        onChange={(e) => setCancelIds((prev) => {
                          const next = new Set(prev)
                          if (e.target.checked) next.add(o.id)
                          else next.delete(o.id)
                          return next
                        })}
                        className="accent-yellow-600"
                      />
                      <span className="truncate text-muted-strong">{displayIg(o.customer)}</span>
                    </span>
                    <span className="text-faint tabular-nums shrink-0">
                      {o.pending}×
                    </span>
                  </label>
                ))}
              </div>
              <p className="text-[11px] text-faint">
                {mode === "broken"
                  ? "Broken units are logged to Inventory (flagged “broken”, not sellable). "
                  : mode === "missing"
                  ? "Missing units are logged to Inventory (flagged “missing”, not sellable) so the loss is on the record. "
                  : ""}
                Only the quantity above comes off, taken from the checked orders — unpaid ones first, so paid customers keep theirs. Whoever loses units is refunded if they had paid. Unchecked orders stay pending.
              </p>
            </div>
          </>
        )}

        {mode === "arrive" && quantityArrived > 0 && (
          <div className="flex flex-col gap-2 text-xs">
            {preview.filled.length > 0 && (
              <div>
                <div className="font-medium text-muted mb-1">Will mark as arrived ({preview.filled.reduce((s, f) => s + f.allocated, 0)} units):</div>
                <div className="flex flex-col gap-0.5 max-h-48 overflow-y-auto pr-0.5">
                  {preview.filled.map((f) => (
                    <div key={f.order.id} className="flex items-center justify-between px-2 py-1 rounded-lg bg-blue-50">
                      <span className="text-blue-800 truncate">{displayIg(f.order.customer)}</span>
                      <span className="text-blue-700 font-medium ml-2 shrink-0 tabular-nums">
                        {f.allocated}×
                        {f.allocated < f.order.pending && (
                          <span className="text-blue-600/70 font-normal"> of {f.order.pending}</span>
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

            {preview.unassignedUnits > 0 && (
              <div className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-amber-50 border border-amber-200">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-amber-600 shrink-0">
                  <path d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                </svg>
                <span className="text-amber-700 font-medium">{preview.unassignedUnits} extra units → not assigned (more arrived than expected)</span>
              </div>
            )}
          </div>
        )}
        </div>

        <div className="flex items-center justify-end gap-2 shrink-0 pt-3 border-t border-cream-border">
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
            disabled={
              saving ||
              (mode !== "missing" && quantityArrived < 1) ||
              (mode === "wrong" && !wrongValid) ||
              (mode === "missing" && cancelIds.size === 0)
            }
            className={`px-4 py-1.5 rounded-lg text-white text-sm font-medium disabled:opacity-50 transition-colors ${mode === "arrive" ? "bg-blue-600 hover:bg-blue-700" : "bg-yellow-600 hover:bg-yellow-700"}`}
          >
            {saving
              ? "Saving…"
              : mode === "wrong"
                ? "Log wrong & cancel"
                : mode === "broken"
                  ? "Log broken & cancel"
                  : mode === "missing"
                    ? "Mark missing & cancel"
                    : "Mark arrived"}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Not Received panel (bulk delivery problems) ─────────────────────────────

type NotReceivedMode = "wrong" | "broken" | "missing"

function NotReceivedPanel({
  items,
  skippedStock,
  itemOptions,
  onClose,
  onSuccess,
  onPartial,
}: {
  /** Customer lines only — see `selection` in the page. */
  items: CustomerRow[]
  /** How many ticked stock lines were left out, so the panel can say so. */
  skippedStock: number
  itemOptions: { value: string; label: string; meta?: string }[]
  onClose: () => void
  onSuccess: () => void
  onPartial: (succeededKeys: string[]) => void
}) {
  const [mode, setMode] = useState<NotReceivedMode>("broken")
  // qty per item (default = pending). received SKU per item (Wrong tab only).
  const [qtys, setQtys] = useState<Record<string, string>>(() => {
    const m: Record<string, string> = {}
    for (const it of items) m[selKey(it)] = String(it.totalPending)
    return m
  })
  const [received, setReceived] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<string[]>([])

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  const byEvent = useMemo(() => {
    const m = new Map<string, ArrivalListItem[]>()
    for (const it of items) {
      const arr = m.get(it.event) ?? []
      arr.push(it)
      m.set(it.event, arr)
    }
    return m
  }, [items])

  const qtyOf = (it: ArrivalListItem) => Math.min(Number(qtys[selKey(it)]) || 0, it.totalPending)
  const activeItems = items.filter((it) => qtyOf(it) > 0)
  const totalQty = activeItems.reduce((s, it) => s + qtyOf(it), 0)
  // Wrong needs a valid received SKU (present, differs from expected) on every active row.
  const wrongMissingSku =
    mode === "wrong" &&
    activeItems.some((it) => {
      const sku = received[selKey(it)]
      return !sku || sku === it.productName
    })
  const canSubmit = totalQty > 0 && !wrongMissingSku

  async function handleSubmit() {
    if (!canSubmit || submitting) return
    setSubmitting(true)
    setErrors([])

    const targets = activeItems.map((it) => ({
      key: selKey(it),
      event: it.event,
      productId: it.productId,
      productName: it.productName,
      qty: qtyOf(it),
      receivedItem: received[selKey(it)],
    }))

    const settled = await Promise.allSettled(
      targets.map((t) =>
        fetch("/api/sheets/arrival-list", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "not_received",
            mode,
            event: t.event,
            productId: t.productId,
            productName: t.productName,
            qty: t.qty,
            ...(mode === "wrong" ? { receivedItem: t.receivedItem } : {}),
          }),
        }).then(async (res) => {
          const data = await res.json()
          if (!res.ok) throw new Error(data.error ?? `Failed for ${t.productName}`)
          return t.key
        }),
      ),
    )

    const succeeded: string[] = []
    const failed: string[] = []
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") succeeded.push(targets[i].key)
      else failed.push(`${targets[i].productName}: ${r.reason instanceof Error ? r.reason.message : "failed"}`)
    })

    setSubmitting(false)
    if (failed.length === 0) onSuccess()
    else { setErrors(failed); if (succeeded.length > 0) onPartial(succeeded) }
  }

  const TABS: [NotReceivedMode, string][] = [
    ["wrong", "Wrong"],
    ["broken", "Broken"],
    ["missing", "Missing"],
  ]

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
            Not received — {items.length} item{items.length === 1 ? "" : "s"}
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Records the chosen quantity as not received, refunding the highest-priority orders first. Leftover units stay pending.
          </p>
          {skippedStock > 0 && (
            <p className="text-xs text-muted mt-1">
              {skippedStock} inventory line{skippedStock === 1 ? "" : "s"} left out — close a short one from its own popup.
            </p>
          )}
        </div>

        <div className="px-5 pt-4 shrink-0">
          <div className="flex rounded-lg border border-cream-border overflow-hidden text-xs">
            {TABS.map(([m, label]) => {
              const active = mode === m
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`flex-1 px-2 py-1.5 font-medium transition-colors ${active ? "bg-amber-500 text-white" : "text-muted hover:bg-cream"}`}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="px-5 py-4 overflow-y-auto min-h-0 flex flex-col gap-4">
          {[...byEvent.entries()].map(([event, evItems]) => (
            <div key={event} className="flex flex-col gap-2">
              <div className="text-xs font-semibold text-muted">{event}</div>
              {evItems.map((it) => {
                const k = selKey(it)
                const sku = received[k]
                const skuInvalid = mode === "wrong" && qtyOf(it) > 0 && (!sku || sku === it.productName)
                return (
                  <div key={k} className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="text-sm text-foreground break-words">{it.productName}</div>
                        {it.store && <div className="text-[11px] text-faint">{it.store}</div>}
                      </div>
                      <input
                        type="number"
                        min="0"
                        max={it.totalPending}
                        value={qtys[k] ?? ""}
                        onChange={(e) => setQtys((p) => ({ ...p, [k]: e.target.value }))}
                        className="w-20 shrink-0 border border-cream-border rounded-lg px-2 py-1.5 text-sm text-right bg-white focus:outline-none focus:ring-2 focus:ring-amber-400/40 focus:border-amber-500 transition-colors"
                      />
                      <span className="text-[11px] text-faint w-16 shrink-0">/ {it.totalPending} pending</span>
                    </div>
                    {mode === "wrong" && (
                      <div className="flex flex-col gap-1">
                        <SearchableSelect
                          value={sku ?? ""}
                          onChange={(v) => setReceived((p) => ({ ...p, [k]: v }))}
                          options={itemOptions}
                          placeholder="Received item (what supplier sent)…"
                        />
                        {skuInvalid && <span className="text-[11px] text-red-600">Pick a received item different from the expected one.</span>}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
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
              disabled={submitting || !canSubmit}
              className="px-4 py-1.5 rounded-lg bg-amber-500 text-white text-sm font-medium hover:bg-amber-600 disabled:opacity-50 transition-colors"
            >
              {submitting ? "Saving…" : "Confirm"}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
