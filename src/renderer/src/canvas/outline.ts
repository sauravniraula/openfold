import { segsBox, type Seg } from './curves'
import type { Box, Corners, Pt, ShapeKind } from './model'

/** Outlines of the shapes inside a box of the given size. The screen, exports, hit testing and anchors all use these. */

const TAU = Math.PI * 2
/** Corners as fractions of the box. */
const CORNERS: Partial<Record<ShapeKind, [number, number][]>> = {
  diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  triangle: [[0.5, 0], [1, 1], [0, 1]],
  'right-triangle': [[0, 0], [1, 1], [0, 1]],
  pentagon: [[0.5, 0], [1, 0.382], [0.809, 1], [0.191, 1], [0, 0.382]],
  hexagon: [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]],
  octagon: [[0.2929, 0], [0.7071, 0], [1, 0.2929], [1, 0.7071], [0.7071, 1], [0.2929, 1], [0, 0.7071], [0, 0.2929]],
  parallelogram: [[0.25, 0], [1, 0], [0.75, 1], [0, 1]],
  trapezoid: [[0.2, 0], [0.8, 0], [1, 1], [0, 1]],
  cross: [[1 / 3, 0], [2 / 3, 0], [2 / 3, 1 / 3], [1, 1 / 3], [1, 2 / 3], [2 / 3, 2 / 3], [2 / 3, 1], [1 / 3, 1], [1 / 3, 2 / 3], [0, 2 / 3], [0, 1 / 3], [1 / 3, 1 / 3]]
}

/** Corners of shapes with straight sides. */
export function shapePoints(kind: ShapeKind, w: number, h: number): Pt[] {
  const corners = CORNERS[kind]
  if (corners) return corners.map(([x, y]) => ({ x: x * w, y: y * h }))
  if (kind === 'block-arrow') {
    // The head keeps its proportions when the arrow gets longer.
    const neck = w - Math.min(w / 2, h * 0.6)
    return [[0, 0.25 * h], [neck, 0.25 * h], [neck, 0], [w, h / 2], [neck, h], [neck, 0.75 * h], [0, 0.75 * h]].map(([x, y]) => ({ x, y }))
  }
  return Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? 0.4 : 1, a = (Math.PI / 5) * i - Math.PI / 2
    return { x: w / 2 + (Math.cos(a) * r * w) / 2, y: h / 2 + (Math.sin(a) * r * h) / 2 }
  })
}

type Num4 = [number, number, number, number]
const scaled = (segs: Seg[], w: number, h: number): Seg[] => {
  const at = (p: Pt) => ({ x: p.x * w, y: p.y * h })
  return segs.map((s) => ({ a: at(s.a), c1: s.c1 && at(s.c1), c2: s.c2 && at(s.c2), b: at(s.b) }))
}

const HEART: Seg[] = (() => {
  const half: [Num4, Num4][] = [[[0.5, 1, 0.42, 0.93], [0, 0.66, 0, 0.3]], [[0, 0.3, 0, 0.12], [0.12, 0, 0.27, 0]], [[0.27, 0, 0.37, 0], [0.46, 0.06, 0.5, 0.18]]]
  const left = half.map(([[ax, ay, c1x, c1y], [c2x, c2y, bx, by]]): Seg => ({ a: { x: ax, y: ay }, c1: { x: c1x, y: c1y }, c2: { x: c2x, y: c2y }, b: { x: bx, y: by } }))
  const flip = (p: Pt) => ({ x: 1 - p.x, y: p.y })
  return [...left, ...left.toReversed().map((s): Seg => ({ a: flip(s.b), c1: flip(s.c2!), c2: flip(s.c1!), b: flip(s.a) }))]
})()

/** Puffs between points around the rim, stretched so that they touch every side of the box. */
const CLOUD: Seg[] = (() => {
  const rim: [number, number][] = [[0.14, 0.62], [0.2, 0.33], [0.46, 0.2], [0.76, 0.3], [0.88, 0.6], [0.72, 0.84], [0.45, 0.88], [0.22, 0.84]]
  const segs = rim.map(([ax, ay], i): Seg => {
    const [bx, by] = rim[(i + 1) % rim.length], out = 0.62, nx = (by - ay) * out, ny = (ax - bx) * out
    return { a: { x: ax, y: ay }, c1: { x: ax + nx, y: ay + ny }, c2: { x: bx + nx, y: by + ny }, b: { x: bx, y: by } }
  })
  const box = segsBox(segs), at = (p: Pt) => ({ x: (p.x - box.x) / box.w, y: (p.y - box.y) / box.h })
  return segs.map((s) => ({ a: at(s.a), c1: at(s.c1!), c2: at(s.c2!), b: at(s.b) }))
})()

