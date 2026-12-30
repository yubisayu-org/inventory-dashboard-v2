import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import type { BoardPhoto } from "../chat-order-math"
import { createPhoto, setMark, updatePhoto } from "./product-photos"
import { markProductBought, markProductOutOfStock } from "./shopping-list"
import { closeBoughtSent } from "./chat-order-close"
import {
  answerSent, familySuggestions, getBoard, markSent, openSentByProduct, undoSent,
  AlreadyAnsweredError, AnswerTooLargeError, NothingToSendError,
} from "./chat-orders"

const TAG = `chatordertest${process.hrtime.bigint()}`
const EVENT = `${TAG}_EV`
const OTHER_EVENT = `${TAG}_EV2`
const CUSTOMER = `${TAG}_customer`
let made = 0

before(async () => {
  await sql`
    INSERT INTO events (name, warehouse_id)
    SELECT name, (SELECT MIN(id) FROM warehouses) FROM UNNEST(${[EVENT, OTHER_EVENT]}::text[]) AS name`
  await sql`INSERT INTO customers (instagram_id) VALUES (${CUSTOMER})`
})

after(async () => {
  await sql`DELETE FROM product_photos WHERE created_by = ${TAG}`
  await sql`DELETE FROM excess_purchase WHERE event = ${EVENT}`
  await sql`DELETE FROM orders WHERE event = ANY(${[EVENT, OTHER_EVENT]})`
  await sql`DELETE FROM products WHERE name LIKE ${`${TAG}%`}`
  await sql`DELETE FROM product_families WHERE name LIKE ${`${TAG}%`}`
  await sql`DELETE FROM events WHERE name = ANY(${[EVENT, OTHER_EVENT]})`
  await sql`DELETE FROM customers WHERE instagram_id = ${CUSTOMER}`
  await sql.end()
})

const makePhoto = () =>
  createPhoto({
    store: "MUJI", label: "chat", imagePath: `${TAG}/full.jpg`, thumbPath: `${TAG}/thumb.jpg`,
    width: 1600, height: 1200, createdBy: TAG,
  })

async function order(productId: number, unit: number, event = EVENT) {
  await sql`
    INSERT INTO orders (event, customer, product_id, unit_price, unit)
    VALUES (${event}, ${CUSTOMER}, ${productId}, 1000, ${unit})`
}

/**
 * A bag of its own for each test: the plain one with 3 ordered, and Red 3, Black 2 and
 * White 4, those three marked on one photo.
 */
