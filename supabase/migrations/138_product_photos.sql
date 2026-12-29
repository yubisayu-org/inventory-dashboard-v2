-- 138: product photos, their marks, and the orders sent from them.
--
-- A photo is a picture of goods, and a mark is a spot on it that points at one product, so
-- an order picture can later be drawn with a number on each thing to buy. A product is
-- marked on at most one photo (product_photo_marks_one_photo), and sizes of one shoe may
-- share a spot, told apart by their tags. Sharing and tagging are enforced by the app.
--
-- A chat order is one photo sent to a seller for one event: what was asked for, and, once
-- she answers, what she can supply (qty_confirmed NULL until then).
--
-- Deleting a photo takes its marks and sent orders with it. Deleting a marked product is
-- refused (ON DELETE RESTRICT), so a mark never silently vanishes from a photo; its lines
-- in past chat orders go with it, as the mark has to be removed by hand first anyway.
--
-- No GRANT needed: migration 019's ALTER DEFAULT PRIVILEGES covers new tables and their
-- sequences for the app role. The public roles (catalogue_public, invoice_reader) get no
-- grant on any of these.

CREATE TABLE IF NOT EXISTS product_photos (
  id         SERIAL PRIMARY KEY,
  store      TEXT NOT NULL DEFAULT '',
  label      TEXT NOT NULL CHECK (label IN ('chat', 'store')),
  image_path TEXT NOT NULL,
  thumb_path TEXT NOT NULL,
  width      INTEGER NOT NULL,
  height     INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ
);

-- point_x and point_y are fractions of the photo, so a mark holds at any size it is shown.
CREATE TABLE IF NOT EXISTS product_photo_marks (
  id         SERIAL PRIMARY KEY,
  photo_id   INTEGER NOT NULL REFERENCES product_photos(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL
             CONSTRAINT product_photo_marks_product_id_fkey REFERENCES products(id) ON DELETE RESTRICT,
  point_x    DOUBLE PRECISION NOT NULL CHECK (point_x BETWEEN 0 AND 1),
  point_y    DOUBLE PRECISION NOT NULL CHECK (point_y BETWEEN 0 AND 1),
  tag        TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ,
  CONSTRAINT product_photo_marks_one_photo UNIQUE (product_id)
);

CREATE INDEX IF NOT EXISTS idx_product_photo_marks_photo_id ON product_photo_marks (photo_id);

CREATE TABLE IF NOT EXISTS chat_orders (
  id          SERIAL PRIMARY KEY,
  photo_id    INTEGER NOT NULL REFERENCES product_photos(id) ON DELETE CASCADE,
  event       TEXT NOT NULL REFERENCES events(name) ON UPDATE CASCADE,
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  answered_at TIMESTAMPTZ,
  receipt     TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS chat_order_lines (
  id            SERIAL PRIMARY KEY,
  chat_order_id INTEGER NOT NULL REFERENCES chat_orders(id) ON DELETE CASCADE,
  product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty_sent      INTEGER NOT NULL CHECK (qty_sent > 0),
  qty_confirmed INTEGER CHECK (qty_confirmed >= 0),
  UNIQUE (chat_order_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_order_lines_product_id ON chat_order_lines (product_id);

-- Drop-then-create, the idiom from 051: Postgres has no CREATE TRIGGER IF NOT EXISTS.
DROP TRIGGER IF EXISTS audit_product_photos ON product_photos;
CREATE TRIGGER audit_product_photos
  AFTER INSERT OR UPDATE OR DELETE ON product_photos
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS audit_product_photo_marks ON product_photo_marks;
CREATE TRIGGER audit_product_photo_marks
  AFTER INSERT OR UPDATE OR DELETE ON product_photo_marks
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS audit_chat_orders ON chat_orders;
CREATE TRIGGER audit_chat_orders
  AFTER INSERT OR UPDATE OR DELETE ON chat_orders
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS audit_chat_order_lines ON chat_order_lines;
CREATE TRIGGER audit_chat_order_lines
  AFTER INSERT OR UPDATE OR DELETE ON chat_order_lines
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
