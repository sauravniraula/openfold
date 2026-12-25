import { flatten, pathLength, pathSegs, segsBox, type Seg } from './curves'
import type { Bind, Box, El, FrameEl, LineEl, PathEl, PathPt, Pt, ShapeEl } from './model'
import { cornerRadii, outlineSegs, roundSegs, shapePoints } from './outline'
import { elbowRoute, type Exit } from './route'

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export const center = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 })

export function rotate(p: Pt, c: Pt, deg: number): Pt {
  if (!deg) return p
  const r = (deg * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r)
  const dx = p.x - c.x, dy = p.y - c.y
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos }
}

export function boxFromPoints(pts: Pt[]): Box {
  if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 }
  // A loop, because spreading a long stroke into Math.min overflows the call stack.
  let x = Infinity, y = Infinity, r = -Infinity, b = -Infinity
  for (const p of pts) {
    x = Math.min(x, p.x); y = Math.min(y, p.y)
    r = Math.max(r, p.x); b = Math.max(b, p.y)
  }
  return { x, y, w: r - x, h: b - y }
}

export function corners(e: Box & { rotation?: number }): Pt[] {
  const c = center(e)
  return [
    { x: e.x, y: e.y }, { x: e.x + e.w, y: e.y }, { x: e.x + e.w, y: e.y + e.h }, { x: e.x, y: e.y + e.h }
  ].map((p) => rotate(p, c, e.rotation ?? 0))
}

const turned = new WeakMap<El, Box>()
/** Axis-aligned bounds including rotation. Freeform paths report the real extent of their curves at any angle. */
export function bounds(e: El): Box {
  if (!e.rotation) return { x: e.x, y: e.y, w: e.w, h: e.h }
  if (e.type !== 'path') return boxFromPoints(corners(e))
  let box = turned.get(e)
  if (!box) turned.set(e, (box = segsBox(pathRings(e).flatMap((r) => pathSegs(mapPath(r, (p) => rotate(p, center(e), e.rotation)), e.closed)))))
  return box
}

export const mapPath = (pts: PathPt[], fn: (p: Pt) => Pt): PathPt[] => pts.map((p) => ({ ...fn(p), ...(p.in ? { in: fn(p.in) } : {}), ...(p.out ? { out: fn(p.out) } : {}) }))
/** The points of a path in board units, before its rotation. */
export const pathPoints = (e: PathEl): PathPt[] => mapPath(e.points, (p) => ({ x: e.x + p.x * e.w, y: e.y + p.y * e.h }))
/** The same for every outline of a path: its points, then its subpaths. */
export const pathRings = (e: PathEl): PathPt[][] => [pathPoints(e), ...(e.subpaths ?? []).map((points) => pathPoints({ ...e, points }))]
/** Gives a path other points, in the space of `pathPoints`. What did not change stays where it is on screen, also when the path is rotated. */
export const fitPath = <E extends PathEl>(e: E, pts: PathPt[], closed = e.closed): E => fitRings(e, [pts, ...pathRings(e).slice(1)], closed)
/** The same for all outlines at once. */
export function fitRings<E extends PathEl>(e: E, rings: PathPt[][], closed = e.closed): E {
  const b = segsBox(rings.flatMap((r) => pathSegs(r, closed))), w = Math.max(b.w, 0.01), h = Math.max(b.h, 0.01)
  const c = rotate({ x: b.x + w / 2, y: b.y + h / 2 }, center(e), e.rotation), at = e.rotation ? { x: c.x - w / 2, y: c.y - h / 2 } : { x: b.x, y: b.y }
  const [points, ...more] = rings.map((r) => mapPath(r, (p) => ({ x: (p.x - b.x) / w, y: (p.y - b.y) / h })))
  return { ...e, ...at, w, h, closed, points, ...(more.length || e.subpaths ? { subpaths: more.length ? more : undefined } : {}) }
}