async function makeBag() {
  const name = `${TAG} bag ${made++}`
  const [family] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${name}, 'MUJI') RETURNING id`
  const product = async (label: string | null, unit: number) => {
    const [p] = await sql<{ id: number }[]>`
      INSERT INTO products (name, store, price, family_id, variant_label)
      VALUES (${label ? `${name} - ${label}` : name}, 'MUJI', 1000, ${family.id}, ${label})
      RETURNING id`
    if (unit > 0) await order(p.id, unit)
    return p.id
  }
  const plain = await product(null, 3)
  const red = await product("Red", 3)
  const black = await product("Black", 2)
  const white = await product("White", 4)
  const photo = await makePhoto()
  await setMark({ photoId: photo.id, productId: red, x: 0.2, y: 0.5 })
  await setMark({ photoId: photo.id, productId: black, x: 0.5, y: 0.5 })
  await setMark({ photoId: photo.id, productId: white, x: 0.8, y: 0.5 })
  return { name, photoId: photo.id, plain, red, black, white, product }
}
type Bag = Awaited<ReturnType<typeof makeBag>>

async function boardOf(photoId: number, event = EVENT): Promise<BoardPhoto> {
  const board = await getBoard(event, { photoId })
  assert.equal(board.length, 1)
  return board[0]
}

/** One figure per colour, in the order Red, Black, White. */
function perColour(bag: Bag, photo: BoardPhoto, field: "pending" | "withSeller" | "toOrder") {
  return [bag.red, bag.black, bag.white].map((id) => photo.marks.find((m) => m.productId === id)?.[field])
}

async function boughtOf(productId: number) {
  const [r] = await sql<{ bought: number; receipts: string[] }[]>`
    SELECT COALESCE(SUM(unit_buy), 0)::int AS bought, ARRAY_AGG(receipt ORDER BY id) AS receipts
      FROM orders WHERE event = ${EVENT} AND product_id = ${productId}`
  return r
}

const bought = async (bag: Bag) =>
  Promise.all([bag.red, bag.black, bag.white].map(async (id) => (await boughtOf(id)).bought))

async function excessOf(bag: Bag) {
  return sql`SELECT 1 FROM excess_purchase WHERE event = ${EVENT} AND items LIKE ${`${bag.name}%`}`
}

const answer = (bag: Bag, red: number, black: number, white: number, receipt = "") =>
  ({ confirmed: { [bag.red]: red, [bag.black]: black, [bag.white]: white }, receipt })

test("the numbers are the Shopping List's", async () => {
  const bag = await makeBag()
  const board = await getBoard(EVENT, { label: "chat" })
  const photo = board.find((p) => p.photo.id === bag.photoId)
  assert.ok(photo)
  assert.deepEqual(perColour(bag, photo, "pending"), [3, 2, 4])
  assert.deepEqual(perColour(bag, photo, "toOrder"), [3, 2, 4])
  assert.equal(photo.toOrderTotal, 9)
  assert.ok(!(await getBoard(EVENT, { label: "store" })).some((p) => p.photo.id === bag.photoId))
})

test("orders on a family member marked on no photo are a warning", async () => {
  const bag = await makeBag()
  // A colour nobody ordered is unmarked too, and is nothing to warn about.
  await bag.product("Green", 0)
  assert.deepEqual((await boardOf(bag.photoId)).warnings, [
    { productId: bag.plain, name: bag.name, pending: 3 },
  ])
})

test("a family spread over two photos warns on neither", async () => {
  const bag = await makeBag()
  const second = await makePhoto()
  await setMark({ photoId: second.id, productId: bag.plain, x: 0.5, y: 0.5 })
  assert.deepEqual((await boardOf(bag.photoId)).warnings, [])
  assert.deepEqual((await boardOf(second.id)).warnings, [])
})

test("a photo with no marks is on the board, with nothing to order", async () => {
  const { id } = await makePhoto()
  const photo = await boardOf(id)
  assert.deepEqual(
    [photo.marks, photo.warnings, photo.openSent, photo.toOrderTotal],
    [[], [], [], 0],
  )
})

test("with no event there are no numbers", async () => {
  const bag = await makeBag()
  await markSent(bag.photoId, EVENT, "tester")
  const photo = (await getBoard("")).find((p) => p.photo.id === bag.photoId)
  assert.ok(photo)
  assert.deepEqual(perColour(bag, photo, "pending"), [0, 0, 0])
  assert.deepEqual(perColour(bag, photo, "toOrder"), [0, 0, 0])
  assert.deepEqual(photo.warnings, [])
  assert.deepEqual(photo.openSent, [])
})

test("sent pieces leave the picture", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  const photo = await boardOf(bag.photoId)
  assert.deepEqual(perColour(bag, photo, "withSeller"), [3, 2, 4])
  assert.deepEqual(perColour(bag, photo, "toOrder"), [0, 0, 0])
  assert.equal(photo.toOrderTotal, 0)
  assert.equal(photo.openSent.length, 1)
  assert.equal(photo.openSent[0].id, id)
  assert.deepEqual(photo.openSent[0].lines, [
    { productId: bag.red, name: `${bag.name} - Red`, qtySent: 3 },
    { productId: bag.black, name: `${bag.name} - Black`, qtySent: 2 },
    { productId: bag.white, name: `${bag.name} - White`, qtySent: 4 },
  ])
})

test("orders arriving after Sent show alone", async () => {
  const bag = await makeBag()
  await markSent(bag.photoId, EVENT, "tester")
  await order(bag.red, 2)
  assert.deepEqual(perColour(bag, await boardOf(bag.photoId), "toOrder"), [2, 0, 0])

  const second = await markSent(bag.photoId, EVENT, "tester")
  const lines = await sql`SELECT product_id, qty_sent FROM chat_order_lines WHERE chat_order_id = ${second.id}`
  assert.deepEqual(lines.map((l) => ({ ...l })), [{ product_id: bag.red, qty_sent: 2 }])
})

test("Sent with nothing to order is refused", async () => {
  const { id } = await makePhoto()
  await assert.rejects(markSent(id, EVENT, "tester"), NothingToSendError)
  assert.equal((await sql`SELECT 1 FROM chat_orders WHERE photo_id = ${id}`).length, 0)
})

async function sentLines(chatOrderId: number) {
  const lines = await sql<{ product_id: number; qty_sent: number }[]>`
    SELECT product_id, qty_sent FROM chat_order_lines WHERE chat_order_id = ${chatOrderId} ORDER BY id`
  return lines.map((l) => ({ ...l }))
}

test("Sent records what the picture showed, not an order that arrived after it", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester", { [bag.red]: 2 })
  assert.deepEqual(await sentLines(id), [{ product_id: bag.red, qty_sent: 2 }])
  const red = (await boardOf(bag.photoId)).marks.find((m) => m.productId === bag.red)
  assert.deepEqual([red?.withSeller, red?.toOrder], [2, 1])
})

test("a picture's number larger than what is left is cut to what is left", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester", { [bag.red]: 5 })
  assert.deepEqual(await sentLines(id), [{ product_id: bag.red, qty_sent: 3 }])
})

test("a product the picture did not show is not sent", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester", { [bag.black]: 2 })
  assert.deepEqual(await sentLines(id), [{ product_id: bag.black, qty_sent: 2 }])
  assert.deepEqual(perColour(bag, await boardOf(bag.photoId), "toOrder"), [3, 0, 4])
})

test("a product that is not on this photo is ignored", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester", { [bag.plain]: 3, [bag.red]: 3 })
  assert.deepEqual(await sentLines(id), [{ product_id: bag.red, qty_sent: 3 }])
})

test("nothing left of what the picture showed is nothing to send", async () => {
  const bag = await makeBag()
  await markProductBought({
    event: EVENT, productId: bag.red, productName: `${bag.name} - Red`, quantityBought: 3, receipt: "",
  }, "tester")
  await assert.rejects(markSent(bag.photoId, EVENT, "tester", { [bag.red]: 3 }), NothingToSendError)
  assert.equal((await sql`SELECT 1 FROM chat_orders WHERE photo_id = ${bag.photoId}`).length, 0)
})

test("Sent pressed twice at once asks the seller only once", async () => {
  const bag = await makeBag()
  const results = await Promise.allSettled([
    markSent(bag.photoId, EVENT, "tester"),
    markSent(bag.photoId, EVENT, "tester"),
  ])
  const refused = results.filter((r) => r.status === "rejected")
  assert.equal(refused.length, 1)
  assert.ok(refused[0].reason instanceof NothingToSendError)
  assert.equal((await boardOf(bag.photoId)).openSent.length, 1)
})

test("the seller's short answer buys what was confirmed and returns the rest", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  const result = await answerSent(id, answer(bag, 2, 2, 2, "INV-1"), "tester")

  assert.deepEqual(result.bought, { [bag.red]: 2, [bag.black]: 2, [bag.white]: 2 })
  for (const productId of [bag.red, bag.black, bag.white]) {
    assert.deepEqual({ ...(await boughtOf(productId)) }, { bought: 2, receipts: ["INV-1"] })
  }
  const photo = await boardOf(bag.photoId)
  assert.deepEqual(perColour(bag, photo, "toOrder"), [1, 0, 2])
  assert.deepEqual(photo.openSent, [])
  const [saved] = await sql`SELECT answered_at, receipt FROM chat_orders WHERE id = ${id}`
  assert.ok(saved.answered_at)
  assert.equal(saved.receipt, "INV-1")
})

test("an answer above what is still to buy is refused and nothing is written", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  await markProductBought({
    event: EVENT, productId: bag.red, productName: `${bag.name} - Red`, quantityBought: 1, receipt: "",
  }, "tester")

  await assert.rejects(answerSent(id, answer(bag, 3, 2, 4), "tester"), (err: unknown) => {
    assert.ok(err instanceof AnswerTooLargeError)
    assert.match(err.message, /- Red/)
    assert.match(err.message, /\b3\b/)
    assert.match(err.message, /\b2\b/)
    return true
  })
  assert.deepEqual(await bought(bag), [1, 0, 0])
  assert.equal((await excessOf(bag)).length, 0)
  assert.equal((await boardOf(bag.photoId)).openSent[0].lines.length, 3)
})

test("an answer above what was sent is refused", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  // Ordered after the picture went out, so 5 are still to buy but only 3 were asked for.
  await order(bag.red, 2)
  // White is the bad line, last, so a check made while writing would already have bought the others.
  await order(bag.white, 2)
  await assert.rejects(answerSent(id, answer(bag, 3, 2, 5), "tester"), AnswerTooLargeError)
  assert.deepEqual(await bought(bag), [0, 0, 0])
})

test("an answer missing a colour is refused", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  await assert.rejects(
    answerSent(id, { confirmed: { [bag.red]: 3, [bag.black]: 2 }, receipt: "" }, "tester"),
    /- White/,
  )
  await assert.rejects(answerSent(id, answer(bag, 3, 2, 1.5), "tester"), /- White/)
  await assert.rejects(answerSent(id, answer(bag, 3, 2, -1), "tester"), /- White/)
  assert.deepEqual(await bought(bag), [0, 0, 0])
  assert.equal((await boardOf(bag.photoId)).openSent.length, 1)
})

test("a seller with none of a colour closes the wait and buys nothing of it", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  await answerSent(id, answer(bag, 0, 2, 4), "tester")
  assert.deepEqual(await bought(bag), [0, 2, 4])
  const photo = await boardOf(bag.photoId)
  assert.deepEqual(perColour(bag, photo, "toOrder"), [3, 0, 0])
  assert.deepEqual(photo.openSent, [])
})

async function assertNothingWritten(bag: Bag, chatOrderId: number, alreadyBought = [0, 0, 0]) {
  assert.deepEqual(await bought(bag), alreadyBought)
  const lines = await sql`SELECT qty_confirmed FROM chat_order_lines WHERE chat_order_id = ${chatOrderId}`
  assert.deepEqual(lines.map((l) => l.qty_confirmed), [null, null, null])
  const [saved] = await sql`SELECT answered_at FROM chat_orders WHERE id = ${chatOrderId}`
  assert.equal(saved.answered_at, null)
  assert.equal((await excessOf(bag)).length, 0)
}

test("an answer that fails part-way leaves nothing bought", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  await order(bag.red, 5) // so buying Red a second time would not run out of pieces to buy

  let calls = 0
  const failsOnTheSecond: typeof markProductBought = async (...args) => {
    if (++calls === 2) throw new Error("connection lost")
    return markProductBought(...args)
  }
  await assert.rejects(answerSent(id, answer(bag, 2, 2, 2), "tester", failsOnTheSecond), /connection lost/)
  assert.equal(calls, 2)
  await assertNothingWritten(bag, id)

  await answerSent(id, answer(bag, 2, 2, 2), "tester")
  assert.deepEqual(await bought(bag), [2, 2, 2])
  assert.deepEqual((await boardOf(bag.photoId)).openSent, [])
})

test("a piece bought elsewhere during the answer refuses the whole answer", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  // White comes last, so Red and Black are bought by then. Buying one more than is wanted
  // leaves the same surplus as someone else having bought one first.
  const oneTooMany: typeof markProductBought = (data, ...rest) =>
    markProductBought(
      data.productId === bag.white ? { ...data, quantityBought: data.quantityBought + 1 } : data, ...rest)
  await assert.rejects(answerSent(id, answer(bag, 3, 2, 4), "tester", oneTooMany), (err: unknown) => {
    assert.ok(err instanceof AnswerTooLargeError)
    assert.match(err.message, /- White/)
    return true
  })
  await assertNothingWritten(bag, id)
})

test("an answer waits for a purchase already under way, and counts it", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  let answering: Promise<unknown> | undefined
  await sql.begin(async (tx) => {
    await tx`UPDATE orders SET unit_buy = 1 WHERE event = ${EVENT} AND product_id = ${bag.red}`
    answering = assert.rejects(answerSent(id, answer(bag, 3, 2, 4), "tester"), AnswerTooLargeError)
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
  await answering
  await assertNothingWritten(bag, id, [1, 0, 0])
})

test("Buy on the Shopping List still fills orders and keeps the surplus", async () => {
  const bag = await makeBag()
  const result = await markProductBought({
    event: EVENT, productId: bag.red, productName: `${bag.name} - Red`, quantityBought: 5, receipt: "INV-2",
  }, "tester")
  assert.equal(result.filledOrderIds.length, 1)
  assert.equal(result.excessUnits, 2)
  assert.deepEqual({ ...(await boughtOf(bag.red)) }, { bought: 3, receipts: ["INV-2"] })
  const surplus = await sql`
    SELECT unit_buy, receipt FROM excess_purchase
     WHERE event = ${EVENT} AND items = ${`${bag.name} - Red`}`
  assert.deepEqual(surplus.map((r) => ({ ...r })), [{ unit_buy: 2, receipt: "INV-2" }])
})

test("an answer saved twice at once buys only once", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  const results = await Promise.allSettled([
    answerSent(id, answer(bag, 1, 1, 1), "tester"),
    answerSent(id, answer(bag, 1, 1, 1), "tester"),
  ])
  const refused = results.filter((r) => r.status === "rejected")
  assert.equal(refused.length, 1)
  assert.ok(refused[0].reason instanceof AlreadyAnsweredError)
  assert.deepEqual(await bought(bag), [1, 1, 1])
})

test("a product moved to another photo is still with the seller, and the answer still buys it", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  const second = await makePhoto()
  await setMark({ photoId: second.id, productId: bag.red, x: 0.5, y: 0.5, move: true })

  const [red] = (await boardOf(second.id)).marks
  assert.deepEqual([red.pending, red.withSeller, red.toOrder], [3, 3, 0])
  await assert.rejects(markSent(second.id, EVENT, "tester"), NothingToSendError)

  await answerSent(id, answer(bag, 3, 2, 4), "tester")
  assert.deepEqual(await bought(bag), [3, 2, 4])
})

test("a photo relabelled while its pieces are with the seller still counts them, and the answer still buys them", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  await updatePhoto(bag.photoId, { label: "store" })

  const photo = await boardOf(bag.photoId)
  assert.equal(photo.photo.label, "store")
  assert.deepEqual(perColour(bag, photo, "withSeller"), [3, 2, 4])
  assert.deepEqual(perColour(bag, photo, "toOrder"), [0, 0, 0])

  await answerSent(id, answer(bag, 3, 1, 4), "tester")
  assert.deepEqual(await bought(bag), [3, 1, 4])
})

test("a photo moved to Store Order still shows in Chat Order while its order is open", async () => {
  const bag = await makeBag()
  const neverSent = await makePhoto()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  await updatePhoto(bag.photoId, { label: "store" })
  await updatePhoto(neverSent.id, { label: "store" })
  const chatOrder = (event: string) => getBoard(event, { label: "chat", orOpen: true })

  const photo = (await chatOrder(EVENT)).find((p) => p.photo.id === bag.photoId)
  assert.ok(photo)
  assert.equal(photo.openSent[0].id, id)
  assert.equal(photo.marks.length, 3, "its marks come with it")
  assert.ok(!(await chatOrder(EVENT)).some((p) => p.photo.id === neverSent.id))
  assert.ok(!(await chatOrder(OTHER_EVENT)).some((p) => p.photo.id === bag.photoId), "another trip's order")
  assert.ok(!(await getBoard(EVENT, { label: "chat" })).some((p) => p.photo.id === bag.photoId))

  await answerSent(id, answer(bag, 3, 2, 4), "tester")
  assert.ok(!(await chatOrder(EVENT)).some((p) => p.photo.id === bag.photoId))
})

test("pieces with a seller are summed by trip and product, open orders only", async () => {
  const bag = await makeBag()
  const answered = await markSent(bag.photoId, EVENT, "tester", { [bag.black]: 1 })
  await answerSent(answered.id, { confirmed: { [bag.black]: 0 }, receipt: "" }, "tester")
  await markSent(bag.photoId, EVENT, "tester", { [bag.red]: 2 })
  await markSent(bag.photoId, EVENT, "tester", { [bag.red]: 1 })
  await order(bag.red, 4, OTHER_EVENT)
  await markSent(bag.photoId, OTHER_EVENT, "tester")

  // Other tests' orders are in the answer too, so only this bag's rows are looked at.
  const own = (await openSentByProduct()).filter((r) => [bag.red, bag.black, bag.white].includes(r.productId))
  assert.deepEqual(own.sort((a, b) => a.event.localeCompare(b.event)), [
    { event: EVENT, productId: bag.red, qty: 3 },
    { event: OTHER_EVENT, productId: bag.red, qty: 4 },
  ])
})

test("Sent can be undone until it is answered", async () => {
  const bag = await makeBag()
  const first = await markSent(bag.photoId, EVENT, "tester")
  await undoSent(first.id, "tester")
  const photo = await boardOf(bag.photoId)
  assert.deepEqual(perColour(bag, photo, "toOrder"), [3, 2, 4])
  assert.deepEqual(photo.openSent, [])

  const second = await markSent(bag.photoId, EVENT, "tester")
  await answerSent(second.id, answer(bag, 1, 0, 0), "tester")
  await assert.rejects(undoSent(second.id, "tester"), AlreadyAnsweredError)
  await assert.rejects(answerSent(second.id, answer(bag, 1, 0, 0), "tester"), AlreadyAnsweredError)
  assert.deepEqual(await bought(bag), [1, 0, 0])
})

test("an order with a confirmed line cannot be undone, even while it is open", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  await sql`
    UPDATE chat_order_lines SET qty_confirmed = 2 WHERE chat_order_id = ${id} AND product_id = ${bag.red}`
  await assert.rejects(undoSent(id, "tester"), AlreadyAnsweredError)
  assert.equal((await sql`SELECT 1 FROM chat_orders WHERE id = ${id}`).length, 1)
})

test("the family's unmarked colours are suggested", async () => {
  const bag = await makeBag()
  const green = await bag.product("Green", 0)
  const blue = await bag.product("Blue", 0)
  const second = await makePhoto()
  await setMark({ photoId: second.id, productId: blue, x: 0.5, y: 0.5 })

  assert.deepEqual(await familySuggestions(bag.photoId), [
    { id: bag.plain, name: bag.name, variantLabel: null },
    { id: green, name: `${bag.name} - Green`, variantLabel: "Green" },
  ])
  assert.deepEqual(await familySuggestions((await makePhoto()).id), [])

  // Only those still to buy: the plain bag is ordered on this trip, Green by nobody.
  const plainOnly = [{ id: bag.plain, name: bag.name, variantLabel: null }]
  assert.deepEqual(await familySuggestions(bag.photoId, { event: EVENT, onlyToBuy: true }), plainOnly)
  assert.deepEqual(await familySuggestions(bag.photoId, { onlyToBuy: true }), plainOnly)
  assert.deepEqual(await familySuggestions(bag.photoId, { event: OTHER_EVENT, onlyToBuy: true }), [])
})

/** A plain product in no family, as one is when it has just been priced on a photo. */
async function makePlain(unit: number): Promise<{ id: number; name: string }> {
  const name = `${TAG} plain ${made++}`
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price) VALUES (${name}, 'MUJI', 1000) RETURNING id`
  if (unit > 0) await order(p.id, unit)
  return { id: p.id, name }
}

