/**
 * No more queries with the driver at once than it has connections to run them on.
 *
 * postgres.js does not make a query wait when every connection is in use. It writes the
 * query to a connection that is still running another one ("pipelining"). Straight to
 * Postgres that is harmless. Through Supabase's pooler in transaction mode it is not: the
 * pooler gives the database connection back the moment the first query is answered, the
 * answer to the second goes nowhere, and the second query waits for ever. The driver's
 * connection waits with it and is never used again, so every such query costs the pool one
 * connection until the app is restarted. (porsager/postgres issue 970.)
 *
 * This is what "Share all" did to production on 30 Dec 2026: sixteen order pictures ask
 * some fifty queries in the same moment, of a pool of twenty. It is also how the pool came
 * to stop answering altogether on the days someone had to redeploy.
 *
 * The driver's own switch for this, `max_pipeline: 0`, breaks `sql.begin`. So the queries
 * are counted here instead, before the driver sees them, and the ones over the limit wait
 * in line. A query that is waiting has not been sent anywhere, so nothing can lose it.
 */
export interface Gate {
  /**
   * Asks to go in. `go` is called when there is room: at once, or when someone leaves.
   * Returns how to leave, which is also how to stop waiting. Leaving twice is leaving once.
   */
  enter(go: () => void): () => void
  readonly limit: number
  /** How many are in, and how many wait. For the tests and for a log line. */
  count(): { inside: number; waiting: number }
}

export function gate(limit: number): Gate {
  let inside = 0
  const line: { go: () => void }[] = []

  function next() {
    while (inside < limit && line.length > 0) {
      inside++
      line.shift()!.go()
    }
  }

  return {
    limit,
    enter(go) {
      const place = { go }
      let state: "waiting" | "inside" | "left" = "waiting"
      place.go = () => { state = "inside"; go() }
      line.push(place)
      next()
      return () => {
        if (state === "waiting") {
          const at = line.indexOf(place)
          if (at !== -1) line.splice(at, 1)
        } else if (state === "inside") {
          inside--
        }
        const was = state
        state = "left"
        if (was === "inside") next()
      }
    },
    count: () => ({ inside, waiting: line.length }),
  }
}

/**
 * How many queries a pool of `max` connections is given at once.
 *
 * Two fewer than it has connections. A connection that has just reached its lifetime, or
 * one that is still being opened, is for a moment neither free nor ready, and in that
 * moment the driver would pipeline. The two spare ones cover it.
 */
export function gateLimit(max: number): number {
  return Math.max(1, max - 2)
}

/**
 * How long a connection is kept, in seconds: a different length for each, 25 to 35 minutes.
 *
 * Given to the driver as `max_lifetime`, which asks it once for every connection it opens.
 * With one fixed length, connections opened in the same moment also end in the same moment,
 * and a connection that is ending is free of its query a moment before it can be used again.
 * Three of those at once are more than the gate's two spare connections cover. Spread out,
 * they end one at a time.
 */
export function connectionLifetime(): number {
  return 60 * (25 + Math.random() * 10)
}
