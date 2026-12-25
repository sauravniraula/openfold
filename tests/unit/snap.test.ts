import { describe, expect, it } from 'vitest'
import type { Box } from '../../src/renderer/src/canvas/model'
import { snapMove, snapPoint, type Guide, type SnapResult } from '../../src/renderer/src/canvas/snap'

const box = (x: number, y: number, w = 100, h = 100): Box => ({ x, y, w, h })
const on = { threshold: 6, objects: true, grid: false }
const both = { x: true, y: true }
const lines = (r: SnapResult, axis?: 'x' | 'y') => r.guides.filter((g): g is Extract<Guide, { type: 'line' }> => g.type === 'line' && (!axis || g.axis === axis))
const gaps = (r: SnapResult, axis?: 'x' | 'y') => r.guides.filter((g): g is Extract<Guide, { type: 'gap' }> => g.type === 'gap' && (!axis || g.axis === axis))
const flip = (b: Box): Box => ({ x: b.y, y: b.x, w: b.h, h: b.w })
const mirror = (b: Box): Box => ({ ...b, x: -b.x - b.w })
const A = box(0, 0), B = box(140, 0)

describe('alignment', () => {
  it.each([
    ['left to left', 103, 40, -3], ['left to right', 203, 40, -3], ['right to left', 57, 40, 3],
    ['right to right', 163, 40, -3], ['centre to centre', 127, 40, 3], ['centre to left', 82, 40, -2]
  ])('snaps %s on both axes', (_, at, size, d) => {
    const target = box(100, 500), m = box(at, 0, size, 33)
    const x = snapMove(m, [target], on), y = snapMove(flip(m), [flip(target)], on)
    expect(x).toMatchObject({ dx: d, dy: 0 })
    expect(y).toMatchObject({ dx: 0, dy: d })
    expect(lines(x, 'x').length).toBeGreaterThan(0)
    expect(lines(y, 'y').length).toBeGreaterThan(0)
  })
  it('picks the nearest target, including exactly at the threshold and not beyond', () => {
    expect(snapMove(box(104, 500, 33, 33), [box(100, 0, 500), box(106, 200, 500)], on).dx).toBe(2)
    expect(snapMove(box(106, 500, 33, 33), [box(100, 0, 500)], on).dx).toBe(-6)
    expect(snapMove(box(106.1, 500, 33, 33), [box(100, 0, 500)], on).dx).toBe(0)
  })
  it('resolves ties by distance across, whatever the stacking order', () => {
    const near = box(106, 300, 500), far = box(100, 0, 500)
    for (const others of [[near, far], [far, near]]) {
      expect(snapMove(box(103, 500, 33, 33), others, on).dx).toBe(3)
      expect(snapPoint({ x: 103, y: 500 }, { x: true, y: false }, others, on).dx).toBe(3)
    }
    const left = box(100, 0, 500), right = box(106, 0, 500)
    for (const others of [[left, right], [right, left]]) expect(snapMove(box(103, 500, 33, 33), others, on).dx).toBe(-3)
  })
  it('draws guides from where the box lands, spanning everything they touch', () => {
    const r = snapMove(box(104, 303, 40, 40), [box(100, 0, 500), box(100, 600, 500), box(700, 300, 90, 200)], on)
    expect(r).toMatchObject({ dx: -4, dy: -3 })
    expect(lines(r)).toEqual([{ type: 'line', axis: 'x', at: 100, from: 0, to: 700 }, { type: 'line', axis: 'y', at: 300, from: 100, to: 790 }])
  })
})

