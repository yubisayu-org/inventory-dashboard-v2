import { AsyncLocalStorage } from "node:async_hooks"
import { gate, gateLimit, type Gate } from "./db-gate"

/**
 * Per-request DB accounting, so "production feels sluggish" becomes a number.
 *
 * Two independent halves, because they answer different questions:
 *
 *   - `instrument(sql)` wraps a pool and logs any single query slower than
 *     SLOW_QUERY_MS to stdout. Works everywhere — route handlers AND server
 *     component renders — because it hooks the driver, not the request.
 *   - `withQueryStats()` + lib/server-timing.ts add a Server-Timing header to
 *     a route handler's response, readable in DevTools. Needs an explicit
 *     wrapper: Next 16 has no per-request hook (instrumentation.ts only
 *     exposes `register` and `onRequestError`, and proxy.ts — the renamed
 *     middleware — runs before the handler, so it cannot know the DB cost).
 */

export type QueryStats = {
  /** Queries that completed inside the request. */
  count: number
  /** Sum of every query's duration. Parallel queries double-count against wall
   *  clock on purpose: the sum is the DB work, `slowest` is the wall cost of
   *  a Promise.all fan-out. Compare the two to tell a slow query from many. */
  dbMs: number
  /** Duration of the single slowest query in the request. */
  slowest: number
}

const stats = new AsyncLocalStorage<QueryStats>()

/** Log any query at or above this, in ms. 0 disables the log entirely. */
const SLOW_QUERY_MS = Number(process.env.SLOW_QUERY_MS ?? 300)

/**
 * Give up on a query after this long, in ms. 0 disables the ceiling.
 *
 * postgres.js has no per-query timeout of its own, and the server-side
 * statement_timeout only starts once a backend is executing. Neither covers
 * the failure production actually has: the pooler has no backend to hand out,
 * so the query sits in the driver's queue -- for eighteen minutes, on 29 Sep
 * 2026, for a one-row SELECT -- and every page behind it shows nothing. Twenty
 * seconds is longer than any query the app legitimately runs (the slowest in
 * pg_stat_statements is 1.3s) and short enough that a person still gets an
 * error while they are looking at the screen.
 */
const QUERY_CEILING_MS = Number(process.env.QUERY_CEILING_MS ?? 20_000)

export interface InstrumentOptions {
  /** Overrides QUERY_CEILING_MS for this pool; 0 disables it. */
  ceilingMs?: number
}

/** The SQL text only — never the parameters, which carry customer data. */
function sqlText(strings: readonly string[] | undefined): string {
  if (!strings) return "(unknown)"
  const text = strings.join(" ? ").replace(/\s+/g, " ").trim()
  return text.length > 160 ? `${text.slice(0, 160)}…` : text
}

/**
 * Time one Query without executing it.
 *
 * postgres.js Query is a lazy Promise: `then`/`catch`/`finally`/`execute` all
 * funnel through `handle()`, which is what actually sends the query. Calling
 * `.then()` here to observe completion would therefore FIRE every query the
 * moment it is built, including ones the caller only meant to construct. So we
 * shadow two instance members instead — `handle` for the start stamp (it is
 * idempotent, guarded by `this.executed`) and the constructor-assigned
 * `resolve`/`reject` for the end stamp. Nothing runs that would not have run.
 */
