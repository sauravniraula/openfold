import { moveWith, withFrameContents } from './board'
import { canHold, instanceAt } from './components'
import { bounds, center, containsPt, inFrame, lineWith, rotate, scaleInto, union } from './geometry'
import { alike, NEW_LAYOUT, OVERRIDABLE, type AutoLayout, type Layers } from './links'
import { FRAME_LINE, groupPaths, uid, type Box, type El, type FrameEl, type Group, type Pt } from './model'
import { refit, REFLOWS } from './svg'

/**
 * Auto layout. A frame arranges its children, and each child names its frame in `frameId`. Elsewhere a frame holds whatever
 * has its centre on it, but here that would not last: a child that does not fit in a frame of a fixed size, or a frame that
 * shrinks, would drop children just by arranging them. Being moved or added by someone is what makes an element join or leave.
 */

export type AutoFrame = FrameEl & { layout: AutoLayout }
const NONE: ReadonlySet<string> = new Set()
export const EPS = 1e-6
/** The sides of a box, and what the settings of a frame and of its children call them. */
export const SIDES = ['w', 'h'] as const
type Side = (typeof SIDES)[number]
export const SIZE = { w: 'width', h: 'height' } as const, FILL = { w: 'fillWidth', h: 'fillHeight' } as const
export const isAuto = (e?: El): e is AutoFrame => e?.type === 'frame' && !!e.layout
export const isGlued = (e: El) => e.type === 'line' && !!(e.aBind || e.bBind)

/** Something a frame arranges as one: an element, or a folder that is in the frame as a whole. */
interface Unit { id: string; folder?: string; items: El[]; kids: El[] }

/** The items that do not sit on a frame among the items. */
export function roots(items: El[]): El[] {
  const frames: FrameEl[] = [], ids = new Set<string>(), out: El[] = []
  for (const e of items) {
    if (!isGlued(e) && !(e.frameId ? ids.has(e.frameId) : frames.some((f) => inFrame(f, e)))) out.push(e)
    if (e.type === 'frame') { frames.push(e); ids.add(e.id) }
  }
  return out
}

/** Splits a set of elements into the outermost folders that are in it completely, and single elements. What sits on a frame in the set is left out. */
function unitsIn({ elements, groups }: Layers, ids: ReadonlySet<string>): Unit[] {
  const path = groupPaths(groups), partial = new Set<string>(), units = new Map<string, Unit>(), top = new Set(roots(elements.filter((e) => ids.has(e.id))))
  for (const e of elements) if (!ids.has(e.id) && !e.locked && !isGlued(e)) for (const g of path(e.groupId)) partial.add(g)
  for (const e of elements) {
    if (!ids.has(e.id)) continue
    const folder = path(e.groupId).find((g) => !partial.has(g)), id = folder ?? e.id
    // On its own, a connector goes where what it is glued to goes.
    if (!folder && (e.locked || isGlued(e))) continue
    if (!units.has(id)) units.set(id, { id, folder, items: [], kids: [] })
  }
  for (const e of elements) for (const id of [...path(e.groupId), e.id]) units.get(id)?.items.push(e)
  for (const u of units.values()) u.kids = roots(u.items)
  return [...units.values()].filter((u) => u.kids.some((e) => top.has(e)))
}

/** The children of every auto layout frame, in order. */
function flow({ elements, groups }: Layers): Map<string, Unit[]> {
  const path = groupPaths(groups), byId = new Map(elements.map((e) => [e.id, e])), kids = elements.filter((e) => e.frameId), out = new Map<string, Unit[]>()
  const touched = new Set(kids.flatMap((e) => path(e.groupId))), held = new Map<string, El[]>()
  if (touched.size) for (const e of elements) for (const g of path(e.groupId)) if (touched.has(g)) { const list = held.get(g); if (list) list.push(e); else held.set(g, [e]) }
  /** The frame that everything in a folder is in, if there is one. */
  const owner = new Map<string, string | undefined>()
  for (const [g, items] of held) {
    const inside = new Set(items.map((e) => e.id)), loose = roots(items).filter((e) => e.frameId || !e.locked)
    const [first] = loose
    owner.set(g, first?.frameId && !inside.has(first.frameId) && loose.every((e) => e.frameId === first.frameId) ? first.frameId : undefined)
  }
  const units = new Map<string, Unit>()
  for (const e of kids) {
    const folder = path(e.groupId).find((g) => owner.get(g) === e.frameId), id = folder ?? e.id
    if (!isAuto(byId.get(e.frameId!))) continue
    let u = units.get(id)
    if (!u) {
      units.set(id, (u = { id, folder, items: folder ? held.get(folder)! : [e], kids: [] }))
      const list = out.get(e.frameId!)
      if (list) list.push(u)
      else out.set(e.frameId!, [u])
    }
    u.kids.push(e)
  }
  return out
}

