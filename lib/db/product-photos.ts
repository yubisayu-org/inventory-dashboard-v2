import sql from "../db-pool"
import type { DBExecutor } from "./actor"
import { tsToString } from "./helpers"
import { searchPatterns } from "../product-search"

export type PhotoLabel = "chat" | "store"

export interface ProductPhoto {
  id: number
  store: string
  label: PhotoLabel
  imagePath: string
  thumbPath: string
  width: number
  height: number
  /** Added on the Products page to wait for its price, not from the Shopping List. */
  forPricing: boolean
  createdAt: string
}

export interface PhotoMark {
  photoId: number
  productId: number
  x: number
  y: number
  tag: string
  updatedAt: string
  /** Changes whenever the mark does, as BoardMark's does; updatedAt is only to the second. */
  v: string
}

export class MarkTakenError extends Error {
  constructor(public photoId: number) {
    super("This product is already marked on another photo.")
  }
}

export class PhotoBusyError extends Error {
  constructor() {
    super("This photo has a submitted order. Mark it Purchased, or undo the submit, first.")
  }
}

export class ProductMarkedError extends Error {
  constructor() {
    super("This product is marked on a photo. Remove its mark first.")
  }
}

export class TagNeededError extends Error {
  constructor(message = "Marks that share a spot each need a tag.") {
    super(message)
  }
}

const MAX_TAG_LENGTH = 12

const cleanTag = (tag: string) => tag.trim().slice(0, MAX_TAG_LENGTH).trim()

function mapPhotoRow(r: Record<string, unknown>): ProductPhoto {
  return {
    id: r.id as number,
    store: r.store as string,
    label: r.label as PhotoLabel,
    imagePath: r.image_path as string,
    thumbPath: r.thumb_path as string,
    width: r.width as number,
    height: r.height as number,
    forPricing: r.for_pricing as boolean,
    createdAt: tsToString(r.created_at as Date | null),
  }
}

function mapMarkRow(r: Record<string, unknown>): PhotoMark {
  // A mark never changed since it was made was last changed when it was made.
  const changedAt = (r.updated_at ?? r.created_at) as Date
  return {
    photoId: r.photo_id as number,
    productId: r.product_id as number,
    x: r.point_x as number,
    y: r.point_y as number,
    tag: r.tag as string,
    updatedAt: tsToString(changedAt),
    v: String(changedAt.getTime()),
  }
}

export async function createPhoto(
  input: {
    store: string
    label: PhotoLabel
    imagePath: string
    thumbPath: string
    width: number
    height: number
    createdBy: string
    forPricing?: boolean
  },
  db: DBExecutor = sql,
): Promise<ProductPhoto> {
  const [r] = await db`
    INSERT INTO product_photos (store, label, image_path, thumb_path, width, height, created_by, for_pricing)
    VALUES (${input.store}, ${input.label}, ${input.imagePath}, ${input.thumbPath},
            ${input.width}, ${input.height}, ${input.createdBy}, ${input.forPricing ?? false})
    RETURNING *`
  return mapPhotoRow(r)
}

export async function getPhoto(id: number, db: DBExecutor = sql): Promise<ProductPhoto | null> {
  const [r] = await db`SELECT * FROM product_photos WHERE id = ${id}`
  return r ? mapPhotoRow(r) : null
}

export async function updatePhoto(
  id: number,
  patch: { label?: PhotoLabel; store?: string },
  db: DBExecutor = sql,
): Promise<ProductPhoto> {
  const [r] = await db`
    UPDATE product_photos
       SET label = COALESCE(${patch.label ?? null}, label),
           store = COALESCE(${patch.store ?? null}, store),
           updated_at = NOW()
     WHERE id = ${id}
    RETURNING *`
  if (!r) throw new Error("Photo not found.")
  return mapPhotoRow(r)
}

/**
 * Holds the photo until the transaction ends, so two writes to its marks (or a delete and a
 * sent order) cannot each pass a check the other is about to break. Outside a transaction
 * the lock is released at once, so callers that need it run inside `withActor`.
 */