function track(query: unknown, label: string, ceilingMs: number, door: Gate | null): unknown {
  const q = query as {
    handle?: () => unknown
    resolve?: (x: unknown) => unknown
    reject?: (x: unknown) => unknown
    cancel?: () => unknown
    strings?: readonly string[]
    /** The connection it was written to: set by the driver when it writes the query. */
    state?: unknown
  }
  if (typeof q.handle !== "function" || typeof q.resolve !== "function") return query

  let start: number | undefined
  let ceiling: NodeJS.Timeout | undefined
  // Asked for once only: a second `then` on the same query must neither take a second
  // place at the gate nor start a second ceiling on a query that has already answered.
  let asked = false
  // Gives the query's place at the gate back. Set while it waits there or holds one.
  let leave: (() => void) | undefined
  // Whether the driver has been given the query. Until then it is only waiting at the gate.
  let handed = false
  const bucket = stats.getStore()

  const handle = q.handle.bind(q)
  const resolve = q.resolve.bind(q)
  const reject = q.reject!.bind(q)

  q.handle = () => {
    if (!asked) {
      asked = true
      start = performance.now()
      // The caller is told no by us, not by the driver. `cancel()` is asked
      // too, and it helps when it can -- a query still in the driver's queue
      // is dropped unsent, a running one gets a CancelRequest -- but a query
      // already written to a socket behind another (postgres.js pipelines)
      // only has a note left on it, and one waiting at the pooler for a
      // backend that never comes has nothing to cancel at all. That last is
      // the production failure, so the promise is rejected here regardless.
      // Whatever the server eventually answers lands on a promise that has
      // already settled, which is a no-op; the connection stays consistent
      // because the driver still reads the response off the wire. The timer
      // is unref'd so a pending ceiling never keeps the process alive.
      //
      // The time waited at the gate counts towards the ceiling, as the time in the driver's
      // queue did before there was a gate: she is told no after the same wait either way.
      if (ceilingMs > 0) {
        ceiling = setTimeout(() => {
          const where = door ? ` (${door.count().inside} of ${door.limit} at once, ${door.count().waiting} waiting)` : ""
          console.error(`[query-ceiling] ${label} gave up after ${ceilingMs}ms${where} — ${sqlText(q.strings)}`)
          if (!door) {
            // No gate: as it was before there was one.
            try { q.cancel?.() } catch { /* best effort */ }
          } else if (!handed) {
            // Still waiting at the gate, so the driver has never seen it: it leaves the
            // line and that is the end of it.
            leave?.()
            leave = undefined
          } else if (q.state) {
            // On a connection. The database is asked to stop, and the query keeps its
            // place until the driver hears back or the connection closes, because until
            // then that connection can run nothing else. Giving the place away would hand
            // the driver a query it has no free connection for, which is the very thing
            // the gate is there to prevent.
            try { q.cancel?.() } catch { /* best effort */ }
          } else {
            // With the driver but not yet written: its connection is still signing in.
            // It is NOT cancelled. The driver, handed a cancelled query by a connection
            // that has just opened, drops the query and never frees the connection, which
            // is then lost until its lifetime ends. So the query is left to run when the
            // connection opens, with nobody waiting for the answer, and keeps its place
            // until then. She has been told there was no answer, which was true.
          }
          finish()
          reject(Object.assign(
            new Error(`canceling statement: no answer after ${ceilingMs}ms`),
            { code: "57014", name: "QueryCeilingError" },
          ))
        }, ceilingMs)
        ceiling.unref()
      }
      // With room at the gate this runs here and now, as it did before there was one.
      if (door) leave = door.enter(() => { handed = true; void handle() })
      else { handed = true; void handle() }
    }
  }

  const finish = () => {
    if (start === undefined) return
    const ms = performance.now() - start
    start = undefined
    if (ceiling) { clearTimeout(ceiling); ceiling = undefined }
    if (bucket) {
      bucket.count++
      bucket.dbMs += ms
      if (ms > bucket.slowest) bucket.slowest = ms
    }
    if (SLOW_QUERY_MS > 0 && ms >= SLOW_QUERY_MS) {
      console.warn(`[slow-query] ${label} ${ms.toFixed(0)}ms — ${sqlText(q.strings)}`)
    }
  }

  // Called by the driver: the answer, an error, the connection closing, or a query dropped
  // unsent. In every case the query is no longer on a connection.
  const done = () => { finish(); leave?.(); leave = undefined }
  q.resolve = (x: unknown) => (done(), resolve(x))
  q.reject = (x: unknown) => (done(), reject(x))

  return query
}