/** The pieces a path is drawn with, relative to its box, one list for each of its outlines. */
export const pathOutlines = (e: PathEl): Seg[][] => pathRings({ ...e, x: 0, y: 0 }).map((r) => roundSegs(pathSegs(r, e.closed), e.closed, e.radius))
const drawn = new WeakMap<object, Pt[][]>()
/** The outlines before mirroring. Only a path can have several. */
function plainOutlines(e: ShapeEl | PathEl): Pt[][] {
  let pts = drawn.get(e)
  if (!pts) drawn.set(e, (pts = (e.type === 'path' ? pathOutlines(e) : [outlineSegs(e.shape, e.w, e.h, e.radius, e.radii)]).map(flatten)))
  return pts
}
const mirrored = new WeakMap<object, Pt[]>()
/** Points along the real outline, relative to the unrotated box. Only an open path does not end where it starts. */
export function outline(e: ShapeEl | PathEl): Pt[] {
  if (e.type === 'path' || (!e.flipX && !e.flipY)) return plainOutlines(e)[0]
  let pts = mirrored.get(e)
  if (!pts) mirrored.set(e, (pts = plainOutlines(e)[0].map((p) => unflip(e, p))))
  return pts
}
/** All outlines, with the holes and separate parts of a path. */
export const outlines = (e: ShapeEl | PathEl): Pt[][] => (e.type === 'path' ? plainOutlines(e) : [outline(e)])

export function union(boxes: Box[]): Box | null {
  if (!boxes.length) return null
  return boxFromPoints(boxes.flatMap((b) => [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y + b.h }]))
}

export const intersects = (a: Box, b: Box) => a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y
export const containsPt = (b: Box, p: Pt) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

/** How far a stroke reaches past the outline it is on. */
export function strokeReach(e: El): number {
  if (!('strokeWidth' in e) || e.type === 'draw') return 0
  if (e.type === 'line') return e.strokeWidth / 2
  const reach = (width: number, align?: string) => (align === 'outside' ? width : align ? 0 : width / 2)
  // The hairline around a frame lies on its edge and is not worth a margin in a picture of it.
  const own = e.type === 'frame' && !e.strokeAlign && e.strokeWidth <= 1 ? 0 : reach(e.strokeWidth, e.strokeAlign)
  return Math.max(own, ...(e.strokes ?? []).map((s) => reach(s.width, s.align)))
}

/** The miter limit of SVG: sharper corners than this are cut off instead of pointed. */
export const MITER = 4
/** How far the point of a corner reaches, in halves of the stroke width, for each corner of connected pieces. */
export function cornerReaches(segs: Seg[], closed: boolean): number[] {
  const away = (from: Pt, all: (Pt | undefined)[]) => { const p = all.find((q) => q && (q.x !== from.x || q.y !== from.y)); return p && { x: p.x - from.x, y: p.y - from.y } }
  return segs.flatMap((s, i) => {
    const next = segs[i + 1] ?? (closed ? segs[0] : undefined), p = away(s.b, [s.c2, s.c1, s.a]), q = next && away(s.b, [next.c1, next.c2, next.b])
    return p && q ? [1 / Math.sqrt(Math.max(1e-9, (1 - (p.x * q.x + p.y * q.y) / (Math.hypot(p.x, p.y) * Math.hypot(q.x, q.y))) / 2))] : []
  })
}
/** How far what is drawn reaches past the outline. Pointed corners and square ends go further than half the stroke. */
export function inkReach(e: El): number {
  const reach = strokeReach(e)
  if (!reach || (e.type !== 'path' && e.type !== 'line')) return reach
  let far = e.cap === 'square' ? Math.SQRT2 : 1
  if (e.join === 'miter') for (const segs of e.type === 'line' ? [lineSegs(e)] : pathOutlines(e)) for (const r of cornerReaches(segs, e.type === 'path' && e.closed)) if (r <= MITER) far = Math.max(far, r)
  return reach * far
}

/** Absorbs rounding, so points exactly on an outline count as touching it. */
const EPS = 1e-6
/** Where a point in an element's box is on the drawing before mirroring, and the other way round. */
const unflip = (e: El, p: Pt, w = e.w, h = e.h): Pt => ('flipX' in e || 'flipY' in e ? { x: e.flipX ? w - p.x : p.x, y: e.flipY ? h - p.y : p.y } : p)

