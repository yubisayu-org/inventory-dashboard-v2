"use client"

import { displayIg } from "@/lib/format"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { DuplicatePaymentPrompt, type DuplicatePayment } from "@/components/DuplicatePaymentPrompt"
import type { PaymentRow } from "@/lib/db"
import type { Role } from "@/lib/roles"
import { useSheetOptions } from "@/hooks/useSheetOptions"
import { useRememberedValue } from "@/hooks/useRememberedValue"
import { useModalDismiss } from "@/hooks/useModalDismiss"
import SearchableSelect from "@/components/SearchableSelect"
import SearchInput from "@/components/SearchInput"
import EventSelect from "@/components/EventSelect"
import DataGrid, {
  numericFilter,
  textContainsFilter,
  booleanFilter,
  type ColumnDef,
  type SortingState,
  type ColumnFiltersState,
  type PaginationState,
} from "@/components/DataGrid"
import { usePaginatedFetch, type PageData } from "@/hooks/usePaginatedFetch"

const PAGE_SIZE = 25

// py-2 so plain inputs match the SearchableSelect's height across the payment
// forms (Amount/Account/Date/Remarks line up with Event/Customer).
const INPUT_CLASS_TALL =
  "w-full border border-cream-border rounded-lg px-2 py-2 text-sm text-foreground bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors"
// Native <input type="date"> renders taller than a text input on iOS Safari;
// pin the height and drop the native chrome so it matches the Remarks box.
const DATE_INPUT_CLASS = `${INPUT_CLASS_TALL} h-[38px] appearance-none`
const LABEL = "text-xs text-muted mb-1 block"
// Fallback while options are still loading — the real list comes from
// useSheetOptions().accounts (distinct values already in use, autocompleted
// via SearchableSelect, same pattern as the Products page's Store field).
const FALLBACK_ACCOUNT_OPTIONS = ["BCA", "JAGO", "QRIS", "TRANSFER"]

// Checked-status filter. "rejected" is its own answer rather than a flavour of
// unchecked: a refused payment has been decided, and leaving it in the queue
// makes work out of something already dealt with.
type CheckedFilter = "" | "true" | "false" | "rejected"
const CHECKED_FILTER_OPTIONS = [
  { value: "", label: "All status" },
  { value: "true", label: "Checked" },
  { value: "false", label: "Unchecked" },
  { value: "rejected", label: "Rejected" },
]

// Payment kind filter, driven by the type tabs. "" = all.
type KindFilter = "" | "deposit" | "credit" | "refund"
const KIND_TABS: { key: KindFilter; label: string }[] = [
  { key: "", label: "All" },
  { key: "deposit", label: "Deposit" },
  { key: "credit", label: "Credit" },
  { key: "refund", label: "Refund" },
]
// Same options as the type tabs, for the mobile popover's click-only dropdown.
const KIND_FILTER_OPTIONS = KIND_TABS.map(({ key, label }) => ({
  value: key,
  label: key ? label : "All types",
}))

type EditForm = {
  event: string
  customer: string
  amount: string
  account: string
  isChecked: boolean
  payDate: string
  remarks: string
}

function formatAmount(n: number): string {
  return new Intl.NumberFormat("id-ID").format(n)
}

function formatDate(iso: string): string {
  if (!iso) return "—"
  const d = new Date(iso + "T00:00:00")
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
}