/** Hidden and locked children take no part. A folder does as long as something in it can be seen and moved. */
const shown = (u: Unit) => u.kids.filter((e) => !e.hidden)
const arranged = (u: Unit) => shown(u).some((e) => !e.locked)

/** The box of an element in the space of a frame before the frame is turned. */
function boxIn(f: FrameEl, e: El): Box {
  if (!f.rotation) return bounds(e)
  const to = (p: Pt) => rotate(p, center(f), -f.rotation)
  if (e.type === 'line') return bounds(lineWith(e, to(e.a), to(e.b)))
  const c = to(center(e))
  return bounds({ ...e, x: c.x - e.w / 2, y: c.y - e.h / 2, rotation: (e.rotation - f.rotation) % 360 })
}

/** Gives a frame, or anything else with a box, another size. Its top left corner stays where it is on screen. */
export function resized<E extends El>(f: E, w: number, h: number): E {
  if (Math.abs(w - f.w) < EPS && Math.abs(h - f.h) < EPS) return f
  const c = rotate({ x: f.x + w / 2, y: f.y + h / 2 }, center(f), f.rotation)
  return { ...f, w, h, x: f.rotation ? c.x - w / 2 : f.x, y: f.rotation ? c.y - h / 2 : f.y }
}

const boxesIn = (f: AutoFrame, list: Unit[], now: Map<string, El>) => list.map((u) => union(shown(u).map((e) => boxIn(f, now.get(e.id)!)))!)
/** Whether a side of a frame goes the way in which its children follow each other. */
const isAlong = (f: AutoFrame, k: Side) => (f.layout.direction === 'vertical') === (k === 'h')
const padOf = ({ layout: { padding: [top, right, bottom, left] } }: AutoFrame, k: Side) => (k === 'w' ? left + right : top + bottom)

/** Whether an element can fill a side of its frame. Turned differently, its sides are not those of the frame, and the height of a text follows from its words. */
export function canFill(f: FrameEl, e: El, k: Side): boolean {
  if (e.type === 'text' && k === 'h') return false
  if (e.type === 'line') return !f.rotation && !e.route && e[k] > 0
  const turn = Math.abs(e.rotation - f.rotation) % 360
  return turn < EPS || turn > 360 - EPS
}
/** The element of a unit that does. Several in a folder keep their sizes. */
function filler(f: FrameEl, u: Unit, k: Side): El | undefined {
  const [e, more] = shown(u)
  return !more && e[FILL[k]] && canFill(f, e, k) ? e : undefined
}
const withSide = (e: El, k: Side, to: number): El =>
  Math.abs(e[k] - to) < EPS ? e : e.type === 'line' ? scaleInto(e, e, { x: e.x, y: e.y, w: e.w, h: e.h, [k]: to }) : refit(resized(e, k === 'w' ? to : e.w, k === 'h' ? to : e.h))

/**
 * Works out how large the frames are, and what fills them. Frames hug their children from the inside out. Then the space left
 * in each goes to the children that fill it, from the outside in. Widths come first, because the height of text follows from them.
 */
function sizeAll(now: Map<string, El>, frames: AutoFrame[], lists: Map<string, Unit[]>) {
  const filled = frames.some((f) => lists.get(f.id)!.some((u) => SIDES.some((k) => filler(f, u, k))))
  /** Sides that were given by the frame around. */
  const given = new Set<string>(), get = (id: string) => now.get(id) as AutoFrame
  // A locked frame keeps its size.
  const hugs = (f: AutoFrame, k: Side) => f.layout[SIZE[k]] === 'hug' && !f.locked
  const hug = (sides: readonly Side[]) => {
    for (const { id } of frames.toReversed()) {
      const f = get(id), list = lists.get(id)!, boxes = boxesIn(f, list, now)
      const size = (k: Side) => {
        if (!sides.includes(k) || !hugs(f, k)) return f[k]
        if (isAlong(f, k)) return Math.max(1, padOf(f, k) + boxes.reduce((s, b) => s + b[k], 0) + f.layout.gap * (boxes.length - 1))
        // What fills the frame does not make it larger, unless it hugs content of its own or there is nothing else to go by.
        const own = boxes.filter((_, i) => { const e = filler(f, list[i], k), n = e && now.get(e.id)!; return !n || (isAuto(n) && lists.has(n.id) && hugs(n, k)) })
        return Math.max(1, padOf(f, k) + Math.max(...(own.length ? own : boxes).map((b) => b[k])))
      }
      now.set(id, resized(f, size('w'), size('h')))
    }
  }
  const fill = (k: Side) => {
    for (const { id } of frames) {
      const f = get(id), list = lists.get(id)!, kids = list.map((u) => filler(f, u, k)), count = kids.filter(Boolean).length, along = isAlong(f, k)
      // A frame that hugs its children in the direction they follow each other has no space left.
      if (!count || (along && hugs(f, k) && !given.has(k + id))) continue
      const taken = along ? boxesIn(f, list, now).reduce((s, b, i) => (kids[i] ? s : s + b[k]), f.layout.gap * (list.length - 1)) : 0
      const to = Math.max(1, (f[k] - padOf(f, k) - taken) / (along ? count : 1))
      for (const e of kids) if (e) { now.set(e.id, withSide(now.get(e.id)!, k, to)); given.add(k + e.id) }
    }
  }
  const round = () => { given.clear(); hug(SIDES); if (filled) { fill('w'); hug(['h']); fill('h') } }
  round()
  // The width of a frame that is turned inside another follows from its height, so every such level takes one more round.
  if (filled && frames.some((f) => f.rotation)) for (let i = 0; i < 20; i++) {
    const was = frames.map((f) => get(f.id))
    round()
    if (was.every((f) => SIDES.every((k) => Math.abs(f[k] - get(f.id)[k]) < EPS))) break
  }
}

