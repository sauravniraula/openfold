import type { Box, Pt } from './model'

/** Where a connector leaves an element: the direction it goes in, and the box it has to stay out of. */
export interface Exit { dir: Pt; box: Box }

/** Distance kept from the elements a connector is attached to, when there is room. */
const CLEAR = 20
const DIRS = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }]
const EPS = 1e-6

/** Whether a horizontal or vertical piece runs through the inside of a box. */
const crosses = (b: Box, p: Pt, q: Pt) =>
  Math.max(p.x, q.x) > b.x + EPS && Math.min(p.x, q.x) < b.x + b.w - EPS && Math.max(p.y, q.y) > b.y + EPS && Math.min(p.y, q.y) < b.y + b.h - EPS
const inside = (b: Box, p: Pt) => crosses(b, p, p)
const unique = (v: number[]) => [...new Set(v)].sort((p, q) => p - q)

/**
 * The corners of a connector made of horizontal and vertical pieces, without its ends. It starts and ends in the
 * direction of the side it is attached to, goes around those elements, and otherwise takes few turns, in the middle.
 */
export function elbowRoute(a: Pt, b: Pt, exitA?: Exit, exitB?: Exit): Pt[] {
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) return []
  const dx = b.x - a.x, dy = b.y - a.y, wide = Math.abs(dx) >= Math.abs(dy)
  const ahead = (s: number): Pt => (wide ? { x: (Math.sign(dx) || 1) * s, y: 0 } : { x: 0, y: (Math.sign(dy) || 1) * s })
  const boxA = exitA?.box ?? { ...a, w: 0, h: 0 }, boxB = exitB?.box ?? { ...b, w: 0, h: 0 }
  // How far apart the two are. Between close neighbours the turn goes in the middle of the gap.
  const between = (axis: 'x' | 'y', size: 'w' | 'h') => {
    const [p, q] = boxA[axis] <= boxB[axis] ? [boxA, boxB] : [boxB, boxA], free = q[axis] - p[axis] - p[size]
    return { free, mid: free > 0 ? q[axis] - free / 2 : (a[axis] + b[axis]) / 2 }
  }
  const gx = between('x', 'w'), gy = between('y', 'h'), room = Math.max(gx.free, gy.free), m = room > 0 ? Math.min(CLEAR, room / 2) : CLEAR
  const leave = (p: Pt, e?: Exit): Pt => (!e ? p
    : e.dir.x ? { x: e.dir.x > 0 ? Math.max(p.x, e.box.x + e.box.w) + m : Math.min(p.x, e.box.x) - m, y: p.y }
      : { x: p.x, y: e.dir.y > 0 ? Math.max(p.y, e.box.y + e.box.h) + m : Math.min(p.y, e.box.y) - m })
  const p = leave(a, exitA), q = leave(b, exitB), first = exitA?.dir ?? ahead(1), back = exitB?.dir ?? ahead(-1)
  let walls = [exitA?.box, exitB?.box].filter((w) => w !== undefined)
  // Overlapping elements leave no way around, so then the line may cross them.
  if (walls.some((w) => inside(w, p) || inside(w, q))) walls = []

  const xs = unique([p.x, q.x, gx.mid, ...walls.flatMap((w) => [w.x - m, w.x + w.w + m])]), ys = unique([p.y, q.y, gy.mid, ...walls.flatMap((w) => [w.y - m, w.y + w.h + m])])
  const turn = (Math.abs(dx) + Math.abs(dy)) / 2 + 50, n = xs.length * ys.length * 4
  const cost = new Array<number>(n).fill(Infinity), from = new Array<number>(n).fill(-1), done = new Array<boolean>(n).fill(false)
  const node = (s: number): Pt => ({ x: xs[Math.floor(s / 4) % xs.length], y: ys[Math.floor(s / 4 / xs.length)] })
  const start = (ys.indexOf(p.y) * xs.length + xs.indexOf(p.x)) * 4, goal = ys.indexOf(q.y) * xs.length + xs.indexOf(q.x)
  const heading = (d: Pt) => DIRS.findIndex((v) => v.x === d.x && v.y === d.y), last = (heading(back) + 2) % 4
  cost[start + heading(first)] = 0
  let best = -1, least = Infinity
  for (;;) {
    let s = -1
    for (let i = 0; i < n; i++) if (!done[i] && cost[i] < (s < 0 ? least : cost[s])) s = i
    if (s < 0) break
    done[s] = true
    const d = s % 4, at = node(s), cell = Math.floor(s / 4), ix = cell % xs.length, iy = Math.floor(cell / xs.length)
    if (cell === goal && d !== (last + 2) % 4) { const total = cost[s] + (d === last ? 0 : turn); if (total < least) { least = total; best = s } }
    for (let k = 0; k < 4; k++) {
      const jx = ix + DIRS[k].x, jy = iy + DIRS[k].y
      if (k === (d + 2) % 4 || jx < 0 || jy < 0 || jx >= xs.length || jy >= ys.length) continue
      const to = { x: xs[jx], y: ys[jy] }
      if (walls.some((w) => crosses(w, at, to))) continue
      // Of equally short ways, the one through the middle looks best.
      const middle = DIRS[k].x ? at.y === gy.mid : at.x === gx.mid
      const next = cost[s] + (Math.abs(to.x - at.x) + Math.abs(to.y - at.y)) * (middle ? 1 : 1.001) + (k === d ? 0 : turn), t = (jy * xs.length + jx) * 4 + k
      if (next < cost[t]) { cost[t] = next; from[t] = s }
    }
  }
  const way: Pt[] = []
  for (let s = best; s >= 0; s = from[s]) way.unshift(node(s))
  if (!way.length) way.push(p, { x: q.x, y: p.y }, q)
  return straighten([a, ...way, b]).slice(1, -1)
}

/** Drops points that repeat or lie in the middle of a straight piece. */
function straighten(pts: Pt[]): Pt[] {
  const out: Pt[] = []
  pts.forEach((p, i) => {
    const prev = out.at(-1), before = out.at(-2)
    if (prev && Math.abs(prev.x - p.x) < EPS && Math.abs(prev.y - p.y) < EPS) { if (i === pts.length - 1) out[out.length - 1] = p; return }
    if (prev && before && ((prev.x === p.x && before.x === p.x) || (prev.y === p.y && before.y === p.y))) out.pop()
    out.push(p)
  })
  return out.length > 1 ? out : [pts[0], pts.at(-1)!]
}