/** Whether `q`, in the element's unrotated space, is inside its outline grown (or shrunk) by `grow`. */
export function inOutline(e: El, q: Pt, grow: number): boolean {
  const c = center(e), dx = Math.abs(q.x - c.x), dy = Math.abs(q.y - c.y)
  // Most elements are nowhere near the point, and measuring an outline costs far more than this.
  if (dx > e.w / 2 + Math.max(grow, 0) + EPS || dy > e.h / 2 + Math.max(grow, 0) + EPS) return false
  const kind = e.type === 'shape' ? e.shape : 'rect'
  if (kind === 'ellipse') {
    const rx = e.w / 2 + grow, ry = e.h / 2 + grow
    // Multiplied out so that a flat ellipse does not divide by zero.
    return dx <= rx && dy <= ry && (dx * ry) ** 2 + (dy * rx) ** 2 <= (rx * ry) ** 2
  }
  if (kind === 'rect' && e.type !== 'path') {
    // The corner nearest to the point decides.
    const r = e.type === 'shape' || e.type === 'frame' || e.type === 'image' ? cornerRadii(e)[q.y < c.y ? (q.x < c.x ? 0 : 1) : q.x < c.x ? 3 : 2] : 0
    const ox = dx - e.w / 2 + r, oy = dy - e.h / 2 + r
    return Math.hypot(Math.max(ox, 0), Math.max(oy, 0)) + Math.min(Math.max(ox, oy), 0) - r <= grow
  }
  const p = { x: q.x - e.x, y: q.y - e.y }
  // Counts how often the outline goes around the point, as SVG does to decide what to fill.
  let turns = 0, dist = Infinity
  for (const pts of outlines(e as ShapeEl | PathEl)) for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y)) turns += b.y > a.y ? 1 : -1
    dist = Math.min(dist, distToSegment(p, a, b))
  }
  return (turns && !(e.type === 'path' && !e.closed) ? -dist : dist) <= grow + EPS
}

/** The pieces a line is drawn with, from `a` to `b`. */
export function lineSegs(l: LineEl): Seg[] {
  if (l.route === 'elbow' && l.via?.length) { const pts = [l.a, ...l.via, l.b]; return pts.slice(1).map((b, i) => ({ a: pts[i], b })) }
  if (l.route !== 'curve' || !l.bend || (!l.bend.x && !l.bend.y)) return [{ a: l.a, b: l.b }]
  const m = bendPoint(l), q = { x: 2 * m.x - (l.a.x + l.b.x) / 2, y: 2 * m.y - (l.a.y + l.b.y) / 2 }, to = (p: Pt) => ({ x: p.x + ((q.x - p.x) * 2) / 3, y: p.y + ((q.y - p.y) * 2) / 3 })
  return [{ a: l.a, c1: to(l.a), c2: to(l.b), b: l.b }]
}
/** Where the middle of a curved line is, and where its handle goes. */
export function bendPoint({ a, b, bend = { x: 0, y: 0 } }: Pick<LineEl, 'a' | 'b' | 'bend'>): Pt {
  const dx = b.x - a.x, dy = b.y - a.y
  return { x: (a.x + b.x) / 2 + dx * bend.x - dy * bend.y, y: (a.y + b.y) / 2 + dy * bend.x + dx * bend.y }
}
/** The bend that puts the middle of a line from `a` to `b` at `m`. */
export function bendTo(a: Pt, b: Pt, m: Pt): Pt {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy, x = m.x - (a.x + b.x) / 2, y = m.y - (a.y + b.y) / 2
  return len ? { x: (x * dx + y * dy) / len, y: (y * dx - x * dy) / len } : { x: 0, y: 0 }
}

/** The two lines of each arrowhead. They follow the direction in which the line arrives. */
export function arrowHeads(l: LineEl): [Pt, Pt, Pt][] {
  if (!l.startArrow && !l.endArrow) return []
  const segs = lineSegs(l), len = pathLength(flatten(segs))
  if (!len) return []
  const head = (s: Seg, atEnd: boolean): [Pt, Pt, Pt] => {
    const tip = atEnd ? s.b : s.a, from = [atEnd ? s.c2 : s.c1, atEnd ? s.a : s.b].find((p) => p && (p.x !== tip.x || p.y !== tip.y)) ?? tip
    // Heads shrink on short lines, more so when two of them share the length, and never reach past a corner.
    const size = Math.min(len * (l.startArrow && l.endArrow ? 0.45 : 0.6), 7 + l.strokeWidth * 3, l.route === 'elbow' ? Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) : Infinity)
    const t = Math.atan2(tip.y - from.y, tip.x - from.x), wing = (d: number) => ({ x: tip.x - size * Math.cos(t + d), y: tip.y - size * Math.sin(t + d) })
    return [wing(0.5), tip, wing(-0.5)]
  }
  return [...(l.endArrow ? [head(segs.at(-1)!, true)] : []), ...(l.startArrow ? [head(segs[0], false)] : [])]
}

