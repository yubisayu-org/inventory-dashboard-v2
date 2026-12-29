"use client"

import { useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import ChatOrderTab from "@/components/product-photos/ChatOrderTab"
import ShoppingListClient from "./ShoppingListClient"

const TABS = [
  { key: "store", label: "Store Order" },
  { key: "chat", label: "Chat Order" },
] as const

/**
 * The two ways she buys. The tab is in the address so that a link can open either, and the
 * trip is held here so that both are always on the same one.
 */
export default function ShoppingListTabs() {
  const searchParams = useSearchParams()
  const pathname = usePathname()
  const [event, setEvent] = useState("")
  const tab = searchParams.get("tab") === "chat" ? "chat" : "store"

  function open(next: "store" | "chat") {
    const params = new URLSearchParams(searchParams.toString())
    if (next === "chat") params.set("tab", "chat")
    else params.delete("tab")
    const query = params.toString()
    // Next.js follows this without asking the server for the page again.
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname)
  }

  return (
    <>
      <div className="mb-3 flex items-center gap-1 w-full sm:w-fit rounded-xl border border-cream-border bg-white p-1">
        {TABS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            onClick={() => open(key)}
            className={`flex-1 sm:flex-none min-h-11 md:min-h-0 px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
              tab === key ? "bg-brand text-white" : "text-muted hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Only the open tab is there, so each loads afresh when she comes to it: an answer
          saved in one changes what is left to buy in the other. */}
      {tab === "chat"
        ? <ChatOrderTab event={event} onEventChange={setEvent} />
        : <ShoppingListClient selectedEvent={event} onSelectedEventChange={setEvent} />}
    </>
  )
}
