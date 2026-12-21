/**
 * Suggests a family name and per-product labels from product names: the longest common
 * prefix by whole words is the name, and what each product has left over is its label.
 * A product with nothing left over keeps its full name as the label.
 */
export function suggestFamily(names: string[]): { familyName: string; labels: string[] } {
  const words = names.map((n) => n.trim().split(/\s+/).filter(Boolean))
  if (words.length === 0) return { familyName: "", labels: [] }
  let n = 0
  while (
    n < words[0].length &&
    words.every((w) => n < w.length && w[n].toLowerCase() === words[0][n].toLowerCase())
  ) n++
  const familyName = words[0].slice(0, n).join(" ")
  const labels = words.map((w, i) => {
    const rest = w.slice(n).join(" ").trim()
    return rest || names[i].trim()
  })
  return { familyName, labels }
}