describe('equal gaps', () => {
  const m = box(283, 7, 100, 77)
  it.each([['right of', (b: Box) => b, 'x', -3], ['left of', mirror, 'x', 3], ['below', flip, 'y', -3], ['above', (b: Box) => flip(mirror(b)), 'y', 3]] as const)('repeats the gap %s neighbours', (_, map, axis, d) => {
    const r = snapMove(map(m), [A, B].map(map), on)
    expect(axis === 'x' ? r.dx : r.dy).toBe(d)
    expect(gaps(r, axis).map((g) => g.to - g.from)).toEqual([40, 40])
  })
  it('centres between neighbours, with markers in the actual gaps', () => {
    const r = snapMove(box(169, 7, 57, 77), [box(0, 0), box(300, 0)], on)
    expect(r.dx).toBe(2.5)
    expect(gaps(r)).toEqual([{ type: 'gap', axis: 'x', from: 100, to: 171.5, at: 50 }, { type: 'gap', axis: 'x', from: 228.5, to: 300, at: 50 }])
  })
  it('puts each marker between its own boxes when they share no line', () => {
    const r = snapMove(box(169, 0, 57, 300), [box(0, 0, 100, 90), box(300, 170, 100, 90)], on)
    expect(gaps(r).map((g) => g.at)).toEqual([45, 215])
  })
  it('does not offer a gap that would land on another box', () => {
    expect(snapMove(box(283, 7, 40, 77), [A, B, box(245, 0)], on)).toMatchObject({ dx: 0 })
  })
  it('measures from the outermost edge of overlapping boxes', () => {
    const others = [A, box(20, 0, 40), B]
    // 80 is the distance from the box hidden inside A; the visible gap is 40.
    expect(snapMove(box(318, 7, 37, 77), others, on)).toMatchObject({ dx: 0 })
    const r = snapMove(box(283, 7, 37, 77), others, on)
    expect(r.dx).toBe(-3)
    expect(gaps(r).map((g) => [g.from, g.to])).toEqual([[100, 140], [240, 280]])
  })
  it('ignores a frame behind the row, but not one that starts inside the gap', () => {
    expect(gaps(snapMove(m, [box(-50, -50, 900, 400), A, B], on))).toHaveLength(2)
    expect(gaps(snapMove(m, [box(251, -50, 900, 400), A, B], on))).toHaveLength(0)
  })
  it('never marks touching or overlapping boxes', () => {
    expect(gaps(snapMove(box(200, 0), [A, box(100, 0)], on))).toEqual([])
    expect(gaps(snapMove(box(120, 0), [A, box(80, 0)], on))).toEqual([])
    // No room between them: there is nothing to centre.
    expect(gaps(snapMove(box(97, 7, 60, 77), [A, B], on))).toEqual([])
  })
  it('takes the nearer of an edge and a gap', () => {
    const others = [A, box(104, 0)]
    expect(snapMove(box(203, 7, 33, 77), others, on).dx).toBe(1)
    const r = snapMove(box(207, 7, 33, 77), others, on)
    expect(r.dx).toBe(1)
    expect(gaps(r).map((g) => [g.from, g.to])).toEqual([[100, 104], [204, 208]])
  })
  it('drops a horizontal gap when snapping vertically leaves the row', () => {
    const r = snapMove(box(283, 97, 100, 77), [A, B], on)
    expect(r).toMatchObject({ dx: 0, dy: 3 })
    expect(gaps(r)).toEqual([])
  })
})

describe('grid and modes', () => {
  it('leaves a locked axis alone and judges gaps at its real position', () => {
    const x = { x: true, y: false }
    expect(snapMove(box(27, 27), [], { ...on, grid: true }, x)).toMatchObject({ dx: -7, dy: 0 })
    // Free to move, this would drop out of the row; locked, it stays beside its neighbours.
    const r = snapMove(box(283, 97, 100, 77), [A, B], on, x)
    expect(r).toMatchObject({ dx: -3, dy: 0 })
    expect(gaps(r)).toHaveLength(2)
    expect(r.guides.every((g) => g.axis === 'x')).toBe(true)
  })
  it('falls back per axis', () => {
    const r = snapMove(box(104, 1007, 33, 33), [box(100, 0, 500)], { ...on, grid: true })
    expect(r).toMatchObject({ dx: -4, dy: -7 })
    expect(snapPoint({ x: 103, y: 207 }, both, [box(100, 0, 500)], { ...on, grid: true })).toMatchObject({ dx: -3, dy: -7 })
  })
  it('works alone, on negative coordinates, and not at all when everything is off', () => {
    const others = [box(-28, -28)]
    expect(snapMove(box(-27, -52), others, { ...on, objects: false, grid: true })).toEqual({ dx: 7, dy: -8, guides: [] })
    expect(snapPoint({ x: -27, y: -52 }, both, others, { ...on, objects: false, grid: true })).toEqual({ dx: 7, dy: -8, guides: [] })
    expect(snapMove(box(-27, -27), others, { ...on, objects: false })).toEqual({ dx: 0, dy: 0, guides: [] })
    expect(snapPoint({ x: -27, y: -27 }, both, others, { ...on, objects: false })).toEqual({ dx: 0, dy: 0, guides: [] })
  })
})

describe('points', () => {
  it('snaps only the dragged axes', () => {
    const r = snapPoint({ x: 103, y: 3 }, { x: true, y: false }, [A], on)
    expect(r).toMatchObject({ dx: -3, dy: 0 })
    expect(lines(r, 'y')).toEqual([])
  })
  it('draws both guides from the snapped corner', () => {
    const r = snapPoint({ x: 503, y: 304 }, both, [box(500, 0), box(0, 300)], on)
    expect(r.guides).toEqual([{ type: 'line', axis: 'x', at: 500, from: 0, to: 300 }, { type: 'line', axis: 'y', at: 300, from: 0, to: 500 }])
  })
})

describe('extremes', () => {
  it('snaps the same a million away, with fractional positions', () => {
    for (const o of [1_000_000.1, -1_000_000.3]) {
      const at = (b: Box): Box => ({ ...b, x: b.x + o, y: b.y + o })
      const gap = snapMove(at(box(283, 7, 100, 77)), [A, B].map(at), on)
      expect(gap.dx).toBeCloseTo(-3, 6)
      expect(gaps(gap)).toHaveLength(2)
      const same = snapMove(at(box(3, 304)), [at(A)], on)
      expect(same.dx).toBeCloseTo(-3, 6)
      expect(lines(same, 'x')).toHaveLength(3)
    }
  })
  it('handles boxes without size', () => {
    const r = snapMove(box(103, 300, 0, 0), [box(100, 0, 500)], on)
    expect(r.dx).toBe(-3)
    expect(lines(r)).toEqual([{ type: 'line', axis: 'x', at: 100, from: 0, to: 300 }])
    expect(snapMove(box(53, 300, 40, 40), [box(50, 0, 0, 0)], on).dx).toBe(-3)
    // A flat pen stroke still takes part in a row.
    expect(snapMove(box(283, 50, 90, 0), [A, B], on).dx).toBe(-3)
    expect(snapMove(box(0, 0, 0, 0), [], on)).toEqual({ dx: 0, dy: 0, guides: [] })
  })
})