const makePricingPhoto = () =>
  createPhoto({
    store: "MUJI", label: "chat", imagePath: `${TAG}/full.jpg`, thumbPath: `${TAG}/thumb.jpg`,
    width: 1600, height: 1200, createdBy: TAG, forPricing: true,
  })

const tie = (photoId: number, productId: number) =>
  sql`INSERT INTO product_photo_products (photo_id, product_id) VALUES (${photoId}, ${productId})`

test("an order on a bag that was just priced brings its photo a warning, though it has no family", async () => {
  const photo = await makePricingPhoto()
  const plain = await makePlain(3)
  await tie(photo.id, plain.id)

  const before = await boardOf(photo.id)
  assert.equal(before.photo.forPricing, true)
  assert.equal(before.tied, 1)
  assert.deepEqual(before.marks, [])
  assert.deepEqual(before.warnings, [{ productId: plain.id, name: plain.name, pending: 3 }])

  // Another photo is not warned about it: not one priced with nothing tied, and not one
  // whose marked product has no family either.
  const empty = await makePricingPhoto()
  assert.deepEqual((await boardOf(empty.id)).warnings, [])
  assert.equal((await boardOf(empty.id)).tied, 0)
  const other = await makePhoto()
  await setMark({ photoId: other.id, productId: (await makePlain(0)).id, x: 0.5, y: 0.5 })
  assert.deepEqual((await boardOf(other.id)).warnings, [])

  // Nothing is ordered on another trip, or with no trip chosen.
  assert.deepEqual((await boardOf(photo.id, OTHER_EVENT)).warnings, [])
  assert.deepEqual((await boardOf(photo.id, "")).warnings, [])

  // Placed, it is a number and no longer a warning.
  await setMark({ photoId: photo.id, productId: plain.id, x: 0.5, y: 0.5 })
  const after = await boardOf(photo.id)
  assert.deepEqual(after.warnings, [])
  assert.equal(after.toOrderTotal, 3)
})

