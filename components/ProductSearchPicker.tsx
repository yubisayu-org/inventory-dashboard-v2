"use client"

import { useEffect, useState } from "react"

interface Product { id: number; name: string; store: string; price: number; toMark?: boolean }

const DEFAULT_SEARCH_URL = "/api/whatsapp/sends/search-products"

export default function ProductSearchPicker({
  alreadyAddedIds,
  onPick,
  initialQuery = "",
  scope,
  searchUrl = DEFAULT_SEARCH_URL,
  stacked = false,
  emptyText,
}: {
  alreadyAddedIds: Set<number>
  onPick: (product: Product) => Promise<void> | void
  /** What the search starts on, such as the store a photo was taken in. */
  initialQuery?: string
  /**
   * A word or two every search starts with, such as the store a photo was taken in. It is
   * shown beside the box and not in it: a box that opens already holding the store's name
   * reads as a heading, and was not taken for a place to type.
   */
  scope?: string
  /**
   * Where the search is asked, with any parameters of its own already on it. An answer may
   * flag a product `toMark` and say there is `more` than it lists; the default one does neither.
   */
  searchUrl?: string
  /** For a narrow column: the name on a line of its own, the store and price under it, and a taller list. */
  stacked?: boolean
  /** Said when a search has come back with nothing, so an empty list is not taken for one still loading. */
  emptyText?: string
}) {
  const [query, setQuery] = useState(initialQuery)
  // She can drop the scope to look in every store, and put it back.
  const [scoped, setScoped] = useState(true)
  // What is asked: each word is looked for on its own, so the scope is just more words.
  const asked = scope && scoped ? `${scope} ${query}`.trim() : query
  const [results, setResults] = useState<Product[]>([])
  const [loading, setLoading] = useState(false)
  const [more, setMore] = useState(false)
  // The query the list on screen answers, or null before any answer.
  const [answered, setAnswered] = useState<string | null>(null)
  // A double-click (or a slow round trip + a second, impatient click) must
  // not fire two attach requests for the same product before the first one
  // lands: alreadyAddedIds only greys a product out AFTER the attach
  // round-trip AND a follow-up list refresh both complete, which is exactly
  // the window a double-click falls inside. Blocking ALL picks while any
  // one is in flight (not just the same product) is deliberate — the
  // composer already processes attaches one at a time (see
  // ComposerProductStep's prefill loop), and two concurrent picks of
  // DIFFERENT products can still race the same shared per-event code
  // sequence. See the final whole-branch review's finding 6.
  const [pickingId, setPickingId] = useState<number | null>(null)

  useEffect(() => {
    if (asked.trim().length < 2) {
      setResults([])
      setMore(false)
      setAnswered(null)
      // A search still on its way is dropped below, so it will not clear this itself.
      setLoading(false)
      return
    }
    // An answer that arrives after a newer search began must not replace the newer one's.
    let stale = false
    const handle = setTimeout(async () => {
      setLoading(true)
      try {
        const res = await fetch(`${searchUrl}${searchUrl.includes("?") ? "&" : "?"}q=${encodeURIComponent(asked)}`)
        const data = await res.json()
        if (stale) return
        setResults(data.products ?? [])
        setMore(data.more === true)
        setAnswered(asked)
      } finally {
        if (!stale) setLoading(false)
      }
    }, 300)
    return () => {
      stale = true
      clearTimeout(handle)
    }
  }, [asked, searchUrl])

  async function handlePick(p: Product) {
    if (pickingId !== null) return // a pick is already in flight — ignore re-entrant clicks
    setPickingId(p.id)
    try {
      await onPick(p)
    } finally {
      setPickingId(null)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-stretch gap-2">
        {scope && (
          <button
            type="button"
            aria-pressed={scoped}
            title={scoped ? `Search every store, not only ${scope}` : `Search only ${scope}`}
            onClick={() => setScoped(!scoped)}
            className={`shrink-0 max-w-full rounded-lg border px-2.5 py-1.5 text-xs font-semibold break-words ${
              scoped ? "border-brand/30 bg-brand-light text-brand" : "border-cream-border text-muted hover:text-brand"
            }`}
          >
            {scoped ? `${scope} ✕` : `Only ${scope}`}
          </button>
        )}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search products"
          enterKeyHint="search"
          autoComplete="off"
          placeholder={scope ? "Type a name or code…" : "Search products (name or store)…"}
          className="flex-1 min-w-40 border border-cream-border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
        />
      </div>
      {/* Under the box it speaks of, not under a list that can be a screen long. */}
      {more && <p className="text-xs text-muted-strong">More match than are listed. Type a word from the name, or its code, in the box above.</p>}
      {loading && <p className="text-xs text-faint">Searching…</p>}
      <div className={`flex flex-col gap-1 overflow-y-auto ${stacked ? "max-h-96" : "max-h-64"}`}>
        {results.map((p) => {
          const already = alreadyAddedIds.has(p.id)
          const picking = pickingId === p.id
          return (
            <button
              key={p.id}
              type="button"
              disabled={already || pickingId !== null}
              onClick={() => handlePick(p)}
              // Never squeezed: in a list taller than its box a row keeps its own height, and the list scrolls.
              className={`shrink-0 flex items-center gap-2 text-left px-2 py-1.5 rounded-lg text-xs border ${
                already || pickingId !== null ? "border-cream-border bg-cream-border/40 text-faint cursor-not-allowed" : "border-cream-border hover:border-brand hover:text-brand"
              }`}
            >
              {stacked ? (
                <span className="flex-1 min-w-0">
                  <span className="block text-sm break-words">{p.name}</span>
                  <span className="block text-muted">{p.store} · Rp {p.price.toLocaleString("id-ID")}</span>
                </span>
              ) : (
                <span className="flex-1">{p.name}</span>
              )}
              {p.toMark && <span className="shrink-0 rounded bg-brand-light px-1.5 py-0.5 text-[10px] font-bold uppercase text-brand">to buy</span>}
              {!stacked && <span className="text-muted">{p.store}</span>}
              {!stacked && <span className="text-muted">Rp {p.price.toLocaleString("id-ID")}</span>}
              {already && <span className="text-[10px] font-bold uppercase">added</span>}
              {picking && <span className="text-[10px] font-bold uppercase">…</span>}
            </button>
          )
        })}
      </div>
      {emptyText && !loading && answered === asked && results.length === 0 && (
        <p className="text-xs text-faint">{emptyText}</p>
      )}
    </div>
  )
}
