"use client"

// The Products page's family dialogs: "Link as variants" from the selection bar, and the
// family row's ⋯ menu (rename, change store, unlink all). The page component owns when they
// open; these own their own form state and their one request each.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ProductRow, FamilyMeta } from "@/lib/db"
import { suggestFamily } from "@/lib/family-labels"
import { productCountText } from "@/lib/product-list-items"
import { useModalDismiss } from "@/hooks/useModalDismiss"
import SearchableSelect from "@/components/SearchableSelect"
import Button from "@/components/Button"
import { useProductPhoto } from "@/components/product-photos/ProductPhotoButton"

const inputCls =
  "w-full border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors disabled:opacity-50"
const readOnlyCls =
  "w-full border border-cream-border rounded-lg px-3 py-2 text-sm bg-surface-muted text-muted-strong truncate"

/** The same overlay + panel the Edit Product modal uses: a bottom sheet on a phone. */
export function ModalShell({ onClose, width = "md:max-w-lg", children }: {
  onClose: () => void
  width?: string
  children: React.ReactNode
}) {
  useModalDismiss(onClose)
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:px-4" onClick={onClose}>
      <div
        className={`bg-white rounded-t-xl md:rounded-xl border-x border-t border-cream-border md:border shadow-xl p-6 pb-8 md:pb-6 w-full max-h-[90vh] overflow-y-auto flex flex-col gap-4 ${width}`}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  )
}

export function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null
  return <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">{message}</div>
}

// ─── Link as variants ──────────────────────────────────────────────────────

/**
 * Links the ticked products into one family. The name and labels are filled in from the
 * names (the shared leading words, and what each has left over) and are all editable.
 *
 * `products` are the ticked products the page has rows for. A family's members hidden by the
 * search are ticked too but have no row here; they are already in that family, and `keptCount`
 * says how many stay as they are. When one of the products is already in a family, the rest
 * join it and its name stands — the server ignores the name in that case.
 */
export function LinkVariantsDialog({ products, families, keptCount, onClose, onLinked }: {
  products: ProductRow[]
  families: Record<number, FamilyMeta>
  keptCount: number
  onClose: () => void
  onLinked: () => void
}) {
  const joining = useMemo(() => {
    const ids = [...new Set(products.map((p) => p.familyId).filter((f): f is number => f != null))]
    return ids.length === 1 ? families[ids[0]] ?? null : null
  }, [products, families])

  const suggestion = useMemo(() => suggestFamily(products.map((p) => p.name)), [products])
  const [name, setName] = useState(joining?.name ?? suggestion.familyName)
  // A member that already has a label keeps it; the rest take the suggestion.
  const [labels, setLabels] = useState<string[]>(
    () => products.map((p, i) => p.variantLabel ?? suggestion.labels[i] ?? p.name),
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const stores = [...new Set(products.map((p) => p.store))]

  async function submit() {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch("/api/sheets/product-families", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          members: products.map((p, i) => ({ id: p.id, label: labels[i] ?? "" })),
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? "Failed to link products")
      onLinked()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to link products")
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalShell onClose={saving ? () => {} : onClose}>
      <div className="flex items-center justify-between -mx-6 px-6 border-b border-cream-border pb-3 md:mx-0 md:px-0 md:border-b-0 md:pb-0">
        <span className="text-base md:text-sm font-semibold text-foreground">Link as variants</span>
        <span className="text-xs text-faint">{products.length} products</span>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Family name</span>
          {joining ? (
            <div className={readOnlyCls} title="They join this family, so its name stands">{joining.name}</div>
          ) : (
            <input value={name} onChange={(e) => setName(e.target.value)} disabled={saving} autoFocus className={inputCls} />
          )}
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Store</span>
          <div className={readOnlyCls} title={stores.join(", ")}>{stores.join(", ") || "—"}</div>
        </div>
      </div>

      {joining && (
        <p className="text-xs text-muted -mt-2">
          One of these is already in &ldquo;{joining.name}&rdquo;, so the others join it.
        </p>
      )}

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted">
          Variant labels <span className="text-faint font-normal">· filled in from the part of each name that differs</span>
        </span>
        <div className="rounded-lg border border-cream-border divide-y divide-cream-border text-sm max-h-72 overflow-y-auto">
          {products.map((p, i) => (
            <div key={`${p.id}-${i}`} className="flex items-center gap-3 px-3 py-2">
              <span className="flex-1 min-w-0 truncate text-muted-strong" title={p.name}>{p.name}</span>
              <input
                value={labels[i] ?? ""}
                onChange={(e) => setLabels((ls) => ls.map((l, j) => (j === i ? e.target.value : l)))}
                disabled={saving}
                aria-label={`Variant label for ${p.name}`}
                className="w-32 border border-cream-border rounded-lg px-2 py-1 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors disabled:opacity-50"
              />
            </div>
          ))}
          {keptCount > 0 && (
            <div className="px-3 py-2 text-xs text-faint">
              + {keptCount} already in the family, hidden by the search, kept as they are
            </div>
          )}
        </div>
      </div>

      <ErrorBox message={error} />

      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button onClick={submit} disabled={saving || products.length < 2}>
          {saving ? "Linking…" : `Link ${products.length}`}
        </Button>
      </div>
    </ModalShell>
  )
}

// ─── Family ⋯ menu ─────────────────────────────────────────────────────────

/**
 * The family row's ⋯: rename, change store, unlink all. The panel is position:fixed off the
 * button's rect (as InfoPopover does) because the grid's cells clip anything absolute.
 */
/** Confirm, then dissolve the family (its products stay); onDone after a success, an alert on
 *  failure. Shared by the desktop menu and the mobile sheet. */
export async function unlinkFamily(family: FamilyMeta, onDone: () => void): Promise<void> {
  if (!confirm(`Unlink all ${productCountText(family.variantCount)} of "${family.name}"? The products stay; only the family goes.`)) return
  try {
    const res = await fetch(`/api/sheets/product-families/${family.id}`, { method: "DELETE" })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error ?? "Failed to unlink")
    onDone()
  } catch (err) {
    alert(err instanceof Error ? err.message : "Failed to unlink")
  }
}

