import { instanceAt, ownSized, pin, wholeFrame } from './components'
import { bounds, translate, union } from './geometry'
import { roots } from './layout'
import type { Layers } from './links'
import { groupPaths, layerElements, layerTree, uid, type El, type Group } from './model'

/**
 * Variants of a component, such as the states of a button. They are ordinary main components next to each other in a folder
 * that says so with `variants`. An instance of one can then become an instance of another one and keep what fits.
 */

/** The folder that holds a main component and its variants. */
const setOf = (groups: Group[], main: string): Group | undefined => {
  const parent = groups.find((g) => g.id === main && g.component)?.parentId
  return groups.find((g) => g.id === parent && g.variants)
}
/** A main component and its variants, in the order of the folders from bottom to top, or nothing when it has none. */
export function variantsOf(groups: Group[], main: string): Group[] {
  const set = setOf(groups, main), all = set ? groups.filter((g) => g.component && g.parentId === set.id) : []
  return all.length > 1 ? all : []
}
/** What a variant is called among the others: "Hover" for "Buttons / Hover". */
export function variantName(groups: Group[], main: Group): string {
  const set = setOf(groups, main.id)?.name.trim().toLowerCase(), [first, ...rest] = main.name.split('/')
  return rest.length && set && (first.trim().toLowerCase() === set || rest.length === 1) ? rest.join('/').trim() : main.name
}

/** The main components some elements are in, when they are in nothing else. */
export function mainsOf({ groups }: Layers, items: El[]): Group[] {
  const mains = new Map(groups.filter((g) => g.component).map((g) => [g.id, g])), path = groupPaths(groups), found = new Set<Group>()
  if (!mains.size) return []
  for (const e of items) {
    const main = path(e.groupId).find((id) => mains.has(id))
    if (!main) return []
    found.add(mains.get(main)!)
  }
  return [...found]
}
/** Whether main components can be put together as variants: there are several, and they are not together yet. */
export const canCombine = (groups: Group[], mains: Group[]): boolean => mains.length > 1 && !mains.every((m) => variantsOf(groups, m.id).includes(mains[0]))

/** Puts main components into a folder of variants. One that is already there takes in the others. Returns the folder's id. */
export function combined({ elements, groups }: Layers, mains: Group[]): Layers & { id: string } {
  const there = mains.flatMap((m) => setOf(groups, m.id) ?? [])[0], ids = new Set(mains.map((m) => m.id)), path = groupPaths(groups)
  const id = there?.id ?? uid(), [first, ...rest] = mains.map((m) => m.name.split('/').map((s) => s.trim()))
  // The words before a slash that all names start with.
  let shared = 0
  while (shared < first.length - 1 && rest.every((p) => p.length > shared + 1 && p[shared].toLowerCase() === first[shared].toLowerCase())) shared++
  const above = mains.map((m) => path(m.parentId)), around = above[0].findLast((g) => above.every((p) => p.includes(g)))
  const made: Group[] = there ? [] : [{ id, name: first.slice(0, shared).join(' / ') || mains[0].name, parentId: around, variants: true }]
  return { id, elements, groups: [...groups.map((g) => (ids.has(g.id) ? { ...g, parentId: id } : g)), ...made] }
}

/** Which part of one variant is which of another: the frames that hold all of each, then those with the same name, then the others in their order, each of its own type. */
function matched(from: El[], to: El[]): Map<string, El> {
  const out = new Map<string, El>(), left = new Set(from), a = wholeFrame(roots(from)), b = wholeFrame(roots(to))
  if (a && b) { out.set(b.id, a); left.delete(a) }
  const pair = (fits: (a: El, b: El) => boolean) => {
    for (const b of to) {
      if (out.has(b.id)) continue
      for (const a of left) if (a.type === b.type && fits(a, b)) { out.set(b.id, a); left.delete(a); break }
    }
  }
  pair((a, b) => !!a.name && a.name === b.name)
  pair((a, b) => !a.name && !b.name)
  pair((a, b) => !a.name || !b.name)
  return out
}

/**
 * Makes instances follow another variant. Its top left corner stays where it is. Parts that are in both keep their id, so what
 * is attached to them stays attached, and what they have of their own.
 */
export function switched({ elements, groups }: Layers, instances: string[], main: Group): Layers {
  const tree = layerTree(elements, groups), byId = new Map(groups.map((g) => [g.id, g])), inside = instanceAt(groups), goes = new Set(instances)
  const parts = new Map<string, El[]>(), gone = new Set<string>(), renamed = new Map<string, Group>(), to = layerElements(tree, main.id)
  for (const id of instances) {
    const at = byId.get(id)!, old = byId.get(at.instance!)!, from = layerElements(tree, old.id), now = layerElements(tree, id)
    const mine = new Map(now.map((e) => [e.source!, e])), pairs = matched(from, to), ids = new Map(to.map((m) => [m.id, mine.get(pairs.get(m.id)?.id ?? '')?.id ?? uid()]))
    const own = new Set(now.map((e) => e.id)), outer = now.find((e) => e.frameId && !own.has(e.frameId))?.frameId, all = wholeFrame(roots(from)), whole = wholeFrame(roots(to)), frame = all && whole && mine.get(all.id)
    // How far the instance is from its main component, by a part both have. In one with a size of its own only the frame around everything is in the same place.
    const a = union(from.map(bounds)), b = union(to.map(bounds)), twin = (all && mine.has(all.id) ? all : undefined) ?? from.find((m) => m.type !== 'line' && mine.has(m.id) && !mine.get(m.id)!.overrides) ?? from.find((m) => mine.has(m.id)), part = twin && mine.get(twin.id)!
    const d = part ? { x: bounds(part).x - bounds(twin).x, y: bounds(part).y - bounds(twin).y } : { x: 0, y: 0 }
    const [dx, dy] = frame ? [pin(frame).x - pin(whole).x, pin(frame).y - pin(whole).y] : [d.x + (a?.x ?? 0) - (b?.x ?? 0), d.y + (a?.y ?? 0) - (b?.y ?? 0)]
    parts.set(id, to.map((m): El => {
      const was = mine.get(pairs.get(m.id)?.id ?? ''), kept = Object.fromEntries((was?.overrides ?? []).map((k) => [k, (was as unknown as Record<string, unknown>)[k]]))
      return { ...translate(frame && m === whole ? ownSized(whole, frame, new Set(frame.overrides)) : m, dx, dy), ...kept, id: ids.get(m.id)!, source: m.id, overrides: was?.overrides, refs: was?.overrides && was.refs ? { ...m.refs, ...Object.fromEntries(Object.entries(was.refs).filter(([k]) => was.overrides!.includes(k as never))) } : m.refs, locked: was?.locked, groupId: id, frameId: (m.frameId && ids.get(m.frameId)) || outer } as El
    }))
    renamed.set(id, { ...at, instance: main.id, name: at.name === old.name ? main.name : at.name })
  }
  const path = groupPaths(groups)
  for (const g of groups) if (!goes.has(g.id) && path(g.id).some((id) => goes.has(id))) gone.add(g.id)
  const next: El[] = []
  for (const e of elements) {
    const i = inside(e.groupId)?.id
    if (!i || !goes.has(i)) { next.push(e); continue }
    next.push(...(parts.get(i) ?? []))
    parts.delete(i)
  }
  return { elements: next, groups: groups.flatMap((g) => (gone.has(g.id) ? [] : [renamed.get(g.id) ?? g])) }
}
