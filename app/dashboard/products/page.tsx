import { Suspense } from "react"
import PageShell from "@/components/PageShell"
import PageHeader from "@/components/PageHeader"
import TableSkeleton from "@/components/TableSkeleton"
import ProductsTabs from "./ProductsTabs"

export default function ProductsPage() {
  return (
    <PageShell>
      <PageHeader
        title="Products"
        subtitle="Manage product catalogue and pricing"
      />
      {/* Which tab is open is read from the address, which is only known in the browser. */}
      <Suspense fallback={<TableSkeleton />}>
        <ProductsTabs />
      </Suspense>
    </PageShell>
  )
}
