"use client"

import { useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import ChatOrderTab from "@/components/product-photos/ChatOrderTab"
import type { ShoppingView } from "@/components/ShoppingListBar"
import ShoppingListClient from "./ShoppingListClient"

/**
 * The two ways she buys, as two views under one bar. The view is in the address so that a
 * link can open either. The trip and the search are held here so that both views are always
 * on the same ones: she changes view to look for the same thing in the other.
 */
export default function ShoppingListTabs() {
  const searchParams = useSearchParams()
  const pathname = usePathname()
  const [event, setEvent] = useState("")
  const [search, setSearch] = useState("")
  const view: ShoppingView = searchParams.get("tab") === "chat" ? "chat" : "store"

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
      event={event}
      onEventChange={setEvent}
      search={search}
      onSearchChange={setSearch}
      onViewChange={open}
    />
  ) : (
    <ShoppingListClient
      selectedEvent={event}
      onSelectedEventChange={setEvent}
      search={search}
      onSearchChange={setSearch}
      onViewChange={open}
    />
  )
}