/**
 * Wrap a postgres.js pool so every query is timed, however it was built.
 *
 * Tagged calls arrive through the apply trap; `sql.unsafe` and `sql.file`
 * arrive through the get trap and are wrapped there. `sql(value)`,
 * `sql(obj, ...keys)` and friends return interpolation builders with no
 * lifecycle, and are passed straight through. Queries issued inside `sql.begin(tx => …)` use the driver's
 * own transaction handle, not this proxy, so they are counted only as the one
 * outer call — transactions here are writes, not the read paths under suspicion.
 *
 * Every query also passes the pool's gate (lib/db-gate.ts), which keeps the driver from
 * being given more than it has connections for. A transaction holds one place for as long
 * as it holds its connection; the queries inside it run on that connection and take none.
 */
export function instrument<T extends object>(sql: T, label: string, opts: InstrumentOptions = {}): T {
  const ceilingMs = opts.ceilingMs ?? QUERY_CEILING_MS
  const door = doorOf(sql)
  return new Proxy(sql, {
    apply(target, thisArg, args: unknown[]) {
      const out = Reflect.apply(target as unknown as (...a: unknown[]) => unknown, thisArg, args)
      const first = args[0] as { raw?: unknown } | undefined
      const isTagged = Array.isArray(first) && Array.isArray(first.raw)
      return isTagged ? track(out, label, ceilingMs, door) : out
    },
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value !== "function") return value
      const bound = value.bind(target) as (...a: unknown[]) => unknown
      // `unsafe` and `file` hand back a Query the same as a tagged call does,
      // but they arrive through a property rather than the apply trap. Missing
      // them is not a rounding error: pagination and column filters build their
      // SQL as a string, so the busiest read paths reach the database ONLY this
      // way — and their query time was being reported as application time.
      if (prop === "unsafe" || prop === "file") {
        return (...args: unknown[]) => track(bound(...args), label, ceilingMs, door)
      }
      // A transaction and a reserved connection each keep one connection to themselves
      // until they are over, so each holds one place at the gate for as long.
      if (door && prop === "begin") {
        return async (...args: unknown[]) => {
          const leave = await entered(door)
          try { return await bound(...args) } finally { leave() }
        }
      }
      if (door && prop === "reserve") {
        return async (...args: unknown[]) => {
          const leave = await entered(door)
          try {
            const reserved = await bound(...args) as { release: () => unknown }
            const release = reserved.release.bind(reserved)
            reserved.release = () => { leave(); return release() }
            return reserved
          } catch (err) {
            leave()
            throw err
          }
        }
      }
      return bound
    },
  })
}

// One gate for each pool, however many times it is wrapped: the connections are the
// pool's, so the count has to be too.
const doors = new WeakMap<object, Gate>()

/** `QUERY_GATE=0` takes the gate away without a release, should it ever be the problem. */
const GATE_ON = process.env.QUERY_GATE !== "0"

function doorOf(sql: object): Gate | null {
  if (!GATE_ON) return null
  const max = (sql as { options?: { max?: unknown } }).options?.max
  // Not a postgres.js pool (a stand-in in a test): nothing to count against.
  if (typeof max !== "number" || !(max > 0)) return null
  let door = doors.get(sql)
  if (!door) doors.set(sql, door = gate(gateLimit(max)))
  return door
}

/** Resolves, once there is room, with how to leave. */
function entered(door: Gate): Promise<() => void> {
  return new Promise((resolve) => {
    const leave = door.enter(() => queueMicrotask(() => resolve(leave)))
  })
}

/** Run `fn` with a fresh accounting bucket and hand back both. */
export async function withQueryStats<T>(fn: () => Promise<T>): Promise<{ result: T; stats: QueryStats }> {
  const bucket: QueryStats = { count: 0, dbMs: 0, slowest: 0 }
  const result = await stats.run(bucket, fn)
  return { result, stats: bucket }
}
