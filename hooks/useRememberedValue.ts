"use client"

import { useCallback, useEffect, useRef, useState } from "react"

/**
 * A form field that starts on whatever was last saved through it, on this
 * browser. Entering a run of orders, products or payments for one event or
 * one store should not mean picking it again for every entry.
 *
 * `among` limits what may come back:
 *   - undefined: anything (a free-text field such as a store)
 *   - null: the list has not loaded yet, so wait for it
 *   - a list: only a value still on it, so a closed event is never offered
 *
 * The stored value is read after mount, not during render: the server has no
 * localStorage, and the first render must match what it sent.
 *
 * Call `remember` once the entry is saved, not on every change: a value that
 * was picked and then abandoned is not the last one used.
 */
export function useRememberedValue(key: string, among?: readonly string[] | null) {
  const [value, setValue] = useState("")
  // Once she has chosen something herself, a late-arriving list must not
  // overwrite it with the remembered one.
  const chosen = useRef(false)

  useEffect(() => {
    if (chosen.current || among === null) return
    let last: string | null = null
    try { last = localStorage.getItem(key) } catch { /* storage refused: start blank */ }
    if (!last) return
    if (among && !among.includes(last)) return
    setValue(last)
  }, [key, among])

  const set = useCallback((v: string) => {
    chosen.current = true
    setValue(v)
  }, [])

  const remember = useCallback((v: string) => {
    const t = v.trim()
    if (!t) return
    try { localStorage.setItem(key, t) } catch { /* not essential */ }
  }, [key])

  return [value, set, remember] as const
}
