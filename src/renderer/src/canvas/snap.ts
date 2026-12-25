import type { Box, Pt } from './model'

export const GRID = 20

export type Guide =
  | { type: 'line'; axis: 'x' | 'y'; at: number; from: number; to: number }
  | { type: 'gap'; axis: 'x' | 'y'; from: number; to: number; at: number }

/** A line through `at` that shows which way something is turned. Only the turned element has a label. */
export interface AngleGuide { type: 'angle'; at: Pt; reach: number; deg: number; label?: string }

export interface SnapResult { dx: number; dy: number; guides: Guide[] }
export interface SnapOpts { threshold: number; grid: boolean; objects: boolean }

type Axis = 'x' | 'y'
/** A box seen along one axis: `lo..hi` on the axis, `cLo..cHi` across it. */
interface Span { lo: number; hi: number; cLo: number; cHi: number }
const span = (b: Box, axis: Axis): Span =>
  axis === 'x' ? { lo: b.x, hi: b.x + b.w, cLo: b.y, cHi: b.y + b.h } : { lo: b.y, hi: b.y + b.h, cLo: b.x, cHi: b.x + b.w }
const shift = (b: Box, dx: number, dy: number): Box => ({ ...b, x: b.x + dx, y: b.y + dy })
const mid = (s: Span) => (s.lo + s.hi) / 2

/** Positions closer than this count as equal, which absorbs rounding far from the origin. */
const EPS = 0.01

const facing = (a: Span, b: Span) => a.cLo < b.cHi - EPS && a.cHi > b.cLo + EPS

function alignDelta(moving: number[], m: Span, others: Span[], threshold: number): number | null {
  let best: number | null = null, bestCost = Infinity, bestFar = Infinity
  for (const o of others) {
    const far = Math.max(0, o.cLo - m.cHi, m.cLo - o.cHi)
    for (const t of [o.lo, mid(o), o.hi])
      for (const at of moving) {
        const d = t - at
        if (Math.abs(d) > threshold) continue
        // On a tie the closer object wins, then the lower position, so stacking order never matters.
        const cost = Math.round(Math.abs(d) / EPS)
        if (cost < bestCost || (cost === bestCost && (far < bestFar || (far === bestFar && d < best!)))) { best = d; bestCost = cost; bestFar = far }
      }
  }
  return best
}

/** The closest box in the row that ends before (-1) or starts after (1) `b`. */
function neighbour(b: Span, side: -1 | 1, row: Span[]): Span | null {
  let best: Span | null = null, bestGap = Infinity, bestShare = 0
  for (const o of row) {
    if (o === b || !facing(o, b)) continue
    const gap = side < 0 ? b.lo - o.hi : o.lo - b.hi
    if (gap < -EPS || gap > bestGap + EPS) continue
    const share = Math.min(o.cHi, b.cHi) - Math.max(o.cLo, b.cLo)
    if (gap < bestGap - EPS || share > bestShare) { best = o; bestGap = gap; bestShare = share }
  }
  return best
}

interface Gap { from: number; to: number; cLo: number; cHi: number }
const size = (g: Gap | null) => (g ? g.to - g.from : NaN)

/** The empty space from `p` to `q` as seen by `m`, or null when they touch or something else stands in it. */
function gapBetween(p: Span | null, q: Span | null, m: Span, row: Span[]): Gap | null {
  if (!p || !q || q.lo - p.hi <= EPS) return null
  const g = { from: p.hi, to: q.lo, cLo: Math.max(p.cLo, q.cLo, m.cLo), cHi: Math.min(p.cHi, q.cHi, m.cHi) }
  // A box spanning both, such as the frame they sit on, is a backdrop rather than an obstacle.
  const blocked = row.some((o) => o.lo < g.to - EPS && o.hi > g.from + EPS && o.cLo < g.cHi - EPS && o.cHi > g.cLo + EPS && !(o.lo <= p.lo + EPS && o.hi >= q.hi - EPS))
  return blocked ? null : g
}

