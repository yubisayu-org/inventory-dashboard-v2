import { test } from "node:test"
import assert from "node:assert/strict"
import { connectionLifetime, gate, gateLimit } from "./db-gate"

test("up to the limit go in at once, the rest wait their turn in order", () => {
  const door = gate(2)
  const went: string[] = []
  const leaveA = door.enter(() => went.push("a"))
  door.enter(() => went.push("b"))
  door.enter(() => went.push("c"))
  door.enter(() => went.push("d"))
  assert.deepEqual(went, ["a", "b"])
  assert.deepEqual(door.count(), { inside: 2, waiting: 2 })

  leaveA()
  assert.deepEqual(went, ["a", "b", "c"])
  assert.deepEqual(door.count(), { inside: 2, waiting: 1 })
})

test("leaving twice lets only one more in", () => {
  const door = gate(1)
  const went: string[] = []
  const leaveA = door.enter(() => went.push("a"))
  door.enter(() => went.push("b"))
  door.enter(() => went.push("c"))
  leaveA()
  leaveA()
  assert.deepEqual(went, ["a", "b"])
  assert.deepEqual(door.count(), { inside: 1, waiting: 1 })
})

test("one that gives up waiting is never let in, and holds nobody up", () => {
  const door = gate(1)
  const went: string[] = []
  const leaveA = door.enter(() => went.push("a"))
  const leaveB = door.enter(() => went.push("b"))
  door.enter(() => went.push("c"))
  leaveB()
  leaveA()
  assert.deepEqual(went, ["a", "c"])
  assert.deepEqual(door.count(), { inside: 1, waiting: 0 })
})

test("never more inside than the limit, however they come and go", () => {
  const door = gate(3)
  let inside = 0
  let most = 0
  const leaves: (() => void)[] = []
  for (let i = 0; i < 50; i++) {
    leaves.push(door.enter(() => { inside++; most = Math.max(most, inside) }))
    // Every third one that is in leaves again, which lets the next in.
    if (i % 3 === 2) { const leave = leaves.shift()!; inside--; leave() }
  }
  assert.equal(most, 3)
  assert.equal(door.count().inside, 3)
})

test("no two connections are given the same lifetime, and all are near half an hour", () => {
  const lengths = Array.from({ length: 20 }, connectionLifetime)
  assert.equal(new Set(lengths).size, 20)
  for (const seconds of lengths) assert.ok(seconds >= 25 * 60 && seconds <= 35 * 60, `${seconds}`)
})

test("a pool keeps two connections spare, and a pool of one is still used", () => {
  assert.equal(gateLimit(20), 18)
  assert.equal(gateLimit(3), 1)
  assert.equal(gateLimit(1), 1)
})
