import { pointOn, segsBox, splitSeg, type Seg } from './curves'
import { center, pathOutlines, rotate } from './geometry'
import type { El, PathPt, Pt } from './model'
import { boxSegs, cornerRadii, outlineSegs } from './outline'

/**
 * Union, difference, intersection and exclusion of areas with curved outlines.
 *
 * The outlines are cut into short straight edges, which are made to meet only at their ends. Each edge then knows what
 * is inside on both of its sides, and those between inside and outside are the new outline. An edge remembers which part
 * of which piece it came from, so in the end whole pieces are put back: curves stay curves and gain no points.
 */
export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude'
/** Closed outlines, each made of connected pieces. What they go around counts as inside, as in SVG (`nonzero`). */
export type Rings = Seg[][]

/** More edges than this take too long, so outlines are followed less closely, and in the end refused. */
const MAX_EDGES = 60_000
const MAX_ROUNDS = 40
export const TOO_MUCH = 'These shapes are too detailed to combine.'

const dist = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y)
const cross = (a: Pt, b: Pt, p: Pt) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
const curved = (s: Seg) => !!(s.c1 || s.c2)

/** Part of an original piece, from one parameter to another. Backwards when `from` is larger. */
interface Part { seg: number; from: number; to: number }
/** A straight edge between two corners, going round `area`. */
interface Raw extends Part { a: number; b: number; area: number; fresh: boolean }
/** An edge with everything that runs along it. */
interface Edge { a: number; b: number; turns: [area: number, count: number][]; parts: Part[] }
interface Step { a: number; b: number; parts: Part[] }

/** Points closer together than `eps` are one corner. */
function cornerSet(eps: number) {
  const pts: Pt[] = [], cells = new Map<string, number[]>()
  const cell = (v: number) => Math.floor(v / eps)
  return {
    pts,
    at(p: Pt): number {
      const cx = cell(p.x), cy = cell(p.y)
      let best = -1, least = eps
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const k of cells.get(`${cx + i},${cy + j}`) ?? []) {
        const d = dist(pts[k], p)
        if (d <= least) { least = d; best = k }
      }
      if (best >= 0) return best
      const key = `${cx},${cy}`, list = cells.get(key)
      if (list) list.push(pts.length)
      else cells.set(key, [pts.length])
      return pts.push({ x: p.x, y: p.y }) - 1
    }
  }
}

/** How many straight edges keep within `flat` of a piece. */
function edgesFor(s: Seg, flat: number): number {
  if (!curved(s)) return 1
  const c1 = s.c1 ?? s.a, c2 = s.c2 ?? s.b
  const bulge = Math.max(Math.hypot(s.a.x - 2 * c1.x + c2.x, s.a.y - 2 * c1.y + c2.y), Math.hypot(c1.x - 2 * c2.x + s.b.x, c1.y - 2 * c2.y + s.b.y))
  return Math.max(1, Math.ceil(Math.sqrt((0.75 * bulge) / flat)))
}

/** Where a point is along an edge, from 0 to 1, and how far beside it. */
function beside(a: Pt, b: Pt, p: Pt): { t: number; d: number } {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0
  return { t, d: Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) }
}