/** Gaps next to `m` that equal the following one: before it, around it, or after it. */
function equalGaps(m: Span, row: Span[]): Gap[] {
  const l = neighbour(m, -1, row), r = neighbour(m, 1, row)
  const before = gapBetween(l, m, m, row), after = gapBetween(m, r, m, row)
  const chain = [l && before && gapBetween(neighbour(l, -1, row), l, m, row), before, after, r && after && gapBetween(r, neighbour(r, 1, row), m, row)]
  const same = (i: number) => Math.abs(size(chain[i] ?? null) - size(chain[i + 1] ?? null)) < EPS
  return chain.filter((g, i): g is Gap => !!g && (same(i) || same(i - 1)))
}

/** Equal spacing: centred between two neighbours, or repeating the gap next to one of them. Must be closer than `beat`. */
function gapDelta(m: Span, others: Span[], threshold: number, beat: number | null): number | null {
  const row = others.filter((o) => facing(o, m)), len = m.hi - m.lo
  let best: number | null = null
  const offer = (lo: number) => {
    const d = lo - m.lo
    if (Math.abs(d) > threshold || Math.abs(d) >= Math.abs(best ?? beat ?? Infinity)) return
    // Only land where the gaps really are equal, so a snap always has a guide to explain it.
    if (equalGaps({ ...m, lo, hi: lo + len }, row).length) best = d
  }
  // A box that `m` overlaps needs no offer: lining up with its edge is always the shorter way out.
  const l = neighbour(m, -1, row), r = neighbour(m, 1, row)
  const before = l && gapBetween(neighbour(l, -1, row), l, m, row), after = r && gapBetween(r, neighbour(r, 1, row), m, row)
  if (l && r) offer((l.hi + r.lo - len) / 2)
  if (l && before) offer(l.hi + size(before))
  if (r && after) offer(r.lo - size(after) - len)
  return best
}

function lineGuides(axis: Axis, m: Span, positions: number[], others: Span[]): Guide[] {
  const out: Guide[] = []
  positions.forEach((at, i) => {
    // A box without size has all its edges in one place.
    if (i && at - positions[i - 1] < EPS) return
    let from = m.cLo, to = m.cHi, hit = false
    for (const o of others) {
      if (Math.abs(o.lo - at) >= EPS && Math.abs(o.hi - at) >= EPS && Math.abs(mid(o) - at) >= EPS) continue
      hit = true
      from = Math.min(from, o.cLo)
      to = Math.max(to, o.cHi)
    }
    if (hit) out.push({ type: 'line', axis, at, from, to })
  })
  return out
}

function gapGuides(axis: Axis, m: Span, others: Span[]): Guide[] {
  const gaps = equalGaps(m, others.filter((o) => facing(o, m)))
  // Draw the markers in one line when all the boxes share one, otherwise each between its own two.
  const lo = Math.max(...gaps.map((g) => g.cLo)), hi = Math.min(...gaps.map((g) => g.cHi))
  return gaps.map((g) => ({ type: 'gap', axis, from: g.from, to: g.to, at: lo <= hi ? (lo + hi) / 2 : (g.cLo + g.cHi) / 2 }))
}

const AXES = ['x', 'y'] as const
const stops = (s: Span) => [s.lo, mid(s), s.hi]
const spans = (boxes: Box[]) => ({ x: boxes.map((b) => span(b, 'x')), y: boxes.map((b) => span(b, 'y')) })
const gridDelta = (v: number, opts: SnapOpts) => (opts.grid ? Math.round(v / GRID) * GRID - v : 0)

/**
 * Snaps a moving box to other objects' edges and centres, to equal gaps, then to the grid.
 * Turn an axis off when the box may not move along it.
 */
export function snapMove(box: Box, others: Box[], opts: SnapOpts, axes = { x: true, y: true }): SnapResult {
  const grid = (axis: Axis) => (axes[axis] ? gridDelta(box[axis], opts) : 0)
  if (!opts.objects) return { dx: grid('x'), dy: grid('y'), guides: [] }
  const t = opts.threshold, os = spans(others)
  const align = (axis: Axis) => { const m = span(box, axis); return axes[axis] ? alignDelta(stops(m), m, os[axis], t) : null }
  const ax = align('x'), ay = align('y')
  let dx = ax ?? grid('x'), dy = ay ?? grid('y')
  // Which boxes are neighbours on one axis depends on the position on the other, so gaps are
  // judged where the box ends up. A vertical gap may not break the horizontal one already chosen.
  const gx = axes.x ? gapDelta(span(shift(box, 0, dy), 'x'), os.x, t, ax) : null
  if (gx !== null) dx = gx
  const gy = axes.y ? gapDelta(span(shift(box, dx, 0), 'y'), os.y, t, ay) : null
  if (gy !== null && (gx === null || gapGuides('x', span(shift(box, dx, gy), 'x'), os.x).length)) dy = gy
  const at = shift(box, dx, dy)
  const guides = AXES.filter((axis) => axes[axis]).flatMap((axis) => { const m = span(at, axis); return [...lineGuides(axis, m, stops(m), os[axis]), ...gapGuides(axis, m, os[axis])] })
  return { dx, dy, guides }
}