const near = (pts: Pt[], p: Pt, limit: number) => pts.some((b, i) => i > 0 && distToSegment(p, pts[i - 1], b) <= limit)
/** Whether a point is on a line or within `limit` of its middle, arrowheads aside. */
export const onLine = (l: LineEl, p: Pt, limit: number) =>
  containsPt({ x: l.x - limit, y: l.y - limit, w: l.w + limit * 2, h: l.h + limit * 2 }, p) && near(flatten(lineSegs(l)), p, limit)

/** Whether what is drawn of a line or open path reaches into a box. Other elements count by their bounds. */
export function reaches(e: El, box: Box): boolean {
  if (!intersects(bounds(e), box)) return false
  if (e.type !== 'line' && (e.type !== 'path' || e.closed)) return true
  const all = e.type === 'line' ? [flatten(lineSegs(e))] : outlines(e).map((r) => r.map((p) => rotate({ x: p.x + e.x, y: p.y + e.y }, center(e), e.rotation)))
  return all.some((pts) => pts.some((b, i) => {
    // Cuts the piece off at each side of the box in turn; something left over is inside.
    const a = pts[i - 1] ?? b
    let from = 0, to = 1
    for (const [p, q, lo, hi] of [[a.x, b.x, box.x, box.x + box.w], [a.y, b.y, box.y, box.y + box.h]]) {
      if (p === q) { if (p < lo || p > hi) return false; continue }
      const s = (lo - p) / (q - p), t = (hi - p) / (q - p)
      from = Math.max(from, Math.min(s, t)); to = Math.min(to, Math.max(s, t))
    }
    return from <= to
  }))
}

/** Whether a point touches what is drawn; unfilled interiors of shapes still count. */
export function hit(e: El, p: Pt, tolerance: number): boolean {
  if (e.type === 'line') {
    const limit = tolerance + e.strokeWidth / 2
    if (onLine(e, p, limit)) return true
    // Heads on thick lines reach well past the shaft.
    const pad = limit + 7 + e.strokeWidth * 3
    return (e.endArrow || e.startArrow) && containsPt({ x: e.x - pad, y: e.y - pad, w: e.w + pad * 2, h: e.h + pad * 2 }, p) && arrowHeads(e).some((head) => near(head, p, limit))
  }
  const q = rotate(p, center(e), -e.rotation)
  if (e.type === 'draw') {
    // The ink is `strokeWidth` to each side at normal pressure and up to half as much again with a pen.
    const pad = tolerance + e.strokeWidth * 1.5
    if (!containsPt({ x: e.x - pad, y: e.y - pad, w: e.w + 2 * pad, h: e.h + 2 * pad }, q)) return false
    const at = (i: number): Pt => ({ x: e.x + e.points[i][0] * e.w, y: e.y + e.points[i][1] * e.h })
    return e.points.some(([, , pressure], i) => distToSegment(q, at(Math.max(0, i - 1)), at(i)) <= tolerance + e.strokeWidth * (0.5 + pressure))
  }
  return inOutline(e, q, tolerance + strokeReach(e))
}

/** The four sides a connector can attach to: top, right, bottom, left. */
export const ANCHORS: [number, number][] = [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]

