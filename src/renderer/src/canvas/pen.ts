import type { Board, Style } from './board'
import { nearestOn, pathSegs, pointOn, splitSeg } from './curves'
import { center, fitPath, fitRings, pathRings, rotate } from './geometry'
import { uid, type El, type PathEl, type PathPt, type Pt, type ShapeEl } from './model'
import { angleStep, hasCorners, outlineSegs } from './outline'

/** Drawing with the pen, and editing the points of a path. Everything here is a plain change to a list of points. */

const mirror = (p: Pt, c: Pt): Pt => ({ x: 2 * c.x - p.x, y: 2 * c.y - p.y })
const dist = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y)
const swap = (pts: PathPt[], i: number, p: PathPt) => pts.map((q, k) => (k === i ? p : q))

/** Moves a point and its handles. */
export function shiftPoint(pts: PathPt[], i: number, to: Pt): PathPt[] {
  const p = pts[i], by = (q: Pt): Pt => ({ x: q.x + to.x - p.x, y: q.y + to.y - p.y })
  return swap(pts, i, { ...by(p), ...(p.in ? { in: by(p.in) } : {}), ...(p.out ? { out: by(p.out) } : {}) })
}

/** Whether the curve passes a point without a kink. */
export function isSmooth(p: PathPt): boolean {
  if (!p.in || !p.out) return false
  const a = { x: p.x - p.in.x, y: p.y - p.in.y }, b = { x: p.out.x - p.x, y: p.out.y - p.y }, size = Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y)
  return size > 0 && (a.x * b.x + a.y * b.y) / size > 0.9998
}

/** Moves a handle. The one across a smooth point turns with it, unless `free`. */
export function shiftHandle(pts: PathPt[], i: number, which: 'in' | 'out', to: Pt, free: boolean): PathPt[] {
  const p = pts[i], other = which === 'in' ? 'out' : 'in', q = p[other], next: PathPt = { ...p, [which]: to }
  if (q && !free && isSmooth(p)) {
    const own = dist(to, p), was = dist(p[which]!, p), far = dist(q, p)
    // Handles of equal length stay equal; others keep the length they were given.
    const k = own ? (Math.abs(was - far) < was * 0.01 ? 1 : far / own) : 0, m = mirror(to, p)
    if (k) next[other] = { x: p.x + (m.x - p.x) * k, y: p.y + (m.y - p.y) * k }
  }
  return swap(pts, i, next)
}

/** Adds a point on a piece without changing the line. The new point has index `i + 1`. */
export function insertPoint(pts: PathPt[], closed: boolean, i: number, t: number): PathPt[] {
  const [p, q] = splitSeg(pathSegs(pts, closed)[i], t), j = (i + 1) % pts.length, curved = !!p.c1
  const out = pts.map((x, k): PathPt => (curved && k === i ? { ...x, out: p.c1 } : x)).map((x, k): PathPt => (curved && k === j ? { ...x, in: q.c2 } : x))
  return out.toSpliced(i + 1, 0, { ...p.b, ...(curved ? { in: p.c2, out: q.c1 } : {}) })
}

/** A point with handles along the line between its neighbours, so the curve flows through it. */
function flowing(pts: PathPt[], i: number, closed: boolean): PathPt {
  const p = pts[i], prev = pts[i - 1] ?? (closed ? pts.at(-1)! : p), next = pts[i + 1] ?? (closed ? pts[0] : p)
  const d = { x: next.x - prev.x, y: next.y - prev.y }, len = Math.hypot(d.x, d.y)
  if (!len) return p
  const at = (k: number): Pt => ({ x: p.x + (d.x / len) * k, y: p.y + (d.y / len) * k })
  return { x: p.x, y: p.y, ...(prev !== p ? { in: at(-dist(prev, p) / 3) } : {}), ...(next !== p ? { out: at(dist(next, p) / 3) } : {}) }
}
/** Makes a corner smooth or the other way round. */
export const togglePoint = (pts: PathPt[], i: number, closed: boolean): PathPt[] => swap(pts, i, pts[i].in || pts[i].out ? { x: pts[i].x, y: pts[i].y } : flowing(pts, i, closed))

/** One flowing line through all points. Those that were given handles keep them. */
export const smoothed = (pts: PathPt[], closed: boolean): PathPt[] => (pts.length < 3 ? pts : pts.map((p, i) => (p.in || p.out ? p : flowing(pts, i, closed))))
/** Takes the handles off, which leaves straight pieces. */
export const straightened = (pts: PathPt[]): PathPt[] => pts.map(({ x, y }) => ({ x, y }))

