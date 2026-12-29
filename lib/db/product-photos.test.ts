import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import sql from "../db-pool"
import { deleteProduct } from "./catalog"
import {
  createPhoto, getPhoto, updatePhoto, deletePhoto, setMark, setMarkTag, removeMark, getMarksByProduct, getLineMarks, searchProductsToMark,
  MarkTakenError, PhotoBusyError, ProductMarkedError, TagNeededError,
} from "./product-photos"

const TAG = "photomarktest"
const EVENT = `${TAG}${process.hrtime.bigint()}`
let productCount = 0

before(async () => {
  await sql`
    INSERT INTO events (name, warehouse_id)
    SELECT ${EVENT}, id FROM warehouses ORDER BY id LIMIT 1`
})

after(async () => {
  // Photos first: they take their marks and sent orders with them, which frees the rest.
  await sql`DELETE FROM product_photos WHERE created_by = ${TAG}`
  await sql`DELETE FROM products WHERE name LIKE ${`${TAG}%`}`
  await sql`DELETE FROM events WHERE name = ${EVENT}`
  await sql.end()
})

async function makeProduct(): Promise<number> {
  const [p] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price)
    VALUES (${`${TAG} ${process.hrtime.bigint()} ${productCount++}`}, 'MUJI', 1)
    RETURNING id`
  return p.id
}

function makePhoto() {
  return createPhoto({
    store: "MUJI", label: "chat", imagePath: `${TAG}/full.jpg`, thumbPath: `${TAG}/thumb.jpg`,
    width: 1600, height: 1200, createdBy: TAG,
  })
}

async function marksOf(productId: number) {
  return sql<{ photo_id: number; point_x: number; point_y: number; tag: string }[]>`
    SELECT photo_id, point_x, point_y, tag FROM product_photo_marks WHERE product_id = ${productId}`
}

test("a photo is stored with its store and label", async () => {
  const made = await makePhoto()
  assert.deepEqual(await getPhoto(made.id), made)
  assert.equal(made.store, "MUJI")
  assert.equal(made.label, "chat")
  assert.equal(made.imagePath, `${TAG}/full.jpg`)
  assert.equal(made.thumbPath, `${TAG}/thumb.jpg`)
  assert.equal(made.width, 1600)
  assert.equal(made.height, 1200)
  assert.notEqual(made.createdAt, "")
})

test("a mark is moved by marking the same product again on the same photo", async () => {
  const photo = await makePhoto()
  const product = await makeProduct()
  await setMark({ photoId: photo.id, productId: product, x: 0.1, y: 0.2 })
  const moved = await setMark({ photoId: photo.id, productId: product, x: 0.7, y: 0.8 })

  assert.equal(moved.x, 0.7)
  assert.equal(moved.y, 0.8)
  const rows = await marksOf(product)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].point_x, 0.7)
  assert.equal(rows[0].point_y, 0.8)
  assert.deepEqual((await getMarksByProduct())[product], moved)
})

test("a mark's v changes when it moves, however quickly", async () => {
  const photo = await makePhoto()
  const product = await makeProduct()
  const made = await setMark({ photoId: photo.id, productId: product, x: 0.1, y: 0.2 })
  // Well inside the same second, which updatedAt cannot tell apart.
  await new Promise((resolve) => setTimeout(resolve, 5))
  const moved = await setMark({ photoId: photo.id, productId: product, x: 0.7, y: 0.8 })

  assert.match(made.v, /^\d+$/)
  assert.notEqual(moved.v, made.v)
  assert.equal((await getMarksByProduct())[product].v, moved.v)
})

test("a product on one photo is refused on a second", async () => {
  const [a, b] = [await makePhoto(), await makePhoto()]
  const product = await makeProduct()
  await setMark({ photoId: a.id, productId: product, x: 0.5, y: 0.5 })

  await assert.rejects(
    setMark({ photoId: b.id, productId: product, x: 0.5, y: 0.5 }),
    (err: unknown) => err instanceof MarkTakenError && err.photoId === a.id,
  )
  assert.equal((await marksOf(product))[0].photo_id, a.id)
})

test("with move, the product leaves the first photo", async () => {
  const [a, b] = [await makePhoto(), await makePhoto()]
  const product = await makeProduct()
  await setMark({ photoId: a.id, productId: product, x: 0.5, y: 0.5, tag: "37" })
  const moved = await setMark({ photoId: b.id, productId: product, x: 0.2, y: 0.3, move: true })

  assert.equal(moved.photoId, b.id)
  assert.equal(moved.tag, "37", "an omitted tag travels with the mark")
  const rows = await marksOf(product)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].photo_id, b.id)
})

test("a point outside the photo is refused", async () => {
  const photo = await makePhoto()
  const product = await makeProduct()
  await assert.rejects(setMark({ photoId: photo.id, productId: product, x: 1.2, y: 0.5 }))
  assert.equal((await marksOf(product)).length, 0)
})

test("two sizes can share a spot when both are tagged", async () => {
  const photo = await makePhoto()
  const [a, b] = [await makeProduct(), await makeProduct()]
  await setMark({ photoId: photo.id, productId: a, x: 0.3, y: 0.4, tag: "37" })
  await setMark({ photoId: photo.id, productId: b, x: 0.3, y: 0.4, tag: "38" })

  const rows = [...await marksOf(a), ...await marksOf(b)]
  assert.deepEqual(rows.map((r) => [r.point_x, r.point_y, r.tag]), [[0.3, 0.4, "37"], [0.3, 0.4, "38"]])
})

test("joining a spot without a tag is refused", async () => {
  const photo = await makePhoto()
  const [a, b, c, d] = [await makeProduct(), await makeProduct(), await makeProduct(), await makeProduct()]
  await setMark({ photoId: photo.id, productId: a, x: 0.3, y: 0.4, tag: "37" })
  await assert.rejects(setMark({ photoId: photo.id, productId: b, x: 0.3, y: 0.4 }), TagNeededError)
  await assert.rejects(setMark({ photoId: photo.id, productId: b, x: 0.3, y: 0.4, tag: "  " }), TagNeededError)
  assert.equal((await marksOf(b)).length, 0)

  await setMark({ photoId: photo.id, productId: c, x: 0.6, y: 0.6 })
  await assert.rejects(setMark({ photoId: photo.id, productId: d, x: 0.6, y: 0.6, tag: "38" }), TagNeededError)
  assert.equal((await marksOf(d)).length, 0)
})

test("a tag cannot be emptied while the spot is shared", async () => {
  const photo = await makePhoto()
  const [a, b] = [await makeProduct(), await makeProduct()]
  await setMark({ photoId: photo.id, productId: a, x: 0.3, y: 0.4, tag: "37" })
  await setMark({ photoId: photo.id, productId: b, x: 0.3, y: 0.4, tag: "38" })

  await assert.rejects(setMarkTag(photo.id, a, ""), TagNeededError)
  assert.equal((await marksOf(a))[0].tag, "37")

  await removeMark(photo.id, b)
  assert.equal((await setMarkTag(photo.id, a, "")).tag, "")
})

const SAME_LABEL = { name: "Error", message: "Two products on one spot need different labels." }

test("a second product with the same tag on a spot is refused", async () => {
  const [a, b] = [await makeProduct(), await makeProduct()]
  const photo = await makePhoto()
  await setMark({ photoId: photo.id, productId: a, x: 0.3, y: 0.4, tag: "xl" })
  await assert.rejects(setMark({ photoId: photo.id, productId: b, x: 0.3, y: 0.4, tag: " XL " }), (err: unknown) => {
    assert.ok(err instanceof TagNeededError)
    assert.equal(err.message, SAME_LABEL.message)
    return true
  })
  assert.equal((await marksOf(b)).length, 0)

  // Elsewhere on the photo the same tag is fine, until the mark is moved onto the spot.
  await setMark({ photoId: photo.id, productId: b, x: 0.6, y: 0.6, tag: "XL" })
  await assert.rejects(setMark({ photoId: photo.id, productId: b, x: 0.3, y: 0.4 }), SAME_LABEL)
  await setMark({ photoId: photo.id, productId: a, x: 0.3, y: 0.4, tag: "XL" })
})

test("a tag cannot be changed to one already on its spot", async () => {
  const [a, b] = [await makeProduct(), await makeProduct()]
  const photo = await makePhoto()
  await setMark({ photoId: photo.id, productId: a, x: 0.3, y: 0.4, tag: "M" })
  await setMark({ photoId: photo.id, productId: b, x: 0.3, y: 0.4, tag: "L" })
  await assert.rejects(setMarkTag(photo.id, b, " m "), (err: unknown) => {
    assert.ok(err instanceof TagNeededError)
    assert.equal(err.message, SAME_LABEL.message)
    return true
  })
  assert.equal((await marksOf(b))[0].tag, "L")
  assert.equal((await setMarkTag(photo.id, b, "l")).tag, "l", "its own tag is not another's")
})

test("a tag is trimmed and capped at 12 characters", async () => {
  const photo = await makePhoto()
  const product = await makeProduct()
  const made = await setMark({ photoId: photo.id, productId: product, x: 0.1, y: 0.1, tag: "  abcdefghijklmnop  " })
  assert.equal(made.tag, "abcdefghijkl")
  assert.equal((await setMarkTag(photo.id, product, "  38 ")).tag, "38")
})

test("moving a photo to the other label keeps its marks", async () => {
  const photo = await makePhoto()
  const product = await makeProduct()
  await setMark({ photoId: photo.id, productId: product, x: 0.5, y: 0.5 })

  const updated = await updatePhoto(photo.id, { label: "store" })
  assert.equal(updated.label, "store")
  assert.equal(updated.store, "MUJI")
  assert.equal((await marksOf(product))[0].photo_id, photo.id)
})

test("deleting a photo deletes its marks and returns its files", async () => {
  const photo = await makePhoto()
  const product = await makeProduct()
  await setMark({ photoId: photo.id, productId: product, x: 0.5, y: 0.5 })

  assert.deepEqual(await deletePhoto(photo.id), { imagePath: `${TAG}/full.jpg`, thumbPath: `${TAG}/thumb.jpg` })
  assert.equal(await getPhoto(photo.id), null)
  assert.equal((await marksOf(product)).length, 0)
})

test("a photo with an unanswered sent order cannot be deleted", async () => {
  const photo = await makePhoto()
  const [order] = await sql<{ id: number }[]>`
    INSERT INTO chat_orders (photo_id, event) VALUES (${photo.id}, ${EVENT}) RETURNING id`

  await assert.rejects(deletePhoto(photo.id), PhotoBusyError)
  assert.ok(await getPhoto(photo.id))

  await sql`UPDATE chat_orders SET answered_at = NOW() WHERE id = ${order.id}`
  await deletePhoto(photo.id)
  assert.equal(await getPhoto(photo.id), null)
})

test("a marked product cannot be deleted, and the error says why", async () => {
  const photo = await makePhoto()
  const product = await makeProduct()
  await setMark({ photoId: photo.id, productId: product, x: 0.5, y: 0.5 })

  await assert.rejects(deleteProduct(product), (err: unknown) => {
    assert.ok(err instanceof ProductMarkedError)
    assert.equal(err.message, "This product is marked on a photo. Remove its mark first.")
    return true
  })

  await removeMark(photo.id, product)
  await deleteProduct(product)
  const rows = await sql`SELECT 1 FROM products WHERE id = ${product}`
  assert.equal(rows.length, 0)
})

test("public roles cannot read the new tables", async () => {
  for (const role of ["catalogue_public", "invoice_reader"]) {
    for (const table of ["product_photos", "product_photo_marks", "chat_orders", "chat_order_lines"]) {
      const [t] = await sql`SELECT has_table_privilege(${role}, ${table}, 'SELECT') AS ok`
      assert.equal(t.ok, false, `${role} ${table}`)
    }
  }
})

test("a list learns each marked product's photo, and whether that photo is for Chat Order", async () => {
  const photo = await makePhoto()
  const marked = await makeProduct()
  const unmarked = await makeProduct()
  const mark = await setMark({ photoId: photo.id, productId: marked, x: 0.5, y: 0.5 })

  let lines = await getLineMarks()
  assert.deepEqual(lines[marked], { photoId: photo.id, v: mark.v, label: "chat" })
  assert.equal(lines[unmarked], undefined)

  // The label is the photo's, so moving the photo to Store Order moves its products with it.
  await updatePhoto(photo.id, { label: "store" })
  lines = await getLineMarks()
  assert.equal(lines[marked].label, "store")
})

test("a product is found by words from its name and its store in any order, not only as one phrase", async () => {
  const stamp = `${process.hrtime.bigint()}`
  const store = `${TAG}store ${stamp}`
  const [wanted] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price)
    VALUES (${`${TAG} 00306 Strap Flat Sneakers - Coffee 39 ${stamp}`}, ${store}, 1) RETURNING id`
  const [other] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price)
    VALUES (${`${TAG} 00101 Bucket Bag - Black ${stamp}`}, ${store}, 1) RETURNING id`
  const [off] = await sql<{ id: number }[]>`
    INSERT INTO products (name, store, price, is_active)
    VALUES (${`${TAG} 00306 Strap Flat Sneakers - Coffee 40 ${stamp}`}, ${store}, 1, false) RETURNING id`
  const ids = async (q: string) => (await searchProductsToMark(q)).products.map((p) => p.id)

  // The store, as the photo screen starts the search, then the code typed after it.
  assert.deepEqual(await ids(`${store} 00306`), [wanted.id])
  // Words of the name without the dash between them.
  assert.deepEqual(await ids(`strap sneakers coffee ${stamp}`), [wanted.id])
  // The store alone lists what it sells, and never a product that is switched off.
  const all = await ids(store)
  assert.ok(all.includes(wanted.id) && all.includes(other.id))
  assert.ok(!all.includes(off.id))
  assert.deepEqual(await ids(`${store} nosuchword`), [])
})

test("a search says when there is more than it lists", async () => {
  const stamp = `${process.hrtime.bigint()}`
  for (let i = 0; i < 3; i++) {
    await sql`INSERT INTO products (name, store, price) VALUES (${`${TAG} many ${stamp} ${i}`}, 'MUJI', 1)`
  }
  const short = await searchProductsToMark(`many ${stamp}`, { limit: 2 })
  assert.equal(short.products.length, 2)
  assert.equal(short.more, true)
  const whole = await searchProductsToMark(`many ${stamp}`, { limit: 3 })
  assert.equal(whole.products.length, 3)
  assert.equal(whole.more, false)
  assert.deepEqual(await searchProductsToMark("x"), { products: [], more: false })
})
