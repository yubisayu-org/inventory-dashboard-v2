// Room for a store of a few words and a whole product name typed after it.
const MAX_WORDS = 16

/**
 * What a product search is looked up by: one pattern for each word, so the words may be
 * anywhere in the name or the store and in any order. "%", "_" and "\" are looked for as
 * themselves.
 */
export function searchPatterns(query: string): string[] {
  return query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_WORDS)
    .map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`)
}