/** Where the boxes go in a frame. */
function places(f: AutoFrame, boxes: Box[]): Pt[] {
  const { direction, gap, padding: [top, right, bottom, left], align, distribute } = f.layout, across = direction === 'vertical'
  const long = (b: { w: number; h: number }) => (across ? b.h : b.w), wide = (b: { w: number; h: number }) => (across ? b.w : b.h)
  const sum = boxes.reduce((s, b) => s + long(b), 0), natural = sum + gap * (boxes.length - 1)
  const room = { w: f.w - left - right, h: f.h - top - bottom }, free = long(room) - sum
  const step = distribute === 'space-between' && boxes.length > 1 ? Math.max(0, free / (boxes.length - 1)) : gap
  let main = distribute === 'center' ? (long(room) - natural) / 2 : distribute === 'end' ? long(room) - natural : 0
  return boxes.map((b) => {
    const cross = align === 'center' ? (wide(room) - wide(b)) / 2 : align === 'end' ? wide(room) - wide(b) : 0, here = main
    main += long(b) + step
    return { x: f.x + left + (across ? cross : here), y: f.y + top + (across ? here : cross) }
  })
}

/**
 * Arranges every auto layout frame. Sizes come first; then everything moves by what its frame does and what that frame is in.
 * Arranging again changes nothing. `held` is being dragged: its place is kept free and it stays under the pointer.
 */
export function arrange(els: El[], groups: Group[], held = NONE): El[] {
  const all = els.filter(isAuto)
  if (!all.length) return els
  const now = new Map(els.map((e) => [e.id, e])), own = new Map<string, Pt>(), along = new Map<string, string>()
  const lists = new Map([...flow({ elements: els, groups })].map(([id, list]) => [id, list.filter(arranged)]))
  // With nothing in it, a frame keeps its size: there has to be somewhere to drop things.
  const frames = all.filter((f) => lists.get(f.id)?.length)
  sizeAll(now, frames, lists)
  for (const { id } of frames) {
    const f = now.get(id) as AutoFrame, list = lists.get(id)!, boxes = boxesIn(f, list, now), at = places(f, boxes)
    list.forEach((u, i) => {
      const dx = at[i].x - boxes[i].x, dy = at[i].y - boxes[i].y
      if ((Math.abs(dx) < EPS && Math.abs(dy) < EPS) || (!held.has(id) && u.kids.some((e) => held.has(e.id)))) return
      const d = rotate({ x: dx, y: dy }, { x: 0, y: 0 }, f.rotation)
      for (const e of u.kids) own.set(e.id, d)
      if (u.folder) for (const e of u.items) if (isGlued(e) || (e.locked && !e.frameId)) along.set(e.id, u.kids[0].id)
    })
  }
  // `own` is how far a frame moves its children, `along` what the rest of a folder goes with. What is on a frame goes with the frame.
  if (!own.size) return els.some((e) => now.get(e.id) !== e) ? els.map((e) => now.get(e.id)!) : els

  const shift = new Map<string, Pt>(), moved: FrameEl[] = [], glued: El[] = []
  for (const e of els) {
    if (isGlued(e)) { glued.push(e); continue }
    if (along.has(e.id)) continue
    const holder = e.frameId ?? (e.locked ? undefined : moved.findLast((f) => inFrame(f, e))?.id), by = holder && (!held.has(e.id) || held.has(holder)) ? shift.get(holder) : undefined, d = own.get(e.id)
    if (!by && !d) continue
    shift.set(e.id, { x: (by?.x ?? 0) + (d?.x ?? 0), y: (by?.y ?? 0) + (d?.y ?? 0) })
    if (e.type === 'frame') moved.push(e)
  }
  for (const [id, kid] of along) { const d = shift.get(kid); if (d) shift.set(id, d) }
  const ids = new Set(shift.keys())
  // A connector follows what it is glued to. Its loose end only comes along if it is in the frame as well.
  for (const e of glued) {
    const d = shift.get(e.id) ?? shift.get(moved.findLast((f) => inFrame(f, e))?.id ?? '')
    if (d && e.type === 'line' && [e.aBind, e.bBind].every((b) => !b || ids.has(b.id))) shift.set(e.id, d)
    else shift.delete(e.id)
  }
  return els.map((e) => { const n = now.get(e.id)!, d = shift.get(e.id); return d ? moveWith(n, d.x, d.y, ids) : n })
}

