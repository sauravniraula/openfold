import { bounds, center, lineWith, mapPath, scaleInto, union } from './geometry'
import { groupPaths, type Bind, type Box, type El, type Group, type LineEl, type PathPt, type Pt, type ShapeKind } from './model'
import { textHeight } from './svg'

/** Axes along which a shape is its own mirror image. Others keep a mark, so what is drawn can be mirrored. */
const SYMMETRIC: Partial<Record<ShapeKind, string>> = {
  rect: 'xy', ellipse: 'xy', diamond: 'xy', hexagon: 'xy', octagon: 'xy', cross: 'xy',
  triangle: 'x', star: 'x', pentagon: 'x', trapezoid: 'x', cylinder: 'x', heart: 'x'
}

/** Rounding must not turn "nothing moved" into a change. */
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
const nearPt = (a: Pt, b: Pt) => near(a.x, b.x) && near(a.y, b.y)
/** Puts an element's centre at `c` and gives it a rotation, unless it is there already. */
function put<E extends El>(e: E, c: Pt, rotation: number): E {
  return nearPt(c, center(e)) && near(rotation, e.rotation) ? e : { ...e, x: c.x - e.w / 2, y: c.y - e.h / 2, rotation }
}

const binds = (e: LineEl): Bind[] => [e.aBind, e.bBind].filter((b) => !!b)
/** Whether a line hangs on something that stays behind. */
export const heldBack = (e: El, ids: Set<string>) => e.type === 'line' && binds(e).some((b) => !ids.has(b.id))

/**
 * Mirrors elements at a line: 'x' swaps left and right around x = `at`, 'y' swaps top and bottom.
 * Text and documents move to their mirrored place but keep reading the right way.
 */
export function flip(els: El[], ids: Set<string>, axis: 'x' | 'y', at: number): El[] {
  const across = (p: Pt): Pt => (axis === 'x' ? { x: 2 * at - p.x, y: p.y } : { x: p.x, y: 2 * at - p.y })
  const swap = (b: Bind): Bind => (axis === 'x' ? { ...b, nx: 1 - b.nx } : { ...b, ny: 1 - b.ny })
  return els.map((e) => {
    if (e.type === 'line') {
      // A connector between two mirrored elements is mirrored too, selected or not.
      const held = heldBack(e, ids)
      if (!ids.has(e.id) && (held || binds(e).length < 2)) return e
      // One that also hangs on something outside keeps its sides, or it would cut across what it is glued to.
      const end = (p: Pt, b?: Bind) => (held && b ? { p, b } : { p: across(p), b: b && swap(b) })
      const a = end(e.a, e.aBind), b = end(e.b, e.bBind)
      // A bend is measured from the ends, to the right of their direction, so mirroring puts it on the other side.
      const line = e.bend?.y && !held ? { ...e, bend: { x: e.bend.x, y: -e.bend.y } } : e
      return line === e && nearPt(a.p, e.a) && nearPt(b.p, e.b) ? e : { ...lineWith(line, a.p, b.p), aBind: a.b, bBind: b.b }
    }
    if (!ids.has(e.id)) return e
    const moved = put(e, across(center(e)), (360 - e.rotation) % 360), [tl, tr, br, bl] = ('radii' in moved && moved.radii) || []
    const n = tl === undefined ? moved : ({ ...moved, radii: axis === 'x' ? [tr, tl, bl, br] : [bl, br, tr, tl] } as typeof moved)
    if (n.type === 'draw') return { ...n, points: n.points.map(([x, y, p]) => (axis === 'x' ? [1 - x, y, p] : [x, 1 - y, p])) }
    if (n.type === 'path') {
      const over = (points: PathPt[]) => mapPath(points, (p) => (axis === 'x' ? { x: 1 - p.x, y: p.y } : { x: p.x, y: 1 - p.y }))
      return { ...n, points: over(n.points), ...(n.subpaths ? { subpaths: n.subpaths.map(over) } : {}) }
    }
    if (n.type !== 'image' && (n.type !== 'shape' || SYMMETRIC[n.shape]?.includes(axis))) return n
    return axis === 'x' ? { ...n, flipX: !n.flipX || undefined } : { ...n, flipY: !n.flipY || undefined }
  })
}