test("a colour made for a priced bag brings the priced photo a warning", async () => {
  const name = `${TAG} bag ${made++}`
  const [family] = await sql<{ id: number }[]>`
    INSERT INTO product_families (name, store) VALUES (${name}, 'MUJI') RETURNING id`
  const [plain] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id) VALUES (${name}, 'MUJI', 1000, ${family.id}) RETURNING id`
  const [red] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, family_id, variant_label)
    VALUES (${`${name} - Red`}, 'MUJI', 1000, ${family.id}, 'Red') RETURNING id`
  await order(red.id, 2)
  const photo = await makePricingPhoto()
  await tie(photo.id, plain.id)

  assert.deepEqual((await boardOf(photo.id)).warnings, [{ productId: red.id, name: `${name} - Red`, pending: 2 }])

  // The opened photo offers the tied bag and its colours to place; only those to buy unless asked.
  assert.deepEqual(await familySuggestions(photo.id), [
    { id: plain.id, name, variantLabel: null },
    { id: red.id, name: `${name} - Red`, variantLabel: "Red" },
  ])
  assert.deepEqual(await familySuggestions(photo.id, { event: EVENT, onlyToBuy: true }), [
    { id: red.id, name: `${name} - Red`, variantLabel: "Red" },
  ])
  await setMark({ photoId: photo.id, productId: red.id, x: 0.3, y: 0.5 })
  assert.deepEqual(await familySuggestions(photo.id), [{ id: plain.id, name, variantLabel: null }])
})