const star = shapePoints('star', 1, 1)
const BOXY = new Set<string>(['rect', 'ellipse', 'diamond', 'hexagon', 'octagon', 'cross', 'cylinder'])
const sideCache = new WeakMap<El, Pt[]>()
/** Where those sides are, before mirroring, on elements whose outline does not reach the middle of every box edge. */
function sidesOf(e: El): Pt[] | undefined {
  if (e.type !== 'path' && (e.type !== 'shape' || BOXY.has(e.shape))) return undefined
  if (e.type === 'shape' && e.shape === 'star') return [star[0], star[2], star[5], star[8]]
  // The middle of its box is on the long side, so its upper and right anchors are the corners there.
  if (e.type === 'shape' && e.shape === 'right-triangle') return [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.5, y: 1 }, { x: 0, y: 0.5 }]
  if (!e.w || !e.h) return undefined
  let sides = sideCache.get(e)
  if (sides) return sides
  // Elsewhere, the outermost places where the outline meets the lines through the middle of the box.
  const rings = plainOutlines(e), pts = rings.flat(), up: number[] = [], across: number[] = []
  for (const ring of rings) ring.forEach((b, i) => {
    const a = ring[i - 1]
    if (!a) return
    const u = (e.w / 2 - a.x) / (b.x - a.x), v = (e.h / 2 - a.y) / (b.y - a.y)
    if (u >= 0 && u <= 1) up.push(a.y + (b.y - a.y) * u)
    if (v >= 0 && v <= 1) across.push(a.x + (b.x - a.x) * v)
  })
  const closest = (to: Pt) => pts.reduce((best, p) => (Math.hypot(p.x - to.x, p.y - to.y) < Math.hypot(best.x - to.x, best.y - to.y) ? p : best))
  sides = ANCHORS.map(([nx, ny], i) => {
    const hits = i % 2 ? across : up, v = i === 0 || i === 3 ? Math.min(...hits) : Math.max(...hits)
    // An open path may not cross the middle at all.
    const p = !hits.length ? closest({ x: nx * e.w, y: ny * e.h }) : i % 2 ? { x: v, y: e.h / 2 } : { x: e.w / 2, y: v }
    return { x: p.x / e.w, y: p.y / e.h }
  })
  sideCache.set(e, sides)
  return sides
}

/** Anchors that snapping to edges and centres of the bounds would miss. */
export const oddAnchors = (e: El): Pt[] =>
  e.type !== 'line' && e.type !== 'draw' && (e.rotation || sidesOf(e)) ? ANCHORS.map(([nx, ny]) => bindPoint(e, { id: e.id, nx, ny })) : []

export function bindPoint(e: El, b: Bind): Pt {
  const sides = sidesOf(e)
  // Anchors belong to the box, so the top one stays on top when the drawing is mirrored.
  const m = unflip(e, { x: b.nx, y: b.ny }, 1, 1), side = sides?.[ANCHORS.findIndex(([nx, ny]) => nx === m.x && ny === m.y)]
  const n = side ? unflip(e, side, 1, 1) : { x: b.nx, y: b.ny }
  return rotate({ x: e.x + n.x * e.w, y: e.y + n.y * e.h }, center(e), e.rotation)
}

const opaque = (e: El) => !e.hidden && e.type !== 'line' && e.type !== 'draw' && e.type !== 'text' && !((e.type === 'shape' || e.type === 'path') && (e.fill === 'none' || (e.type === 'path' && !e.closed)))

/** The closest visible anchor. Ties go to the topmost element, and anchors buried under another element are skipped. */
export function nearestAnchor(els: El[], p: Pt, radius: number): { bind: Bind; point: Pt } | null {
  let best: { bind: Bind; point: Pt } | null = null
  let dist = radius
  els.forEach((e, i) => {
    if (e.type === 'line' || e.type === 'draw' || e.hidden) return
    for (const [nx, ny] of ANCHORS) {
      const bind = { id: e.id, nx, ny }
      const point = bindPoint(e, bind)
      const d = Math.hypot(point.x - p.x, point.y - p.y)
      if (d > dist) continue
      // Shrunk by a pixel so that elements which merely touch do not bury each other's anchors.
      if (els.some((o, j) => j > i && opaque(o) && inOutline(o, rotate(point, center(o), -o.rotation), -1))) continue
      dist = d; best = { bind, point }
    }
  })
  return best
}

/** Refits the box to what is drawn. */
const boxed = (l: LineEl): LineEl => ({ ...l, ...segsBox(lineSegs(l)), rotation: 0 })
export function lineWith(l: LineEl, a: Pt, b: Pt, exitA?: Exit, exitB?: Exit): LineEl {
  const next = { ...l, a, b }
  if (l.route === 'elbow') next.via = elbowRoute(a, b, exitA, exitB)
  return boxed(next)
}
/** Changes how a line gets from one end to the other. A new curve gets a bend that shows. */
export function withRoute(l: LineEl, route: 'straight' | 'curve' | 'elbow', bend = l.bend): LineEl {
  const { route: _route, bend: _bend, via: _via, ...rest } = l
  return lineWith(route === 'straight' ? rest : route === 'elbow' ? { ...rest, route } : { ...rest, route, bend: bend ?? { x: 0, y: -0.25 } }, l.a, l.b)
}

