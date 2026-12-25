import { nearestOn, pointOn, type Seg } from './curves'
import type { PathPt, Pt } from './model'

/** Turns a freehand stroke into a closed outline of a few curves, after Schneider's "An Algorithm for Automatically Fitting Digitized Curves". */

const sub = (p: Pt, q: Pt): Pt => ({ x: p.x - q.x, y: p.y - q.y })
const dot = (p: Pt, q: Pt) => p.x * q.x + p.y * q.y
const dist = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y)
const move = (p: Pt, d: Pt, k: number): Pt => ({ x: p.x + d.x * k, y: p.y + d.y * k })
const unit = (p: Pt): Pt => { const l = Math.hypot(p.x, p.y); return l ? { x: p.x / l, y: p.y / l } : { x: 1, y: 0 } }

/** One cubic through both ends with the given tangents, as close to the points as least squares gets. */
function cubicFor(pts: Pt[], u: number[], t1: Pt, t2: Pt): Seg {
  const a = pts[0], b = pts.at(-1)!
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0
  pts.forEach((p, i) => {
    const t = u[i], s = 1 - t, b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t
    const v1 = move({ x: 0, y: 0 }, t1, b1), v2 = move({ x: 0, y: 0 }, t2, b2)
    const rest = { x: p.x - a.x * (b0 + b1) - b.x * (b2 + b3), y: p.y - a.y * (b0 + b1) - b.y * (b2 + b3) }
    c00 += dot(v1, v1); c01 += dot(v1, v2); c11 += dot(v2, v2); x0 += dot(v1, rest); x1 += dot(v2, rest)
  })
  const det = c00 * c11 - c01 * c01, chord = dist(a, b)
  let l1 = det ? (x0 * c11 - x1 * c01) / det : 0, l2 = det ? (c00 * x1 - c01 * x0) / det : 0
  // Wild or backward handles mean the system was close to unsolvable.
  if (!(l1 > chord * 1e-3 && l1 < chord * 3) || !(l2 > chord * 1e-3 && l2 < chord * 3)) l1 = l2 = chord / 3
  return { a, c1: move(a, t1, l1), c2: move(b, t2, l2), b }
}

function fitRun(pts: Pt[], t1: Pt, t2: Pt, limit: number): Seg[] {
  const a = pts[0], b = pts.at(-1)!
  if (pts.length <= 2) return [{ a, b }]
  let along = 0
  const lengths = pts.map((p, i) => (along += i ? dist(p, pts[i - 1]) : 0))
  let u = lengths.map((l) => (along ? l / along : 0)), at = 0
  for (let round = 0; round < 5; round++) {
    const s = cubicFor(pts, u, t1, t2)
    let worst = 0
    pts.forEach((p, i) => { const d = dist(pointOn(s, u[i]), p); if (d > worst) { worst = d; at = i } })
    if (worst <= limit) return [s]
    if (worst > limit * 6) break
    u = pts.map((p, i) => { const near = nearestOn([s], p); return i === 0 ? 0 : i === pts.length - 1 ? 1 : near.t })
  }
  at = Math.max(1, Math.min(pts.length - 2, at))
  const mid = unit(sub(pts[Math.max(0, at - 2)], pts[Math.min(pts.length - 1, at + 2)]))
  return [...fitRun(pts.slice(0, at + 1), t1, mid, limit), ...fitRun(pts.slice(at), { x: -mid.x, y: -mid.y }, t2, limit)]
}

/** Evenly spaced points around a closed outline. */
function resample(pts: Pt[], n: number): Pt[] {
  const ring = [...pts, pts[0]], total = ring.reduce((s, p, i) => s + (i ? dist(p, ring[i - 1]) : 0), 0), out: Pt[] = []
  let i = 1, passed = 0
  for (let k = 0; k < n; k++) {
    const want = (total * k) / n
    while (i < ring.length - 1 && passed + dist(ring[i - 1], ring[i]) < want) { passed += dist(ring[i - 1], ring[i]); i++ }
    const len = dist(ring[i - 1], ring[i])
    out.push(move(ring[i - 1], sub(ring[i], ring[i - 1]), len ? (want - passed) / len : 0))
  }
  return out
}