test("a bag priced on a photo is offered there by itself, family or none", async () => {
  const photo = await makePricingPhoto()
  const plain = await makePlain(1)
  await tie(photo.id, plain.id)
  const offered = [{ id: plain.id, name: plain.name, variantLabel: null }]
  assert.deepEqual(await familySuggestions(photo.id), offered)
  assert.deepEqual(await familySuggestions(photo.id, { event: EVENT, onlyToBuy: true }), offered)
  assert.deepEqual(await familySuggestions(photo.id, { event: OTHER_EVENT, onlyToBuy: true }), [])
})

test("a photo's search lists first what is ordered and not on a photo yet", async () => {
  const { searchProductsToMark } = await import("./product-photos")
  const stamp = `${process.hrtime.bigint()}`
  const store = `${TAG}search ${stamp}`
  const make = async (name: string) => {
    const [p] = await sql<{ id: number }[]>`
      INSERT INTO products (name, store, price) VALUES (${`${TAG} ${name} ${stamp}`}, ${store}, 1) RETURNING id`
    return p.id
  }
  // By name: A, B, C, D, E. Only D and E are ordered on this trip and on no photo.
  const a = await make("A nobody ordered")
  const b = await make("B ordered and already on a photo")
  const c = await make("C ordered on another trip")
  const d = await make("D ordered")
  const e = await make("E ordered and all bought")
  const f = await make("F ordered")
  await order(b, 2); await order(c, 2, OTHER_EVENT); await order(d, 2); await order(e, 2); await order(f, 1)
  await sql`UPDATE orders SET unit_buy = unit WHERE product_id = ${e}`
  const photo = await createPhoto({
    store, label: "chat", imagePath: `${TAG}/s.jpg`, thumbPath: `${TAG}/s-t.jpg`, width: 10, height: 10, createdBy: TAG,
  })
  await setMark({ photoId: photo.id, productId: b, x: 0.5, y: 0.5 })

  const forTrip = await searchProductsToMark(store, { event: EVENT })
  assert.deepEqual(forTrip.products.map((p) => p.id), [d, f, a, b, c, e])
  assert.deepEqual(forTrip.products.map((p) => p.toMark), [true, true, false, false, false, false])

  // With no trip chosen, an order on any trip counts.
  const anyTrip = await searchProductsToMark(store)
  assert.deepEqual(anyTrip.products.map((p) => p.id), [c, d, f, a, b, e])

  // Only what is on the shopping list, so a store with hundreds of products stays a short list.
  // A product switched off after it was ordered is still to buy, so it is still listed.
  await sql`UPDATE products SET is_active = false WHERE id = ${f}`
  const onlyTrip = await searchProductsToMark(store, { event: EVENT, onlyToMark: true })
  assert.deepEqual(onlyTrip.products.map((p) => p.id), [d, f])
  assert.equal(onlyTrip.more, false)
  const onlyAny = await searchProductsToMark(store, { onlyToMark: true })
  assert.deepEqual(onlyAny.products.map((p) => p.id), [c, d, f])
  const cut = await searchProductsToMark(store, { onlyToMark: true, limit: 2 })
  assert.deepEqual(cut.products.map((p) => p.id), [c, d])
  assert.equal(cut.more, true)
})