/** Bends a piece so that the point at `t` on it comes to `to`. Smooth points at its ends stay smooth, unless `free`. */
export function bendPiece(pts: PathPt[], closed: boolean, i: number, t: number, to: Pt, free: boolean): PathPt[] {
  const s = pathSegs(pts, closed)[i], j = (i + 1) % pts.length, from = pointOn(s, t), k = 1 / (3 * t * (1 - t)), third = (n: number): Pt => ({ x: s.a.x + ((s.b.x - s.a.x) * n) / 3, y: s.a.y + ((s.b.y - s.a.y) * n) / 3 })
  const by = (p: Pt): Pt => ({ x: p.x + (to.x - from.x) * k, y: p.y + (to.y - from.y) * k }), curved = !!(s.c1 || s.c2)
  return shiftHandle(shiftHandle(pts, i, 'out', by(curved ? (s.c1 ?? s.a) : third(1)), free), j, 'in', by(curved ? (s.c2 ?? s.b) : third(2)), free)
}

/** The same shape as a path with points that can be edited. What a path cannot hold, its text, is left out. */
export function shapePath(e: ShapeEl): PathEl {
  const { type: _type, shape, radius, radii, text: _text, fontSize: _size, color: _color, align: _align, weight: _weight, lineHeight: _line, letterSpacing: _spacing, maxLines: _lines, spans: _spans, font: _font, strokeWidths: _widths, flipX, flipY, ...rest } = e
  // Rounded corners stay single points with a radius, unless each has its own.
  const segs = outlineSegs(shape, e.w, e.h, 0, radii).filter((s) => dist(s.a, s.b) > 0.01)
  const at = (p: Pt): Pt => ({ x: e.x + (flipX ? e.w - p.x : p.x), y: e.y + (flipY ? e.h - p.y : p.y) })
  const pts = segs.map((s, i): PathPt => { const c = segs.at(i - 1)!.c2; return { ...at(s.a), ...(c ? { in: at(c) } : {}), ...(s.c1 ? { out: at(s.c1) } : {}) } })
  return fitPath<PathEl>({ ...rest, type: 'path', points: [], closed: true, ...(radius && !radii && hasCorners(shape) ? { radius } : {}) }, pts)
}

const toLocal = (e: PathEl, p: Pt) => rotate(p, center(e), -e.rotation)
const toBoard = (e: PathEl, p: Pt) => rotate(p, center(e), e.rotation)
/** The points of a path where they are on the board. Points of all its outlines are counted through, which is how a point is named everywhere. */
export const boardPoints = (e: PathEl): PathPt[] =>
  pathRings(e).flat().map((p) => ({ ...toBoard(e, p), ...(p.in ? { in: toBoard(e, p.in) } : {}), ...(p.out ? { out: toBoard(e, p.out) } : {}) }))

/** The outline that holds the point with this number, and how to give that outline other points. */
function ringOf(e: PathEl, i: number) {
  const rings = pathRings(e)
  let ring = 0, k = i
  while (ring < rings.length - 1 && k >= rings[ring].length) k -= rings[ring++].length
  return { pts: rings[ring], k, others: rings.length - 1, put: (pts: PathPt[] | null) => fitRings(e, pts ? rings.with(ring, pts) : rings.toSpliced(ring, 1)) }
}
/** Whether a path has a point with this number, in any of its outlines. */
export const pointAt = (e: PathEl, i: number): PathPt | undefined => [e.points, ...(e.subpaths ?? [])].flat()[i]

export type Target = { kind: 'point' | 'in' | 'out' | 'piece'; i: number }
/** Reads the `data-handle` of something in the point editor. */
export function readTarget(handle?: string | null): Target | null {
  const m = /^(point|in|out|piece):(\d+)$/.exec(handle ?? '')
  return m && { kind: m[1] as Target['kind'], i: Number(m[2]) }
}

interface Keys { shiftKey: boolean; altKey: boolean }
export interface PointDrag {
  /** Where the dragged thing is before it moves. */
  from: Pt
  /** The point it belongs to. A piece has none. */
  point?: number
  /** Points of the path that the dragged one can line up with. */
  others: Pt[]
  /** The path when it is only clicked, if that changes it, and the point that adds. */
  tap?: { path: PathEl; point: number }
  to: (p: Pt, keys: Keys) => PathEl
}

