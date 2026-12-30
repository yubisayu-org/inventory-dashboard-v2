import { test, after } from "node:test"
import assert from "node:assert/strict"
import net from "node:net"
import postgres from "postgres"
import { instrument } from "./db-instrument"

// What the gate is for is only visible on the wire: whether the driver wrote a query to a
// connection that had not yet heard back about the one before. So these tests put a relay
// between the driver and the database that reads the message types going past and counts
// exactly that. The relay changes nothing: the database is the local one, which answers a
// pipelined query properly, so a pool without the gate still gets every answer here. It is
// Supabase's pooler that loses them.

const url = new URL(process.env.DATABASE_URL!)

/** Splits a stream of typed Postgres messages, telling `each` the type of every one. */
function reader(each: (type: string) => void, startup: boolean) {
  let buffered = Buffer.alloc(0)
  let first = startup
  return (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk])
    for (;;) {
      // The startup message alone has no type byte: only its length.
      const head = first ? 4 : 5
      if (buffered.length < head) return
      const length = buffered.readUInt32BE(head - 4)
      if (buffered.length < head - 4 + length) return
      if (!first) each(String.fromCharCode(buffered[0]))
      buffered = buffered.subarray(head - 4 + length)
      first = false
    }
  }
}

/**
 * A relay to the database that counts the queries written behind an unanswered one.
 * `delay`: how late, in ms, each answer from the database reaches the driver.
 */
async function relay(delay = 0) {
  const seen = { queries: 0, pipelined: 0 }
  const sockets = new Set<net.Socket>()
  const server = net.createServer((client) => {
    const database = net.connect(Number(url.port), url.hostname)
    sockets.add(client).add(database)
    // Asked and not yet answered: a Sync or a simple Query is out, its ReadyForQuery is not back.
    let unanswered = 0
    // A new query begins with Parse or Query. Parse, Describe, Flush and then Bind, Execute,
    // Sync is one query in two halves, so Bind does not begin one.
    const fromClient = reader((type) => {
      if (type === "P" || type === "Q") {
        seen.queries++
        if (unanswered > 0) seen.pipelined++
      }
      if (type === "S" || type === "Q") unanswered++
    }, true)
    // The first ReadyForQuery ends the sign-in, which nothing above counted.
    let signedIn = false
    const fromDatabase = reader((type) => {
      if (type !== "Z") return
      if (signedIn) unanswered--
      else signedIn = true
    }, false)
    client.on("data", (chunk) => { fromClient(chunk); database.write(chunk) })
    database.on("data", (chunk) => {
      fromDatabase(chunk)
      if (delay === 0) client.write(chunk)
      else setTimeout(() => { if (!client.destroyed) client.write(chunk) }, delay)
    })
    const close = () => { client.destroy(); database.destroy() }
    client.on("close", close).on("error", close)
    database.on("close", close).on("error", close)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const through = new URL(url.href)
  through.hostname = "127.0.0.1"
  through.port = String((server.address() as net.AddressInfo).port)
  return {
    url: through.href,
    seen,
    close: () => { for (const socket of sockets) socket.destroy(); server.close() },
  }
}

const relays: { close: () => void }[] = []
const pools: ReturnType<typeof postgres>[] = []
after(async () => {
  await Promise.all(pools.map((pool) => pool.end({ timeout: 2 })))
  for (const each of relays) each.close()
})

async function pool(max: number, delay = 0) {
  const between = await relay(delay)
  // The types are not looked up, so that the only queries on the wire are the ones asked here.
  const raw = postgres(between.url, { max, prepare: false, ssl: false, fetch_types: false, onnotice: () => {} })
  relays.push(between)
  pools.push(raw)
  return { raw, seen: between.seen }
}

/** As Share all asks: far more at once than there are connections, with and without parameters. */
function burst(sql: ReturnType<typeof postgres>, count: number) {
  return Promise.all(Array.from({ length: count }, (_, i) =>
    i % 2 === 0 ? sql`SELECT pg_sleep(0.01), ${i}::int AS n` : sql`SELECT pg_sleep(0.01), 1 AS n`))
}

test("without the gate the driver writes queries behind unanswered ones", async () => {
  const { raw, seen } = await pool(5)
  await burst(raw, 60)
  assert.equal(seen.queries, 60)
  assert.ok(seen.pipelined > 0, "the relay should have seen pipelining: it is what the next test rules out")
})

test("with the gate no query is ever written behind an unanswered one", async () => {
  const { raw, seen } = await pool(5)
  const sql = instrument(raw, "gated")
  const rows = await burst(sql, 60)
  assert.equal(seen.queries, 60)
  assert.equal(seen.pipelined, 0)
  // And every one got its own answer.
  rows.forEach((row, i) => assert.equal(row[0].n, i % 2 === 0 ? i : 1))
})

test("a transaction holds a place, and what runs inside it needs none", async () => {
  // Three connections, so one query at a time outside a transaction.
  const { raw, seen } = await pool(3)
  const sql = instrument(raw, "gated")
  const results = await Promise.all([
    sql.begin(async (tx) => {
      await tx`SELECT pg_sleep(0.05)`
      const [row] = await tx`SELECT ${7}::int AS n`
      return row.n
    }),
    ...Array.from({ length: 10 }, (_, i) => sql`SELECT ${i}::int AS n`.then(([row]) => row.n)),
  ])
  assert.deepEqual(results, [7, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.equal(seen.pipelined, 0)
})

test("a query that fails gives its place back", async () => {
  const { raw } = await pool(3)
  const sql = instrument(raw, "gated")
  for (let i = 0; i < 5; i++) await assert.rejects(sql`SELECT 1 / ${0}::int`)
  const [row] = await sql`SELECT ${1}::int AS n`
  assert.equal(row.n, 1)
})

test("a query given up on while its connection is signing in does not cost the pool that connection", async () => {
  // Every answer from the database comes 400 ms late, so signing in alone takes longer than
  // the 300 ms these queries are given. Five connections, three queries at a time.
  const { raw } = await pool(5, 400)
  const hasty = instrument(raw, "hasty", { ceilingMs: 300 })
  const patient = instrument(raw, "patient", { ceilingMs: 0 })
  const givenUp = (e: { code?: string }) => e.code === "57014"

  // Two rounds, which between them start every connection the pool has.
  await Promise.all([1, 2, 3].map((n) => assert.rejects(hasty`SELECT ${n}::int AS n`, givenUp)))
  await Promise.allSettled([4, 5].map((n) => hasty`SELECT ${n}::int AS n`))

  // The pool still answers. Had the driver been told to cancel those queries, it would have
  // dropped each one as its connection opened and never used that connection again.
  const answer = await Promise.race([
    patient`SELECT ${6}::int AS n`.then(([row]) => row.n as number),
    new Promise<string>((resolve) => setTimeout(() => resolve("no answer"), 8000).unref()),
  ])
  assert.equal(answer, 6)
})
