import { test } from "node:test"
import assert from "node:assert/strict"
import { groupBoard, guessTag, spotsOf, toOrder, type BoardPhoto } from "./chat-order-math"

test("a picture asks for what is not already with the seller, and never less than nothing", () => {
  assert.equal(toOrder(9, 4), 5)
  assert.equal(toOrder(3, 5), 0)
  assert.equal(toOrder(0, 0), 0)
})

test("a lone untagged mark is a plain number", () => {
  assert.deepEqual(spotsOf([{ x: 0.2, y: 0.3, tag: "", count: 3 }]), [
    { x: 0.2, y: 0.3, number: 3, lines: [] },
  ])
})

test("sizes sharing a spot are listed in tag order", () => {
  assert.deepEqual(
    spotsOf([
      { x: 0.2, y: 0.3, tag: "38", count: 1 },
      { x: 0.2, y: 0.3, tag: "37", count: 2 },
    ]),
    [{ x: 0.2, y: 0.3, number: null, lines: [{ tag: "37", count: 2 }, { tag: "38", count: 1 }] }],
  )
})

test("number tags sort as numbers, halves included, and before letters", () => {
  const [spot] = spotsOf(["M", "100", "37½", "38", "90", "37"].map((tag) => ({ x: 0, y: 0, tag, count: 1 })))
  assert.deepEqual(spot.lines.map((l) => l.tag), ["37", "37½", "38", "90", "100", "M"])
})

test("a tagged mark alone is a line, not a number", () => {
  assert.deepEqual(spotsOf([{ x: 0.5, y: 0.5, tag: "37", count: 4 }]), [
    { x: 0.5, y: 0.5, number: null, lines: [{ tag: "37", count: 4 }] },
  ])
})

test("a count of nothing is left off, and a spot with only nothing is absent", () => {
  assert.deepEqual(
    spotsOf([
      { x: 0.1, y: 0.1, tag: "36", count: 0 },
      { x: 0.1, y: 0.1, tag: "37", count: 2 },
      { x: 0.9, y: 0.9, tag: "36", count: 0 },
      { x: 0.9, y: 0.9, tag: "37", count: 0 },
      { x: 0.5, y: 0.5, tag: "", count: 0 },
    ]),
    [{ x: 0.1, y: 0.1, number: null, lines: [{ tag: "37", count: 2 }] }],
  )
})

test("a size is guessed from the end of the label, else of the name", () => {
  assert.equal(guessTag("Runner - Red 37", null), "37")
  assert.equal(guessTag("Runner - Red 37", ""), "37")
  assert.equal(guessTag("x", "Black 41.5"), "41.5")
  assert.equal(guessTag("x", "Black 41½"), "41½")
  assert.equal(guessTag("Tee", "Navy XL"), "XL")
  assert.equal(guessTag("Moon Bag - Brown", "Brown"), "")
  assert.equal(guessTag("Sneaker 245", null), "245")
  assert.equal(guessTag("Bag 10103", null), "", "a product code is no size")
  assert.equal(guessTag("", null), "")
})

function boardPhoto(id: number, store: string, toOrderTotal: number): BoardPhoto {
  return {
    photo: { id, store, label: "chat", width: 1, height: 1 },
    marks: [], warnings: [], openSent: [], toOrderTotal,
  }
}

test("stores run A to Z, with photos to order first and then the newest", () => {
  const input = [
    boardPhoto(1, "B", 1),
    boardPhoto(5, "A", 0),
    boardPhoto(2, "A", 7),
    boardPhoto(4, "A", 3),
    boardPhoto(3, "A", 0),
  ]
  assert.deepEqual(
    groupBoard(input).map((g) => [g.store, g.photos.map((p) => p.photo.id)]),
    [["A", [4, 2, 5, 3]], ["B", [1]]],
  )
  assert.deepEqual(input.map((p) => p.photo.id), [1, 5, 2, 4, 3], "the list it was given is left alone")
})
