import { instrument, type InstrumentOptions } from "./db-instrument"

/**
 * A pool that replaces itself when a query on it never gets an answer.
 *
 * The outage this exists for (Nov-Dec 2026, every week or two): pages fail on
 * "no answer after 20000ms" until someone redeploys on Railway, while the
 * database is healthy the whole time. On 21 Dec the pooler's own log showed it
 * quiet and signing new connections in normally, and every one of the main
 * pool's 20 sockets "idle" when the old deployment finally closed them: the
 * queries had been sent and had never arrived. Established connections had
 * gone dead somewhere between Railway and the pooler, with both ends still
 * believing them open.
 *
 * Why they go dead is not known and is not ours to fix. What is ours is that
 * the pool never got over it. The ceiling in db-instrument rejects a query
 * that gets no answer, but the connection under it stays busy waiting for that
 * answer, and postgres.js never closes a busy connection -- max_lifetime and
 * idle_timeout both wait for the active query first. A redeploy fixed it only
 * because it threw the pool away.
 *
 * So this throws the pool away instead, in-process. The driver offers no way
 * to close the one connection a query is on (and under TLS the socket is not
 * ours to watch), so the whole pool is replaced: new queries go to a fresh one
 * at once, and the old one is ended -- queries still running on it get
 * DRAIN_S seconds to finish, then its connections, the stuck ones included, are closed.
 *
 * Only a query from the pool still in use can replace it, so a burst of
 * ceilings from one wedged pool replaces it once, not once per query. And a
 * pool is not replaced again until COOLDOWN_MS has passed: if the fault is one
 * a fresh pool does not escape -- a pooler answering no one -- replacing at
 * every ceiling would cure nothing and open a pool's worth of connections
 * every twenty seconds against a service already in trouble.
 *
 * One thing closing a pool can do that is out of our hands: a connection that
 * was still signing in has the driver's own type lookup pending, and the
 * driver rejects that with nobody listening. `next start` logs an unhandled
 * rejection and carries on. A bare Node process -- the WhatsApp worker -- has
 * no such handler and exits on one. It takes a fault that lets a connection
 * open and then answers nothing, which is not the one seen in production.
 */

/** Longer than statement_timeout (15s): a healthy query on the old pool finishes. */
const DRAIN_S = 20

/**
 * The least time between two replacements. Long enough that a fault a fresh
 * pool cannot escape costs a handful of connections a minute, not a stream;
 * short enough that a fresh pool caught by the same fault is not left for long.
 */
const COOLDOWN_MS = 120_000

export interface HealOptions extends InstrumentOptions {
  /** Overrides COOLDOWN_MS for this pool. */
  cooldownMs?: number
  /** Overrides DRAIN_S for this pool. */
  drainSeconds?: number
}

type Ending = { end: (opts?: { timeout?: number }) => Promise<void> }

export function healingPool<T extends Ending>(make: () => T, label: string, opts: HealOptions = {}): T {
  const { cooldownMs = COOLDOWN_MS, drainSeconds = DRAIN_S, ...instrumentOpts } = opts
  let current = make()
  let replacedAt = -Infinity
  const draining = new Set<T>()
  // Which pool each query came from, so a late ceiling from a pool already
  // replaced does not replace its successor.
  const owner = new WeakMap<object, T>()

  function replace(query: object) {
    if (owner.get(query) !== current) return
    const now = performance.now()
    if (now - replacedAt < cooldownMs) return
    replacedAt = now
    const old = current
    current = make()
    draining.add(old)
    console.error(`[pool-replaced] ${label}: a query got no answer; new queries use fresh connections`)
    old.end({ timeout: drainSeconds })
      .catch((e) => console.error(`[pool-replaced] ${label}: old pool did not end cleanly:`, e))
      .finally(() => draining.delete(old))
  }

  function remember<X>(out: X, pool: T): X {
    if (out !== null && (typeof out === "object" || typeof out === "function")) owner.set(out as object, pool)
    return out
  }

  // An arrow function as the target: callable, and with no non-configurable
  // `prototype` for the proxy's traps to have to agree with.
  const forward = new Proxy((() => {}) as unknown as T, {
    apply(_t, thisArg, args: unknown[]) {
      const pool = current
      return remember(Reflect.apply(pool as unknown as (...a: unknown[]) => unknown, thisArg, args), pool)
    },
    get(_t, prop) {
      // Shutdown must close the pools still draining too, or their sockets
      // outlive the process the way lib/shutdown.ts exists to prevent.
      if (prop === "end") {
        return async (o?: { timeout?: number }) => {
          await Promise.allSettled([current, ...draining].map((p) => p.end(o)))
        }
      }
      const pool = current
      const value = Reflect.get(pool, prop, pool)
      if (typeof value !== "function") return value
      return (...args: unknown[]) => remember((value as (...a: unknown[]) => unknown).apply(pool, args), pool)
    },
  })

  return instrument(forward, label, { ...instrumentOpts, onCeiling: replace })
}