/** Turns elements clockwise by 90 degrees around a point, without the rounding that sines bring. */
export function quarterTurn(els: El[], ids: Set<string>, c: Pt): El[] {
  const turn = (p: Pt): Pt => ({ x: c.x - (p.y - c.y), y: c.y + (p.x - c.x) })
  return els.map((e) => {
    if (!ids.has(e.id)) return e
    if (e.type !== 'line') return put(e, turn(center(e)), (e.rotation + 90) % 360)
    // Glued ends follow what they are glued to.
    return e.aBind && e.bBind ? e : lineWith(e, e.aBind ? e.a : turn(e.a), e.bBind ? e.b : turn(e.b))
  })
}

/** The element's own side that shows along an axis. Lying on its side, an element's width is its height on screen. */
const sideOf = (e: El, size: 'w' | 'h') => (Math.round(e.rotation / 90) % 2 ? (size === 'w' ? 'h' : 'w') : size)
const refit = (e: El): El => (e.type === 'text' ? { ...e, h: textHeight(e.text, e.w, e.fontSize, e.bold, e.font) } : e)

/** Gives every item, an element or a whole folder, the width or height of the largest. Their top left corners stay. */
export function sameSize(items: El[][], size: 'w' | 'h'): Map<string, El> {
  const list = items.filter(([e, more]) => more || e.type !== 'line')
  const extent = ([e, more]: El[], box: Box) => (more ? box[size] : e[sideOf(e, size)])
  const boxes = list.map((els) => union(els.map(bounds))!), to = Math.max(...list.map((els, i) => extent(els, boxes[i])))
  const out = new Map<string, El>()
  list.forEach((els, i) => {
    const [e, more] = els, box = boxes[i]
    if (near(extent(els, box), to)) return
    if (more) return els.forEach((x) => out.set(x.id, refit(scaleInto(x, box, { ...box, [size]: to }))))
    // The height of a text follows from what it says.
    if (e.type === 'text' && sideOf(e, size) === 'h') return
    const n = refit({ ...e, [sideOf(e, size)]: to }), b = bounds(n)
    out.set(e.id, { ...n, x: n.x + box.x - b.x, y: n.y + box.y - b.y } as El)
  })
  return out
}

/** Visible members of the folder that someone is working inside: the closest one around the selection that is not selected as a whole. */
export function openFolder(elements: El[], groups: Group[], selection: string[]): El[] {
  if (!groups.length || !selection.length) return []
  const path = groupPaths(groups), ids = new Set(selection)
  let shared: string[] | undefined
  for (const e of elements) {
    if (!ids.has(e.id)) continue
    const p = path(e.groupId)
    shared = shared ? shared.filter((g, i) => g === p[i]) : p
    if (!shared.length) return []
  }
  for (const folder of [...(shared ?? [])].reverse()) {
    const members = elements.filter((e) => path(e.groupId).includes(folder))
    if (members.some((e) => !ids.has(e.id) && !e.locked)) return members.filter((e) => !e.hidden)
  }
  return []
}

/** Whether the ids are exactly what one folder holds. Grouping them again would only wrap it in another. */
export function isFolder(elements: El[], groups: Group[], ids: string[]): boolean {
  const chosen = new Set(ids), path = groupPaths(groups), left = new Map<string, number>()
  for (const e of elements) for (const g of path(e.groupId)) left.set(g, (left.get(g) ?? 0) + 1)
  const first = elements.find((e) => chosen.has(e.id))
  return path(first?.groupId).some((g) => left.get(g) === chosen.size && elements.every((e) => !chosen.has(e.id) || path(e.groupId).includes(g)))
}
