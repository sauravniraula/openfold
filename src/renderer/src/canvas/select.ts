import { wholeGroups, withFrameContents, type BoardState } from './board'
import { bounds, inFrame, union } from './geometry'
import { EPS } from './layout'
import type { Layers } from './links'
import { groupPaths, type Box, type El, type FrameEl, type Group } from './model'

/**
 * What a click selects. Folders and frames are things of their own: the first click takes the outermost one, and every
 * double-click goes one level further in. The selection itself stays a list of elements, for a folder all that are in it.
 */
type Node = { folder: Group } | { el: El }
type Now = Pick<BoardState, 'elements' | 'groups' | 'selection'>

/** From the outermost folder or frame an element is in to the element itself. */
function chainOf({ elements, groups }: Layers, e: El): Node[] {
  const path = groupPaths(groups), byId = new Map(groups.map((g) => [g.id, g])), at = new Map(elements.map((x, i) => [x.id, i])), frames: FrameEl[] = []
  for (let x: El = e; frames.length < 100;) {
    const i = at.get(x.id)!, f: El | undefined = x.frameId ? elements[at.get(x.frameId) ?? -1] : elements.findLast((o, k) => k < i && o.type === 'frame' && !o.hidden && inFrame(o, x))
    if (f?.type !== 'frame' || frames.includes(f) || f === e) break
    frames.unshift(f)
    x = f
  }
  // Variants lie in one folder, but each is a thing of its own.
  const own = path(e.groupId), out: Node[] = []
  for (let depth = 0; depth <= own.length; depth++) {
    // A frame lies in the folders that it shares with the element.
    for (const f of frames) { const p = path(f.groupId); let n = 0; while (n < own.length && p[n] === own[n]) n++; if (n === depth && !f.locked) out.push({ el: f }) }
    const g = byId.get(own[depth])
    if (g && !g.variants) out.push({ folder: g })
  }
  return [...out, { el: e }]
}
const idOf = (n: Node) => ('folder' in n ? n.folder.id : n.el.id)
/** Hidden members belong to a folder as well, locked ones stay out. */
function idsOf({ elements, groups }: Layers, n: Node): string[] {
  if ('el' in n) return [n.el.id]
  const path = groupPaths(groups)
  return elements.filter((e) => !e.locked && path(e.groupId).includes(n.folder.id)).map((e) => e.id)
}
const holds = (all: ReadonlySet<string>, ids: string[]) => ids.length > 0 && ids.every((id) => all.has(id))

/** Where in the chain of an element a click lands: next to what is selected, or else at the outermost. */
function levelOf(now: Now, chain: Node[]): number {
  const on = new Set(now.selection), first = now.elements.find((e) => on.has(e.id)), last = chain.length - 1
  const other = first ? chainOf(now, first) : [], thing = other.findIndex((n) => holds(on, idsOf(now, n)))
  let k = 0
  while (k < thing && k < last && idOf(other[k]) === idOf(chain[k])) k++
  // The outermost frame is like a sheet of paper: what is on it can be clicked right away.
  return k === 0 && last > 0 && 'el' in chain[0] ? 1 : k
}
export function clicked(now: Now, e: El): string[] {
  const chain = chainOf(now, e)
  return idsOf(now, chain[levelOf(now, chain)])
}

/** What a double-click on an element selects, or null when a click already gets to the element itself, which is edited then. */
export function entered(now: Now, e: El): string[] | null {
  const chain = chainOf(now, e), on = new Set(now.selection), found = chain.findLastIndex((n) => { const ids = idsOf(now, n); return ids.length === on.size && holds(on, ids) })
  let at = found < 0 ? levelOf(now, chain) : found
  if (at === chain.length - 1) return null
  const from = chain[at++], next = chain[at]
  // A folder around a frame and what is on it looks just like that frame, so going there would seem to do nothing.
  if ('folder' in from && 'el' in next && at < chain.length - 1) {
    const ids = new Set(idsOf(now, from)), all = union(now.elements.filter((x) => ids.has(x.id) && !x.hidden).map(bounds)), f = bounds(next.el)
    if (all && (['x', 'y', 'w', 'h'] as const).every((k) => Math.abs(all[k] - f[k]) < EPS)) at++
  }
  return idsOf(now, chain[at])
}

/** What is selected, as someone sees it: a completely selected folder, a frame with what is on it, or a single element. */
export function thingsOf({ elements, groups, selection }: Now): { id: string; members: El[] }[] {
  const on = new Set(selection), sel = elements.filter((e) => on.has(e.id))
  if (sel.length < 2) return sel.map((e) => ({ id: e.id, members: [e] }))
  const path = groupPaths(groups), whole = groups.length ? wholeGroups({ elements, groups }, on) : new Set<string>(), things = new Map<string, El[]>()
  for (const g of groups) if (g.variants) whole.delete(g.id)
  for (const e of sel) {
    const id = path(e.groupId).find((g) => whole.has(g)) ?? e.id, members = things.get(id)
    if (members) members.push(e); else things.set(id, [e])
  }
  // What is on a selected frame comes with it.
  for (const [id, members] of things) {
    const frames = members.filter((e) => e.type === 'frame')
    if (!frames.length) continue
    const inside = withFrameContents(elements, frames.map((f) => f.id))
    for (const [other, list] of things) if (other !== id && list.every((e) => inside.has(e.id))) things.delete(other)
  }
  return [...things].map(([id, members]) => ({ id, members }))
}

/** One level in: the topmost thing in the one folder or frame that is selected. All of them together would be the folder again. */
export function inside(now: Now): string[] | null {
  const [thing, more] = thingsOf(now)
  if (!thing || more) return null
  const [e] = thing.members, folder = now.groups.find((g) => g.id === thing.id)
  if (!folder && e.type !== 'frame') return null
  const of = folder ? thing.members : now.elements.filter((x) => x.id !== e.id && !x.locked && !x.hidden && withFrameContents(now.elements, [e.id]).has(x.id))
  for (const x of of.toReversed()) { const chain = chainOf(now, x), at = chain.findIndex((n) => idOf(n) === thing.id), n = chain[at + 1]; if (at >= 0 && n) return idsOf(now, n) }
  return null
}
/** One level out: the folder or frame around what is selected. */
export function outside(now: Now): string[] | null {
  const [thing] = thingsOf(now)
  if (!thing) return null
  const chain = chainOf(now, thing.members[0]), at = chain.findIndex((n) => idOf(n) === thing.id)
  return at > 0 ? idsOf(now, chain[at - 1]) : null
}

/** The box around a thing. */
export const boxOf = (members: El[]): Box => union(members.map(bounds))!