/** People often overshoot the start or stop short of it. Cuts both ends back to where they come closest. */
function trimEnds(pts: Pt[]): Pt[] {
  const reach = Math.floor(pts.length / 5)
  let best = { i: 0, j: pts.length - 1, d: dist(pts[0], pts.at(-1)!) }
  for (let i = 0; i <= reach; i++) for (let j = pts.length - 1; j >= pts.length - 1 - reach; j--) {
    const d = dist(pts[i], pts[j])
    // Cutting has to pay off, or a neat shape would lose its ends to a slightly closer pair.
    if (d + (i + pts.length - 1 - j) * 0.02 * d < best.d * 0.9) best = { i, j, d }
  }
  return pts.slice(best.i, best.j + 1)
}

const MAX_POINTS = 40

/** The points of a smooth closed outline along a stroke, or null when the stroke surrounds nothing. */
export function fitClosed(stroke: Pt[]): PathPt[] | null {
  let raw = stroke.filter((p, i) => !i || dist(p, stroke[i - 1]) > 0)
  // Slow strokes hold thousands of samples that add nothing.
  const step = Math.ceil(raw.length / 1000)
  raw = raw.filter((_, i) => i % step === 0 || i === raw.length - 1)
  if (raw.length < 3) return null
  raw = trimEnds(raw)
  const xs = raw.map((p) => p.x), ys = raw.map((p) => p.y), w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys), size = Math.hypot(w, h)
  if (!Number.isFinite(size) || Math.min(w, h) < size * 0.02) return null

  const N = 240, ring = resample(raw, N), at = (i: number) => ring[((i % N) + N) % N]
  // A corner is where the direction changes a lot within a short way, and more than right next to it.
  const K = 6, bend = ring.map((p, i) => { const v = unit(sub(p, at(i - K))), z = unit(sub(at(i + K), p)); return Math.acos(Math.max(-1, Math.min(1, dot(v, z)))) })
  const corners = bend.flatMap((v, i) => {
    if (v < 0.87) return []
    for (let k = 1; k <= K; k++) if (bend[(i + k) % N] > v || bend[(i - k + N) % N] >= v) return []
    return [i]
  })
  const fixed = new Set(corners)
  let smooth = ring
  for (let round = 0; round < 3; round++) smooth = smooth.map((p, i) => { const q = smooth[(i + N - 1) % N], r = smooth[(i + 1) % N]; return fixed.has(i) ? p : { x: (q.x + 2 * p.x + r.x) / 4, y: (q.y + 2 * p.y + r.y) / 4 } })

  const starts = corners.length ? corners : [0]
  let segs: Seg[] = []
  for (let limit = size * 0.004; ; limit *= 1.6) {
    segs = starts.flatMap((from, k) => {
      const to = k + 1 < starts.length ? starts[k + 1] : starts[0] + N, run = Array.from({ length: to - from + 1 }, (_, i) => smooth[(from + i) % N])
      const a = run[0], b = run.at(-1)!, chord = unit(sub(b, a))
      if (corners.length && run.every((p) => Math.abs((p.x - a.x) * chord.y - (p.y - a.y) * chord.x) < limit * 1.5)) return [{ a, b }]
      // Without a corner the outline has to pass smoothly through the place where it was cut open.
      const across = unit(sub(smooth[2], smooth[N - 2]))
      return corners.length ? fitRun(run, unit(sub(run[Math.min(3, run.length - 1)], a)), unit(sub(run[Math.max(0, run.length - 4)], b)), limit) : fitRun(run, across, { x: -across.x, y: -across.y }, limit)
    })
    if (segs.length <= MAX_POINTS) break
  }
  if (segs.length < 2) return null
  return segs.map((s, i) => ({ x: s.a.x, y: s.a.y, ...(segs.at(i - 1)!.c2 ? { in: segs.at(i - 1)!.c2 } : {}), ...(s.c1 ? { out: s.c1 } : {}) }))
}