/** The elements of each unit, with what is on its frames, in stacking order. */
function blocksOf(els: El[], units: Unit[], but?: string): El[][] {
  const at = new Map<string, number>(), blocks = units.map((): El[] => [])
  units.forEach((u, i) => {
    const own = u.items.map((e) => e.id)
    for (const id of u.items.some((e) => e.type === 'frame') ? withFrameContents(els, own) : own) if (!at.has(id) && id !== but) at.set(id, i)
  })
  for (const e of els) { const i = at.get(e.id); if (i !== undefined) blocks[i].push(e) }
  return blocks
}
/** Stacks the units directly above their frame, in this order. */
function restack(els: El[], frame: string, units: Unit[]): El[] {
  const all = blocksOf(els, units, frame).flat(), taken = new Set(all), rest = els.filter((e) => !taken.has(e)), i = rest.findIndex((e) => e.id === frame) + 1
  return [...rest.slice(0, i), ...all, ...rest.slice(i)]
}

/** Children that are beneath their frame. */
const strayIn = (els: El[]) => { const at = new Map(els.map((e, i) => [e.id, i])); return (e: El) => !!e.frameId && at.get(e.frameId)! >= at.get(e.id)! }
export function dropStrays(els: El[]): El[] {
  const stray = strayIn(els)
  return els.some(stray) ? els.map((e): El => (stray(e) ? { ...e, frameId: undefined } : e)) : els
}
/** Drops membership that no longer holds. A frame that went above all of its children takes them along; a single child put beneath it leaves. */
export function checkMembers(els: El[], groups: Group[]): El[] {
  if (!els.some((e) => e.frameId)) return els
  const byId = new Map(els.map((e) => [e.id, e])), free = (e: El): El => ({ ...e, frameId: undefined })
  // Only its own parts are in a frame of a component or an instance. Its size could otherwise depend on itself.
  const path = groupPaths(groups), closed = new Set(groups.filter((g) => g.component || g.instance).map((g) => g.id))
  const lost = (e: El) => { if (!e.frameId) return false; const f = byId.get(e.frameId), own = path(e.groupId); return !isAuto(f) || isGlued(e) || path(f.groupId).some((g) => closed.has(g) && !own.includes(g)) }
  if (els.some(lost)) els = els.map((e) => (lost(e) ? free(e) : e))
  let stray = strayIn(els)
  if (!els.some(stray)) return els
  const kids = new Map<string, El[]>()
  for (const e of els) if (e.frameId) { const list = kids.get(e.frameId); if (list) list.push(e); else kids.set(e.frameId, [e]) }
  for (const f of els.filter(isAuto)) {
    if (!kids.get(f.id)?.every(stray)) continue
    const units = flow({ elements: els, groups }).get(f.id) ?? []
    els = restack(els, f.id, units).map((e) => (units.some((u) => !u.folder && u.id === e.id) && e.groupId !== f.groupId ? { ...e, groupId: f.groupId } : e))
    stray = strayIn(els)
  }
  // Two frames inside each other, which only a damaged file can hold, end here: one of them is above the other.
  return dropStrays(els)
}

/** How far an element was moved. Dragging one side of it is not moving it, nor is growing. */
export function shiftOf(p: El, n: El): Pt {
  const none = { x: 0, y: 0 }
  if (p === n) return none
  const near = (a: number, b: number) => Math.abs(a - b) < EPS
  if (p.type === 'line' && n.type === 'line') {
    const x = n.a.x - p.a.x, y = n.a.y - p.a.y
    return near(n.b.x - p.b.x, x) && near(n.b.y - p.b.y, y) ? { x, y } : none
  }
  const a = center(p), b = center(n), dx = b.x - a.x, dy = b.y - a.y
  if (p.rotation || n.rotation) return near(p.w, n.w) && near(p.h, n.h) ? { x: dx, y: dy } : none
  return { x: near(p.x, n.x) || near(p.x + p.w, n.x + n.w) ? 0 : dx, y: near(p.y, n.y) || near(p.y + p.h, n.y + n.h) ? 0 : dy }
}
const PLACE = new Set(['x', 'y']), PLACE_OF_LINE = new Set(['x', 'y', 'w', 'h', 'a', 'b', 'via'])
/** Whether the only difference is that an element was moved by a distance. */
export function movedBy(a: El, b: El, d: Pt): boolean {
  const s = shiftOf(a, b), place = a.type === 'line' ? PLACE_OF_LINE : PLACE
  if (Math.abs(s.x - d.x) > EPS || Math.abs(s.y - d.y) > EPS) return false
  // Parts of an instance are made anew when it is moved, so their fields are the same by value only.
  for (const k in a) if (!place.has(k) && !alike(a[k as keyof El], b[k as keyof El])) return false
  for (const k in b) if (!(k in a) && !place.has(k) && b[k as keyof El] !== undefined) return false
  return true
}

