-- 140: a photo can wait for its price, and be tied to the product priced from it.
--
-- On the Products page a photo is added before any product exists (for_pricing). When the
-- seller's price arrives it is typed on the photo, which makes the plain product and ties
-- the two together here. A tie has no position: it is not a mark, so the plain product's
-- orders are not drawn on the picture the seller gets.
--
-- Nothing stores "waiting" or "priced". A for_pricing photo with no tie and no mark is
-- waiting; with a tie it is priced.
--
-- A product is tied to at most one photo (product_photo_products_one_photo); a photo to any
-- number, for a photo that shows two kinds of bag. Deleting either end removes the tie:
-- unlike a mark, a tie never stops a product from being deleted.
--
-- No GRANT needed: migration 019's ALTER DEFAULT PRIVILEGES covers new tables and their
-- sequences for the app role. The public roles (catalogue_public, invoice_reader) get no
-- grant on any of these.

BEGIN;

-- It needs a moment's lock on product_photos and products. Behind a long transaction it
-- would wait, and every write to those tables would wait behind it: give up instead, and
-- run it again.
SET LOCAL lock_timeout = '5s';

ALTER TABLE product_photos
  ADD COLUMN IF NOT EXISTS for_pricing BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS product_photo_products (
  id         SERIAL PRIMARY KEY,
  photo_id   INTEGER NOT NULL REFERENCES product_photos(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT product_photo_products_one_photo UNIQUE (product_id)
);

CREATE INDEX IF NOT EXISTS idx_product_photo_products_photo_id ON product_photo_products (photo_id);

-- Drop-then-create, the idiom from 051: Postgres has no CREATE TRIGGER IF NOT EXISTS.
DROP TRIGGER IF EXISTS audit_product_photo_products ON product_photo_products;
CREATE TRIGGER audit_product_photo_products
  AFTER INSERT OR UPDATE OR DELETE ON product_photo_products
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

COMMIT;
