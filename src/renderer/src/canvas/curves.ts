import type { Box, PathPt, Pt } from './model'

/** One piece of an outline: a straight line, or a cubic curve when it has control points. */
export interface Seg { a: Pt; b: Pt; c1?: Pt; c2?: Pt }

const mix = (p: Pt, q: Pt, t: number): Pt => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t })
const gap = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y)
const ctrl = (s: Seg): [Pt, Pt] => [s.c1 ?? s.a, s.c2 ?? s.b]

export function pointOn(s: Seg, t: number): Pt {
  if (!s.c1 && !s.c2) return mix(s.a, s.b, t)
  const [c1, c2] = ctrl(s), u = 1 - t, k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return { x: k[0] * s.a.x + k[1] * c1.x + k[2] * c2.x + k[3] * s.b.x, y: k[0] * s.a.y + k[1] * c1.y + k[2] * c2.y + k[3] * s.b.y }
}

/** Two pieces that together draw exactly the same line. */
export function splitSeg(s: Seg, t: number): [Seg, Seg] {
  if (!s.c1 && !s.c2) { const m = mix(s.a, s.b, t); return [{ a: s.a, b: m }, { a: m, b: s.b }] }
  const [c1, c2] = ctrl(s), p = mix(s.a, c1, t), q = mix(c1, c2, t), r = mix(c2, s.b, t), pq = mix(p, q, t), qr = mix(q, r, t), m = mix(pq, qr, t)
  return [{ a: s.a, c1: p, c2: pq, b: m }, { a: m, c1: qr, c2: r, b: s.b }]
}

/** Outlines are flattened this finely, in board units: invisible even at the highest zoom. */
const FLAT = 0.03

/** Points along connected pieces, starting with the first point. */
export function flatten(segs: Seg[]): Pt[] {
  if (!segs.length) return []
  const out = [segs[0].a]
  for (const s of segs) {
    if (s.c1 || s.c2) {
      const [c1, c2] = ctrl(s)
      const bulge = Math.max(Math.hypot(s.a.x - 2 * c1.x + c2.x, s.a.y - 2 * c1.y + c2.y), Math.hypot(c1.x - 2 * c2.x + s.b.x, c1.y - 2 * c2.y + s.b.y))
      const n = Math.min(64, Math.ceil(Math.sqrt((0.75 * bulge) / FLAT)) || 1)
      for (let i = 1; i < n; i++) out.push(pointOn(s, i / n))
    }
    out.push(s.b)
  }
  return out
}

/** The exact box around the pieces, curves included. */
export function segsBox(segs: Seg[]): Box {
  const lo = { x: Infinity, y: Infinity }, hi = { x: -Infinity, y: -Infinity }
  const add = (axis: 'x' | 'y', v: number) => { lo[axis] = Math.min(lo[axis], v); hi[axis] = Math.max(hi[axis], v) }
  for (const s of segs) for (const axis of ['x', 'y'] as const) {
    const p0 = s.a[axis], p3 = s.b[axis]
    add(axis, p0); add(axis, p3)
    if (!s.c1 && !s.c2) continue
    const p1 = ctrl(s)[0][axis], p2 = ctrl(s)[1][axis]
    if (Math.min(p1, p2) >= Math.min(p0, p3) && Math.max(p1, p2) <= Math.max(p0, p3)) continue
    // Where the derivative is zero.
    const a = p3 - 3 * p2 + 3 * p1 - p0, b = 2 * (p2 - 2 * p1 + p0), c = p1 - p0
    const flat = Math.abs(a) < 1e-9 * (Math.abs(b) + Math.abs(c)), d = Math.sqrt(Math.max(0, b * b - 4 * a * c))
    for (const t of flat ? [-c / b] : [(-b + d) / (2 * a), (-b - d) / (2 * a)]) if (t > 0 && t < 1) add(axis, pointOn(s, t)[axis])
  }
  return segs.length ? { x: lo.x, y: lo.y, w: hi.x - lo.x, h: hi.y - lo.y } : { x: 0, y: 0, w: 0, h: 0 }
}

export const pathLength = (pts: Pt[]) => pts.reduce((sum, p, i) => (i ? sum + gap(p, pts[i - 1]) : 0), 0)

/** Path data made only of M, L, C and Z, which every SVG reader draws the same way. */
export function segsPath(segs: Seg[], closed: boolean, num: (v: number) => string): string {
  if (!segs.length) return ''
  const at = (p: Pt) => `${num(p.x)} ${num(p.y)}`
  return `M${at(segs[0].a)}${segs.map((s) => (s.c1 || s.c2 ? `C${at(ctrl(s)[0])} ${at(ctrl(s)[1])} ${at(s.b)}` : `L${at(s.b)}`)).join('')}${closed ? 'Z' : ''}`
}

/** The pieces between the points of a freeform path. */
export function pathSegs(pts: PathPt[], closed: boolean): Seg[] {
  const out: Seg[] = []
  for (let i = 0; i < (closed ? pts.length : pts.length - 1); i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length], a = { x: p.x, y: p.y }, b = { x: q.x, y: q.y }
    out.push(p.out || q.in ? { a, c1: p.out ?? a, c2: q.in ?? b, b } : { a, b })
  }
  return out
}

/** The place on the pieces closest to a point. */
export function nearestOn(segs: Seg[], p: Pt): { i: number; t: number; point: Pt; dist: number } {
  let best = { i: 0, t: 0, point: segs[0]?.a ?? p, dist: Infinity }
  segs.forEach((s, i) => {
    let t = 0, dist = Infinity
    const look = (u: number) => { const d = gap(pointOn(s, u), p); if (d < dist) { t = u; dist = d } }
    if (s.c1 || s.c2) {
      for (let k = 0; k <= 32; k++) look(k / 32)
      // Then close in on the best of those.
      for (let step = 1 / 64; step > 1e-5; step /= 2) { const at = t; look(Math.max(0, at - step)); look(Math.min(1, at + step)) }
    } else {
      const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y, len = dx * dx + dy * dy
      look(len ? Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / len)) : 0)
    }
    if (dist < best.dist) best = { i, t, point: pointOn(s, t), dist }
  })
  return best
}