/** The direction in which a connector leaves the side it is glued to, seen on the board. */
function exitOf(e: El, bind: Bind, far: Pt): Exit {
  const x = bind.nx - 0.5, y = bind.ny - 0.5, c = center(e), box = bounds(e)
  const d = x || y ? rotate(Math.abs(x) > Math.abs(y) ? { x: Math.sign(x), y: 0 } : { x: 0, y: Math.sign(y) }, { x: 0, y: 0 }, e.rotation) : { x: far.x - c.x, y: far.y - c.y }
  return { box, dir: Math.abs(d.x) > Math.abs(d.y) ? { x: Math.sign(d.x), y: 0 } : { x: 0, y: Math.sign(d.y) || 1 } }
}

/** What each glued line was last worked out from. While neither changes, there is nothing to do. */
const settled = new WeakMap<LineEl, [El | undefined, El | undefined]>()
const samePts = (a: Pt[] = [], b: Pt[] = []) => a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y)

/** Moves glued line endpoints to their targets and drops bindings to deleted elements. */
export function resolveBindings(els: El[]): El[] {
  if (!els.some((e) => e.type === 'line' && (e.aBind || e.bBind))) return els
  // Lines are not targets: one glued to itself would move on every change.
  const byId = new Map(els.filter((e) => e.type !== 'line').map((e) => [e.id, e]))
  let changed = false
  const next = els.map((e) => {
    if (e.type !== 'line' || (!e.aBind && !e.bBind)) return e
    const ta = e.aBind && byId.get(e.aBind.id), tb = e.bBind && byId.get(e.bBind.id), was = settled.get(e)
    if (was && was[0] === ta && was[1] === tb) return e
    const a = ta ? bindPoint(ta, e.aBind!) : e.a, b = tb ? bindPoint(tb, e.bBind!) : e.b
    const lost = (e.aBind && !ta) || (e.bBind && !tb)
    const exits = e.route === 'elbow' ? [ta && exitOf(ta, e.aBind!, b), tb && exitOf(tb, e.bBind!, a)] : []
    const line = { ...lineWith(e, a, b, ...exits), aBind: ta ? e.aBind : undefined, bBind: tb ? e.bBind : undefined }
    const same = !lost && a.x === e.a.x && a.y === e.a.y && b.x === e.b.x && b.y === e.b.y && samePts(line.via, e.via)
    if (!same) changed = true
    const next = same ? e : line
    settled.set(next, [ta, tb])
    return next
  })
  return changed ? next : els
}

/**
 * Translates an element. A connector moved on its own comes loose. One that moves together with an
 * element it is glued to keeps both ends glued, so the far end stays on its target.
 */
export function translate(e: El, dx: number, dy: number, moving?: Set<string>): El {
  if (e.type !== 'line') return { ...e, x: e.x + dx, y: e.y + dy }
  const by = (p: Pt) => ({ x: p.x + dx, y: p.y + dy }), a = by(e.a), b = by(e.b)
  const keep = !moving || [e.aBind, e.bBind].some((b) => b && moving.has(b.id))
  if (!keep) return { ...lineWith(e, a, b), aBind: undefined, bBind: undefined }
  // Moved as a whole, an elbow keeps its corners.
  return e.via ? boxed({ ...e, a, b, via: e.via.map(by) }) : lineWith(e, a, b)
}

export interface ResizeOpts { ratio?: boolean; fromCenter?: boolean; min?: number }

/** Direction a handle pulls in, per axis. */
const pull = (h: Handle) => ({ sx: h.includes('e') ? 1 : h.includes('w') ? -1 : 0, sy: h.includes('s') ? 1 : h.includes('n') ? -1 : 0 })