// ─── Bought on the Shopping List while the order is with the seller ─────────

const buyOnList = (bag: Bag, colour: "Red" | "Black" | "White", quantityBought: number) =>
  markProductBought({
    event: EVENT, productId: bag[colour.toLowerCase() as "red" | "black" | "white"],
    productName: `${bag.name} - ${colour}`, quantityBought, receipt: "",
  }, "tester")

const closedAt = async (chatOrderId: number) =>
  (await sql<{ answered_at: Date | null }[]>`SELECT answered_at FROM chat_orders WHERE id = ${chatOrderId}`)[0].answered_at

test("an order all bought on the Shopping List is no longer with the seller", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")

  // Some of it is still to buy: the seller is still asked for that.
  await buyOnList(bag, "Red", 3)
  await buyOnList(bag, "Black", 2)
  await buyOnList(bag, "White", 3)
  assert.equal((await boardOf(bag.photoId)).openSent.length, 1)
  assert.equal(await closedAt(id), null)

  await buyOnList(bag, "White", 1)
  assert.deepEqual((await boardOf(bag.photoId)).openSent, [])
  assert.ok(await closedAt(id))
  // No answer was typed, so none is recorded: what the seller confirmed stays unknown.
  assert.deepEqual(
    [...await sql`SELECT qty_confirmed FROM chat_order_lines WHERE chat_order_id = ${id}`].map((l) => l.qty_confirmed),
    [null, null, null])
  await assert.rejects(undoSent(id, "tester"), AlreadyAnsweredError)

  // What is ordered afterwards is asked for on the next picture, not taken for sent.
  await order(bag.red, 2)
  const photo = await boardOf(bag.photoId)
  assert.deepEqual(perColour(bag, photo, "toOrder"), [2, 0, 0])
  assert.deepEqual(perColour(bag, photo, "withSeller"), [0, 0, 0])
})