/** Elements that are new or were moved between two states. */
export function moversOf(prev: El[], next: El[]): Set<string> {
  const old = new Map(prev.map((e) => [e.id, e])), out = new Set<string>(), fresh = new Map(next.flatMap((e) => (old.has(e.id) ? [] : [[e.id, e] as const])))
  // What is new and was put into a frame by its id, or is in something that was, belongs there wherever it lies until it is arranged.
  const given = (e: El) => {
    const seen = new Set<string>()
    for (let f = fresh.get(e.frameId ?? ''); f && !seen.has(f.id); f = fresh.get(e.frameId ?? '')) { seen.add(f.id); e = f }
    return !!e.frameId
  }
  for (const e of next) {
    const p = old.get(e.id)
    if (p === e || (!p && given(e))) continue
    const d = p && shiftOf(p, e)
    if (!d || Math.abs(d.x) > EPS || Math.abs(d.y) > EPS || (e.type === 'frame' && Math.abs(e.rotation - p.rotation) > EPS)) out.add(e.id)
  }
  return out
}

const layoutOf = (e: El) => (e.type === 'frame' ? e.layout : undefined)
/** Other words or type need other room. That changes a size as well, without anyone choosing it. */
const reworded = (p: El, n: El) => 'text' in p && 'text' in n && (['text', ...REFLOWS] as const).some((k) => p[k] !== n[k])
/**
 * What someone gave another size keeps it: a frame stops hugging its content in that direction, a child stops filling its frame,
 * and the frame of an instance stops following the main component. `now` is what the board shows: during a drag only that tells
 * a new size from one the layout gave.
 */
export function keepSizes(prev: El[], now: El[], next: El[]): El[] {
  const old = new Map(prev.map((e) => [e.id, e])), live = prev === now ? old : new Map(now.map((e) => [e.id, e]))
  let changed = false
  const out = next.map((e): El => {
    const p = old.get(e.id), l = live.get(e.id)
    if (!p || e === p || e === l || !(isAuto(e) || e.fillWidth || e.fillHeight) || layoutOf(p) !== layoutOf(e)) return e
    let n = e
    for (const k of SIDES) {
      const arranged = l && l[k] === e[k] && layoutOf(l) === layoutOf(e) && l[FILL[k]] === e[FILL[k]]
      if (Math.abs(p[k] - e[k]) > EPS && !arranged && p[FILL[k]] === e[FILL[k]] && !reworded(p, e)) n = withSizing(n, k, 'fixed')
    }
    if (n !== e) changed = true
    return n
  })
  return changed ? out : next
}

/** What decides a side of an element. */
export type Sizing = 'fixed' | 'hug' | 'fill'
export const sizingOf = (e: El, k: Side): Sizing => (e[FILL[k]] ? 'fill' : isAuto(e) ? e.layout[SIZE[k]] : 'fixed')
/** Changes that, and keeps the size it has now. A size that is kept in an instance is one of its own. */
export function withSizing(e: El, k: Side, to: Sizing): El {
  if (sizingOf(e, k) === to && (to !== 'fixed' || !e.source || e.overrides?.includes(k))) return e
  const n: El = { ...e, [FILL[k]]: to === 'fill' || undefined }
  if (isAuto(n) && to !== 'fill') n.layout = { ...n.layout, [SIZE[k]]: to }
  if (e.source) n.overrides = OVERRIDABLE.filter((o) => (o === k ? to === 'fixed' : e.overrides?.includes(o)))
  return n
}

const holdsPoint = (f: FrameEl, p: Pt) => containsPt(f, rotate(p, center(f), -f.rotation))
const covers = (o: Box, i: Box) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h
const middle = (u: Unit) => center(union((shown(u).length ? shown(u) : u.kids).map(bounds))!)

