import { Suspense } from "react"
import PageShell from "@/components/PageShell"
import PageHeader from "@/components/PageHeader"
import TableSkeleton from "@/components/TableSkeleton"
import ShoppingListTabs from "./ShoppingListTabs"

export default function ShoppingListPage() {
  return (
    <PageShell>
      <PageHeader
        title="Shopping List"
        subtitle="Items to buy — orders not yet purchased"
      />
      {/* Which tab is open is read from the address, which is only known in the browser. */}
      <Suspense fallback={<TableSkeleton />}>
        <ShoppingListTabs />
      </Suspense>
    </PageShell>
  )
}