/** Distance of control points that makes a cubic look like a quarter of an ellipse. */
const ROUND = 0.5523
/** Height of the lid of a cylinder above its middle. */
const lid = (w: number, h: number) => Math.min(h / 5, w / 6)
/** Share of a speech bubble above its tail. */
const BUBBLE = 0.78

/** A quarter turn from `a` to `b` that leaves `a` horizontally or vertically. */
const quarter = (a: Pt, b: Pt, across: boolean): Seg => {
  const k = across ? { x: b.x, y: a.y } : { x: a.x, y: b.y }, to = (p: Pt) => ({ x: p.x + (k.x - p.x) * ROUND, y: p.y + (k.y - p.y) * ROUND })
  return { a, c1: to(a), c2: to(b), b }
}

function cylinder(w: number, h: number): Seg[] {
  const r = lid(w, h), l = { x: 0, y: r }, t = { x: w / 2, y: 0 }, right = { x: w, y: r }, rd = { x: w, y: h - r }, d = { x: w / 2, y: h }, ld = { x: 0, y: h - r }
  return [quarter(l, t, false), quarter(t, right, true), { a: right, b: rd }, quarter(rd, d, false), quarter(d, ld, true), { a: ld, b: l }]
}
/** The front edge of a cylinder's lid, which is drawn but is not part of its outline. */
export function lidSegs(w: number, h: number): Seg[] {
  const r = lid(w, h), m = { x: w / 2, y: r * 2 }
  return [quarter({ x: 0, y: r }, m, false), quarter(m, { x: w, y: r }, true)]
}

function bubble(w: number, h: number): Seg[] {
  const d = h * BUBBLE, r = Math.min(w, d) * 0.2, p = (x: number, y: number): Pt => ({ x, y })
  const pts = [p(r, 0), p(w - r, 0), p(w, r), p(w, d - r), p(w - r, d), p(w * 0.45, d), p(w * 0.2, h), p(w * 0.22, d), p(Math.min(r, w * 0.22), d), p(0, d - r), p(0, r)]
  const round = new Map([[1, true], [3, false], [8, true], [10, false]])
  return pts.map((a, i) => { const b = pts[(i + 1) % pts.length], turn = round.get(i); return turn === undefined ? { a, b } : quarter(a, b, turn) })
}

export const isCurved = (kind: ShapeKind) => kind === 'cylinder' || kind === 'cloud' || kind === 'heart' || kind === 'speech-bubble'

/** Rounds the corners where two straight pieces meet. Each takes at most half of a piece, so neighbours never overlap. */
export function roundSegs(segs: Seg[], closed: boolean, radius = 0): Seg[] {
  if (!(radius > 0) || segs.length < 2) return segs
  const straight = (s?: Seg) => !!s && !s.c1 && !s.c2, len = segs.map((s) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y))
  const along = (p: Pt, q: Pt, d: number, l: number): Pt => ({ x: p.x + ((q.x - p.x) * d) / l, y: p.y + ((q.y - p.y) * d) / l })
  /** The corner at the end of piece `i`: how much of both pieces it takes, and how far its handles reach. */
  const corner = segs.map((s, i) => {
    const j = (i + 1) % segs.length, next = segs[j]
    if ((!closed && !j) || !straight(s) || !straight(next) || !len[i] || !len[j]) return null
    const cos = ((s.a.x - s.b.x) * (next.b.x - next.a.x) + (s.a.y - s.b.y) * (next.b.y - next.a.y)) / (len[i] * len[j]), angle = Math.acos(Math.max(-1, Math.min(1, cos)))
    // Nothing to round where the line goes straight on or turns back.
    if (angle < 0.01 || angle > Math.PI - 0.01) return null
    const cut = Math.min(radius / Math.tan(angle / 2), len[i] / 2, len[j] / 2)
    return { cut, reach: (4 / 3) * Math.tan((Math.PI - angle) / 4) * cut * Math.tan(angle / 2) }
  })
  return segs.flatMap((s, i) => {
    const before = corner.at(i - 1), after = corner[i], next = segs[(i + 1) % segs.length]
    if (!straight(s) || (!before && !after)) return [s]
    const a = before ? along(s.a, s.b, before.cut, len[i]) : s.a, b = after ? along(s.b, s.a, after.cut, len[i]) : s.b, piece: Seg[] = Math.hypot(b.x - a.x, b.y - a.y) > 1e-6 ? [{ a, b }] : []
    if (!after) return piece
    const to = along(next.a, next.b, after.cut, len[(i + 1) % segs.length])
    return [...piece, { a: b, c1: along(b, s.b, after.reach, after.cut), c2: along(to, next.a, after.reach, after.cut), b: to }]
  })
}