/** Makes a unit a child of a frame, or with null of none. It moves into the given folder, next to the other children. */
function enter({ elements, groups }: Layers, u: Unit, frame: string | null, folder?: string): Layers {
  const kids = new Set(u.kids.map((e) => e.id))
  return {
    elements: elements.map((e) => (kids.has(e.id) || e.id === u.id ? { ...e, ...(kids.has(e.id) ? { frameId: frame ?? undefined } : {}), ...(u.folder ? {} : { groupId: folder }) } : e)),
    groups: u.folder ? groups.map((g) => (g.id === u.folder ? { ...g, parentId: folder } : g)) : groups
  }
}

/**
 * Decides which frame everything that was moved or added belongs to now, and where among its children. What was dropped on a
 * frame of a main component becomes a part of the component.
 */
export function rehome(now: Layers, movers: ReadonlySet<string>): Layers {
  const frames = now.elements.filter((e): e is FrameEl => e.type === 'frame' && !e.hidden)
  if (!movers.size || !frames.length) return now
  const at = new Map(now.elements.map((e, i) => [e.id, i])), byId = new Map(now.elements.map((e) => [e.id, e])), path = groupPaths(now.groups)
  const instance = instanceAt(now.groups), mains = new Set(now.groups.filter((g) => g.component).map((g) => g.id)), inMain = (f?: El) => !!f && path(f.groupId).some((g) => mains.has(g))
  const units = unitsIn(now, movers), before = flow(now)
  for (const u of units) {
    const [first] = u.kids, own = new Set(u.items.map((e) => e.id)), part = instance(first.groupId)
    // Parts of an instance stay in it.
    if (part && !path(part.parentId).includes(u.id) && part.id !== u.id) continue
    const c = middle(u), box = union(u.kids.map(bounds))!, was = byId.get(first.frameId ?? ''), cur = isAuto(was) && u.kids.every((e) => e.frameId === was.id) ? was : undefined
    // Moved within a folder that is arranged as a whole.
    const partial = !!cur && !before.get(cur.id)!.some((x) => x.id === u.id)
    if (partial && holdsPoint(cur!, c)) continue
    const contents = u.items.some((e) => e.type === 'frame') ? withFrameContents(now.elements, [...own]) : own
    const home = frames.findLast((f) => {
      if (contents.has(f.id) || (movers.has(f.id) && at.get(f.id)! > at.get(first.id)!) || !holdsPoint(f, c)) return false
      if (instance(f.groupId)) return false
      return f.id === cur?.id || !(isAuto(f) || inMain(f)) || (!covers(box, bounds(f)) && canHold(now.groups, f.groupId, u.folder ? [u.folder] : []))
    })
    if (isAuto(home)) {
      const along = (p: Pt) => { const q = rotate(p, center(home), -home.rotation); return home.layout.direction === 'vertical' ? q.y : q.x }
      const all = flow(now).get(home.id) ?? [], others = all.filter((x) => x.id !== u.id && !x.kids.every((e) => own.has(e.id)))
      const next = others.findIndex((x) => arranged(x) && along(middle(x)) > along(c)), last = others.findLastIndex(arranged)
      const i = next < 0 ? (last < 0 ? others.length : last + 1) : next
      if (home.id === cur?.id && !partial && all.findIndex((x) => x.id === u.id) === i) continue
      now = enter(now, u, home.id, home.groupId)
      now = { ...now, elements: restack(now.elements, home.id, others.toSpliced(i, 0, u)) }
    } else if (cur || (inMain(home) && !path(u.folder ?? first.groupId).some((g) => mains.has(g)))) {
      now = enter(now, u, null, inMain(home) ? home!.groupId : undefined)
      if (!home) continue
      // Whatever lands on an ordinary frame has to be above it.
      const held = withFrameContents(now.elements, [home.id]), top = now.elements.findLastIndex((e) => held.has(e.id) && !own.has(e.id))
      if (now.elements.findIndex((e) => own.has(e.id)) < top) {
        const block = now.elements.filter((e) => contents.has(e.id)), above = now.elements[top].id, rest = now.elements.filter((e) => !contents.has(e.id)), k = rest.findIndex((e) => e.id === above) + 1
        now = { ...now, elements: [...rest.slice(0, k), ...block, ...rest.slice(k)] }
      }
    }
  }
  return now
}

/** Makes everything that sits on an auto layout frame a child of it, in the order in which it is there. */
function fill(now: Layers, f: AutoFrame): Layers {
  const held = withFrameContents(now.elements, [f.id])
  held.delete(f.id)
  const along = (u: Unit) => { const q = rotate(middle(u), center(f), -f.rotation); return f.layout.direction === 'vertical' ? q.y : q.x }
  const list = unitsIn(now, held).filter((u) => u.kids.every((e) => !e.frameId || e.frameId === f.id) && canHold(now.groups, f.groupId, u.folder ? [u.folder] : [])).sort((a, b) => along(a) - along(b))
  for (const u of list) now = enter(now, u, f.id, f.groupId)
  return list.length ? { ...now, elements: restack(now.elements, f.id, list) } : now
}

