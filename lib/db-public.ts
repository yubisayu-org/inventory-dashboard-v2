import postgres from "postgres"
import { instrument } from "./db-instrument"
import { connectionLifetime } from "./db-gate"

// Dedicated connection for the PUBLIC, no-login invoice recap endpoint
// (app/api/public/invoice). It uses the `invoice_reader` role — SELECT-only and
// column-scoped (see supabase/migrations/018_invoice_reader_role.sql) — so this
// path can never read or write PII / bank data even if a query is wrong.
const connectionString = process.env.INVOICE_READER_DATABASE_URL!

// Local dev DB (127.0.0.1) is plaintext; require SSL only for remote hosts.
// See lib/db-pool.ts for the full rationale.
const isLocalDb = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(connectionString)

const publicSql = postgres(connectionString, {
  // Low ceiling: this is a low-traffic path. Five, so that three queries can run at once:
  // the pool's gate (lib/db-gate.ts) keeps two connections spare, and an invoice asks four
  // queries together. With three connections it would have run them one at a time.
  max: 5,
  // Keep connections warm between bursts to cut reconnect churn (auth +
  // type-introspection re-runs). See lib/db-pool.ts for the full rationale.
  idle_timeout: 300,
  // A length of its own for each connection: see connectionLifetime. The driver takes a
  // function here, though its types only say a number.
  max_lifetime: connectionLifetime as unknown as number,
  connect_timeout: 10,
  ssl: isLocalDb ? false : "require",
  // Same transaction-mode pooler constraint as the main pool.
  prepare: false,
  connection: {
    statement_timeout: 15000,
  },
})

export default instrument(publicSql, "invoice_reader")