/** Cuts edges until they only meet at corners. Those that run along each other end up with the same corners. */
function untangle(edges: Raw[], corners: ReturnType<typeof cornerSet>, eps: number): Raw[] {
  const { pts } = corners
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const cuts = new Map<number, Set<number>>()
    let count = 0
    const cut = (i: number, v: number) => {
      const s = cuts.get(i)
      if (s) s.add(v); else cuts.set(i, new Set([v]))
      if (++count > MAX_EDGES * 4) throw new Error(TOO_MUCH)
    }
    const lo = edges.map((e) => Math.min(pts[e.a].x, pts[e.b].x)), hi = edges.map((e) => Math.max(pts[e.a].x, pts[e.b].x))
    const order = edges.map((_, i) => i).sort((i, j) => lo[i] - lo[j])
    for (let m = 0; m < order.length; m++) {
      const i = order[m], e = edges[i], a = pts[e.a], b = pts[e.b], top = Math.min(a.y, b.y) - eps, bottom = Math.max(a.y, b.y) + eps
      for (let n = m + 1; n < order.length && lo[order[n]] <= hi[i] + eps; n++) {
        const j = order[n], f = edges[j]
        if (!e.fresh && !f.fresh) continue
        const c = pts[f.a], d = pts[f.b]
        if (Math.max(c.y, d.y) < top || Math.min(c.y, d.y) > bottom) continue
        let touched = false
        for (const v of [f.a, f.b]) if (v !== e.a && v !== e.b && beside(a, b, pts[v]).d <= eps) { cut(i, v); touched = true }
        for (const v of [e.a, e.b]) if (v !== f.a && v !== f.b && beside(c, d, pts[v]).d <= eps) { cut(j, v); touched = true }
        if (touched || e.a === f.a || e.a === f.b || e.b === f.a || e.b === f.b) continue
        const p = cross(c, d, a), q = cross(c, d, b), r = cross(a, b, c), s = cross(a, b, d)
        if (p > 0 === q > 0 || r > 0 === s > 0 || p === q) continue
        const t = p / (p - q), v = corners.at({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
        if (v !== e.a && v !== e.b) cut(i, v)
        if (v !== f.a && v !== f.b) cut(j, v)
      }
    }
    if (!cuts.size) break
    edges = edges.flatMap((e, i): Raw[] => {
      const at = cuts.get(i)
      if (!at) return e.fresh ? [{ ...e, fresh: false }] : [e]
      const stops = [...at].map((v) => ({ v, t: beside(pts[e.a], pts[e.b], pts[v]).t })).sort((p, q) => p.t - q.t)
      const out: Raw[] = []
      let { a, from } = e
      for (const { v, t } of [...stops, { v: e.b, t: 1 }]) {
        const to = e.from + (e.to - e.from) * t
        if (v !== a) out.push({ ...e, a, b: v, from, to, fresh: true })
        a = v; from = to
      }
      return out
    })
    if (edges.length > MAX_EDGES * 4) throw new Error(TOO_MUCH)
  }
  return edges
}

/** One edge for all that run between the same two corners. */
function stacked(raw: Raw[]): Edge[] {
  const byEnds = new Map<string, Edge>()
  for (const r of raw) {
    const ahead = r.a < r.b, a = ahead ? r.a : r.b, b = ahead ? r.b : r.a, key = `${a},${b}`
    let e = byEnds.get(key)
    if (!e) byEnds.set(key, (e = { a, b, turns: [], parts: [] }))
    const turn = e.turns.find(([area]) => area === r.area)
    if (turn) turn[1] += ahead ? 1 : -1
    else e.turns.push([r.area, ahead ? 1 : -1])
    e.parts.push({ seg: r.seg, from: ahead ? r.from : r.to, to: ahead ? r.to : r.from })
  }
  return [...byEnds.values()]
}

/** The edges between inside and outside, with the inside on their right as seen on screen. */
function borders(edges: Edge[], pts: Pt[], areas: number, inside: (turns: Int32Array) => boolean): Step[] {
  const live = edges.filter((e) => e.turns.some(([, n]) => n)), out: Step[] = []
  if (!live.length) return out
  const size = Math.max(1, Math.min(1024, Math.ceil(live.length / 4)))
  /** Edges by the bands of the board they pass through, so that a ray only meets those in its own band. */
  const bands = (axis: 'x' | 'y') => {
    let lo = Infinity, hi = -Infinity
    for (const e of live) for (const v of [pts[e.a][axis], pts[e.b][axis]]) { lo = Math.min(lo, v); hi = Math.max(hi, v) }
    const step = (hi - lo) / size || 1, band = (v: number) => Math.max(0, Math.min(size - 1, Math.floor((v - lo) / step))), list: Edge[][] = Array.from({ length: size }, () => [])
    for (const e of live) { const p = band(pts[e.a][axis]), q = band(pts[e.b][axis]); for (let i = Math.min(p, q); i <= Math.max(p, q); i++) list[i].push(e) }
    return (v: number) => list[band(v)]
  }
  const rows = bands('y'), columns = bands('x'), near = new Int32Array(areas), far = new Int32Array(areas)
  for (const e of live) {
    const a = pts[e.a], b = pts[e.b], m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    // The ray goes to the right, or down when the edge itself is closer to horizontal.
    const upright = Math.abs(b.y - a.y) >= Math.abs(b.x - a.x)
    far.fill(0)
    for (const o of upright ? rows(m.y) : columns(m.x)) {
      if (o === e) continue
      const c = pts[o.a], d = pts[o.b]
      let way = 0
      if (upright) { if (c.y > m.y !== d.y > m.y && m.x < c.x + ((m.y - c.y) * (d.x - c.x)) / (d.y - c.y)) way = d.y > c.y ? 1 : -1 }
      else if (c.x > m.x !== d.x > m.x && m.y < c.y + ((m.x - c.x) * (d.y - c.y)) / (d.x - c.x)) way = d.x > c.x ? -1 : 1
      if (way) for (const [area, n] of o.turns) far[area] += way * n
    }
    near.set(far)
    const way = upright ? (b.y > a.y ? 1 : -1) : b.x > a.x ? -1 : 1
    for (const [area, n] of e.turns) near[area] += way * n
    const here = inside(near)
    if (here === inside(far)) continue
    // `near` is where the ray would come from, left of or above the edge.
    if (here === way > 0) out.push({ a: e.a, b: e.b, parts: e.parts })
    else out.push({ a: e.b, b: e.a, parts: e.parts.map((p) => ({ seg: p.seg, from: p.to, to: p.from })) })
  }
  return out
}

/** Joins edges into closed outlines. Where several meet in a corner, areas that only touch there stay apart. */
function trace(steps: Step[], pts: Pt[]): Step[][] {
  const from = new Map<number, Step[]>(), used = new Set<Step>(), rings: Step[][] = []
  for (const s of steps) { const list = from.get(s.a); if (list) list.push(s); else from.set(s.a, [s]) }
  const angle = (s: Step) => Math.atan2(pts[s.b].y - pts[s.a].y, pts[s.b].x - pts[s.a].x)
  for (const start of steps) {
    if (used.has(start)) continue
    const ring: Step[] = []
    let s: Step | undefined = start
    do {
      used.add(s)
      ring.push(s)
      const was = angle(s), turn = (o: Step) => { let t = angle(o) - was; while (t <= -Math.PI) t += Math.PI * 2; while (t > Math.PI) t -= Math.PI * 2; return t }
      s = from.get(s.b)?.filter((o) => o === start || !used.has(o)).reduce<Step | undefined>((best, o) => (!best || turn(o) > turn(best) ? o : best), undefined)
    } while (s && s !== start)
    // What does not come back to its start is a stray sliver.
    if (s) rings.push(ring)
  }
  return rings
}

/** Whether `q` goes on along the same piece where `p` stops. */
const goesOn = (p: Part, q: Part) => p.seg === q.seg && p.from < p.to === q.from < q.to && Math.abs(q.from - p.to) < 0.02

/** The parameter close to `t` where a piece comes closest to a corner. Where the piece slows down, the one from its edges can be well off. */
function settle(s: Seg, t: number, p: Pt): number {
  let least = dist(pointOn(s, t), p)
  for (let step = 1 / 64; step > 1e-9 && least > 1e-9; step /= 2) for (const u of [t - step, t + step]) {
    const d = u >= 0 && u <= 1 ? dist(pointOn(s, u), p) : Infinity
    if (d < least) { least = d; t = u }
  }
  return t
}

/** A part of a piece, moved very slightly so that it ends exactly at the given points. */
function partOf(s: Seg, part: Part, a: Pt, b: Pt): Seg {
  if (!curved(s)) return { a, b }
  const from = settle(s, part.from, a), to = settle(s, part.to, b)
  return from < to === part.from < part.to ? between(s, from, to, a, b) : { a, b }
}
function between(s: Seg, from: number, to: number, a: Pt, b: Pt): Seg {
  const lo = Math.max(0, Math.min(from, to)), hi = Math.min(1, Math.max(from, to))
  let part = s
  if (hi < 1 - 1e-9) part = splitSeg(part, hi)[0]
  if (lo > 1e-9) part = splitSeg(part, lo / hi)[1]
  const [p, c1, c2, q] = [part.a, part.c1 ?? part.a, part.c2 ?? part.b, part.b], by = (c: Pt, was: Pt, now: Pt): Pt => ({ x: c.x + now.x - was.x, y: c.y + now.y - was.y })
  return from <= to ? { a, c1: by(c1, p, a), c2: by(c2, q, b), b } : { a, c1: by(c2, q, a), c2: by(c1, p, b), b }
}

/** Puts the original pieces back in place of the edges cut from them. */
function restore(ring: Step[], segs: Seg[], pts: Pt[], eps: number): Seg[] {
  const n = ring.length, before = (i: number) => ring[(i + n - 1) % n]
  // Starting in the middle of a piece would leave a point there.
  let start = ring.findIndex((s, i) => !s.parts.some((q) => before(i).parts.some((p) => goesOn(p, q))))
  if (start < 0) start = Math.max(0, ring.findIndex((s, i) => s.parts.some((q) => !before(i).parts.some((p) => goesOn(p, q)))))
  const out: Seg[] = []
  for (let at = 0; at < n;) {
    const first = ring[(start + at) % n]
    let best = { count: 0, part: first.parts[0] }
    for (const p of first.parts) {
      let count = 1, last = p
      for (; at + count < n; count++) { const next = ring[(start + at + count) % n].parts.find((q) => goesOn(last, q)); if (!next) break; last = next }
      if (count > best.count) best = { count, part: { seg: p.seg, from: p.from, to: last.to } }
    }
    out.push(partOf(segs[best.part.seg], best.part, pts[first.a], pts[ring[(start + at + best.count - 1) % n].b]))
    at += best.count
  }
  return straightRuns(out, eps)
}

/** One line for several that follow each other in the same direction. */
function straightRuns(ring: Seg[], eps: number): Seg[] {
  const bends = (s: Seg, t: Seg, skipped: Pt[]) => curved(s) || curved(t) || (t.b.x - t.a.x) * (s.b.x - s.a.x) + (t.b.y - t.a.y) * (s.b.y - s.a.y) <= 0 || [...skipped, s.b].some((p) => beside(s.a, t.b, p).d > eps)
  const start = Math.max(0, ring.findIndex((s, i) => bends(ring.at(i - 1)!, s, []))), out: Seg[] = []
  let skipped: Pt[] = []
  for (let i = 0; i < ring.length; i++) {
    const s = ring[(start + i) % ring.length], last = out.at(-1)
    if (last && !bends(last, s, skipped)) { skipped.push(last.b); out[out.length - 1] = { a: last.a, b: s.b } } else { skipped = []; out.push(s) }
  }
  return out
}

/** Twice the area an outline surrounds: positive when it runs clockwise on screen. */
const areaOf = (pts: Pt[]) => pts.reduce((sum, p, i) => { const q = pts[(i + 1) % pts.length], o = pts[0]; return sum + (p.x - o.x) * (q.y - o.y) - (q.x - o.x) * (p.y - o.y) }, 0)
/** The exact area of a closed outline, curves included. Positive when it runs clockwise on screen. */
export function ringArea(ring: Seg[]): number {
  const o = ring[0]?.a
  return ring.reduce((sum, s) => {
    const [p, q, r, t] = [s.a, s.c1 ?? s.a, s.c2 ?? s.b, s.b].map(({ x, y }) => ({ x: x - o.x, y: y - o.y }))
    return sum + (3 * ((t.y - p.y) * (q.x + r.x) - (t.x - p.x) * (q.y + r.y) + q.y * (p.x - r.x) - q.x * (p.y - r.y) + t.y * (r.x + p.x / 3) - t.x * (r.y + p.y / 3))) / 20
  }, 0)
}

/**
 * Combines areas; `subtract` takes all others away from the first. The result has outer outlines clockwise and holes
 * the other way round, the largest first, and none that overlap. It is empty when nothing is left. `evenodd` keeps what
 * the outlines, all together, go around an odd number of times, for drawings that count holes that way.
 */
export function combine(op: BooleanOp | 'evenodd', areas: Rings[]): Rings {
  const all = segsBox(areas.flat(2)), size = Math.max(all.w, all.h)
  if (!(size > 0) || !Number.isFinite(size)) return []
  // Close enough not to be seen however far one zooms in, and in proportion, so that the scale of a drawing does not matter.
  let flat = Math.min(0.02, size * 1e-5)
  const pieces = areas.flat(2), count = (by: number) => pieces.reduce((sum, s) => sum + edgesFor(s, by), 0)
  if (pieces.length > MAX_EDGES) throw new Error(TOO_MUCH)
  while (flat < 0.03 && count(flat) > MAX_EDGES) flat *= 1.5
  if (count(flat) > MAX_EDGES * 2) throw new Error(TOO_MUCH)
  const eps = flat * 3, corners = cornerSet(eps), segs: Seg[] = []

  // Real points come first, so they stay exactly where they are.
  const closed = areas.map((rings) => rings.filter((r) => r.length).map((r) => (dist(r.at(-1)!.b, r[0].a) > eps ? [...r, { a: r.at(-1)!.b, b: r[0].a }] : r)))
  for (const s of closed.flat(2)) corners.at(s.a)
  let raw: Raw[] = []
  closed.forEach((rings, area) => {
    for (const s of rings.flat()) {
      const seg = segs.push(s) - 1, n = edgesFor(s, flat)
      let a = corners.at(s.a), from = 0
      for (let i = 1; i <= n; i++) {
        const b = corners.at(i < n ? pointOn(s, i / n) : s.b)
        if (a === b) continue
        raw.push({ a, b, area, seg, from, to: i / n, fresh: true })
        a = b; from = i / n
      }
    }
  })
  raw = untangle(raw, corners, eps)

  const inside: Record<BooleanOp | 'evenodd', (t: Int32Array) => boolean> = {
    evenodd: (t) => t.reduce((sum, n) => sum + n, 0) % 2 !== 0,
    union: (t) => t.some((n) => n !== 0), intersect: (t) => t.every((n) => n !== 0),
    subtract: (t) => t[0] !== 0 && !t.some((n, i) => i > 0 && n !== 0), exclude: (t) => t.reduce((sum, n) => sum + (n ? 1 : 0), 0) % 2 === 1
  }
  const { pts } = corners, rings = trace(borders(stacked(raw), pts, areas.length, inside[op]), pts)
  return rings.flatMap((ring) => {
    const line = ring.map((s) => pts[s.a]), area = Math.abs(areaOf(line)) / 2, around = ring.reduce((sum, s) => sum + dist(pts[s.a], pts[s.b]), 0)
    // Slivers between outlines that were meant to be the same.
    if (area <= around * eps) return []
    return [{ segs: restore(ring, segs, pts, eps), area }]
  }).sort((p, q) => q.area - p.area).map((r) => r.segs)
}

/** The points of a closed outline. */
export const ringPoints = (ring: Seg[]): PathPt[] =>
  ring.map((s, i) => { const before = ring.at(i - 1)!; return { x: s.a.x, y: s.a.y, ...(curved(before) ? { in: before.c2 ?? before.b } : {}), ...(curved(s) ? { out: s.c1 ?? s.a } : {}) } })

export const mapRings = (rings: Rings, fn: (p: Pt) => Pt): Rings =>
  rings.map((r) => r.map((s) => ({ a: fn(s.a), b: fn(s.b), ...(s.c1 ? { c1: fn(s.c1) } : {}), ...(s.c2 ? { c2: fn(s.c2) } : {}) })))
/** What an element covers on the board. Given `to`, as seen by that element before its rotation, the space of `pathPoints`. */
export function ringsOf(e: El, to?: El): Rings {
  const own = e.type === 'path' ? pathOutlines(e) : [e.type === 'shape' ? outlineSegs(e.shape, e.w, e.h, e.radius, e.radii) : boxSegs(e.w, e.h, e.type === 'frame' || e.type === 'image' ? cornerRadii(e) : [0, 0, 0, 0])]
  const flipX = 'flipX' in e && e.flipX, flipY = 'flipY' in e && e.flipY, c = center(e)
  return mapRings(own, (p) => {
    const q = { x: e.x + (flipX ? e.w - p.x : p.x), y: e.y + (flipY ? e.h - p.y : p.y) }
    // Its own points must come back exactly as they were.
    if (e === to) return q
    const at = rotate(q, c, e.rotation)
    return to ? rotate(at, center(to), -to.rotation) : at
  })
}
