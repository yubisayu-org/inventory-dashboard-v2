"use client"

// "Find variants": the families the product names suggest. The owner unticks what is wrong
// and links the rest; the doubtful ones start unticked. Nothing changes until Link.

import { useEffect, useState } from "react"
import { groupRisk, defaultUnticked, reviewOrder, type VariantGroup } from "@/lib/variant-matcher"
import { chunk } from "@/lib/chunk"
import Button from "@/components/Button"
import { ModalShell, ErrorBox } from "./FamilyDialogs"
import { SelectBox, chipCls } from "./ProductBits"

const ENDPOINT = "/api/sheets/product-families/suggestions"
const RUN_SIZE = 50
const families = (n: number) => `${n} ${n === 1 ? "family" : "families"}`

type Result = { linked: number; failed: { parentId: number; error: string }[] }

export default function FindVariantsDialog({ onClose }: {
  /** `changed`: a Link was sent, so the list should refetch. */
  onClose: (changed: boolean) => void
}) {
  const [groups, setGroups] = useState<VariantGroup[] | null>(null)
  const [unticked, setUnticked] = useState<Set<number>>(() => new Set())
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState("")
  const [sent, setSent] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const res = await fetch(ENDPOINT, { cache: "no-store", signal: controller.signal })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(json.error ?? "Failed to find variants")
        setGroups(reviewOrder(json.groups))
        setUnticked(defaultUnticked(json.groups))
      } catch (err) {
        if (controller.signal.aborted) return
        setError(err instanceof Error ? err.message : "Failed to find variants")
      }
    }
    load()
    return () => controller.abort()
  }, [])

  const ticked = (groups ?? []).filter((g) => !unticked.has(g.parentId))
  const needLook = defaultUnticked(groups ?? []).size
  const close = () => { if (!saving) onClose(sent) }

  function toggle(parentId: number) {
    setUnticked((prev) => {
      const next = new Set(prev)
      if (!next.delete(parentId)) next.add(parentId)
      return next
    })
  }

  /** In runs, one after another; a run that fails stops the rest and keeps what is linked. */
  async function link() {
    setSaving(true)
    setSent(true)
    setError(null)
    const total: Result = { linked: 0, failed: [] }
    const count = ticked.length
    let done = 0
    try {
      for (const run of chunk(ticked, RUN_SIZE)) {
        setProgress(`${done} / ${count}`)
        const res = await fetch(ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            groups: run.map((g) => ({ parentId: g.parentId, childIds: g.children.map((c) => c.id) })),
          }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(json.error ?? "Failed to link variants")
        total.linked += json.linked
        total.failed.push(...json.failed)
        done += run.length
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to link variants"
      setError(`${message}. Stopped with ${families(total.linked)} linked so far; open Find variants again for the rest.`)
    } finally {
      setResult(total)
      setSaving(false)
    }
  }

  const nameOf = new Map((groups ?? []).map((g) => [g.parentId, `${g.parentName} (${g.store || "no store"})`]))

  return (
    <ModalShell onClose={close} width="md:max-w-2xl">
      <div className="flex items-center justify-between -mx-6 px-6 border-b border-cream-border pb-3 md:mx-0 md:px-0 md:border-b-0 md:pb-0">
        <span className="text-base md:text-sm font-semibold text-foreground">Find variants</span>
        {groups && !result && (
          <span className="text-xs text-faint">
            {groups.length} {groups.length === 1 ? "group" : "groups"} · {ticked.length} ticked · {needLook} {needLook === 1 ? "needs" : "need"} a look
          </span>
        )}
      </div>

      {result ? (
        <>
          <p className="text-sm text-muted-strong">Linked {families(result.linked)}.</p>
          {result.failed.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-red-700">{result.failed.length} not linked</span>
              <ul className="rounded-lg border border-red-200 bg-red-50 divide-y divide-red-200 text-xs text-red-700 max-h-[50vh] overflow-y-auto">
                {result.failed.map((f, i) => (
                  <li key={`${f.parentId}-${i}`} className="px-3 py-2 break-words">
                    <span className="font-medium">{nameOf.get(f.parentId) ?? `#${f.parentId}`}</span>: {f.error}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : !groups ? (
        !error && <p className="text-sm text-faint">Looking through the product names…</p>
      ) : groups.length === 0 ? (
        <p className="text-sm text-faint">No new variants found in the product names.</p>
      ) : (
        <>
          <p className="text-xs text-muted">
            Products named like another one, plus a label. Untick what is not a variant. Nothing changes until you press Link.
          </p>
          <div className="flex gap-3 text-xs">
            <button type="button" disabled={saving} onClick={() => setUnticked(new Set())} className="text-brand font-semibold underline disabled:opacity-50">Select all</button>
            <button type="button" disabled={saving} onClick={() => setUnticked(new Set(groups.map((g) => g.parentId)))} className="text-brand font-semibold underline disabled:opacity-50">Select none</button>
          </div>
          <div className="rounded-lg border border-cream-border divide-y divide-cream-border max-h-[50vh] overflow-y-auto shrink-0">
            {groups.map((g, i) => {
              const risk = groupRisk(g)
              return (
              <label key={`${g.parentId}-${i}`} className="flex items-start gap-3 px-3 py-2.5 cursor-pointer">
                <span className="pt-0.5">
                  <SelectBox
                    state={unticked.has(g.parentId) ? "unchecked" : "checked"}
                    onChange={() => toggle(g.parentId)}
                    label={`Link ${g.parentName}`}
                    disabled={saving}
                  />
                </span>
                <span className="flex-1 min-w-0 flex flex-col gap-1.5">
                  <span className="text-sm text-muted-strong break-words">
                    {g.parentName} <span className="text-xs text-faint">· {g.store || "no store"} · {g.children.length} {g.children.length === 1 ? "variant" : "variants"}{g.familyId != null && " · joins its family"}</span>
                  </span>
                  {risk && <span className="text-xs text-amber-700">{risk}</span>}
                  <span className="flex flex-wrap gap-1">
                    {g.children.map((c, j) => (
                      <span key={`${c.id}-${j}`} className={`${chipCls} max-w-full truncate`} title={c.name}>{c.label}</span>
                    ))}
                  </span>
                </span>
              </label>
              )
            })}
          </div>
        </>
      )}

      <ErrorBox message={error} />

      <div className="flex justify-end gap-2">
        {result ? (
          <Button onClick={close}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={saving}>Cancel</Button>
            <Button onClick={link} disabled={saving || ticked.length === 0}>
              {saving ? `Linking ${progress}…` : `Link ${families(ticked.length)}`}
            </Button>
          </>
        )}
      </div>
    </ModalShell>
  )
}
