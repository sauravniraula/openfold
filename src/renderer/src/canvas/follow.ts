import { sync, checkLinks } from './components'
import { resolveBindings } from './geometry'
import { arrange, assign, checkMembers, dropStrays, keepSizes, moversOf, rehome } from './layout'
import { alike, isLinked, type Layers } from './links'
import { tidyGroups, type El, type Group } from './model'

export interface How {
  /** Folders made for copies. */
  known?: Map<string, Group>
  /** A step of a drag. `held` is what the pointer has. */
  live?: boolean
  held?: ReadonlySet<string>
  /** The only elements that may join a frame. Left out, those that are new or were moved. */
  movers?: ReadonlySet<string>
  /** What the board shows, when that is not `prev`. */
  now?: El[]
  /** Earlier versions of elements, kept when nothing about them changed in the end. */
  reuse?: El[]
}

/** Folders keep their members together, which can put a child beneath its frame. Settles both: a child that cannot be above its frame leaves it. */
function stacked(all: Layers, known?: Map<string, Group>): Layers {
  all = tidyGroups(all.elements, all.groups, known)
  for (let i = 0; i < 4; i++) {
    const next = tidyGroups(checkMembers(all.elements, all.groups), all.groups, known)
    if (next.elements === all.elements && next.groups === all.groups) return all
    all = next
  }
  return { ...all, elements: dropStrays(all.elements) }
}

/**
 * Everything that follows from a change: connectors, folders, which frame holds what, instances of components, and the
 * places auto layout gives. Runs once inside the change that causes it, so that both are one undo step. Each part of it looks
 * only at the result of those before, never back, so it always ends.
 */
export function follow(prev: Layers, next: Layers, { known, live, held, movers, now = prev.elements, reuse = prev.elements }: How = {}): Layers {
  if (!isLinked(next) && !prev.groups.some((g) => g.component || g.instance)) return tidyGroups(resolveBindings(next.elements), next.groups, known)
  const uses = ({ groups }: Layers) => groups.some((g) => g.component || g.instance), linked = (l: Layers) => (uses(l) || uses(prev) ? checkLinks(prev, l) : l)
  const sound = stacked(linked(tidyGroups(keepSizes(prev.elements, now, next.elements), next.groups, known)), known)
  let all = assign(prev.elements, sound)
  if (all !== sound) all = stacked(all, known)
  const settled = all
  all = rehome(all, movers ?? held ?? (live ? new Set() : moversOf(prev.elements, all.elements)))
  if (all !== settled) all = stacked(all, known)
  if (uses(all) || uses(prev)) {
    const synced = sync(prev, all, live, all === sound ? all : undefined)
    // Like adding elements to a full board: nothing happens.
    if (!synced) return prev
    all = synced
  }
  const alone = (e: El): El => ((e.fillWidth || e.fillHeight) && !e.frameId ? { ...e, fillWidth: undefined, fillHeight: undefined } : e)
  const elements = resolveBindings(arrange(all.elements.map(alone), all.groups, held))
  const old = new Map(prev.elements.map((e) => [e.id, e])), older = reuse === prev.elements ? old : new Map(reuse.map((e) => [e.id, e]))
  const keep = (e: El) => [older.get(e.id), old.get(e.id)].find((o) => o && alike(o, e)) ?? e, oldGroups = new Map(prev.groups.map((g) => [g.id, g]))
  return {
    elements: elements.map(keep),
    groups: all.groups.map((g) => { const o = oldGroups.get(g.id); return o && alike(o, g) ? o : g })
  }
}

/** Puts a board from a file in order. Places are only worked out where auto layout gives them. */
export function opened(board: Layers): Layers {
  if (!isLinked(board) && !board.elements.some((e) => e.source || e.overrides) && !board.groups.some((g) => g.source)) return board
  const { elements, groups } = stacked(checkLinks(board, board))
  return { elements: resolveBindings(arrange(elements, groups)), groups }
}
