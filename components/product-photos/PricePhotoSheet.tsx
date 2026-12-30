"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Button from "@/components/Button"
import { useModalDismiss } from "@/hooks/useModalDismiss"
import { fetchJson } from "@/lib/api-fetch"
import type { PricedProduct, PricingPhoto } from "@/lib/db"
import { fmt } from "@/lib/format"
import {
  photoPrice, readPriceForm,
  type PriceForm, type PriceFormErrors, type PriceStart, type PricingCountry,
} from "@/lib/photo-pricing"

interface Loaded {
  photo: PricingPhoto
  start: PriceStart
  countries: PricingCountry[]
}

/** The store already has a product of the name she typed. */
interface Taken {
  existing: PricedProduct
  /** Whether that product is free to use here, already on this photo, or on another. */
  tied: "none" | "here" | "elsewhere"
}

const inputCls =
  "w-full min-h-11 md:min-h-0 border border-cream-border rounded-lg px-3 py-2 text-base md:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-colors disabled:opacity-50"

/** The form as it opens for a store: its last product's numbers, the name and price empty. */
const startForm = (start: PriceStart): PriceForm => ({
  name: "",
  valas: "",
  gram: start.gram === null ? "" : String(start.gram),
  profitPct: String(start.profitPct),
  countryId: start.countryId,
})

/** How long a save may go unanswered. The sheet cannot be closed while one is on its way. */
const SEND_TIMEOUT_MS = 30000

async function send(url: string, method: "POST" | "DELETE", body?: unknown): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    }).catch((err) => {
      throw new Error((err as Error).name === "AbortError"
        ? "The server did not answer. Open the photo again to see whether it was saved."
        : "Could not reach the server")
    })
    const json = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, json }
  } finally {
    clearTimeout(timer)
  }
}

const messageOf = (json: Record<string, unknown>, fallback: string) =>
  typeof json.error === "string" ? json.error : fallback

/**
 * A photo that waits for its price, or has one. The price is typed under the photo, which
 * makes the plain product it shows; where each colour sits is said later, in Chat Order.
 *
 * `onChanged` is called for the caller to load its lists again.
 */
