import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import net from "node:net"
import postgres from "postgres"
import { healingPool, type HealOptions } from "./db-heal"

// ── connections that never answer ───────────────────────────────────────────
// Production outage, recurring Nov-Dec 2026: every page fails on "no answer
// after 20000ms" until someone redeploys on Railway. On 21 Dec the pooler's
// own log showed it healthy and quiet throughout, signing new connections in
// normally, and then all 20 of the main pool's sockets closing at once when
// the old deployment was removed -- each one "idle" as far as the pooler knew.
// The queries had been sent and never arrived. Established connections had
// gone dead in transit; new ones worked, which is all a redeploy provided.
//
// The proxy below stands between the driver and the LOCAL database and can
// swallow every reply on a connection -- peer alive, socket open, answer never
// coming -- either for the connections open at one moment, or for every
// connection that is asked anything while `stalled` is set.

const target = process.env.DATABASE_URL ?? ""
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(target)) {
  // Never production: this test deliberately wedges connections.
  throw new Error("db-pool-heal.test.ts runs against a local database only")
}
const { hostname, port } = new URL(target)

type Pipe = { client: net.Socket; server: net.Socket; deaf: boolean }
const pipes = new Set<Pipe>()

/**
 * While set, a connection goes deaf the moment it is sent a query. Signing in
 * still works, so this is a pooler that accepts everyone and answers no one --
 * the case where a fresh pool is no better than the old one.
 */
let stalled = false

const proxy = net.createServer((client) => {
  const server = net.connect(Number(port), hostname)
  const pipe: Pipe = { client, server, deaf: false }
  pipes.add(pipe)
  client.on("data", (b) => {
    // 'Q' or 'P' opens a query; startup and password messages begin otherwise.
    if (stalled && (b[0] === 0x51 || b[0] === 0x50)) pipe.deaf = true
    server.write(b)
  })
  server.on("data", (b) => { if (!pipe.deaf) client.write(b) })
  const close = () => { pipes.delete(pipe); client.destroy(); server.destroy() }
  client.on("close", close).on("error", close)
  server.on("close", close).on("error", close)
})

/** Every connection open right now stops hearing the database, for good. */
function silenceOpenConnections() { for (const p of pipes) p.deaf = true }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let viaProxy = ""
const opened: Array<{ end: (o?: { timeout?: number }) => Promise<void> }> = []

/**
 * A healing pool through the proxy, and how many real pools it has made.
 *
 * fetch_types is off here, and only here. With it on, the driver opens every
 * connection with a type lookup of its own; a stall swallows that too, and
 * when the pool is torn down the driver rejects it where nothing can catch it.
 * The server logs such a rejection and carries on; node:test fails the test
 * for it, though the pool did what it should.
 */
function pool(opts: HealOptions = {}) {
  let made = 0
  const db = healingPool(
    () => { made++; return postgres(viaProxy, { max: 2, prepare: false, ssl: false, fetch_types: false }) },
    "heal",
    { ceilingMs: 300, drainSeconds: 1, ...opts },
  )
  opened.push(db)
  return { db, made: () => made }
}

/** Steady traffic for `ms`, every query's failure swallowed. */
async function trafficFor(db: ReturnType<typeof pool>["db"], ms: number) {
  const t0 = performance.now()
  const tries: Promise<unknown>[] = []
  while (performance.now() - t0 < ms) {
    tries.push(db`SELECT 1`.catch(() => {}))
    await sleep(50)
  }
  await Promise.all(tries)
}

before(async () => {
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r))
  const u = new URL(target)
  u.hostname = "127.0.0.1"
  u.port = String((proxy.address() as net.AddressInfo).port)
  viaProxy = u.toString()
})

after(async () => {
  await Promise.allSettled(opened.map((db) => db.end({ timeout: 1 })))
  for (const p of pipes) { p.client.destroy(); p.server.destroy() }
  await new Promise((r) => proxy.close(r))
})

test("a pool whose connections stopped answering recovers on its own", async () => {
  // A roomy ceiling: this test needs healthy queries to succeed, and with the
  // whole suite on one machine, opening a connection alone can pass 300ms.
  const { db } = pool({ ceilingMs: 2000 })
  // Open both connections.
  await Promise.all([db`SELECT pg_sleep(0.05)`, db`SELECT pg_sleep(0.05)`])

  silenceOpenConnections()
  const lost = await Promise.allSettled([db`SELECT 1`, db`SELECT 1`])
  for (const r of lost) {
    assert.equal(r.status, "rejected")
    assert.equal((r as PromiseRejectedResult).reason.code, "57014")
  }

  // The database is fine; only those two sockets are dead. A redeploy should
  // not be what it takes to reach it again.
  const rows = await db`SELECT 1 AS one`
  assert.equal(rows[0].one, 1)
})

test("a pooler that answers no one is not handed a new pool at every timeout", async () => {
  // If fresh connections get no answer either, replacing the pool cures
  // nothing, and doing it at every ceiling opens a pool's worth of connections
  // every twenty seconds against a pooler already in trouble.
  // No query here has to succeed, so nothing depends on how fast the machine
  // is: every one ends at the ceiling, answered or not.
  const { db, made } = pool({ cooldownMs: 60_000 })

  stalled = true
  try {
    await trafficFor(db, 1500) // five ceilings' worth
  } finally {
    stalled = false
  }

  assert.equal(made(), 2, "the first pool and one replacement, no more")
})

test("once the cool-down has passed, a pool still getting no answer is replaced again", async () => {
  // The cool-down must delay the next replacement, not forbid it: the fresh
  // pool can be caught by the same fault as the one before it.
  const { db, made } = pool({ cooldownMs: 1000 })

  stalled = true
  try {
    // Replaced at ~0.3s, and again once past ~1.3s. That it is not replaced
    // sooner is the test above; this one only asks that it does happen.
    await trafficFor(db, 2500)
  } finally {
    stalled = false
  }

  assert.ok(made() >= 3, `replaced only ${made() - 1} time(s) in 2.5s with a 1s cool-down`)
})