test("pieces that came off as out of stock close the order too", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester", { [bag.red]: 3 })
  await markProductOutOfStock({ event: EVENT, productId: bag.red, quantityOutOfStock: 3 }, "tester")
  assert.ok(await closedAt(id))
  assert.deepEqual((await boardOf(bag.photoId)).openSent, [])
})

test("buying for one trip leaves the other trip's order with the seller", async () => {
  const bag = await makeBag()
  await order(bag.red, 1, OTHER_EVENT)
  const other = await markSent(bag.photoId, OTHER_EVENT, "tester")
  const here = await markSent(bag.photoId, EVENT, "tester", { [bag.red]: 3 })

  await buyOnList(bag, "Red", 3)
  assert.ok(await closedAt(here.id))
  assert.equal(await closedAt(other.id), null)
})

test("a purchase written some other way is caught by closing the trip's bought orders", async () => {
  const bag = await makeBag()
  const whole = await markSent(bag.photoId, EVENT, "tester", { [bag.red]: 3, [bag.black]: 2 })
  await sql`UPDATE orders SET unit_buy = unit WHERE event = ${EVENT} AND product_id = ${bag.red}`
  // The trip's other orders are looked at as well, so only this one is counted on.
  await closeBoughtSent(EVENT)
  assert.equal(await closedAt(whole.id), null)
  await sql`UPDATE orders SET unit_buy = unit WHERE event = ${EVENT} AND product_id = ${bag.black}`
  assert.ok(await closeBoughtSent(EVENT) >= 1)
  const at = await closedAt(whole.id)
  assert.ok(at)
  // Closed once: a later purchase for the trip does not touch it again.
  await closeBoughtSent(EVENT)
  assert.deepEqual(await closedAt(whole.id), at)
})

test("the seller's answer still saves its own receipt when it buys the last pieces", async () => {
  const bag = await makeBag()
  const { id } = await markSent(bag.photoId, EVENT, "tester")
  await answerSent(id, answer(bag, 3, 2, 4, "INV-LAST"), "tester")
  const [saved] = await sql`SELECT answered_at, receipt FROM chat_orders WHERE id = ${id}`
  assert.ok(saved.answered_at)
  assert.equal(saved.receipt, "INV-LAST")
  assert.deepEqual(
    [...await sql`SELECT qty_confirmed FROM chat_order_lines WHERE chat_order_id = ${id} ORDER BY id`].map((l) => l.qty_confirmed),
    [3, 2, 4])
})