export function FamilyMenu({ family, mainProductId, onEdit, onChanged }: {
  family: FamilyMeta
  /** The plain product heading the family, which has no row of its own to hold a camera. */
  mainProductId?: number
  onEdit: (focus: "name" | "store") => void
  /** After "Unlink all" succeeded: refetch. */
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const WIDTH = 200
  const photo = useProductPhoto(mainProductId)

  const position = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return
    const left = Math.max(8, Math.min(r.right - WIDTH, window.innerWidth - WIDTH - 8))
    setPos({ top: r.bottom + 6, left })
  }, [])

  useEffect(() => {
    if (!open) return
    position()
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (!btnRef.current?.contains(t) && !panelRef.current?.contains(t)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false) }
    const reposition = () => position()
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    window.addEventListener("scroll", reposition, true)
    window.addEventListener("resize", reposition)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("scroll", reposition, true)
      window.removeEventListener("resize", reposition)
    }
  }, [open, position])

  async function unlinkAll() {
    setOpen(false)
    setBusy(true)
    try {
      await unlinkFamily(family, onChanged)
    } finally {
      setBusy(false)
    }
  }

  const itemCls = "w-full text-left px-3 py-2 text-sm text-muted-strong hover:bg-cream transition-colors"
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o) }}
        disabled={busy}
        aria-label={`More actions for ${family.name}`}
        aria-expanded={open}
        className="inline-flex items-center justify-center h-7 px-2 text-xs font-medium rounded-lg border border-cream-border bg-white text-muted-strong hover:border-brand hover:text-brand disabled:opacity-50 transition-colors"
      >
        ⋯
      </button>
      {open && pos && (
        <div
          ref={panelRef}
          onClick={(e) => e.stopPropagation()}
          style={{ position: "fixed", top: pos.top, left: pos.left, width: WIDTH }}
          className="z-50 rounded-lg border border-cream-border bg-white shadow-xl py-1"
        >
          <button type="button" className={itemCls} onClick={() => { setOpen(false); onEdit("name") }}>Rename family</button>
          <button type="button" className={itemCls} onClick={() => { setOpen(false); onEdit("store") }}>Change store</button>
          {photo && (
            <button type="button" className={`${itemCls} disabled:opacity-50`} disabled={photo.waiting} onClick={() => { setOpen(false); photo.run() }}>{photo.label}</button>
          )}
          <div className="my-1 h-px bg-cream-border" />
          <button type="button" className={`${itemCls} text-red-600 hover:text-red-700`} onClick={unlinkAll}>Unlink all variants</button>
        </div>
      )}
    </>
  )
}

// ─── Rename / change store ─────────────────────────────────────────────────

/** Rename a family and/or move it, with all its variants, to another store. */
export function FamilyEditDialog({ family, stores, focus, onClose, onSaved }: {
  family: FamilyMeta
  stores: string[]
  focus: "name" | "store"
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState(family.name)
  const [store, setStore] = useState(family.store)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const patch: { name?: string; store?: string } = {}
  if (name.trim() !== family.name) patch.name = name
  if (store.trim() !== family.store) patch.store = store.trim()
  const changed = patch.name !== undefined || patch.store !== undefined

  async function submit() {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(`/api/sheets/product-families/${family.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? "Failed to save")
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save")
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalShell onClose={saving ? () => {} : onClose}>
      <div className="flex items-center justify-between -mx-6 px-6 border-b border-cream-border pb-3 md:mx-0 md:px-0 md:border-b-0 md:pb-0">
        <span className="text-base md:text-sm font-semibold text-foreground">Edit family</span>
        <span className="text-xs text-faint">{productCountText(family.variantCount)}</span>
      </div>
      <div className="grid gap-4 md:grid-cols-2 md:gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Family name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} disabled={saving} autoFocus={focus === "name"} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Store</span>
          <SearchableSelect
            value={store}
            onChange={setStore}
            options={stores.map((s) => ({ value: s, label: s }))}
            placeholder="Store…"
            allowNewValue
            disabled={saving}
          />
        </label>
      </div>
      {patch.store !== undefined && (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          Every product in the family ({productCountText(family.variantCount)}) moves to {patch.store || "no store"} with it.
        </p>
      )}
      <ErrorBox message={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button onClick={submit} disabled={saving || !changed || !name.trim()}>{saving ? "Saving…" : "Save"}</Button>
      </div>
    </ModalShell>
  )
}
