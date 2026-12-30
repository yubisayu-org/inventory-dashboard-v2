"use client"

import { useMemo, useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import ChatOrderTab from "@/components/product-photos/ChatOrderTab"
import type { ShoppingView } from "@/components/ShoppingListBar"
import { useSheetOptions } from "@/hooks/useSheetOptions"
import { rememberTrip, rememberedTrip, tripToOpen } from "@/lib/shopping-trip"
import ShoppingListClient from "./ShoppingListClient"

/**
 * The two ways she buys, as two views under one bar. The view is in the address so that a
 * link can open either. The trip and the search are held here so that both views are always
 * on the same ones: she changes view to look for the same thing in the other.
 *
 * Chat Order is never left without a trip unless she empties the box herself: see
 * `tripToOpen`. Store Order is, as before: its list of all trips together is one she uses.
 */
export default function ShoppingListTabs() {
  const searchParams = useSearchParams()
  const pathname = usePathname()
  const [event, setEvent] = useState("")
  const [search, setSearch] = useState("")
  const view: ShoppingView = searchParams.get("tab") === "chat" ? "chat" : "store"

  // The trip put in the box for her in Chat Order. Worked out once the trips are known, which
  // is never on the server, so what is remembered on this device can be read here.
  const options = useSheetOptions()
  const opened = useMemo(
    () => (options ? tripToOpen(rememberedTrip(), options.events, options.activeEvents) : ""),
    [options],
  )
  // She emptied the box in Chat Order: all trips it is, until she chooses one or reloads.
  const [emptied, setEmptied] = useState(false)
  const chatEvent = event || (emptied ? "" : opened)

  function choose(next: string) {
    if (next) rememberTrip(next)
    setEvent(next)
  }

  function open(next: ShoppingView) {
    const params = new URLSearchParams(searchParams.toString())
    if (next === "chat") params.set("tab", "chat")
    else params.delete("tab")
    const query = params.toString()
    // Next.js follows this without asking the server for the page again.
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname)
  }

  // Only the open view is there, so each loads afresh when she comes to it: an answer
  // saved in one changes what is left to buy in the other.
  return view === "chat" ? (
    <ChatOrderTab
      event={chatEvent}
      onEventChange={(next) => { setEmptied(next === ""); choose(next) }}
      search={search}
      onSearchChange={setSearch}
      onViewChange={open}
    />
  ) : (
    <ShoppingListClient
      selectedEvent={event}
      onSelectedEventChange={choose}
      search={search}
      onSearchChange={setSearch}
      onViewChange={open}
    />
  )
}