/** Fills frames whose auto layout was just turned on, and puts elements that were given a frame by id at the end of its children. */
export function assign(prev: El[], now: Layers): Layers {
  const old = new Map(prev.map((e) => [e.id, e])), taken = new Set(now.elements.map((e) => e.frameId))
  for (const f of now.elements) if (isAuto(f) && !isAuto(old.get(f.id)) && !taken.has(f.id) && !f.source) now = fill(now, f)
  const byId = new Map(now.elements.map((e) => [e.id, e]))
  const given = now.elements.filter((e) => e.frameId && old.has(e.id) && old.get(e.id)!.frameId !== e.frameId && isAuto(byId.get(e.frameId)) && taken.has(e.frameId))
  if (!given.length) return now
  for (const u of unitsIn(now, new Set(given.map((e) => e.id)))) {
    const f = byId.get(u.kids[0].frameId!)!, own = u.items.map((e) => e.id)
    // A frame cannot be in something it holds, and what is in an instance is up to its main component.
    if (withFrameContents(now.elements, own).has(f.id) || !canHold(now.groups, f.groupId, u.folder ? [u.folder] : [])) { now = enter(now, u, null, u.folder ? now.groups.find((g) => g.id === u.folder)!.parentId : u.kids[0].groupId); continue }
    now = enter(now, u, f.id, f.groupId)
    now = { ...now, elements: restack(now.elements, f.id, [...(flow(now).get(f.id) ?? []).filter((x) => !x.kids.some((e) => own.includes(e.id))), u]) }
  }
  return now
}

/** Moves children of one frame past their neighbours, as the arrow keys do. Null when that is not what is selected. */
export function stepInFlow(now: Layers, ids: Set<string>, dx: number, dy: number): El[] | null {
  const units = unitsIn(now, ids), frame = units[0]?.kids[0].frameId
  const list = frame && !ids.has(frame) ? flow(now).get(frame) : undefined
  if (!list || !units.every((u) => list.some((x) => x.id === u.id))) return null
  const f = now.elements.find((e) => e.id === frame) as AutoFrame, by = Math.sign(f.layout.direction === 'vertical' ? dy : dx)
  if (!by) return now.elements
  const on = new Set(units.map((u) => u.id)), order = list.filter(arranged)
  for (let k = 0; k < order.length; k++) {
    const i = by > 0 ? order.length - 1 - k : k, j = i + by
    if (on.has(order[i].id) && order[j] && !on.has(order[j].id)) [order[i], order[j]] = [order[j], order[i]]
  }
  // Hidden and locked children keep their positions in the list.
  let k = 0
  const next = list.map((u) => (arranged(u) ? order[k++] : u))
  return next.every((u, i) => u === list[i]) ? now.elements : restack(now.elements, f.id, next)
}

/** Adds copies of children right after what they were copied from. */
export function besideOriginals({ elements, groups }: Layers, originals: El[], copies: El[], fresh: (folder: string) => Group | undefined): El[] {
  const from = new Set(originals.map((e) => e.id)), copyOf = new Map(originals.map((e, i) => [e.id, copies[i]])), lists = flow({ elements, groups })
  let all = elements
  const left = new Set(copies.map((e) => e.id))
  for (const [frame, list] of lists) {
    const last = list.findLastIndex((u) => u.kids.every((e) => from.has(e.id)))
    if (last < 0 || from.has(frame)) continue
    const f = elements.find((e) => e.id === frame)!, block: El[] = []
    for (const u of list) {
      if (!u.kids.every((e) => from.has(e.id))) continue
      const kids = new Set(u.kids.map((e) => e.id)), ids = withFrameContents(elements, u.items.map((e) => e.id))
      for (const e of elements) {
        const c = ids.has(e.id) ? copyOf.get(e.id) : undefined
        if (!c || !left.delete(c.id)) continue
        const g = c.groupId ? fresh(c.groupId) : undefined
        if (g && !g.parentId) g.parentId = f.groupId
        block.push({ ...c, ...(kids.has(e.id) ? { frameId: frame } : {}), ...(c.groupId ? {} : { groupId: f.groupId }) })
      }
    }
    const ids = withFrameContents(all, list[last].items.map((e) => e.id)), at = all.findLastIndex((e) => ids.has(e.id)) + 1
    all = [...all.slice(0, at), ...block, ...all.slice(at)]
  }
  return [...all, ...copies.filter((e) => left.has(e.id))]
}
/** Whether everything in the set is arranged by a frame that is not in it. */
export function inFlow(now: Layers, ids: ReadonlySet<string>): boolean {
  if (!now.elements.some((e) => e.frameId)) return false
  const units = unitsIn(now, ids)
  return units.length > 0 && units.every((u) => u.kids.every((e) => e.frameId && !ids.has(e.frameId)))
}