/** Gives a box a new size while the side opposite the handle (or the centre) stays fixed on screen. */
export function resizeTo(o: Box, rotation: number, h: Handle, size: { w: number; h: number }, fromCenter?: boolean): Box {
  const { sx, sy } = pull(h), dw = size.w - o.w, dh = size.h - o.h
  const local = { x: sx < 0 ? o.x - dw : o.x, y: sy < 0 ? o.y - dh : o.y, w: size.w, h: size.h }
  if (fromCenter || !sx) local.x = o.x - dw / 2
  if (fromCenter || !sy) local.y = o.y - dh / 2
  if (!rotation) return local
  const c = rotate(center(local), center(o), rotation)
  return { ...local, x: c.x - size.w / 2, y: c.y - size.h / 2 }
}

/** Resizes a box by dragging a handle to `p` (in the box's own unrotated space). Stops at `min` instead of flipping. */
export function resizeBox(o: Box, h: Handle, p: Pt, opts: ResizeOpts = {}): Box {
  return resizeTo(o, 0, h, draggedSize(o, h, p, opts), opts.fromCenter)
}

/** Resize a rotated element while keeping the opposite handle fixed on screen. */
export function resizeRotated(o: Box, rotation: number, h: Handle, p: Pt, opts: ResizeOpts = {}): Box {
  return resizeTo(o, rotation, h, draggedSize(o, h, rotate(p, center(o), -rotation), opts), opts.fromCenter)
}

function draggedSize(o: Box, handle: Handle, p: Pt, { ratio, fromCenter, min = 4 }: ResizeOpts): { w: number; h: number } {
  const c = center(o), { sx, sy } = pull(handle), k = fromCenter ? 2 : 1
  const w = sx ? (p.x - (fromCenter ? c.x : sx > 0 ? o.x : o.x + o.w)) * sx * k : o.w
  const h = sy ? (p.y - (fromCenter ? c.y : sy > 0 ? o.y : o.y + o.h)) * sy * k : o.h
  if (ratio && o.w && o.h) {
    // Both sides respect the minimum. A side already below it cannot, so only the other one counts.
    const floor = o.w <= min && o.h <= min ? 1 : Math.max(o.w > min ? min / o.w : 0, o.h > min ? min / o.h : 0)
    const s = Math.max(floor, sx && sy ? Math.max(w / o.w, h / o.h) : sx ? w / o.w : h / o.h)
    return { w: o.w * s, h: o.h * s }
  }
  // Something already smaller than the minimum must not jump up to it on the first move.
  const limit = (size: number) => (size ? Math.min(min, size) : min)
  return { w: sx ? Math.max(limit(o.w), w) : o.w, h: sy ? Math.max(limit(o.h), h) : o.h }
}

/** Maps an element from one group box to another. */
export function scaleInto(e: El, from: Box, to: Box): El {
  const kx = from.w ? to.w / from.w : 1, ky = from.h ? to.h / from.h : 1
  // A group without any extent on an axis cannot scale along it, so it stays where it is.
  const map = (p: Pt): Pt => ({ x: from.w ? to.x + (p.x - from.x) * kx : p.x, y: from.h ? to.y + (p.y - from.y) * ky : p.y })
  if (e.type === 'line') {
    const a = map(e.a), b = map(e.b)
    return lineWith(e.bend ? { ...e, bend: bendTo(a, b, map(bendPoint(e))) } : e, a, b)
  }
  const c = map(center(e))
  let w = e.w * kx, h = e.h * ky
  // The element's own box means a resize in its local space; a group's box is axis-aligned, so
  // each side of a rotated element scales by how much the group stretches along that side.
  const own = from.x === e.x && from.y === e.y && from.w === e.w && from.h === e.h
  if (e.rotation && !own) {
    const r = (e.rotation * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r)
    w = e.w * Math.hypot(kx * cos, ky * sin)
    h = e.h * Math.hypot(kx * sin, ky * cos)
  }
  if (e.rotation) return { ...e, x: c.x - w / 2, y: c.y - h / 2, w, h }
  const p = map(e)
  return { ...e, x: p.x, y: p.y, w, h }
}

/** Runs for every frame and element pair, so the usual unrotated case avoids allocating. What an auto layout frame arranges is in it wherever it ends up. */
export function inFrame(f: FrameEl, e: El): boolean {
  if (e.frameId) return e.frameId === f.id
  if (f.rotation) return containsPt(f, rotate(center(e), center(f), -f.rotation))
  const x = e.x + e.w / 2 - f.x, y = e.y + e.h / 2 - f.y
  return x >= 0 && x <= f.w && y >= 0 && y <= f.h
}