export default function PaymentsClient({ role }: { role: Role | null }) {
  const isAdmin = role === "admin"
  const options = useSheetOptions()
  const [rows, setRows] = useState<PaymentRow[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [depositSum, setDepositSum] = useState<number | null>(null)
  const [refundSum, setRefundSum] = useState<number | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [mobileAddOpen, setMobileAddOpen] = useState(false)
  const [editingRow, setEditingRow] = useState<PaymentRow | null>(null)
  const [rejectingRow, setRejectingRow] = useState<PaymentRow | null>(null)
  // A tick the shop may already have counted: the row it matched, held until
  // somebody says which it is.
  const [tickingDuplicate, setTickingDuplicate] = useState<
    { row: PaymentRow; duplicate: DuplicatePayment } | null
  >(null)

  // Server-side table state.
  const [sorting, setSorting] = useState<SortingState>([])
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([])
  const [globalFilter, setGlobalFilter] = useState("")
  const [checkedFilter, setCheckedFilter] = useState<CheckedFilter>("")
  const [kindFilter, setKindFilter] = useState<KindFilter>("deposit")
  // Mobile: both filters (status + type) live behind one popover button.
  const [filterOpen, setFilterOpen] = useState(false)
  const filterRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!filterOpen) return
    const h = (e: PointerEvent) => { if (!filterRef.current?.contains(e.target as Node)) setFilterOpen(false) }
    document.addEventListener("pointerdown", h)
    return () => document.removeEventListener("pointerdown", h)
  }, [filterOpen])
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: PAGE_SIZE })

  // Only the text columns are server-filterable via column headers; amount/date
  // filters are disabled (see column defs). The checked-status filter is driven
  // by its own toolbar control (checkedFilter), not a column header.
  const fetchFilters = useMemo<Record<string, string>>(() => {
    const f: Record<string, string> = {}
    for (const cf of columnFilters) {
      // Date column carries a {from,to} range object, not a plain string.
      if (cf.id === "payDate") {
        const { from, to } = (cf.value as { from?: string; to?: string } | undefined) ?? {}
        if (from) f.dateFrom = from
        if (to) f.dateTo = to
        continue
      }
      const v = String(cf.value ?? "").trim()
      if (!v) continue
      if (cf.id === "event") f.event = v
      else if (cf.id === "customer") f.customer = v
      else if (cf.id === "account") f.account = v
      else if (cf.id === "remarks") f.remarks = v
    }
    // Sent as ?isChecked=true|false; the API maps absent → all. Rejected is a
    // separate flag, because a refused row is unchecked AND refused.
    if (checkedFilter === "rejected") f.rejected = "true"
    else if (checkedFilter) f.isChecked = checkedFilter
    // Type is driven by the tabs, not a column filter.
    if (kindFilter) f.kind = kindFilter
    return f
  }, [columnFilters, checkedFilter, kindFilter])

  const fetchSort = useMemo(() => {
    if (sorting.length === 0) return null
    return { key: sorting[0].id, direction: sorting[0].desc ? ("desc" as const) : ("asc" as const) }
  }, [sorting])

  const onData = useCallback((d: PageData & { depositSum?: number | null; refundSum?: number | null }) => {
    setRows(d.rows as PaymentRow[])
    setTotalCount(d.totalCount)
    // skipCount responses omit the sums (undefined) — keep the last known values.
    if (d.depositSum !== undefined) setDepositSum(d.depositSum)
    if (d.refundSum !== undefined) setRefundSum(d.refundSum)
  }, [])

  const { fetchState, refresh } = usePaginatedFetch({
    endpoint: "/api/sheets/payments",
    pageSize: PAGE_SIZE,
    page: pagination.pageIndex + 1,
    search: globalFilter,
    filters: fetchFilters,
    sort: fetchSort,
    onData,
  })

  // Stable ref so row-action callbacks captured in column defs call latest refresh.
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  // Reset to page 1 when the query shape (sort/filter/search) changes.
  const handleSortingChange = useCallback((u: SortingState | ((p: SortingState) => SortingState)) => {
    setSorting(u); setPagination((p) => ({ ...p, pageIndex: 0 }))
  }, [])
  const handleColumnFiltersChange = useCallback((u: ColumnFiltersState | ((p: ColumnFiltersState) => ColumnFiltersState)) => {
    setColumnFilters(u); setPagination((p) => ({ ...p, pageIndex: 0 }))
  }, [])
  const handleGlobalFilterChange = useCallback((u: string | ((p: string) => string)) => {
    setGlobalFilter(u); setPagination((p) => ({ ...p, pageIndex: 0 }))
  }, [])
  const handleCheckedFilterChange = useCallback((v: CheckedFilter) => {
    setCheckedFilter(v); setPagination((p) => ({ ...p, pageIndex: 0 }))
  }, [])
  const handleKindFilterChange = useCallback((v: KindFilter) => {
    setKindFilter(v); setPagination((p) => ({ ...p, pageIndex: 0 }))
  }, [])

  async function handleToggleCheck(row: PaymentRow, force = false) {
    if (isAdmin) return
    const newChecked = !row.isChecked
    setRows((prev) =>
      prev.map((r) => (r.rowNumber === row.rowNumber ? { ...r, isChecked: newChecked } : r)),
    )
    try {
      const res = await fetch(`/api/sheets/payments/${row.rowNumber}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isChecked: newChecked, force }),
      })
      // The same money may already be counted. The row goes back to where it
      // was and the question is put, rather than the tick being refused: two
      // transfers of a size days apart are ordinary, and only the statement
      // settles which this is.
      if (res.status === 409) {
        const d = await res.json()
        setRows((prev) =>
          prev.map((r) => (r.rowNumber === row.rowNumber ? { ...r, isChecked: !newChecked } : r)),
        )
        setTickingDuplicate({ row, duplicate: d.duplicate as DuplicatePayment })
        return
      }
      if (!res.ok) throw new Error("Failed")
    } catch {
      setRows((prev) =>
        prev.map((r) => (r.rowNumber === row.rowNumber ? { ...r, isChecked: !newChecked } : r)),
      )
    }
  }

  /* Undoing a refusal, for when the money turns up after all. The row goes
     back to unchecked rather than straight to checked: it returns to the
     queue as a claim, which is what it was before. */
  async function handleUnreject(row: PaymentRow) {
    if (isAdmin) return
    setRows((prev) => prev.map((r) => (
      r.rowNumber === row.rowNumber ? { ...r, rejectedAt: null, rejectReason: "" } : r
    )))
    try {
      const res = await fetch(`/api/sheets/payments/${row.rowNumber}/reject`, { method: "DELETE" })
      if (!res.ok) throw new Error("Failed")
      refreshRef.current()
    } catch {
      setRows((prev) => prev.map((r) => (
        r.rowNumber === row.rowNumber ? { ...r, rejectedAt: row.rejectedAt, rejectReason: row.rejectReason } : r
      )))
    }
  }

  async function handleSaveRemarks(row: PaymentRow, remarks: string) {
    if (remarks === row.remarks) return
    const previous = row.remarks
    setRows((prev) =>
      prev.map((r) => (r.rowNumber === row.rowNumber ? { ...r, remarks } : r)),
    )
    try {
      const res = await fetch(`/api/sheets/payments/${row.rowNumber}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ remarks }),
      })
      if (!res.ok) throw new Error("Failed")
    } catch {
      setRows((prev) =>
        prev.map((r) => (r.rowNumber === row.rowNumber ? { ...r, remarks: previous } : r)),
      )
    }
  }

  async function handleDeleteRow(row: PaymentRow) {
    if (!confirm("Delete this payment? This cannot be undone.")) return
    try {
      const res = await fetch(`/api/sheets/payments/${row.rowNumber}`, { method: "DELETE" })
      if (!res.ok) {
        const d = await res.json()
        throw new Error(d.error ?? "Failed to delete")
      }
      refreshRef.current()
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to delete")
    }
  }

  const columns = useMemo<ColumnDef<PaymentRow, unknown>[]>(() => [
    {
      accessorKey: "event",
      header: "Event",
      size: 130,
      filterFn: "textContains",
    },
    {
      accessorKey: "customer",
      header: "Customer",
      size: 160,
      filterFn: "textContains",
      cell: ({ getValue }) => <span>{displayIg(getValue<string>())}</span>,
    },
    {
      accessorKey: "amount",
      header: "Amount",
      size: 130,
      enableColumnFilter: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <span className="tabular-nums font-medium">{formatAmount(row.original.amount)}</span>
      ),
    },
    {
      accessorKey: "kind",
      header: "Type",
      size: 100,
      enableColumnFilter: false,
      cell: ({ getValue }) => {
        const k = getValue<PaymentRow["kind"]>()
        // Deposit = real money in; refund = cash out; credit = internal
        // overpayment transfer (no cash moved).
        const cls = k === "credit"
          ? "bg-purple-50 text-purple-700 border-purple-200"
          : k === "refund"
            ? "bg-orange-50 text-orange-700 border-orange-200"
            : "bg-surface-muted text-muted border-cream-border"
        const label = k === "credit" ? "Credit" : k === "refund" ? "Refund" : "Deposit"
        return <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-medium border ${cls}`}>{label}</span>
      },
    },
    {
      accessorKey: "account",
      header: "Account",
      size: 120,
      filterFn: "textContains",
      cell: ({ row }) => (
        <span className="text-muted">{row.original.account || "—"}</span>
      ),
    },
    {
      accessorKey: "isChecked",
      header: "✓",
      enableColumnFilter: false,
      enableSorting: false,
      size: 60,
      // The same two marks the phone draws, in the same tinted squares. The
      // desktop had a browser checkbox and a small filled cross of its own, so
      // one screen answered this question in maroon and green and the other in
      // brand red — the same row, decided, looked like two different states
      // depending on which device she opened it on.
      cell: ({ row }) => (
        row.original.rejectedAt ? (
          // A refused row has been decided. Offering a tick beside it invites
          // the one action that would contradict the reason already sent.
          <button
            type="button"
            title={`Rejected: ${row.original.rejectReason}. Click to undo.`}
            onClick={() => handleUnreject(row.original)}
            disabled={isAdmin}
            aria-label="Rejected — click to undo"
            className={`inline-grid place-items-center align-middle p-1 rounded-lg bg-red-50 text-red-600 transition-colors ${
              isAdmin ? "cursor-default" : "cursor-pointer hover:bg-red-100"
            }`}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => handleToggleCheck(row.original)}
            disabled={isAdmin}
            title={row.original.isChecked ? "Checked — click to undo" : "Mark as checked"}
            aria-label={row.original.isChecked ? "Mark as unchecked" : "Mark as checked"}
            aria-pressed={row.original.isChecked}
            className={`inline-grid place-items-center align-middle p-1 rounded-lg transition-colors ${
              row.original.isChecked
                ? "bg-green-100 text-green-700 hover:bg-green-200"
                : "text-faint hover:bg-cream"
            } ${isAdmin ? "cursor-default" : "cursor-pointer"}`}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          </button>
        )
      ),
    },
    {
      accessorKey: "payDate",
      header: "Date",
      size: 100,
      filterFn: "dateRange",
      cell: ({ row }) => (
        <span className="text-muted text-xs whitespace-nowrap">
          {formatDate(row.original.payDate)}
        </span>
      ),
    },
    {
      accessorKey: "remarks",
      header: "Remarks",
      size: 140,
      filterFn: "textContains",
      cell: ({ row }) => (
        <div className="flex items-center gap-1.5 min-w-0">
          <InlineRemarks row={row.original} onSave={handleSaveRemarks} />
          {/* A receipt is offered to her, never asked for — most rows have
              none. Shown as a paperclip rather than a thumbnail so the row
              keeps its height whether or not she attached one. */}
          {row.original.receiptUrl && (
            <a
              href={row.original.receiptUrl}
              target="_blank"
              rel="noreferrer"
              title="She attached a receipt"
              aria-label="Open the receipt she attached"
              className="shrink-0 text-faint hover:text-brand transition-colors"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </a>
          )}
        </div>
      ),
    },
    {
      accessorKey: "createdAt",
      header: "Created",
      size: 110,
      enableColumnFilter: false,
      cell: ({ row }) => (
        <span className="text-faint text-xs whitespace-nowrap">{row.original.createdAt}</span>
      ),
    },
    {
      accessorKey: "updatedAt",
      header: "Updated",
      size: 110,
      enableColumnFilter: false,
      enableHiding: true,
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      enableHiding: false,
      size: 56,
      // One ⋯ rather than three grey icons of the same size. Refusing a payment
      // sends the customer a message and delete throws the row away, and both
      // were drawn as neighbours of the pencil — same weight, same colour, no
      // words. Behind the menu each says what it does before it happens, and
      // the row is left with two controls: the tick, and this.
      cell: ({ row }) => (
        <div className="flex items-center justify-end">
          <RowMenu
            row={row.original}
            isAdmin={isAdmin}
            onEdit={() => setEditingRow(row.original)}
            onReject={() => setRejectingRow(row.original)}
            onUnreject={() => handleUnreject(row.original)}
            onDelete={() => handleDeleteRow(row.original)}
          />
        </div>
      ),
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [isAdmin])

  const refreshButton = useMemo(() => (
    <>
      <button
        onClick={() => { setAddOpen((o) => !o); setEditingRow(null) }}
        className={`inline-flex items-center gap-1.5 h-[38px] px-4 text-sm rounded-lg border transition-colors ${
          addOpen ? "bg-brand-light text-brand border-brand/30" : "bg-brand text-white border-transparent hover:bg-brand-dark"
        }`}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
          <path d="M12 5v14M5 12h14" />
        </svg>
        Add Payment
      </button>
    </>
  ), [addOpen])

  if (fetchState.error) {
    return (
      <div className="rounded-xl border border-cream-border bg-white p-8 text-center text-sm text-red-500">
        {fetchState.error}
        <button onClick={() => refreshRef.current()} className="ml-2 underline hover:no-underline">Retry</button>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {/* Stat cards: Deposit (cash in, 2/3 width) + Refund (cash out, 1/3 width)
          on one row. Sums honour the active filters but ignore the type tab.

          Both are the shop's totals, not the list's, so an admin sees neither
          -- what they need to work this screen is the rows, and the takings and
          the money going back out are the owner's business. The whole row goes
          rather than one card: half a row of stats reads like something failed
          to load. */}
      {!isAdmin && (
      <div className="grid grid-cols-[53fr_47fr] gap-2 sm:gap-4">
        <div className="rounded-xl border border-cream-border border-l-4 border-l-brand bg-white px-3 py-3 sm:px-5 sm:py-4">
          <div className="text-xs font-medium text-faint uppercase tracking-wide">Deposit</div>
          <div className="text-lg sm:text-2xl font-bold text-foreground mt-1 tabular-nums whitespace-nowrap">
            {depositSum !== null ? `Rp ${formatAmount(depositSum)}` : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-cream-border border-l-4 border-l-orange-500 bg-white px-3 py-3 sm:px-5 sm:py-4">
          <div className="text-xs font-medium text-faint uppercase tracking-wide">Refund</div>
          <div className="text-lg sm:text-2xl font-bold text-foreground mt-1 tabular-nums whitespace-nowrap">
            {refundSum !== null ? `Rp ${formatAmount(refundSum)}` : "—"}
          </div>
        </div>
      </div>
      )}

      {/* Type filter tabs */}
      <div className="hidden md:flex items-center gap-1 w-full rounded-xl border border-cream-border bg-white p-1 overflow-x-auto">
        {KIND_TABS.map(({ key, label }) => {
          const active = kindFilter === key
          return (
            <button
              key={key || "all"}
              onClick={() => handleKindFilterChange(key)}
              className={`flex-1 shrink-0 flex items-center justify-center gap-1 px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
                active ? "bg-brand text-white" : "text-muted hover:text-foreground"
              }`}
            >
              {label}
            </button>
          )
        })}
      </div>

      {/* Desktop table */}
      <div className="hidden md:block">
        <DataGrid
          data={rows}
          columns={columns}
          getRowId={(row) => String(row.rowNumber)}
          searchPlaceholder="Search name, amount, account..."
          fullWidthSearch
          tightToolbar
          boldUppercaseHeader
          hideRowCount
          belowToolbar={
            addOpen ? (
              <AddPaymentForm
                options={options}
                isAdmin={isAdmin}
                onAdded={() => refreshRef.current()}
                onClose={() => setAddOpen(false)}
              />
            ) : undefined
          }
          toolbarExtra={
            <div className="w-36 shrink-0">
              <SearchableSelect
                value={checkedFilter}
                onChange={(v) => handleCheckedFilterChange(v as CheckedFilter)}
                options={CHECKED_FILTER_OPTIONS}
                searchable={false}
              />
            </div>
          }
          toolbarExtraEnd={refreshButton}
          initialVisibility={{ createdAt: false, updatedAt: false }}
          serverSide={{
            rowCount: totalCount,
            loading: fetchState.loading,
            sorting,
            onSortingChange: handleSortingChange,
            columnFilters,
            onColumnFiltersChange: handleColumnFiltersChange,
            globalFilter,
            onGlobalFilterChange: handleGlobalFilterChange,
            pagination,
            onPaginationChange: setPagination,
          }}
        />
      </div>

      {/* Mobile cards */}
      <div className="md:hidden flex flex-col gap-2.5">
        <div className="flex gap-2">
          <SearchInput
            value={globalFilter}
            onChange={handleGlobalFilterChange}
            placeholder="Cari nama, nominal, akun…"
            className="flex-1 min-w-0"
          />
          <div className="relative shrink-0" ref={filterRef}>
            <button
              type="button"
              onClick={() => setFilterOpen((o) => !o)}
              aria-label="Filters"
              className="h-full border border-cream-border rounded-lg px-3 py-2 text-sm text-muted-strong bg-white flex items-center gap-1.5 hover:border-brand hover:text-brand transition-colors"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
              </svg>
              {(checkedFilter || kindFilter) && <span className="w-1.5 h-1.5 rounded-full bg-brand" />}
            </button>
            {filterOpen && (
              <div className="absolute right-0 top-full mt-1 z-30 w-52 rounded-lg border border-cream-border bg-white shadow-lg p-3 flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-muted">Status</span>
                  <div className="flex flex-col gap-0.5">
                    {CHECKED_FILTER_OPTIONS.map((o) => (
                      <button
                        key={o.value}
                        type="button"
                        onClick={() => handleCheckedFilterChange(o.value as CheckedFilter)}
                        className={`text-left px-3 py-1.5 rounded-lg text-xs transition-colors ${
                          checkedFilter === o.value ? "bg-brand/10 text-brand font-medium" : "text-muted-strong hover:bg-surface-muted"
                        }`}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-muted">Type</span>
                  <div className="flex flex-col gap-0.5">
                    {KIND_FILTER_OPTIONS.map((o) => (
                      <button
                        key={o.value}
                        type="button"
                        onClick={() => handleKindFilterChange(o.value as KindFilter)}
                        className={`text-left px-3 py-1.5 rounded-lg text-xs transition-colors ${
                          kindFilter === o.value ? "bg-brand/10 text-brand font-medium" : "text-muted-strong hover:bg-surface-muted"
                        }`}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        {rows.length === 0 ? (
          <div className="rounded-xl border border-cream-border bg-white p-8 text-center text-sm text-faint">
            {fetchState.loading ? "Loading…" : globalFilter ? "No matches" : "No payments yet"}
          </div>
        ) : (
          rows.map((row) => (
            <PaymentCard
              key={row.rowNumber}
              row={row}
              isAdmin={isAdmin}
              onToggleCheck={() => handleToggleCheck(row)}
              onReject={() => setRejectingRow(row)}
              onUnreject={() => handleUnreject(row)}
              onEdit={() => setEditingRow(row)}
              onDelete={() => handleDeleteRow(row)}
            />
          ))
        )}
        {totalCount > PAGE_SIZE && (
          <div className="flex items-center justify-between gap-3 pt-1">
            <button type="button" disabled={pagination.pageIndex === 0} onClick={() => setPagination((p) => ({ ...p, pageIndex: p.pageIndex - 1 }))} className="px-3 py-1.5 rounded-lg border border-cream-border text-sm text-muted-strong disabled:opacity-40">Prev</button>
            <span className="text-xs text-faint">Page {pagination.pageIndex + 1} of {Math.max(1, Math.ceil(totalCount / PAGE_SIZE))}</span>
            <button type="button" disabled={(pagination.pageIndex + 1) * PAGE_SIZE >= totalCount} onClick={() => setPagination((p) => ({ ...p, pageIndex: p.pageIndex + 1 }))} className="px-3 py-1.5 rounded-lg border border-cream-border text-sm text-muted-strong disabled:opacity-40">Next</button>
          </div>
        )}
      </div>

      {/* Mobile add FAB */}
      <button
        type="button"
        onClick={() => setMobileAddOpen(true)}
        aria-label="Add payment"
        className="md:hidden fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 w-14 h-14 rounded-full bg-brand text-white text-3xl leading-none shadow-lg flex items-center justify-center active:bg-brand/90"
      >
        +
      </button>

      {/* Mobile add bottom sheet */}
      {mobileAddOpen && (
        <MobileAddPaymentSheet
          options={options}
          isAdmin={isAdmin}
          onClose={() => setMobileAddOpen(false)}
          onAdded={() => { refreshRef.current(); setMobileAddOpen(false); window.scrollTo({ top: 0, behavior: "smooth" }) }}
        />
      )}

      {tickingDuplicate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-cream-border p-5 space-y-3">
            <div>
              <h3 className="text-base font-bold">This may already be counted</h3>
              <p className="text-xs text-muted mt-0.5">
                {tickingDuplicate.row.customer} · {tickingDuplicate.row.event} · Rp{" "}
                {Number(tickingDuplicate.row.amount).toLocaleString("id-ID")}
              </p>
            </div>
            <DuplicatePaymentPrompt
              duplicate={tickingDuplicate.duplicate}
              saveLabel="Tick anyway"
              onSaveAnyway={() => {
                const held = tickingDuplicate
                setTickingDuplicate(null)
                void handleToggleCheck(held.row, true)
              }}
              onCancel={() => setTickingDuplicate(null)}
            />
          </div>
        </div>
      )}

      {rejectingRow && (
        <RejectPaymentModal
          row={rejectingRow}
          onClose={() => setRejectingRow(null)}
          onDone={() => { setRejectingRow(null); refreshRef.current() }}
        />
      )}
      {editingRow && (
        <EditPaymentModal
          row={editingRow}
          options={options}
          isAdmin={isAdmin}
          onClose={() => setEditingRow(null)}
          onSaved={() => { setEditingRow(null); refreshRef.current() }}
          onDeleted={() => { setEditingRow(null); refreshRef.current() }}
        />
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Inline-editable Remarks cell
// ---------------------------------------------------------------------------

function InlineRemarks({
  row,
  onSave,
}: {
  row: PaymentRow
  onSave: (row: PaymentRow, remarks: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(row.remarks)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { if (editing) inputRef.current?.focus() }, [editing])
  // Re-sync when the row changes externally (e.g. refresh) and we're not editing.
  useEffect(() => { if (!editing) setValue(row.remarks) }, [row.remarks, editing])

  function commit() {
    setEditing(false)
    const next = value.trim()
    if (next !== row.remarks) onSave(row, next)
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); commit() }
          if (e.key === "Escape") { setValue(row.remarks); setEditing(false) }
        }}
        placeholder="Add remark…"
        className="w-full max-w-[220px] border border-cream-border rounded px-1.5 py-0.5 text-sm text-foreground bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
      />
    )
  }

  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      title="Click to edit remarks"
      className="text-left text-sm text-muted uppercase truncate block max-w-[220px] w-full hover:text-brand transition-colors"
    >
      {row.remarks || <span className="text-faint normal-case">Add remark…</span>}
    </button>
  )
}

// ---------------------------------------------------------------------------
// Edit Payment Modal
// ---------------------------------------------------------------------------

function EditPaymentModal({
  row,
  options,
  isAdmin,
  onClose,
  onSaved,
  onDeleted,
}: {
  row: PaymentRow
  options: ReturnType<typeof useSheetOptions>
  isAdmin: boolean
  onClose: () => void
  onSaved: (updated: Partial<PaymentRow> & { rowNumber: number }) => void
  onDeleted: (rowNumber: number) => void
}) {
  const [form, setForm] = useState<EditForm>({
    event: row.event,
    customer: row.customer,
    amount: String(row.amount),
    account: row.account,
    isChecked: row.isChecked,
    payDate: row.payDate,
    remarks: row.remarks,
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  useModalDismiss(onClose)

  const customerOptions = useMemo(
    () => (options?.customers ?? []).map((c) => ({ value: c, label: displayIg(c), meta: options?.customerMobiles?.[c] || undefined })),
    [options],
  )
  const accountOptions = useMemo(
    () => (options?.accounts ?? FALLBACK_ACCOUNT_OPTIONS).map((a) => ({ value: a, label: a })),
    [options],
  )

  async function handleSave() {
    setSaving(true)
    setError("")
    try {
      const res = await fetch(`/api/sheets/payments/${row.rowNumber}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: form.event,
          customer: form.customer,
          amount: Number(form.amount),
          account: form.account,
          isChecked: form.isChecked,
          payDate: form.payDate,
          remarks: form.remarks,
        }),
      })
      if (!res.ok) {
        const d = await res.json()
        throw new Error(d.error ?? "Failed to save")
      }
      onSaved({
        rowNumber: row.rowNumber,
        event: form.event,
        customer: form.customer,
        amount: Number(form.amount),
        account: form.account,
        isChecked: form.isChecked,
        payDate: form.payDate,
        remarks: form.remarks,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save")
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    if (!confirm("Delete this payment? This cannot be undone.")) return
    try {
      const res = await fetch(`/api/sheets/payments/${row.rowNumber}`, { method: "DELETE" })
      if (!res.ok) {
        const d = await res.json()
        throw new Error(d.error ?? "Failed to delete")
      }
      onDeleted(row.rowNumber)
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to delete")
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:px-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-t-xl shadow-xl border-x border-t border-cream-border md:border w-full max-h-[90vh] overflow-y-auto md:max-w-md md:rounded-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="px-5 py-4 border-b border-cream-border md:border-b-0 md:pb-0 flex items-center justify-between">
          <h3 className="text-base md:text-sm font-semibold text-foreground">Edit Payment</h3>
        </div>

        <div className="px-5 py-4 space-y-3">
          <div>
            <label className={LABEL}>Event</label>
            <EventSelect value={form.event} onChange={(v) => setForm({ ...form, event: v })} events={options?.events ?? []} />
          </div>
          <div>
            <label className={LABEL}>Customer</label>
            <SearchableSelect
              value={form.customer}
              onChange={(v) => setForm({ ...form, customer: v })}
              options={customerOptions}
              placeholder="Customer..."
              allowNewValue
              searchMeta
            />
          </div>
          <div className="flex gap-3">
            <div className="flex-1 min-w-0">
              <label className={LABEL}>Amount</label>
              <input type="number" min="0" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={INPUT_CLASS_TALL} />
            </div>
            {/* Mobile: shrink the select trigger to py-1 so it matches the
                Amount input's height; desktop keeps the default py-2. */}
            <div className="flex-1 min-w-0">
              <label className={LABEL}>Account</label>
              <SearchableSelect
                value={form.account}
                onChange={(v) => setForm({ ...form, account: v })}
                options={accountOptions}
                placeholder="Account..."
                allowNewValue
              />
            </div>
          </div>
          <div className="hidden">
            <input type="checkbox" checked={form.isChecked} onChange={(e) => setForm({ ...form, isChecked: e.target.checked })} disabled={isAdmin} id="edit-checked" className="accent-brand disabled:cursor-default" />
            <label htmlFor="edit-checked" className="text-xs text-muted">Checked</label>
          </div>
          <div className="flex gap-3">
            <div className="flex-1 min-w-0">
              <label className={LABEL}>Date</label>
              <input type="date" value={form.payDate} onChange={(e) => setForm({ ...form, payDate: e.target.value })} className={DATE_INPUT_CLASS} />
            </div>
            <div className="flex-1 min-w-0">
              <label className={LABEL}>Remarks</label>
              <input type="text" value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} placeholder="Optional" className={INPUT_CLASS_TALL} />
            </div>
          </div>

          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>

        <div className="px-5 pt-3 pb-8 md:py-3 flex items-center gap-2">
          <button
            type="button"
            onClick={handleDelete}
            aria-label="Delete"
            className="inline-flex items-center justify-center h-[38px] border border-cream-border rounded-lg px-3 text-sm text-faint hover:border-brand hover:text-brand disabled:opacity-50 transition-colors"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6h18" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /><path d="M10 11v6" /><path d="M14 11v6" />
            </svg>
          </button>
          <button onClick={onClose} disabled={saving} className="ml-auto px-4 py-2 rounded-lg border border-cream-border text-muted-strong text-sm hover:border-brand hover:text-brand disabled:opacity-50 transition-colors">
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-brand text-white text-sm font-medium hover:bg-brand/90 disabled:opacity-50 transition-colors"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Add Payment Form
// ---------------------------------------------------------------------------

function AddPaymentForm({
  options,
  isAdmin,
  onAdded,
  onClose,
}: {
  options: ReturnType<typeof useSheetOptions>
  /** Ticking is the owner's alone, so only an owner is offered her claim. */
  isAdmin: boolean
  onAdded: () => void
  onClose: () => void
}) {
  const [event, setEvent, rememberEvent] = useRememberedValue(
    "yubisayu.lastPaymentEvent", options ? options.events : null,
  )
  const [customer, setCustomer] = useState("")
  const [amount, setAmount] = useState("")
  const [account, setAccount] = useState("BCA")
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [remarks, setRemarks] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(null)

  const customerOptions = useMemo(
    () => (options?.customers ?? []).map((c) => ({ value: c, label: displayIg(c), meta: options?.customerMobiles?.[c] || undefined })),
    [options],
  )
  const accountOptions = useMemo(
    () => (options?.accounts ?? FALLBACK_ACCOUNT_OPTIONS).map((a) => ({ value: a, label: a })),
    [options],
  )

  const canSubmit = Boolean(event) && Boolean(customer) && Boolean(amount) && Number(amount) > 0

  // What the shop may already have for this money. Held rather than saved, so
  // whoever is looking decides which it is.
  const [duplicate, setDuplicate] = useState<DuplicatePayment | null>(null)

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    void save(false)
  }

  async function save(force: boolean) {
    if (!canSubmit) return
    setSubmitting(true)
    setFeedback(null)
    try {
      const res = await fetch("/api/sheets/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event, customer, amount: Number(amount), account, isChecked: false, payDate, remarks, force }),
      })
      // Not an error: the same money may already be written down. What she
      // typed stays exactly where it is while she decides.
      if (res.status === 409) {
        const d = await res.json()
        setDuplicate(d.duplicate as DuplicatePayment)
        return
      }
      if (!res.ok) {
        const d = await res.json()
        throw new Error(d.error ?? "Failed to save")
      }
      setDuplicate(null)
      rememberEvent(event)
      setFeedback({ type: "success", message: "Payment added" })
      setCustomer("")
      setAmount("")
      setRemarks("")
      onAdded()
    } catch (err) {
      setFeedback({ type: "error", message: err instanceof Error ? err.message : "Failed to save" })
    } finally {
      setSubmitting(false)
    }
  }

  /** Her own claim counted, and no second row written. */
  async function tickHers(id: number) {
    setSubmitting(true)
    try {
      const res = await fetch(`/api/sheets/payments/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isChecked: true, force: true }),
      })
      if (!res.ok) throw new Error("Failed to tick her claim")
      setDuplicate(null)
      rememberEvent(event)
      setFeedback({ type: "success", message: "Her claim ticked" })
      setCustomer("")
      setAmount("")
      setRemarks("")
      onAdded()
    } catch (err) {
      setFeedback({ type: "error", message: err instanceof Error ? err.message : "Failed to save" })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="rounded-xl border border-cream-border bg-white p-4">
      <div className="mb-3">
        <h3 className="text-sm font-semibold text-foreground">Add Payment</h3>
      </div>
      <form onSubmit={handleSubmit} className="flex items-end gap-3 flex-wrap">
        <div>
          <label className={LABEL}>Event <span className="text-brand">*</span></label>
          <div style={{ width: "10rem" }}>
            <EventSelect value={event} onChange={(v) => { setEvent(v); setFeedback(null) }} events={options?.events ?? []} />
          </div>
        </div>
        <div className="flex-1 min-w-[14rem]">
          <label className={LABEL}>Customer <span className="text-brand">*</span></label>
          <SearchableSelect
            value={customer}
            onChange={(v) => { setCustomer(v); setFeedback(null) }}
            options={customerOptions}
            placeholder="Customer..."
            allowNewValue
            searchMeta
          />
        </div>
        <div>
          <label className={LABEL}>Amount <span className="text-brand">*</span></label>
          <input type="number" min="0" value={amount} onChange={(e) => { setAmount(e.target.value); setFeedback(null) }} placeholder="0" className={INPUT_CLASS_TALL} style={{ width: "7rem" }} />
        </div>
        <div>
          <label className={LABEL}>Account</label>
          <div style={{ width: "9rem" }}>
            <SearchableSelect
              value={account}
              onChange={setAccount}
              options={accountOptions}
              placeholder="Account..."
              allowNewValue
            />
          </div>
        </div>
        <div>
          <label className={LABEL}>Date</label>
          <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} className={INPUT_CLASS_TALL} style={{ width: "9rem" }} />
        </div>
        <div>
          <label className={LABEL}>Remarks</label>
          <input type="text" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" className={INPUT_CLASS_TALL} style={{ width: "9rem" }} />
        </div>
        <div className="w-full flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 rounded-lg border border-cream-border text-muted-strong text-sm hover:border-brand hover:text-brand disabled:opacity-50 transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || !canSubmit}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-brand text-white hover:bg-brand-dark transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
          >
            {submitting ? "Saving…" : "Add"}
          </button>
        </div>
      </form>
      {duplicate && (
        <div className="mt-2">
          <DuplicatePaymentPrompt
            duplicate={duplicate}
            busy={submitting}
            saveLabel="Save anyway"
            onTickHers={
              !isAdmin && duplicate.reportedBy === "customer" && !duplicate.isChecked
                ? () => void tickHers(duplicate.id)
                : undefined
            }
            onSaveAnyway={() => void save(true)}
            onCancel={() => setDuplicate(null)}
          />
        </div>
      )}
      {feedback && <p className={`text-xs mt-2 ${feedback.type === "success" ? "text-green-600" : "text-red-600"}`}>{feedback.message}</p>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// The row menu, on both screens
// ---------------------------------------------------------------------------

/**
 * Everything that is not "the money arrived", named in words.
 *
 * The tick column answers the only question asked of most rows. The rarer
 * things -- correcting a figure, telling her it did not arrive, throwing the
 * row away -- live here, where each one is read before it is chosen.
 */
function RowMenu({
  row, isAdmin, onEdit, onReject, onUnreject, onDelete,
}: {
  row: PaymentRow
  isAdmin: boolean
  onEdit: () => void
  onReject: () => void
  onUnreject: () => void
  onDelete: () => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const h = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener("pointerdown", h)
    return () => document.removeEventListener("pointerdown", h)
  }, [open])

  // Refusing is only on offer while the payment is still a question: a row
  // already ticked is money found, and a row already refused carries a reason
  // she has been sent.
  const canReject = !row.isChecked && !row.rejectedAt && !isAdmin
  const item = "flex w-full items-center gap-2 px-3 py-2 text-xs text-left transition-colors hover:bg-surface-muted"

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o) }}
        aria-label={`More for ${displayIg(row.customer)}`}
        aria-expanded={open}
        className="px-1.5 py-0.5 rounded-lg text-faint hover:text-foreground hover:bg-cream transition-colors leading-none text-base font-bold tracking-wider"
      >
        ⋯
      </button>
      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full mt-1 z-30 w-52 rounded-lg border border-cream-border bg-white shadow-lg overflow-hidden flex flex-col"
        >
          <button type="button" className={`${item} text-muted-strong`} onClick={() => { setOpen(false); onEdit() }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4Z" />
            </svg>
            Edit
          </button>
          {canReject && (
            <button type="button" className={`${item} text-red-600 border-t border-cream-border`} onClick={() => { setOpen(false); onReject() }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M15 9l-6 6M9 9l6 6" />
              </svg>
              Could not confirm…
            </button>
          )}
          {row.rejectedAt && !isAdmin && (
            <button type="button" className={`${item} text-muted-strong border-t border-cream-border`} onClick={() => { setOpen(false); onUnreject() }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                <path d="M3 3v5h5" />
              </svg>
              Undo the refusal
            </button>
          )}
          <button type="button" className={`${item} text-red-600 border-t border-cream-border`} onClick={() => { setOpen(false); onDelete() }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 6h18" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
              <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            </svg>
            Delete
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Mobile: single-payment card
// ---------------------------------------------------------------------------

function PaymentCard({
  row,
  isAdmin,
  onToggleCheck,
  onReject,
  onUnreject,
  onEdit,
  onDelete,
}: {
  row: PaymentRow
  isAdmin: boolean
  onToggleCheck: () => void
  /** Could not find the money. The same decision the table offers, which this
   *  card had no way to make — a phone was a screen for reading payments and
   *  not for answering them. */
  onReject: () => void
  onUnreject: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  /**
   * The answer given as a movement, because a thumb is already holding the
   * phone: right for money arrived, left for could not confirm.
   *
   * The menu stays exactly where it was. A gesture nobody has been told about
   * cannot be the only way to reach a decision -- this is the shortcut for the
   * hand that knows it, not the door.
   */
  const [dx, setDx] = useState(0)
  const [sliding, setSliding] = useState(false)
  const start = useRef<number | null>(null)
  const dragged = useRef(false)
  // Far enough that a thumb travelling down a list does not answer a payment
  // on the way past.
  const THROW = 76
  const decided = Boolean(row.isChecked || row.rejectedAt)
  const canSwipe = !isAdmin && !decided

  function down(e: React.PointerEvent) {
    if (!canSwipe || (e.target as HTMLElement).closest("button")) return
    start.current = e.clientX
    dragged.current = false
    setSliding(true)
  }
  function move(e: React.PointerEvent) {
    if (start.current === null) return
    const d = e.clientX - start.current
    if (Math.abs(d) > 6) dragged.current = true
    setDx(d)
  }
  function up() {
    if (start.current === null) return
    const thrown = dx
    start.current = null
    setSliding(false)
    setDx(0)
    if (thrown > THROW) onToggleCheck()
    else if (thrown < -THROW) onReject()
  }

  const intent = dx > 12 ? "yes" : dx < -12 ? "no" : null

  return (
    <div className="relative rounded-xl overflow-hidden" style={{ touchAction: "pan-y" }}>
      {/* What the movement is about to do, read from under the card. */}
      {intent && (
        <div
          className={`absolute inset-0 flex items-center px-4 text-xs font-bold ${
            intent === "yes" ? "justify-start bg-green-100 text-green-700" : "justify-end bg-red-50 text-red-600"
          }`}
        >
          {intent === "yes" ? "Sudah dicek" : "Tidak ketemu uangnya"}
        </div>
      )}
      <div
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onClick={() => { if (!dragged.current) onEdit() }}
        style={{ transform: `translateX(${dx}px)`, transition: sliding ? undefined : "transform .18s ease-out" }}
        className="relative rounded-xl border border-cream-border bg-white p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] flex flex-col gap-2 cursor-pointer active:bg-cream"
      >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-foreground uppercase truncate">{displayIg(row.customer)}</div>
          <div className="text-xs text-muted mt-2 truncate uppercase">{row.remarks}</div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {row.rejectedAt ? (
            // A refused row has been decided, so the tick is not on offer:
            // ticking it would contradict the reason already sent to her.
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onUnreject() }}
              disabled={isAdmin}
              aria-label="Ditolak — ketuk untuk batalkan"
              className={`p-1 rounded-lg bg-red-50 text-red-600 transition-colors ${
                isAdmin ? "cursor-default" : "cursor-pointer active:bg-red-100"
              }`}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          ) : (
            <>
              {/* The cross has moved into the menu, and into a leftward swipe.
                  Two marks side by side made the card ask its question twice. */}
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onToggleCheck() }}
                disabled={isAdmin}
                aria-label={row.isChecked ? "Tandai belum dicek" : "Tandai sudah dicek"}
                className={`p-1 rounded-lg transition-colors ${
                  row.isChecked
                    ? "bg-green-100 text-green-700 active:bg-green-200"
                    : "text-faint active:bg-cream"
                } ${isAdmin ? "cursor-default" : "cursor-pointer"}`}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </button>
            </>
          )}
          <RowMenu
            row={row}
            isAdmin={isAdmin}
            onEdit={onEdit}
            onReject={onReject}
            onUnreject={onUnreject}
            onDelete={onDelete}
          />
        </div>
      </div>

      {row.rejectedAt && row.rejectReason && (
        <div className="text-[11px] text-red-700 bg-red-50 border border-red-100 rounded-lg px-2 py-1">
          {row.rejectReason}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-cream-border pt-2">
        <div className="text-xs text-faint uppercase truncate min-w-0">{row.event} · {formatDate(row.payDate)}{row.account ? ` · ${row.account}` : ""}</div>
        <span className="text-sm font-semibold tabular-nums text-foreground whitespace-nowrap shrink-0">Rp {formatAmount(row.amount)}</span>
      </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Mobile: add-payment bottom sheet
// ---------------------------------------------------------------------------

function MobileAddPaymentSheet({
  options,
  isAdmin,
  onClose,
  onAdded,
}: {
  options: ReturnType<typeof useSheetOptions>
  /** Ticking is the owner's alone, so only an owner is offered her claim. */
  isAdmin: boolean
  onClose: () => void
  onAdded: () => void
}) {
  const [event, setEvent, rememberEvent] = useRememberedValue(
    "yubisayu.lastPaymentEvent", options ? options.events : null,
  )
  const [customer, setCustomer] = useState("")
  const [amount, setAmount] = useState("")
  const [account, setAccount] = useState("BCA")
  // New mobile-added payments default to unchecked (the checkbox was removed
  // from this sheet); the value is still sent so the API shape is unchanged.
  const isChecked = false
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [remarks, setRemarks] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const customerOptions = useMemo(
    () => (options?.customers ?? []).map((c) => ({ value: c, label: displayIg(c), meta: options?.customerMobiles?.[c] || undefined })),
    [options],
  )
  const accountOptions = useMemo(
    () => (options?.accounts ?? FALLBACK_ACCOUNT_OPTIONS).map((a) => ({ value: a, label: a })),
    [options],
  )

  const canSubmit = Boolean(event) && Boolean(customer) && Boolean(amount) && Number(amount) > 0

  // What the shop may already have for this money. Held rather than saved, so
  // whoever is looking decides which it is.
  const [duplicate, setDuplicate] = useState<DuplicatePayment | null>(null)

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    void save(false)
  }

  async function save(force: boolean) {
    if (!canSubmit) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch("/api/sheets/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event, customer, amount: Number(amount), account, isChecked, payDate, remarks, force }),
      })
      // Not an error: the same money may already be written down. What was
      // typed stays where it is while somebody decides.
      if (res.status === 409) {
        const d = await res.json()
        setDuplicate(d.duplicate as DuplicatePayment)
        return
      }
      if (!res.ok) {
        const d = await res.json()
        throw new Error(d.error ?? "Failed to save")
      }
      setDuplicate(null)
      rememberEvent(event)
      onAdded()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save")
    } finally {
      setSubmitting(false)
    }
  }

  /** Her own claim counted, and no second row written. */
  async function tickHers(id: number) {
    setSubmitting(true)
    try {
      const res = await fetch(`/api/sheets/payments/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isChecked: true, force: true }),
      })
      if (!res.ok) throw new Error("Failed to tick her claim")
      setDuplicate(null)
      rememberEvent(event)
      onAdded()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="md:hidden fixed inset-0 z-40 flex items-end bg-black/40" onClick={onClose}>
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full bg-white rounded-t-xl p-5 pb-8 flex flex-col gap-3 max-h-[88vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between -mx-5 px-5 border-b border-cream-border pb-3">
          <span className="text-base font-semibold text-foreground">Add Payment</span>
        </div>

        <div>
          <label className={LABEL}>Event <span className="text-brand">*</span></label>
          <EventSelect value={event} onChange={setEvent} events={options?.events ?? []} />
        </div>
        <div>
          <label className={LABEL}>Customer <span className="text-brand">*</span></label>
          <SearchableSelect
            value={customer}
            onChange={setCustomer}
            options={customerOptions}
            placeholder="Customer..."
            allowNewValue
            searchMeta
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={LABEL}>Amount <span className="text-brand">*</span></label>
            <input type="number" min="0" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" className={INPUT_CLASS_TALL} />
          </div>
          <div>
            <label className={LABEL}>Account</label>
            <SearchableSelect
              value={account}
              onChange={setAccount}
              options={accountOptions}
              placeholder="Account..."
              allowNewValue
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={LABEL}>Date</label>
            <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} className={DATE_INPUT_CLASS} />
          </div>
          <div>
            <label className={LABEL}>Remarks</label>
            <input type="text" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" className={INPUT_CLASS_TALL} />
          </div>
        </div>

        {duplicate && (
          <DuplicatePaymentPrompt
            duplicate={duplicate}
            busy={submitting}
            onTickHers={
              !isAdmin && duplicate.reportedBy === "customer" && !duplicate.isChecked
                ? () => void tickHers(duplicate.id)
                : undefined
            }
            onSaveAnyway={() => void save(true)}
            onCancel={() => setDuplicate(null)}
          />
        )}

        {error && <p className="text-xs text-red-500">{error}</p>}

        <div className="flex items-center justify-end gap-2 mt-1">
          <button type="button" onClick={onClose} disabled={submitting} className="px-4 py-2 rounded-lg border border-cream-border text-muted-strong text-sm hover:border-brand hover:text-brand disabled:opacity-50 transition-colors">
            Cancel
          </button>
          <button type="submit" disabled={submitting || !canSubmit} className="px-4 py-2 rounded-lg bg-brand text-white text-sm font-medium hover:bg-brand/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
            {submitting ? "Saving…" : "Add"}
          </button>
        </div>
      </form>
    </div>
  )
}


