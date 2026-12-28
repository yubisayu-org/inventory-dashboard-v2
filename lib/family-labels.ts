/** The separator(s) between a parent name and a variant label. A plain space is not one. */
export const LABEL_SEPARATOR = /^(?:\s*[-–—/|:])+\s*/

const TRAILING_SEPARATOR = /(?:\s*[-–—/|:])+\s*$/

/**
 * The variant label in `childName`: what follows `parentName` and a separator
 * (case-insensitive prefix). Null when the name is not of that shape.
 */
export function labelFromName(parentName: string, childName: string): string | null {
  const parent = parentName.trim()
  const child = childName.trim()
  if (!parent || child.slice(0, parent.length).toLowerCase() !== parent.toLowerCase()) return null
  const rest = child.slice(parent.length)
  const sep = rest.match(LABEL_SEPARATOR)
  if (!sep) return null
  return rest.slice(sep[0].length).trim() || null
}

/**
 * Suggests a family name and per-product labels from product names: the longest common
 * prefix by whole words is the name, and what each product has left over is its label.
 * A product with nothing left over gets a blank label: it is the family's main product.
 */
export function suggestFamily(names: string[]): { familyName: string; labels: string[] } {
  const words = names.map((n) => n.trim().split(/\s+/).filter(Boolean))
  if (words.length === 0) return { familyName: "", labels: [] }
  let n = 0
  while (
    n < words[0].length &&
    words.every((w) => n < w.length && w[n].toLowerCase() === words[0][n].toLowerCase())
  ) n++
  const familyName = words[0].slice(0, n).join(" ").replace(TRAILING_SEPARATOR, "")
  // "Bag - Brown" minus "Bag" leaves "- Brown": the separator is not part of the label.
  const labels = words.map((w) => w.slice(n).join(" ").replace(LABEL_SEPARATOR, ""))
  return { familyName, labels }
}

/**
 * The label for a new variant of `sourceName`: the typed one, else what its name adds to the
 * source's or to the family's, else what differs from the source's, else the whole name.
 * Never blank, since blank marks the family's main product.
 */
export function variantLabelFor(
  sourceName: string,
  familyName: string,
  newName: string,
  typed: string | null,
): string {
  return (
    typed?.trim() ||
    labelFromName(sourceName, newName) ||
    labelFromName(familyName, newName) ||
    suggestFamily([sourceName, newName]).labels[1] ||
    newName.trim()
  )
}