/** Corner radii that fit the box. Too large ones shrink together, as in CSS. */
export function cornerRadii({ w, h, radius = 0, radii }: { w: number; h: number; radius?: number; radii?: Corners }): Corners {
  if (!radii) { const r = Math.max(0, Math.min(radius || 0, w / 2, h / 2)); return [r, r, r, r] }
  const [a, b, c, d] = radii, k = Math.min(1, ...([[w, a + b], [h, b + c], [w, c + d], [h, d + a]]).map(([side, sum]) => (sum > 0 ? side / sum : 1)))
  return [a * k, b * k, c * k, d * k]
}
export function boxSegs(w: number, h: number, [tl, tr, br, bl]: Corners): Seg[] {
  const p = (x: number, y: number): Pt => ({ x, y }), segs: Seg[] = []
  const side = (a: Pt, b: Pt) => { if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-6) segs.push({ a, b }) }
  side(p(tl, 0), p(w - tr, 0)); if (tr) segs.push(quarter(p(w - tr, 0), p(w, tr), true))
  side(p(w, tr), p(w, h - br)); if (br) segs.push(quarter(p(w, h - br), p(w - br, h), false))
  side(p(w - br, h), p(bl, h)); if (bl) segs.push(quarter(p(bl, h), p(0, h - bl), true))
  side(p(0, h - bl), p(0, tl)); if (tl) segs.push(quarter(p(0, tl), p(tl, 0), false))
  return segs
}

/** Shapes made of straight sides, whose corners can be rounded. */
export const hasCorners = (kind: ShapeKind) => kind !== 'ellipse' && !isCurved(kind)

/** The closed outline of any shape but a rectangle or ellipse, which SVG and hit testing handle exactly. */
export function shapeSegs(kind: ShapeKind, w: number, h: number, radius = 0): Seg[] {
  if (kind === 'heart') return scaled(HEART, w, h)
  if (kind === 'cloud') return scaled(CLOUD, w, h)
  if (kind === 'cylinder') return cylinder(w, h)
  if (kind === 'speech-bubble') return bubble(w, h)
  const pts = shapePoints(kind, w, h)
  return roundSegs(pts.map((a, i) => ({ a, b: pts[(i + 1) % pts.length] })), true, radius)
}

/** The closed outline of any shape, rectangles and ellipses included. */
export function outlineSegs(kind: ShapeKind, w: number, h: number, radius = 0, radii?: Corners): Seg[] {
  const p = (x: number, y: number): Pt => ({ x, y })
  if (kind === 'ellipse') {
    const t = p(w / 2, 0), r = p(w, h / 2), b = p(w / 2, h), l = p(0, h / 2)
    return [quarter(t, r, true), quarter(r, b, false), quarter(b, l, true), quarter(l, t, false)]
  }
  return kind === 'rect' ? boxSegs(w, h, cornerRadii({ w, h, radius, radii })) : shapeSegs(kind, w, h, radius)
}

/** The part of a shape that text is centred in. */
export function textArea(kind: ShapeKind, w: number, h: number): Box {
  if (kind === 'speech-bubble') return { x: 0, y: 0, w, h: h * BUBBLE }
  if (kind === 'cylinder') { const r = lid(w, h); return { x: 0, y: r * 2, w, h: h - r * 2 } }
  if (kind === 'right-triangle') return { x: 0, y: h * 0.4, w: w * 0.6, h: h * 0.6 }
  return { x: 0, y: 0, w, h }
}

export const angleStep = (from: Pt, to: Pt, steps = 24): Pt => {
  const len = Math.hypot(to.x - from.x, to.y - from.y), t = (Math.round((Math.atan2(to.y - from.y, to.x - from.x) / TAU) * steps) / steps) * TAU
  return { x: from.x + Math.cos(t) * len, y: from.y + Math.sin(t) * len }
}