/**
 * Snaps a single point, such as the end of a line: first to exact spots like anchors and other points, then to
 * edges, centres, whatever lines up with a spot, and the grid.
 */
export function snapSpot(p: Pt, others: Box[], spots: Pt[], opts: SnapOpts): SnapResult {
  const boxes = [...others, ...spots.map((s) => ({ x: s.x, y: s.y, w: 0, h: 0 }))], reach = opts.threshold
  const spot = opts.objects ? spots.reduce<{ s: Pt; d: number } | null>((best, s) => { const d = Math.hypot(s.x - p.x, s.y - p.y); return d <= (best?.d ?? reach) ? { s, d } : best }, null) : null
  const r = snapPoint(spot?.s ?? p, { x: true, y: true }, boxes, spot ? { ...opts, threshold: EPS, grid: false } : opts)
  // Right on a spot there is no distance to show, so a small cross marks it.
  const guides = r.guides.map((g) => (g.type === 'line' && g.to - g.from < reach * 2 ? { ...g, from: g.from - reach, to: g.to + reach } : g))
  return spot ? { dx: spot.s.x - p.x, dy: spot.s.y - p.y, guides } : { ...r, guides }
}

/** Snaps a dragged edge or corner. Pass which axes are being dragged. */
export function snapPoint(p: Pt, axes: { x: boolean; y: boolean }, others: Box[], opts: SnapOpts): SnapResult {
  const dragged = AXES.filter((axis) => axes[axis]), delta = { x: 0, y: 0 }
  const box = { x: p.x, y: p.y, w: 0, h: 0 }, os = spans(others)
  for (const axis of dragged)
    delta[axis] = (opts.objects ? alignDelta([p[axis]], span(box, axis), os[axis], opts.threshold) : null) ?? gridDelta(p[axis], opts)
  // Guides start from where the point lands on both axes, not from where the pointer is.
  const at = shift(box, delta.x, delta.y)
  const guides = opts.objects ? dragged.flatMap((axis) => lineGuides(axis, span(at, axis), [at[axis]], os[axis])) : []
  return { dx: delta.x, dy: delta.y, guides }
}

/** How close in degrees a turn has to come. */
const TURN = 2.5
export interface Turned { at: Pt; reach: number; rotation: number }

/**
 * Settles an angle on steps of 45 degrees and on the angles of other objects, including at right angles to them.
 * `others` may be in any order: of those that fit equally well, the one closest to the turned object gets the guide.
 */
export function snapAngle(deg: number, own: Omit<Turned, 'rotation'>, others: Turned[]): { deg: number; guides: AngleGuide[] } {
  const far = (o: Turned) => Math.hypot(o.at.x - own.at.x, o.at.y - own.at.y)
  let to = Math.round(deg / 45) * 45, by: Turned | null = null
  for (const o of others) {
    const t = o.rotation + Math.round((deg - o.rotation) / 90) * 90, gain = Math.abs(to - deg) - Math.abs(t - deg)
    // On a tie with a plain step the object explains more, except upright ones, which are everywhere.
    if (gain > EPS || (Math.abs(gain) <= EPS && (by ? far(o) < far(by) : o.rotation % 90 !== 0))) { to = t; by = o }
  }
  if (Math.abs(to - deg) > TURN) return { deg, guides: [] }
  const line = (o: Omit<Turned, 'rotation'>): AngleGuide => ({ type: 'angle', at: o.at, reach: o.reach, deg: to })
  const shown = ((to % 360) + 360) % 360
  return { deg: to, guides: [{ ...line(own), label: `${Math.round(shown * 10) / 10}°` }, ...(by ? [line(by)] : [])] }
}
