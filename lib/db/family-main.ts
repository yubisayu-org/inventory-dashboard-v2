// Which member heads a family, as SQL text: the sorted list query is built as a string, the
// others embed it with sql.unsafe.

/** What String.prototype.trim would take off a product name. */
const SPACE = String.raw`E' \t\r\n\u00a0'`
const trimmed = (col: string) => `btrim(${col}, ${SPACE})`

/** `labelFromName(parent, child) !== null` of lib/family-labels.ts, over two columns or params. */
export function isVariantNameSql(parent: string, child: string): string {
  const p = trimmed(parent)
  const c = trimmed(child)
  const rest = `substr(${c}, length(${p}) + 1)`
  return String.raw`(${p} <> '' AND starts_with(lower(${c}), lower(${p}))
    AND ${rest} ~ '^\s*[-–—/|:]' AND ${rest} ~ '[^-–—/|:\s]')`
}

/**
 * `(family_id, main_id)` for every family that has a member passing `memberFilter` (over `p`);
 * main_id is NULL where there is no main. The main member is the only one named like the
 * family; else the only blank-labelled one whose name is not "<family><separator><rest>"
 * (that is a colour saved without a label, not the plain product).
 */
export function familyMainSql(memberFilter = "p.family_id IS NOT NULL"): string {
  return `
    SELECT m.family_id,
           CASE WHEN COUNT(*) FILTER (WHERE m.named) = 1 THEN MIN(m.id) FILTER (WHERE m.named)
                WHEN COUNT(*) FILTER (WHERE m.plain) = 1 THEN MIN(m.id) FILTER (WHERE m.plain)
           END AS main_id
      FROM (
        SELECT p.id, p.family_id,
               lower(${trimmed("p.name")}) = lower(${trimmed("f.name")}) AS named,
               NULLIF(btrim(p.variant_label), '') IS NULL
                 AND NOT ${isVariantNameSql("f.name", "p.name")} AS plain
          FROM products p
          JOIN product_families f ON f.id = p.family_id
         WHERE ${memberFilter}
      ) m
     GROUP BY m.family_id`
}