export default function PricePhotoSheet({ photoId, onChanged, onClose }: {
  photoId: number
  onChanged: () => void
  onClose: () => void
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<PriceForm | null>(null)
  // A photo with a product opens on what was made; the form is asked for.
  const [adding, setAdding] = useState(false)
  // Wrong fields are pointed at only once she has tried to save them.
  const [tried, setTried] = useState(false)
  const [refused, setRefused] = useState<PriceFormErrors>({})
  const [taken, setTaken] = useState<Taken | null>(null)
  const [justMade, setJustMade] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  // Only the latest load may fill the sheet: an earlier one can arrive after it.
  const loads = useRef(0)

  /**
   * `fresh`: the form starts over, on what the store's last product used, which after a
   * save is the one just made. Otherwise what she has typed stays, and so does a message
   * about what just failed.
   */
  const load = useCallback(async (fresh: boolean) => {
    const turn = ++loads.current
    try {
      const next = await fetchJson<Loaded>(`/api/product-photos/${photoId}/price`)
      if (turn !== loads.current) return
      setLoaded(next)
      if (fresh) {
        setForm(startForm(next.start))
        setError(null)
      }
    } catch (err) {
      if (turn === loads.current) setError(err instanceof Error ? err.message : "Failed to load the photo")
    }
  }, [photoId])

  useEffect(() => {
    void load(true)
    return () => { loads.current++ }
  }, [load])

  const close = () => { if (!busy) onClose() }
  useModalDismiss(close)

  const photo = loaded?.photo
  const showForm = !!loaded && !!form && (adding || loaded.photo.products.length === 0)

  useEffect(() => {
    if (showForm) nameRef.current?.focus({ preventScroll: true })
    // Only when the form comes into view, not on every keystroke in it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showForm])

  const read = form ? readPriceForm(form) : null
  const country = loaded && form ? loaded.countries.find((c) => c.id === form.countryId) : undefined
  const price = loaded && read?.inputs && country ? photoPrice(read.inputs, country, loaded.start) : null
  const errors: PriceFormErrors = tried ? { ...(read?.errors ?? {}), ...refused } : {}

  function change(patch: Partial<PriceForm>) {
    if (!form) return
    setForm({ ...form, ...patch })
    // What the server said about a field stands until that field is typed in again.
    setRefused((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !(key in patch))))
    if ("name" in patch) setTaken(null)
    setError(null)
  }

  async function saved(product: PricedProduct) {
    setJustMade(product.id)
    setAdding(false)
    setTried(false)
    setRefused({})
    setTaken(null)
    onChanged()
    await load(true)
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!form || busy) return
    setTried(true)
    setRefused({})
    setTaken(null)
    setError(null)
    if (readPriceForm(form).errors) return
    setBusy(true)
    try {
      const { ok, status, json } = await send(`/api/product-photos/${photoId}/price`, "POST", form)
      if (ok) {
        await saved(json.product as PricedProduct)
      } else if (status === 409 && json.existing) {
        setTaken({ existing: json.existing as Taken["existing"], tied: (json.tied as Taken["tied"]) ?? "elsewhere" })
      } else if (status === 400 && json.fields) {
        setRefused(json.fields as PriceFormErrors)
      } else {
        setError(messageOf(json, "Failed to save the product"))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the product")
    } finally {
      setBusy(false)
    }
  }

  async function useExisting(productId: number) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const { ok, json } = await send(`/api/product-photos/${photoId}/price`, "POST", { useExisting: productId })
      if (ok) await saved(json.product as PricedProduct)
      else setError(messageOf(json, "Failed to use that product"))
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to use that product")
    } finally {
      setBusy(false)
    }
  }

  async function remove(productId: number) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const { ok, json } = await send(`/api/product-photos/${photoId}/price/${productId}`, "DELETE")
      if (!ok) {
        setError(messageOf(json, "Failed to take the product off the photo"))
        return
      }
      setJustMade(null)
      onChanged()
      await load(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to take the product off the photo")
    } finally {
      setBusy(false)
    }
  }

  async function deletePhoto() {
    if (busy) return
    if (!window.confirm("Delete this photo? Products made from it stay as they are.")) return
    setBusy(true)
    setError(null)
    try {
      const { ok, json } = await send(`/api/product-photos/${photoId}`, "DELETE")
      if (!ok) {
        setError(messageOf(json, "Failed to delete the photo"))
        return
      }
      onChanged()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete the photo")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex bg-black/40 md:items-center md:justify-center md:p-6"
      onClick={close}
    >
      <div
        className="bg-white w-full h-full flex flex-col overflow-hidden md:h-auto md:max-h-[90vh] md:max-w-4xl md:rounded-xl md:border md:border-cream-border md:shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Price by photo"
      >
        <div className="shrink-0 flex items-center gap-2 pl-5 pr-2 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))] md:pt-2 border-b border-cream-border">
          <div className="flex-1 min-w-0">
            <h3 className="text-base md:text-sm font-semibold text-foreground truncate">{photo?.store ?? "Photo"}</h3>
            {photo && (
              <p className="text-xs text-muted">{photo.products.length === 0 ? "Waiting for price" : "Priced"}</p>
            )}
          </div>
          <button
            type="button"
            aria-label="Close"
            title="Close"
            onClick={close}
            className="shrink-0 w-11 h-11 md:w-9 md:h-9 inline-flex items-center justify-center rounded-lg text-muted hover:text-brand transition-colors"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {error && (
          <div role="alert" className="shrink-0 px-5 py-2.5 border-b border-red-200 bg-red-50 text-sm text-red-700 break-words">{error}</div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto px-5 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          {!loaded || !form || !photo ? (
            !error && <p className="text-sm text-faint">Loading…</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
              {/* The whole photo, but never so tall on a phone that the form is a screen away. */}
              {/* eslint-disable-next-line @next/next/no-img-element -- our own stored photo, behind
                  the sign-in; next/image could not fetch it. */}
              <img
                src={`/api/product-photos/${photo.id}/image?size=full`}
                width={photo.width}
                height={photo.height}
                alt=""
                className="block w-full h-auto max-h-[42vh] md:max-h-[70vh] object-contain rounded-xl bg-surface-sunken"
              />

              <div className="flex flex-col gap-4 min-w-0">
                {photo.products.length > 0 && (
                  <div>
                    <h4 className="text-sm font-semibold text-foreground">Products on this photo</h4>
                    <ul className="mt-1 divide-y divide-cream-border">
                      {photo.products.map((p) => (
                        <li key={p.id} className="py-2 flex items-center gap-3">
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-foreground break-words">
                              {p.name}
                              {p.id === justMade && (
                                <span className="ml-2 rounded bg-green-100 px-1.5 py-0.5 text-xs font-medium text-green-800">Saved</span>
                              )}
                            </p>
                            <p className="text-sm font-semibold text-foreground tabular-nums">Rp {fmt(p.price)}</p>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void remove(p.id)}
                            className="shrink-0 min-h-11 md:min-h-0 text-xs text-muted hover:text-red-700 disabled:opacity-50"
                          >
                            Remove from this photo
                          </button>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-faint">
                      To change a price, edit the product in the Product list. Its colours are placed on the photo in Shopping List, Chat Order, once they are ordered.
                    </p>
                  </div>
                )}

                {showForm ? (
                  <form onSubmit={save} noValidate className="flex flex-col gap-3">
                    <Field label="Code / name" error={errors.name}>
                      <input
                        ref={nameRef}
                        value={form.name}
                        onChange={(e) => change({ name: e.target.value })}
                        disabled={busy}
                        autoComplete="off"
                        autoCapitalize="characters"
                        // A code or a bag's name is not a word for the phone to correct.
                        autoCorrect="off"
                        spellCheck={false}
                        placeholder="34510"
                        className={inputCls}
                      />
                    </Field>

                    {taken && (
                      <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 flex flex-col gap-2">
                        <p className="break-words">
                          {taken.existing.name} already exists in {photo.store}.
                          {taken.tied === "here" && " It is already on this photo."}
                          {taken.tied === "elsewhere" && " It is tied to another photo, so it cannot be used here."}
                          {taken.tied === "none" && ` Its price stays Rp ${fmt(taken.existing.price)}: what is typed here is not used.`}
                        </p>
                        {taken.tied === "none" && (
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => void useExisting(taken.existing.id)}
                            className="self-start min-h-11 md:min-h-0"
                          >
                            Use the existing “{taken.existing.name}” for this photo
                          </Button>
                        )}
                      </div>
                    )}

                    {/* The price and its currency on a line of their own: side by side with the
                        weight on a phone, the currency left the price no room at all. */}
                    <Field label="Price" error={errors.valas ?? errors.countryId}>
                        <div className="flex gap-2">
                          <input
                            value={form.valas}
                            onChange={(e) => change({ valas: e.target.value })}
                            disabled={busy}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="198"
                            className={`${inputCls} min-w-0 flex-1 tabular-nums`}
                          />
                          <select
                            aria-label="Currency"
                            value={form.countryId ?? ""}
                            onChange={(e) => change({ countryId: e.target.value ? Number(e.target.value) : null })}
                            disabled={busy}
                            className={`${inputCls} w-auto max-w-[50%] shrink-0 px-2`}
                          >
                            {form.countryId === null && <option value="">Currency</option>}
                            {loaded.countries.map((c) => (
                              <option key={c.id} value={c.id}>{c.currency || c.name}{c.currency ? ` · ${c.name}` : ""}</option>
                            ))}
                          </select>
                        </div>
                    </Field>

                    <div className="grid grid-cols-2 gap-3">
                      <Field label="Weight (gram)" error={errors.gram}>
                        <input
                          value={form.gram}
                          onChange={(e) => change({ gram: e.target.value })}
                          disabled={busy}
                          inputMode="numeric"
                          autoComplete="off"
                          placeholder="600"
                          className={`${inputCls} tabular-nums`}
                        />
                      </Field>
                      <Field label="Margin (%)" error={errors.profitPct}>
                        <input
                          value={form.profitPct}
                          onChange={(e) => change({ profitPct: e.target.value })}
                          disabled={busy}
                          inputMode="numeric"
                          autoComplete="off"
                          className={`${inputCls} tabular-nums`}
                        />
                      </Field>
                    </div>

                    <div className="rounded-lg bg-brand-light px-3 py-2.5 flex items-baseline justify-between gap-3">
                      <span className="text-sm text-muted-strong">Selling price</span>
                      <span className="text-lg font-semibold text-foreground tabular-nums">
                        {price !== null && price > 0 ? `Rp ${fmt(price)}` : "Rp —"}
                      </span>
                    </div>
                    <p className="text-xs text-faint">
                      Fees {fmt(loaded.start.operationalFee)} + {fmt(loaded.start.packingFee)},{" "}
                      {loaded.start.from === "store" ? "as on this store's last product" : "from Settings"}.
                      {country && ` Rate ${fmt(country.kurs)}.`}
                    </p>

                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" disabled={busy} className="min-h-11 md:min-h-0">
                        {busy ? "Saving…" : "Save product"}
                      </Button>
                      {photo.products.length > 0 && (
                        <Button type="button" variant="secondary" disabled={busy} onClick={() => { setAdding(false); setTried(false); setTaken(null) }} className="min-h-11 md:min-h-0">
                          Cancel
                        </Button>
                      )}
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="secondary" disabled={busy} onClick={() => { setAdding(true); setJustMade(null) }} className="min-h-11 md:min-h-0">
                      Price another product on this photo
                    </Button>
                    <Button type="button" disabled={busy} onClick={close} className="min-h-11 md:min-h-0">Done</Button>
                  </div>
                )}

                <div className="pt-3 border-t border-cream-border">
                  <Button type="button" variant="secondary" disabled={busy} onClick={() => void deletePhoto()} className="min-h-11 md:min-h-0 text-red-700 border-red-200 hover:border-red-300">
                    Delete photo
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="text-xs text-muted-strong mb-1 block">{label}</span>
      {children}
      {error && <span role="alert" className="mt-1 block text-xs text-red-700">{error}</span>}
    </label>
  )
}
