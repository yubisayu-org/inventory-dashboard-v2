// Suggests families from product names: a plain product "X" and the products named
// "X<separator><rest>" in the same store. Pure, so it can run over the whole catalogue.

import { labelFromName, LABEL_SEPARATOR } from "./family-labels"

export interface MatchInput {
  id: number
  name: string
  store: string
  familyId: number | null
  variantLabel: string | null
}

export interface VariantGroup {
  parentId: number
  parentName: string
  store: string
  familyId: number | null
  children: { id: number; name: string; label: string }[]
}

/** Every character LABEL_SEPARATOR can start a separator with. */
const SEPARATOR_CHAR = /[-–—/|:]/g

const key = (name: string) => name.trim().toLowerCase()

/** The products of one store that `child` is a variant name of, found by cutting its own name. */
function prefixesOf(child: MatchInput, byName: Map<string, MatchInput[]>): MatchInput[] {
  const name = child.name.trim()
  const found: MatchInput[] = []
  for (const { index } of name.matchAll(SEPARATOR_CHAR)) {
    for (const p of byName.get(key(name.slice(0, index))) ?? []) {
      if (labelFromName(p.name, name) !== null) found.push(p)
    }
  }
  return found
}

/** The longest name wins; between names that differ only in case, the one with a family. */
function betterParent(a: MatchInput, b: MatchInput): MatchInput {
  const byLength = a.name.trim().length - b.name.trim().length
  if (byLength !== 0) return byLength > 0 ? a : b
  if ((a.familyId == null) !== (b.familyId == null)) return a.familyId != null ? a : b
  return a.id < b.id ? a : b
}

/**
 * A product is a child when another product of its store is its name up to a separator;
 * parents are the products that are not children, and each child goes to its longest one.
 * Children already in a family are left out, as are parents with no child left.
 */
export function matchVariantGroups(products: MatchInput[]): VariantGroup[] {
  const stores = new Map<string, MatchInput[]>()
  for (const p of products) {
    const list = stores.get(p.store)
    if (list) list.push(p)
    else stores.set(p.store, [p])
  }

  const groups = new Map<number, VariantGroup>()
  for (const [store, list] of stores) {
    const byName = new Map<string, MatchInput[]>()
    for (const p of list) {
      const same = byName.get(key(p.name))
      if (same) same.push(p)
      else byName.set(key(p.name), [p])
    }
    const prefixes = new Map(list.map((p) => [p.id, prefixesOf(p, byName)]))

    for (const child of list) {
      if (child.familyId != null) continue
      const parents = prefixes.get(child.id)!.filter((p) => prefixes.get(p.id)!.length === 0)
      if (parents.length === 0) continue
      const parent = parents.reduce(betterParent)
      let group = groups.get(parent.id)
      if (!group) {
        group = { parentId: parent.id, parentName: parent.name, store, familyId: parent.familyId, children: [] }
        groups.set(parent.id, group)
      }
      group.children.push({ id: child.id, name: child.name, label: labelFromName(parent.name, child.name)! })
    }
  }

  const all = [...groups.values()]
  for (const g of all) g.children.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
  return all.sort((a, b) => a.store.localeCompare(b.store) || a.parentName.localeCompare(b.parentName))
}

/** More children than this and the "parent" is more likely a brand or a range. */
export const MANY_VARIANTS = 8

/** Why a suggested group needs a look before it is linked, or null. */
export function groupRisk(group: VariantGroup): string | null {
  if (key(group.parentName) === key(group.store)) return "named like the store"
  const n = group.children.length
  if (n > MANY_VARIANTS) return `${n} products — check`
  const cut = group.parentName.trim().length
  const tight = group.children.some((c) => {
    const separator = c.name.trim().slice(cut).match(LABEL_SEPARATOR)
    return separator != null && !/\s/.test(separator[0])
  })
  return tight ? "no spaces around the separator" : null
}

/** The groups that start unticked, by parent id. */
export function defaultUnticked(groups: VariantGroup[]): Set<number> {
  return new Set(groups.filter((g) => groupRisk(g) !== null).map((g) => g.parentId))
}

/** Safe groups first, each half in the order the matcher gave. */
export function reviewOrder(groups: VariantGroup[]): VariantGroup[] {
  return [...groups].sort((a, b) => Number(groupRisk(a) !== null) - Number(groupRisk(b) !== null))
}
