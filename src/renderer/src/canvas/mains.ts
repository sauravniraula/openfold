import { translate } from './geometry'
import type { Layers } from './links'
import { groupPaths, type El, type Group } from './model'

/**
 * Main components on other pages. Everything that follows from a change is worked out for one page, so the components that its
 * instances need from elsewhere are put beneath it for that time, and taken away again.
 */

export const NOTHING: Layers = { elements: [], groups: [] }
/** They lie far away meanwhile, so that nothing on the page is ever on one of their frames. A power of two keeps coordinates exact. */
const FAR = 2 ** 26
const away = new WeakMap<El, El>()
function sent(e: El, all: Set<string>): El {
  let n = away.get(e)
  if (!n) away.set(e, (n = translate(e, FAR, FAR, all)))
  return n
}

/** The main components that instances in `groups` follow and that are not among them, with those these need in turn. `others` are the other pages. */
export function mainsFor(groups: Group[], others: Layers[]): Layers {
  if (!others.length || !groups.some((g) => g.instance)) return NOTHING
  const own = new Set(groups.map((g) => g.id)), wanted = [...new Set(groups.flatMap((g) => (g.instance && !own.has(g.instance) ? [g.instance] : [])))]
  if (!wanted.length) return NOTHING
  const at = new Map(others.flatMap((l) => l.groups.flatMap((g) => (g.component && !own.has(g.id) ? [[g.id, l] as const] : [])))), found = new Set<string>()
  // The list grows while it is gone through.
  for (const id of wanted) {
    const page = at.get(id)
    if (!page || found.has(id)) continue
    found.add(id)
    const path = groupPaths(page.groups)
    for (const g of page.groups) if (g.instance && path(g.id).includes(id)) wanted.push(g.instance)
  }
  const elements: El[] = [], kept: Group[] = []
  for (const l of new Set([...found].map((id) => at.get(id)!))) {
    const path = groupPaths(l.groups), mine = l.elements.filter((e) => e.groupId && path(e.groupId).some((g) => found.has(g))), around = new Set(mine.flatMap((e) => path(e.groupId)))
    elements.push(...mine)
    kept.push(...l.groups.filter((g) => around.has(g.id)))
  }
  const ids = new Set(elements.map((e) => e.id))
  return elements.length ? { elements: elements.map((e) => sent(e, ids)), groups: kept } : NOTHING
}

/** Whether a page lends the same main components as before, and follows the same ones. */
export function lendsSame(was: Layers, now: Layers): boolean {
  if (was.elements === now.elements && was.groups === now.groups) return true
  if (!sameList(was.groups, now.groups)) return false
  const { groups } = now, main = new Set(groups.flatMap((g) => (g.component ? [g.id] : [])))
  if (!main.size) return true
  const path = groupPaths(groups), inside = new Set(groups.flatMap((g) => (path(g.id).some((id) => main.has(id)) ? [g.id] : []))), parts = (l: Layers) => l.elements.filter((e) => e.groupId && inside.has(e.groupId))
  return sameList(parts(was), parts(now))
}

export const withMains = (l: Layers, mains: Layers): Layers => (mains === NOTHING ? l : { elements: [...mains.elements, ...l.elements], groups: [...mains.groups, ...l.groups] })
export function withoutMains(l: Layers, mains: Layers): Layers {
  if (mains === NOTHING) return l
  const els = new Set(mains.elements.map((e) => e.id)), groups = new Set(mains.groups.map((g) => g.id))
  return { elements: l.elements.filter((e) => !els.has(e.id)), groups: l.groups.filter((g) => !groups.has(g.id)) }
}
const sameList = <T>(a: T[], b: T[]) => a === b || (a.length === b.length && a.every((e, i) => e === b[i]))
export const sameLayers = (a: Layers, b: Layers): boolean => a === b || (sameList(a.elements, b.elements) && sameList(a.groups, b.groups))
