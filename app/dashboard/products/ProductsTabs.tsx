"use client"

import { usePathname, useSearchParams } from "next/navigation"
import PriceByPhotoTab from "@/components/product-photos/PriceByPhotoTab"
import ProductsPageClient from "./ProductsPageClient"

const TABS = [
  { key: "list", label: "Product list" },
  { key: "photos", label: "Price by photo" },
] as const

type Tab = (typeof TABS)[number]["key"]

/**
 * The product list, and the photos a product can be priced from. The tab is in the address
 * so that a link can open either.
 */
export default function ProductsTabs() {
  const searchParams = useSearchParams()
  const pathname = usePathname()
  const tab: Tab = searchParams.get("tab") === "photos" ? "photos" : "list"

  function open(next: Tab) {
    const params = new URLSearchParams(searchParams.toString())
    if (next === "photos") params.set("tab", "photos")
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

      {/* Only the open tab is there, so the list loads afresh when she comes back to it and
          has the products she just made from photos. */}
      {tab === "photos" ? <PriceByPhotoTab /> : <ProductsPageClient />}
    </>
  )
}