/** Starts dragging a point, a handle or a piece of a path, which bends. A click on a piece adds a point. All positions are on the board. */
export function dragTarget(e: PathEl, { kind, i: n }: Target, at: Pt): PointDrag | null {
  const { pts, k: i, put } = ringOf(e, n), local = (p: Pt) => toLocal(e, p)
  if (kind === 'piece') {
    const segs = pathSegs(pts, e.closed)
    if (!segs[i]) return null
    const { t } = nearestOn([segs[i]], local(at)), more = put(insertPoint(pts, e.closed, i, Math.max(0.02, Math.min(0.98, t))))
    // Close to an end the handles would have to go very far.
    const u = Math.max(0.2, Math.min(0.8, t))
    return { from: toBoard(e, pointOn(segs[i], u)), others: [], tap: { path: more, point: n + 1 }, to: (q, keys) => put(bendPiece(pts, e.closed, i, u, local(q), keys.altKey)) }
  }
  const p = pts[i]
  if (!p) return null
  const others = boardPoints(e).filter((_, k) => k !== n).map(({ x, y }) => ({ x, y })), from = toBoard(e, kind === 'point' ? p : (p[kind] ?? p)), anchor = toBoard(e, p)
  if (kind === 'point') return { from, point: n, others, to: (q, keys) => put(shiftPoint(pts, i, local(keys.shiftKey ? angleStep(anchor, q) : q))) }
  return { from, point: n, others: [], to: (q, keys) => put(shiftHandle(pts, i, kind, local(keys.shiftKey ? angleStep(anchor, q) : q), keys.altKey)) }
}

const pathOf = (board: Board, id: string) => { const e = board.get().elements.find((x) => x.id === id); return e?.type === 'path' && !e.locked ? e : null }

/** Starts editing the points of a path, or of a shape, which becomes a path. */
export function editPoints(board: Board, e: El) {
  if (e.locked || (e.type === 'shape' && !board.toPath([e.id]).length)) return
  board.set({ tool: 'select', selection: [e.id], editing: { id: e.id, mode: 'points' } })
}
export function toggleAt(board: Board, id: string, i: number) {
  const e = pathOf(board, id)
  if (!e || !pointAt(e, i)) return
  const { pts, k, put } = ringOf(e, i)
  board.patch([id], () => put(togglePoint(pts, k, e.closed)))
}
export function removeAt(board: Board, id: string, i: number) {
  const e = pathOf(board, id)
  if (!e || !pointAt(e, i)) return
  const { pts, k, others, put } = ringOf(e, i)
  // A single point draws nothing, so an outline goes with its second to last one, and the path with its last outline.
  if (pts.length <= 2 && !others) return board.remove()
  board.patch([id], () => put(pts.length <= 2 ? null : pts.toSpliced(k, 1)))
  board.set({ editing: { id, mode: 'points' } })
}
export function nudgeAt(board: Board, id: string, i: number, dx: number, dy: number) {
  const e = pathOf(board, id), p = e && boardPoints(e)[i]
  if (!e || !p) return
  const { pts, k, put } = ringOf(e, i)
  board.patch([id], () => put(shiftPoint(pts, k, toLocal(e, { x: p.x + dx, y: p.y + dy }))), `point-${id}-${i}`)
}

/** Handles pulled out of a new point. With `free` the one behind it stays as it is. */
export function pullHandles(pts: PathPt[], i: number, to: Pt, free: boolean): PathPt[] {
  const p = pts[i]
  return swap(pts, i, { ...p, out: to, ...(free ? {} : { in: mirror(to, p) }) })
}

/** How the path being drawn will look. */
export const penStyle = ({ fill, stroke, strokeWidth, dash, opacity }: Style) => ({ fill, stroke, strokeWidth: strokeWidth || 2, dash, opacity })

/** Puts the path being drawn on the board as one undo step. A single point is dropped. */
export function finishPen(board: Board, closed = false) {
  const { pen, style, penCurved } = board.get()
  if (!pen) return
  board.set({ pen: null, guides: [] })
  const pts = pen.points.filter((p, i) => { const q = pen.points[i - 1]; return !q || p.x !== q.x || p.y !== q.y || p.in || q.out })
  if (pts.length < 2) return
  board.add([fitPath<PathEl>({ id: uid(), type: 'path', x: 0, y: 0, w: 0, h: 0, rotation: 0, points: [], closed, ...penStyle(style) }, penCurved ? smoothed(pts, closed) : pts)])
}
