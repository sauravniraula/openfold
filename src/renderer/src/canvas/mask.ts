import type { Board } from './board'
import { combine, mapRings, ringsOf, type Rings } from './boolean'
import { segsBox, segsPath } from './curves'
import { bounds, center, inOutline, intersects, rotate } from './geometry'
import { groupPaths, type Box, type El, type Group, type Pt } from './model'
import { outlinePath } from './svg'

/**
 * A mask is an ordinary element with a mark, inside a folder. It shows whatever is above it in that folder, folders in
 * there included, only within its own outline, and is not drawn itself. Several masks over one element all count.
 * Nothing is nested for this: each element is cut on its own, so documents keep their place in the page.
 */
export interface Masks {
  /** Masks at work. They are not drawn. One with nothing above it is, or it could not be found again. */
  ids: Set<string>
  /** The masks over an element, the outermost first. */
  over(e: El): El[]
  /** What is left of an element, as path data in its own box, or undefined when nothing cuts it. */
  clip(e: El): string | undefined
  /** The same for the blurred background, which only shows inside the element's outline. */
  backdrop(e: El): string
  /** Whether an element is drawn at a point, if it reaches there. */
  shows(e: El, p: Pt): boolean
  /** The part of a box around an element that can be seen, or null when none can. */
  cut(e: El, box?: Box): Box | null
  /** Whether all of its box can be seen, so that a connector may be attached to its sides. */
  whole(e: El): boolean
}

export const canMask = (e: El) => e.type === 'shape' || e.type === 'image' || (e.type === 'path' && e.closed)
const isMask = (e: El) => !!e.mask && !!e.groupId && !e.hidden && canMask(e)

const NO_IDS = new Set<string>()
export const NO_MASKS: Masks = { ids: NO_IDS, over: () => [], clip: () => undefined, backdrop: outlinePath, shows: () => true, cut: (e, box = bounds(e)) => box, whole: () => true }

/** Where masks let something show, on the board. The last mask holds on to it, because it is needed for every element above. */
const regions = new WeakMap<El, { list: El[]; rings: Rings; box: Box }>()
function regionOf(list: El[]) {
  const last = list.at(-1)!, was = regions.get(last)
  if (was && was.list.length === list.length && was.list.every((m, i) => m === list[i])) return was
  let rings = ringsOf(last)
  // Masks too detailed to combine: the closest one is what matters most.
  if (list.length > 1) try { rings = combine('intersect', list.map((m) => ringsOf(m))) } catch { /* keep that */ }
  const region = { list, rings, box: segsBox(rings.flat()) }
  regions.set(last, region)
  return region
}

const fine = (v: number) => String(Math.round(v * 1e3) / 1e3)
/** Path data in the box of an element. An empty region hides everything. */
const localPath = (e: El, rings: Rings) => {
  const c = center(e)
  return mapRings(rings, (p) => { const q = rotate(p, c, -e.rotation); return { x: q.x - e.x, y: q.y - e.y } }).map((r) => segsPath(r, true, fine)).join('') || 'M0 0Z'
}

const known = new WeakMap<El[], { groups: Group[]; masks: Masks }>()
/** The masks on a board. Always give it all elements, also to draw only some of them. */
export function masksOf(elements: El[], groups: Group[]): Masks {
  if (!elements.some((e) => e.mask)) return NO_MASKS
  const was = known.get(elements)
  if (was?.groups === groups) return was.masks
  const path = groupPaths(groups), open = new Map<string, El[]>(), over = new Map<string, El[]>(), ids = new Set<string>()
  for (const e of elements) {
    const list = path(e.groupId).flatMap((g) => open.get(g) ?? [])
    if (list.length) { over.set(e.id, list); for (const m of list) ids.add(m.id) }
    if (isMask(e)) open.set(e.groupId!, [...(open.get(e.groupId!) ?? []), e])
  }
  const paths = new WeakMap<El, string>()
  const masks: Masks = {
    ids, over: (e) => over.get(e.id) ?? [],
    clip(e) {
      const list = over.get(e.id)
      if (!list) return undefined
      let d = paths.get(e)
      if (d === undefined) paths.set(e, (d = localPath(e, regionOf(list).rings)))
      return d
    },
    backdrop(e) {
      const list = over.get(e.id)
      if (!list) return outlinePath(e)
      try { return localPath(e, combine('intersect', [ringsOf(e), regionOf(list).rings])) } catch { return outlinePath(e) }
    },
    shows: (e, p) => !ids.has(e.id) && (over.get(e.id) ?? []).every((m) => inOutline(m, rotate(p, center(m), -m.rotation), 0)),
    cut(e, b = bounds(e)) {
      const list = over.get(e.id)
      if (!list) return b
      const { box: m } = regionOf(list), x = Math.max(b.x, m.x), y = Math.max(b.y, m.y)
      return m.w && intersects(b, m) ? { x, y, w: Math.min(b.x + b.w, m.x + m.w) - x, h: Math.min(b.y + b.h, m.y + m.h) - y } : null
    },
    whole(e) { const b = bounds(e), c = masks.cut(e, b); return !!c && c.w === b.w && c.h === b.h }
  }
  known.set(elements, { groups, masks })
  return masks
}

/** A mask that left its folder is an ordinary element again. */
export const looseMasks = (els: El[]): El[] => (els.some((e) => e.mask && !e.groupId) ? els.map((e) => (e.mask && !e.groupId ? { ...e, mask: undefined } : e)) : els)

/** The element that would become the mask of a selection: its lowest, if that has an outline to cut with. */
export function maskFor(selected: El[]): El | null {
  const [low, more] = selected.filter((e) => !e.locked && !e.hidden)
  // Parts of an instance take their outline and masks from the main component.
  return low && more && canMask(low) && !low.mask && !low.source ? low : null
}
/** Masks that are selected, or directly over something selected. */
export function masksIn(board: Board): El[] {
  const { elements, groups } = board.get(), masks = masksOf(elements, groups), found = new Set(board.selected().map((e) => (e.mask ? e.id : masks.over(e).at(-1)?.id)))
  return elements.filter((e) => found.has(e.id) && !e.locked && !e.source)
}

/** Makes the lowest selected element the mask of the others, in one undo step. They get a folder, unless they already are what is above it in one. */
export function maskSelected(board: Board): string {
  const low = maskFor(board.selected())
  if (!low) throw new Error('Select two or more elements, the lowest of them a shape, closed path or image that is not a mask yet.')
  const { elements, groups } = board.get(), path = groupPaths(groups), chosen = new Set(board.editable())
  const paths = elements.filter((e) => chosen.has(e.id)).map((e) => path(e.groupId)), folder = paths[0].findLast((g) => paths.every((p) => p.includes(g)))
  const others = elements.slice(elements.indexOf(low) + 1).some((e) => !chosen.has(e.id) && !e.locked && path(e.groupId).includes(folder!))
  if (folder && !others) board.patch([low.id], (e) => ({ ...e, groupId: folder, mask: true }))
  else board.group('Mask group', {}, low.id)
  board.set({ editing: null })
  return low.id
}
/** Shows everything again. The folder stays. */
export function unmask(board: Board, ids = masksIn(board).map((e) => e.id)) {
  if (ids.length) board.patch(ids, (e) => ({ ...e, mask: undefined }))
}