async function lockPhoto(id: number, db: DBExecutor): Promise<void> {
  await db`SELECT id FROM product_photos WHERE id = ${id} FOR UPDATE`
}

export async function deletePhoto(
  id: number,
  db: DBExecutor = sql,
): Promise<{ imagePath: string; thumbPath: string }> {
  await lockPhoto(id, db)
  const open = await db`SELECT 1 FROM chat_orders WHERE photo_id = ${id} AND answered_at IS NULL LIMIT 1`
  if (open.length > 0) throw new PhotoBusyError()
  const [r] = await db<{ image_path: string; thumb_path: string }[]>`
    DELETE FROM product_photos WHERE id = ${id} RETURNING image_path, thumb_path`
  if (!r) throw new Error("Photo not found.")
  return { imagePath: r.image_path, thumbPath: r.thumb_path }
}

/**
 * Sizes of one shoe sit on one spot, and only their tags tell them apart. So a product that
 * is joined there needs a tag of its own, and so does everything already on the spot.
 */
async function assertSpotTagged(
  mark: { photoId: number; productId: number; x: number; y: number; tag: string },
  db: DBExecutor,
): Promise<void> {
  const others = await db<{ tag: string }[]>`
    SELECT tag FROM product_photo_marks
     WHERE photo_id = ${mark.photoId} AND product_id <> ${mark.productId}
       AND point_x = ${mark.x} AND point_y = ${mark.y}`
  if (others.length > 0 && (!mark.tag || others.some((o) => !o.tag))) throw new TagNeededError()
  const same = (tag: string) => tag.trim().toLowerCase() === mark.tag.trim().toLowerCase()
  if (others.some((o) => same(o.tag))) {
    throw new TagNeededError("Two products on one spot need different labels.")
  }
}

/** Marks the product on the photo, or moves the mark it already has. */
export async function setMark(
  input: { photoId: number; productId: number; x: number; y: number; tag?: string; move?: boolean },
  db: DBExecutor = sql,
): Promise<PhotoMark> {
  const { photoId, productId, x, y, move = false } = input
  await lockPhoto(photoId, db)

  const [existing] = await db<{ photo_id: number; tag: string }[]>`
    SELECT photo_id, tag FROM product_photo_marks WHERE product_id = ${productId}`
  if (existing && existing.photo_id !== photoId && !move) throw new MarkTakenError(existing.photo_id)

  const tag = input.tag !== undefined ? cleanTag(input.tag) : existing?.tag ?? ""
  await assertSpotTagged({ photoId, productId, x, y, tag }, db)

  // The WHERE repeats the one-photo rule, for a mark made elsewhere since it was read above.
  const [r] = await db`
    INSERT INTO product_photo_marks AS m (photo_id, product_id, point_x, point_y, tag)
    VALUES (${photoId}, ${productId}, ${x}, ${y}, ${tag})
    ON CONFLICT (product_id) DO UPDATE
       SET photo_id = EXCLUDED.photo_id, point_x = EXCLUDED.point_x, point_y = EXCLUDED.point_y,
           tag = EXCLUDED.tag, updated_at = NOW()
     WHERE m.photo_id = EXCLUDED.photo_id OR ${move}::boolean
    RETURNING *`
  if (!r) {
    const [taken] = await db<{ photo_id: number }[]>`
      SELECT photo_id FROM product_photo_marks WHERE product_id = ${productId}`
    throw new MarkTakenError(taken.photo_id)
  }
  return mapMarkRow(r)
}

/** Change a mark's tag only. While another mark shares its spot, an empty tag or that mark's own is refused with TagNeededError. */
export async function setMarkTag(
  photoId: number,
  productId: number,
  tag: string,
  db: DBExecutor = sql,
): Promise<PhotoMark> {
  await lockPhoto(photoId, db)
  const [mark] = await db<{ point_x: number; point_y: number }[]>`
    SELECT point_x, point_y FROM product_photo_marks
     WHERE photo_id = ${photoId} AND product_id = ${productId}`
  if (!mark) throw new Error("Mark not found.")

  const cleaned = cleanTag(tag)
  await assertSpotTagged({ photoId, productId, x: mark.point_x, y: mark.point_y, tag: cleaned }, db)
  const [r] = await db`
    UPDATE product_photo_marks SET tag = ${cleaned}, updated_at = NOW()
     WHERE photo_id = ${photoId} AND product_id = ${productId}
    RETURNING *`
  return mapMarkRow(r)
}