/** Reads direction, gap and alignment from where things are, so that turning auto layout on moves as little as possible. */
function guess(boxes: Box[], tall: boolean): Pick<AutoLayout, 'direction' | 'gap' | 'align'> {
  const spread = (k: 'x' | 'y') => { const v = boxes.map((b) => center(b)[k]); return Math.max(...v) - Math.min(...v) }
  const vertical = boxes.length < 2 ? tall : spread('y') > spread('x'), [p, q, l, s] = vertical ? (['y', 'x', 'h', 'w'] as const) : (['x', 'y', 'w', 'h'] as const)
  const list = boxes.toSorted((a, b) => a[p] - b[p]), gaps = list.slice(1).map((b, i) => b[p] - list[i][p] - list[i][l])
  const uneven = (k: number) => { const v = boxes.map((b) => b[q] + b[s] * k); return Math.max(...v) - Math.min(...v) }
  const align = boxes.length < 2 || uneven(0) <= Math.min(uneven(0.5), uneven(1)) + 0.5 ? 'start' : uneven(0.5) <= uneven(1) ? 'center' : 'end'
  return { direction: vertical ? 'vertical' : 'horizontal', gap: gaps.length ? Math.max(0, Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length)) : NEW_LAYOUT.gap, align }
}

/**
 * Turns auto layout on for a single frame, which keeps its size, or puts anything else into a new frame that hugs it.
 * Returns the frame's id, or null when the elements cannot be put into a frame.
 */
export function withAutoLayout(now: Layers, picked: string[]): (Layers & { id: string }) | null {
  const all = withFrameContents(now.elements, picked), units = unitsIn(now, all), instance = instanceAt(now.groups), path = groupPaths(now.groups)
  const inPart = (u: Unit) => { const i = instance(u.kids[0].groupId); return !!i && i.id !== u.id && !path(i.parentId).includes(u.id) }
  if (!units.length || units.some(inPart)) return null
  const only = units.flatMap((u) => u.kids), [f] = only
  if (only.length === 1 && f.type === 'frame' && !f.layout && !f.source) {
    const held = withFrameContents(now.elements, [f.id])
    held.delete(f.id)
    const boxes = unitsIn(now, held).map((u) => union(u.kids.map((e) => boxIn(f, e)))!), look = boxes.length ? guess(boxes, f.h > f.w) : { direction: f.h > f.w ? 'vertical' as const : 'horizontal' as const, gap: NEW_LAYOUT.gap, align: 'start' as const }
    const box = union(boxes), room = (v: number) => Math.max(0, Math.round(v))
    let padding = NEW_LAYOUT.padding
    if (box) {
      const top = room(box.y - f.y), right = room(f.x + f.w - box.x - box.w), bottom = room(f.y + f.h - box.y - box.h), left = room(box.x - f.x)
      // Packed at the start, the far side needs no more room than the near one.
      padding = [top, Math.min(left, right), Math.min(top, bottom), left]
    }
    const frame: AutoFrame = { ...f, layout: { ...NEW_LAYOUT, ...look, padding, width: 'fixed', height: 'fixed' } }
    return { ...fill({ ...now, elements: now.elements.map((e) => (e.id === f.id ? frame : e)) }, frame), id: f.id }
  }
  const boxes = units.map((u) => union(u.kids.map(bounds))!), box = union(boxes)!, look = guess(boxes, true), [top, right, bottom, left] = NEW_LAYOUT.padding
  const parents = units.map((u) => path(u.folder ? now.groups.find((g) => g.id === u.folder)!.parentId : u.kids[0].groupId)), shared = parents.reduce((a, b) => a.filter((g, i) => g === b[i]))
  const [home] = only.map((e) => e.frameId)
  const frame: AutoFrame = {
    id: uid(), type: 'frame', fill: '#ffffff', ...FRAME_LINE, rotation: 0, opacity: 1, x: box.x - left, y: box.y - top, w: box.w + left + right, h: box.h + top + bottom,
    layout: { ...NEW_LAYOUT, ...look }, groupId: shared.at(-1), ...(home && only.every((e) => e.frameId === home) ? { frameId: home } : {})
  }
  const at = now.elements.findIndex((e) => units.some((u) => u.items.includes(e)))
  now = { ...now, elements: now.elements.toSpliced(at, 0, frame) }
  const long = (u: Unit) => { const c = middle(u); return frame.layout.direction === 'vertical' ? c.y : c.x }, list = units.toSorted((a, b) => long(a) - long(b))
  for (const u of list) now = enter(now, u, frame.id, frame.groupId)
  return { elements: restack(now.elements, frame.id, list), groups: now.groups, id: frame.id }
}
