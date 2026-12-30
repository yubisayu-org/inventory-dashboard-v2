"use client"

import { useSyncExternalStore } from "react"

// Tailwind's `md`, which is where the dashboard's own layouts change.
const QUERY = "(min-width: 768px)"

function subscribe(notify: () => void) {
  const media = window.matchMedia(QUERY)
  media.addEventListener("change", notify)
  return () => media.removeEventListener("change", notify)
}

/**
 * Whether the screen is as wide as a computer's. For a part of a page that is built
 * differently there, and not only arranged differently, which a class cannot do.
 *
 * False on the server: use it only for what appears after the page has loaded.
 */
export function useIsComputer(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false)
}