it('only ever shows guides that are true, and explains every snap', () => {
  let seed = 7
  const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n }
  const near = (a: number, b: number) => Math.abs(a - b) < 0.02
  let gapCount = 0
  for (let run = 0; run < 4000; run++) {
    const others = Array.from({ length: 1 + rnd(9) }, () => box(rnd(60) * 7, rnd(12) * 9, rnd(12) * 8, rnd(9) * 8))
    const m = box(rnd(420) + 0.3, rnd(110) + 0.7, rnd(90), rnd(70))
    const r = snapMove(m, others, on), end = { ...m, x: m.x + r.dx, y: m.y + r.dy }
    expect(Math.max(Math.abs(r.dx), Math.abs(r.dy))).toBeLessThanOrEqual(6)
    for (const axis of ['x', 'y'] as const) {
      const [lo, len, cLo, cLen] = axis === 'x' ? (['x', 'w', 'y', 'h'] as const) : (['y', 'h', 'x', 'w'] as const)
      const guides = r.guides.filter((g) => g.axis === axis), stops = (b: Box) => [b[lo], b[lo] + b[len] / 2, b[lo] + b[len]]
      if (axis === 'x' ? r.dx : r.dy) expect(guides.length, `run ${run} snapped ${axis} without a guide`).toBeGreaterThan(0)
      for (const g of lines(r, axis)) {
        expect(stops(end).some((s) => near(s, g.at))).toBe(true)
        expect(others.some((o) => stops(o).some((s) => near(s, g.at)) && o[cLo] >= g.from && o[cLo] + o[cLen] <= g.to)).toBe(true)
      }
      const marks = gaps(r, axis)
      gapCount += marks.length
      if (marks.length) expect(marks.length).toBeGreaterThan(1)
      for (const g of marks) {
        expect(g.to - g.from).toBeGreaterThan(0)
        expect(marks.some((o) => o !== g && near(o.to - o.from, g.to - g.from))).toBe(true)
        // The marker runs edge to edge between two boxes, at a height both of them have.
        const at = (b: Box) => b[cLo] <= g.at + 0.02 && b[cLo] + b[cLen] >= g.at - 0.02
        const p = [...others, end].filter((b) => at(b) && near(b[lo] + b[len], g.from)), q = [...others, end].filter((b) => at(b) && near(b[lo], g.to))
        expect(p.length && q.length, `run ${run}`).toBeTruthy()
        // Nothing sits inside it, unless it lies behind the boxes on both sides.
        const inside = [...others, end].filter((b) => b[cLo] < g.at - 0.02 && b[cLo] + b[cLen] > g.at + 0.02 && b[lo] < g.to - 0.02 && b[lo] + b[len] > g.from + 0.02)
        expect(inside.every((b) => b[lo] <= g.from && b[lo] + b[len] >= g.to), `run ${run}`).toBe(true)
      }
    }
  }
  expect(gapCount).toBeGreaterThan(200)
})

describe('speed with 2,000 boxes', () => {
  const grid = Array.from({ length: 2000 }, (_, i) => box((i % 50) * 28, Math.floor(i / 50) * 22, 20, 16))
  const median = (run: (i: number) => void) => {
    const t = Array.from({ length: 300 }, (_, i) => { const s = performance.now(); run(i); return performance.now() - s }).sort((a, b) => a - b)
    return t[t.length >> 1]
  }
  // A frame at 60 fps is 16.7 ms, and most of it belongs to rendering.
  // The median keeps a busy machine from failing this.
  it.each([['a small box', 20, 16], ['a selection as tall and wide as the screen', 1400, 880]])('moves %s in a fraction of a frame', (name, w, h) => {
    const ms = median((i) => snapMove(box(i * 3.7, i * 2.3, w, h), grid, { ...on, grid: true }))
    console.info(`snapMove, ${name}: median ${ms.toFixed(2)} ms`)
    expect(ms).toBeLessThan(8)
  })
  it('moves within one long row of distinct positions', () => {
    const row = Array.from({ length: 2000 }, (_, i) => box(i * 0.7, i % 7, 0.4, 100))
    const ms = median((i) => snapMove(box(i * 3.7, 20, 30, 30), row, { ...on, threshold: 60 }))
    console.info(`snapMove, one row: median ${ms.toFixed(2)} ms`)
    expect(ms).toBeLessThan(8)
  })
  it('snaps a point', () => {
    const ms = median((i) => snapPoint({ x: i * 3.7, y: i * 2.3 }, both, grid, on))
    console.info(`snapPoint: median ${ms.toFixed(2)} ms`)
    expect(ms).toBeLessThan(8)
  })
})