export async function removeMark(photoId: number, productId: number, db: DBExecutor = sql): Promise<void> {
  await db`DELETE FROM product_photo_marks WHERE photo_id = ${photoId} AND product_id = ${productId}`
}

export async function getMarksByProduct(db: DBExecutor = sql): Promise<Record<number, PhotoMark>> {
  const rows = await db`SELECT * FROM product_photo_marks`
  return Object.fromEntries(rows.map((r) => [r.product_id as number, mapMarkRow(r)]))
}

/** What a line of a list needs to know about its product's mark. */
export interface LineMark {
  photoId: number
  /** Changes whenever the mark does, as PhotoMark's does. */
  v: string
  /** The label of the photo the mark is on: it says which part of the Shopping List the product is in. */
  label: PhotoLabel
}

/** Every marked product's picture and the label of its photo, by product id. */
export async function getLineMarks(db: DBExecutor = sql): Promise<Record<number, LineMark>> {
  const rows = await db`
    SELECT m.product_id, m.photo_id, m.updated_at, m.created_at, p.label
    FROM product_photo_marks m
    JOIN product_photos p ON p.id = m.photo_id`
  return Object.fromEntries(rows.map((r) => [r.product_id as number, {
    photoId: r.photo_id as number,
    v: String(((r.updated_at ?? r.created_at) as Date).getTime()),
    label: r.label as PhotoLabel,
  }]))
}

export interface ProductToMark {
  id: number
  name: string
  store: string
  price: number
  /** Ordered and still to buy, and on no photo yet: what she most likely came to mark. */
  toMark: boolean
}

/**
 * The products a search finds, for marking one on a photo: the active ones, and any with
 * pieces still to buy. Every word must be in
 * the name or the store, each on its own: the search starts on the photo's store, and what
 * she types after it narrows that store down.
 *
 * Listed first are the products with pieces still to buy that are on no photo yet, for the
 * trip given or else for any trip, so a store with hundreds of products opens on the few
 * she came to mark. With `onlyToMark` nothing else is listed at all. Either way it is only
 * what to list: the numbers to buy are the board's. `more` says the list was cut short.
 */
export async function searchProductsToMark(
  query: string,
  { event = "", limit = 50, onlyToMark = false }: { event?: string; limit?: number; onlyToMark?: boolean } = {},
  db: DBExecutor = sql,
): Promise<{ products: ProductToMark[]; more: boolean }> {
  if (query.trim().length < 2) return { products: [], more: false }
  const everyWord = searchPatterns(query)
    .map((pattern) => db`(p.name ILIKE ${pattern} OR p.store ILIKE ${pattern})`)
    .reduce((all, one) => db`${all} AND ${one}`)
  const rows = await db`
    SELECT found.* FROM (
      SELECT p.id, p.name, p.store, p.price, p.is_active,
        (
          NOT EXISTS (SELECT 1 FROM product_photo_marks m WHERE m.product_id = p.id)
          AND EXISTS (
            SELECT 1 FROM orders o
            WHERE o.product_id = p.id
              AND o.unit > COALESCE(o.unit_buy, 0)
              AND (${event} = '' OR o.event = ${event})
          )
        ) AS to_mark
      FROM products p
      WHERE ${everyWord}
    ) found
    -- A product switched off is still on the shopping list while pieces of it are to buy.
    WHERE ${onlyToMark ? db`found.to_mark` : db`(found.is_active OR found.to_mark)`}
    ORDER BY found.to_mark DESC, found.name
    LIMIT ${limit + 1}`
  return {
    products: rows.slice(0, limit).map((r) => ({
      id: r.id as number, name: r.name as string, store: r.store as string, price: Number(r.price),
      toMark: r.to_mark as boolean,
    })),
    more: rows.length > limit,
  }
}
