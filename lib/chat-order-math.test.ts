import { test } from "node:test"
import assert from "node:assert/strict"
import {
  chatLines, groupBoard, searchBoard, storeLines, guessTag, needsHer, overtaken, parseShown, spotsOf, spotTotals, toOrder, type BoardPhoto, type OpenSent,
} from "./chat-order-math"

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

test("on a small card a spot is one number: its sizes added up", () => {
  assert.deepEqual(
    spotTotals([
      { x: 0.4, y: 0.3, count: 2 },
      { x: 0.4, y: 0.3, count: 5 },
      { x: 0.4, y: 0.3, count: 3 },
      { x: 0.1, y: 0.4, count: 1 },
      { x: 0.8, y: 0.5, count: 4 },
    ]),
    [
      { x: 0.4, y: 0.3, number: 10, lines: [] },
      { x: 0.1, y: 0.4, number: 1, lines: [] },
      { x: 0.8, y: 0.5, number: 4, lines: [] },
    ],
  )
})

test("a spot with nothing to buy has no number on a small card", () => {
  assert.deepEqual(
    spotTotals([
      { x: 0.4, y: 0.3, count: 0 },
      { x: 0.4, y: 0.3, count: 2 },
      { x: 0.6, y: 0.6, count: 0 },
      { x: 0.7, y: 0.7, count: -1 },
    ]),
    [{ x: 0.4, y: 0.3, number: 2, lines: [] }],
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
    photo: { id, store, label: "chat", width: 1, height: 1, forPricing: false },
    marks: [], warnings: [], openSent: [], toOrderTotal, tied: 0,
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

const sentOrder = (...lines: [productId: number, qtySent: number][]): OpenSent => ({
  id: 1, sentAt: "", lines: lines.map(([productId, qtySent]) => ({ productId, name: "Red", qtySent })),
})

test("Chat Order lists a photo only when it needs her", () => {
  const mark = { productId: 1, name: "Bag - Red", variantLabel: "Red", familyId: 1, x: 0.5, y: 0.5, tag: "", v: "1", pending: 0, withSeller: 0, toOrder: 0 }
  const quiet: BoardPhoto = { ...boardPhoto(1, "MUJI", 0), marks: [mark] }

  // Marked, and nothing to buy on it.
  assert.equal(needsHer(quiet), false)
  // Something to buy.
  assert.equal(needsHer({ ...quiet, toOrderTotal: 2 }), true)
  // An order with the seller, though nothing is left to ask for.
  assert.equal(needsHer({ ...quiet, openSent: [{ id: 9, sentAt: "", lines: [] }] }), true)
  // Pieces ordered on one of its products that is on no photo.
  assert.equal(needsHer({ ...quiet, warnings: [{ productId: 2, name: "Bag", pending: 1 }] }), true)

  // Added from Chat Order and not marked yet: it is there to be marked.
  const fresh = boardPhoto(2, "MUJI", 0)
  assert.equal(needsHer(fresh), true)
  // Added on the Products page: waiting for its price, or priced and ordered by nobody.
  const forPricing: BoardPhoto = { ...fresh, photo: { ...fresh.photo, forPricing: true } }
  assert.equal(needsHer(forPricing), false)
  assert.equal(needsHer({ ...forPricing, tied: 1 }), false)
  assert.equal(needsHer({ ...forPricing, tied: 1, warnings: [{ productId: 2, name: "Bag", pending: 1 }] }), true)
})

test("a sent order is overtaken once more was asked for than is still to buy", () => {
  assert.equal(overtaken(sentOrder([7, 3]), [{ productId: 7, pending: 3 }]), false)
  assert.equal(overtaken(sentOrder([7, 3]), [{ productId: 7, pending: 2 }]), true)
  assert.equal(overtaken(sentOrder([7, 3]), [{ productId: 8, pending: 9 }]), true, "a product with no mark")
  assert.equal(
    overtaken(sentOrder([7, 3], [8, 2]), [{ productId: 7, pending: 3 }, { productId: 8, pending: 1 }]), true,
    "one line is enough")
  assert.equal(overtaken(sentOrder(), [{ productId: 7, pending: 2 }]), false)
})

test("the numbers a picture showed are read by product id", () => {
  assert.deepEqual(parseShown({ "12": 3, "7": 1 }), { 12: 3, 7: 1 })
  assert.deepEqual(parseShown({}), {})
})

test("numbers that are not a picture's are unreadable, all of them", () => {
  const unreadable: unknown[] = [
    null, [], [3], "12", 5,
    { red: 1 }, { "0": 1 }, { "-4": 1 }, { "1.5": 1 }, { "": 1 }, { "2147483648": 1 },
    { "12": 0 }, { "12": -1 }, { "12": 1.5 }, { "12": "3" }, { "12": null },
    { "12": 3, "13": 0 },
  ]
  for (const value of unreadable) assert.equal(parseShown(value), null, JSON.stringify(value))
})

test("a line is a Chat item only when its product is on a Chat Order photo", () => {
  const lines = [
    { productId: 1, event: "A" },
    { productId: 2, event: "A" },
    { productId: 3, event: "A" },
    { productId: 1, event: "B" },
  ]
  const marks = { 1: { label: "chat" }, 2: { label: "store" } }
  // Every trip's line of the product, since the mark belongs to the product and not to a trip.
  assert.deepEqual(chatLines(lines, marks), [lines[0], lines[3]])
})

test("with no marks known, nothing is a Chat item", () => {
  assert.deepEqual(chatLines([{ productId: 1 }], {}), [])
})

test("a search in Chat Order keeps the photos that carry what was typed", () => {
  const mark = (name: string, variantLabel: string | null, tag = "") =>
    ({ productId: 1, name, variantLabel, familyId: 1, x: 0.5, y: 0.5, tag, v: "1", pending: 0, withSeller: 0, toOrder: 0 })
  const sneakers: BoardPhoto = {
    ...boardPhoto(1, "GAODI STREET", 2),
    marks: [mark("00306 Strap Flat Sneakers - Coffee 39", "Coffee 39", "39"), mark("00306 Strap Flat Sneakers - Coffee 40", "Coffee 40", "40")],
  }
  const bag: BoardPhoto = { ...boardPhoto(2, "GAODI STREET", 0), marks: [mark("34505 - Black M", "Black M")] }
  const waiting: BoardPhoto = { ...boardPhoto(3, "HONGBIANTIAN", 0), warnings: [{ productId: 9, name: "34510 - Red", pending: 2 }] }
  const unmarked = boardPhoto(4, "MUJI", 0)
  const all = [sneakers, bag, waiting, unmarked]
  const ids = (query: string) => searchBoard(all, query).map((b) => b.photo.id)

  // Nothing typed: every photo, the same list.
  assert.equal(searchBoard(all, "  "), all)
  // A code, a word of the name, in any letter case.
  assert.deepEqual(ids("00306"), [1])
  assert.deepEqual(ids("sneakers"), [1])
  assert.deepEqual(ids("BLACK"), [2])
  // Every word must be on the photo, in any order: the store counts as words too.
  assert.deepEqual(ids("coffee 39"), [1])
  assert.deepEqual(ids("39 gaodi"), [1])
  assert.deepEqual(ids("coffee black"), [])
  // A store by itself lists all its photos, marked or not.
  assert.deepEqual(ids("gaodi"), [1, 2])
  assert.deepEqual(ids("muji"), [4])
  // A product ordered and not placed yet is found on the photo that warns of it.
  assert.deepEqual(ids("34510"), [3])
  assert.deepEqual(ids("nothing like it"), [])
})

test("Store Order lists a Chat Order line only when she searches for it", () => {
  const lines = [{ productId: 1, name: "Hair Clip" }, { productId: 2, name: "34505 - Black M" }, { productId: 3, name: "34505 - Red" }]
  const chat = [lines[1], lines[2]]
  const matches = (line: { name: string }, query: string) => line.name.toLowerCase().includes(query.toLowerCase())

  // Nothing typed: what is bought by chat is left to the Chat Order view.
  assert.deepEqual(storeLines(lines, chat, "", matches), [lines[0]])
  assert.deepEqual(storeLines(lines, chat, "   ", matches), [lines[0]])
  // Typed: whatever matches, the Chat Order ones too, so a piece the seller is out of can be bought in a store.
  assert.deepEqual(storeLines(lines, chat, "34505", matches), [lines[1], lines[2]])
  assert.deepEqual(storeLines(lines, chat, "black", matches), [lines[1]])
  assert.deepEqual(storeLines(lines, chat, "clip", matches), [lines[0]])
  // With no Chat Order lines the list is the list.
  assert.deepEqual(storeLines(lines, [], "", matches), lines)
})