// ─── Rejecting a reported payment ────────────────────────────────────────────
// She reads the reason on her invoice and in her inbox, so it has to say
// something she can act on. Four cover nearly every case; the note is for the
// fifth. Nothing is deleted — the row stays exactly as she sent it, next to
// the reason it was refused.

const REJECT_REASONS = [
  "Nothing arrived in that account yet.",
  "The amount does not match what arrived.",
  "We cannot find that sender name.",
  "That payment is already recorded.",
]

function RejectPaymentModal({
  row, onClose, onDone,
}: { row: PaymentRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState(REJECT_REASONS[0])
  const [note, setNote] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")
  useModalDismiss(onClose)

  async function submit() {
    setSubmitting(true)
    setError("")
    try {
      const res = await fetch(`/api/sheets/payments/${row.rowNumber}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: note.trim() ? `${reason} ${note.trim()}` : reason }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error ?? "Failed to reject payment")
      }
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reject payment")
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
      {/* Reachable from a phone now, where the whole dialog has to fit above
          the keyboard — six reasons and a note is taller than a small screen. */}
      <div className="w-full max-w-md max-h-[88vh] overflow-y-auto rounded-2xl bg-white border border-cream-border p-5 space-y-3">
        <div>
          <h3 className="text-base font-bold">Could not confirm</h3>
          <p className="text-xs text-muted mt-0.5">
            {row.customer} · {row.event} · Rp {Number(row.amount).toLocaleString("id-ID")}
            {row.account ? ` · ${row.account}` : ""}
            {row.remarks ? ` · ${row.remarks}` : ""}
          </p>
        </div>

        <div className="space-y-1.5">
          {REJECT_REASONS.map((r) => (
            <label
              key={r}
              className="flex items-start gap-2 text-sm px-3 py-2 rounded-lg border border-cream-border cursor-pointer hover:border-brand"
            >
              <input
                type="radio"
                name="reject-reason"
                checked={reason === r}
                onChange={() => setReason(r)}
                className="mt-1 accent-brand"
              />
              <span>{r}</span>
            </label>
          ))}
        </div>

        <div>
          <label className="block text-xs font-medium text-muted mb-1">Anything to add</label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional"
            className="w-full px-3 py-2 rounded-lg border border-cream-border text-sm focus:outline-none focus:ring-2 focus:ring-brand/30"
          />
        </div>

        <p className="text-xs text-muted">They get this in their inbox and on the order.</p>
        {error && <p className="text-xs text-red-500">{error}</p>}

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 rounded-lg border border-cream-border text-muted-strong text-sm hover:border-brand hover:text-brand disabled:opacity-50 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={submitting}
            className="px-4 py-2 rounded-lg bg-brand text-white text-sm font-medium hover:bg-brand/90 disabled:opacity-50 transition-colors"
          >
            {submitting ? "Sending…" : "Send reason"}
          </button>
        </div>
      </div>
    </div>
  )
}
