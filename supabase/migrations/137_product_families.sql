-- 137: product families.
--
-- A colour or size of the same item is today a separate product row with nothing tying
-- the rows together. A family is that tie: a named group within one store, whose members
-- keep their own price, stock and orders, and differ only by a short variant_label
-- ("Black", "L"). Deleting a family unlinks its products rather than deleting them —
-- ON DELETE SET NULL — because the products carry order history.
--
-- No GRANT needed: migration 019's ALTER DEFAULT PRIVILEGES covers new tables and their
-- sequences for the app role. The public roles (catalogue_public, invoice_reader) hold
-- column-level grants on products (059/099), so the two new columns stay invisible to
-- them, and they have no grant on product_families at all.

CREATE TABLE IF NOT EXISTS product_families (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  store      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ,
  UNIQUE (name, store)
);

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS family_id INTEGER NULL REFERENCES product_families(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS variant_label TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_products_family_id ON products (family_id);

-- Drop-then-create, the idiom from 051: Postgres has no CREATE TRIGGER IF NOT EXISTS.
DROP TRIGGER IF EXISTS audit_product_families ON product_families;
CREATE TRIGGER audit_product_families
  AFTER INSERT OR UPDATE OR DELETE ON product_families
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
