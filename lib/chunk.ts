/** `items` in order, in runs of at most `size`. */
export function chunk<T>(items: T[], size: number): T[][] {
  if (!(size >= 1)) throw new Error("chunk size must be at least 1")
  const runs: T[][] = []
  for (let i = 0; i < items.length; i += size) runs.push(items.slice(i, i + size))
  return runs
}
