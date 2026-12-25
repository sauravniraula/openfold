import { describe, expect, it } from 'vitest'
import { flip } from '../../src/renderer/src/canvas/arrange'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { combine, ringArea, ringPoints, ringsOf, type BooleanOp, type Rings } from '../../src/renderer/src/canvas/boolean'
import { combineSelected, type Combine } from '../../src/renderer/src/canvas/combine'
import { nearestOn, segsBox, type Seg } from '../../src/renderer/src/canvas/curves'
import { bindPoint, bounds, center, distToSegment, fitPath, fitRings, hit, inOutline, lineWith, outlines, pathOutlines, pathRings, reaches, rotate } from '../../src/renderer/src/canvas/geometry'
import { MAX_SUBPATH_POINTS, MAX_SUBPATHS, parseBoard, serializeBoard, SHAPES, type El, type LineEl, type PathEl, type PathPt, type Pt, type ShapeEl, type ShapeKind } from '../../src/renderer/src/canvas/model'
import { boardPoints, dragTarget, nudgeAt, removeAt, toggleAt } from '../../src/renderer/src/canvas/pen'
import { elementSvg, outlinePath } from '../../src/renderer/src/canvas/svg'

const paint = { rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#000000', strokeWidth: 0, dash: 'solid' as const }
const shape = (id: string, kind: ShapeKind, x: number, y: number, w = 100, h = 100, more: object = {}): ShapeEl => ({ ...paint, id, type: 'shape', shape: kind, x, y, w, h, radius: 0, text: '', fontSize: 16, color: '#000000', align: 'center', ...more })
const path = (id: string, points: PathPt[], more: object = {}): PathEl => fitPath({ ...paint, id, type: 'path', x: 0, y: 0, w: 0, h: 0, points: [], closed: true, ...more } as PathEl, points)
const line = (id: string, a: Pt, b: Pt, more: object = {}) => lineWith({ ...paint, id, type: 'line', a, b, x: 0, y: 0, w: 0, h: 0, startArrow: false, endArrow: false, ...more } as LineEl, a, b)
const file = (elements: El[], groups: object[] = []) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', groups, elements })
const board = (elements: El[], groups: object[] = []) => createBoard(file(elements, groups))
const OPS: BooleanOp[] = ['union', 'subtract', 'intersect', 'exclude']
const total = (rings: Rings) => rings.reduce((sum, r) => sum + ringArea(r), 0)

/** Elements as they were, and how each operation should decide about a point. */
const expected = (op: BooleanOp, inside: boolean[]) =>
  op === 'union' ? inside.some(Boolean) : op === 'intersect' ? inside.every(Boolean) : op === 'subtract' ? inside[0] && !inside.slice(1).some(Boolean) : inside.filter(Boolean).length % 2 === 1
const within = (e: El, p: Pt, grow = 0) => inOutline(e, rotate(p, center(e), -e.rotation), grow)
/** Runs an operation the way the app does and returns what is left, or null when nothing is. */
function run(op: Combine, ...els: El[]): PathEl | null {
  const b = board(els)
  b.select(els.map((e) => e.id))
  try { combineSelected(b, op) } catch (e) { expect(String(e)).toContain('Nothing would be left'); return null }
  return b.get().elements.find((e) => e.id === els[0].id) as PathEl
}
/** Compares the result with the shapes it came from at thousands of points, leaving out those right on an outline. */
function check(op: BooleanOp, ...els: El[]): PathEl | null {
  const out = run(op, ...els), boxes = els.map(bounds), x = Math.min(...boxes.map((b) => b.x)) - 5, y = Math.min(...boxes.map((b) => b.y)) - 5
  const w = Math.max(...boxes.map((b) => b.x + b.w)) + 5 - x, h = Math.max(...boxes.map((b) => b.y + b.h)) + 5 - y
  let seen = 0
  for (let i = 0; i < 60; i++) for (let j = 0; j < 60; j++) {
    const p = { x: x + ((i + 0.37) * w) / 60, y: y + ((j + 0.61) * h) / 60 }
    if (els.some((e) => within(e, p, 0.1) !== within(e, p, -0.1))) continue
    seen++
    const want = expected(op, els.map((e) => within(e, p)))
    if ((out ? hit(out, p, 0) : false) !== want) throw new Error(`${op} of ${els.map((e) => (e.type === 'shape' ? e.shape : e.type)).join(', ')} is ${want ? 'missing' : 'covering'} ${p.x}, ${p.y}`)
  }
  expect(seen).toBeGreaterThan(2500)
  if (out) {
    // Every outline is closed, finite and connected, and none is a sliver.
    for (const r of pathOutlines(out)) { r.forEach((s, i) => { const q = r.at(i - 1)!.b; expect(Math.hypot(s.a.x - q.x, s.a.y - q.y)).toBeLessThan(1e-6) }); expect(Math.abs(ringArea(r))).toBeGreaterThan(0) }
    expect(elementSvg(out)).not.toMatch(/NaN|undefined|Infinity/)
  }
  return out
}
const rings = (e: PathEl | null) => (e ? 1 + (e.subpaths?.length ?? 0) : 0)
const count = (e: PathEl | null) => (e ? [e.points, ...(e.subpaths ?? [])].map((r) => r.length) : [])

describe('straight shapes', () => {
  const a = shape('a', 'rect', 0, 0), at = (x: number, y: number, w = 100, h = 100) => shape('b', 'rect', x, y, w, h)
  it('that overlap', () => {
    const b = at(50, 50)
    expect(count(check('union', a, b))).toEqual([8])
    expect(count(check('subtract', a, b))).toEqual([6])
    expect(check('intersect', a, b)).toMatchObject({ x: 50, y: 50, w: 50, h: 50, points: { length: 4 } })
    // Two parts that only touch in two corners stay two.
    const x = check('exclude', a, b)
    expect(count(x)).toEqual([6, 6])
  })
  it('one inside the other', () => {
    const b = at(20, 30, 40, 40)
    expect(count(check('union', a, b))).toEqual([4])
    const ring = check('subtract', a, b)!
    expect(count(ring)).toEqual([4, 4])
    // The hole runs the other way round, so that SVG leaves it empty without being told.
    const [outer, hole] = pathOutlines(ring).map(ringArea)
    expect(outer).toBeCloseTo(10_000); expect(hole).toBeCloseTo(-1600)
    expect(check('intersect', a, b)).toMatchObject({ x: 20, y: 30, w: 40, h: 40 })
    expect(count(check('exclude', a, b))).toEqual([4, 4])
    expect(check('subtract', at(20, 30, 40, 40), shape('c', 'rect', 0, 0))).toBeNull()
  })
  it('that are apart', () => {
    const b = at(300, 0)
    expect(count(check('union', a, b))).toEqual([4, 4])
    expect(check('subtract', a, b)).toMatchObject({ x: 0, w: 100, points: { length: 4 } })
    expect(check('intersect', a, b)).toBeNull()
    expect(rings(check('exclude', a, b))).toBe(2)
  })
  it('that share edges, wholly or in part', () => {
    expect(check('union', a, at(100, 0))).toMatchObject({ w: 200, h: 100, points: { length: 4 } })
    expect(count(check('union', a, at(100, 40)))).toEqual([8])
    expect(count(check('subtract', a, at(60, 0)))).toEqual([4])
    expect(count(check('subtract', a, at(40, 0, 20, 50)))).toEqual([8])
    expect(check('intersect', a, at(100, 0))).toBeNull()
    expect(check('exclude', a, at(100, 0))).toMatchObject({ w: 200, points: { length: 4 } })
  })
  it('that are the same', () => {
    expect(check('union', a, at(0, 0))).toMatchObject({ x: 0, y: 0, w: 100, h: 100, points: { length: 4 } })
    expect(check('intersect', a, at(0, 0))).toMatchObject({ w: 100, h: 100, points: { length: 4 } })
    expect(check('subtract', a, at(0, 0))).toBeNull()
    expect(check('exclude', a, at(0, 0))).toBeNull()
  })
  it('several at once', () => {
    const more = [shape('b', 'rect', 30, -20, 20, 140), shape('c', 'rect', 70, -20, 10, 140), shape('d', 'rect', -20, 40, 140, 10)]
    for (const op of OPS) check(op, a, ...more)
    expect(rings(check('subtract', a, ...more))).toBe(6)
  })
})

describe('curved shapes', () => {
  const o = (id: string, x: number, y: number, w = 100, h = 100, more: object = {}) => shape(id, 'ellipse', x, y, w, h, more)
  /** How far a result strays from the outlines it was made of. */
  const stray = (out: PathEl, els: El[]) => {
    const all = els.flatMap((e) => ringsOf(e, e)).flat()
    return Math.max(...outlines(out).flat().map((p) => nearestOn(all, { x: p.x + out.x, y: p.y + out.y }).dist))
  }
  it('stay curves, with a point only where they cross', () => {
    const a = o('a', 0, 0), b = o('b', 60, 0)
    const lens = check('intersect', a, b)!, both = check('union', a, b)!
    // Two arcs each made of the two quarters they pass through.
    expect(count(lens)).toEqual([4])
    expect(count(both)).toEqual([8])
    for (const e of [lens, both]) { expect(e.points.every((p) => p.in && p.out)).toBe(true); expect(stray(e, [a, b])).toBeLessThan(0.05) }
    expect(both).toMatchObject({ x: 0, y: 0, w: 160, h: 100 })
    expect(lens.x).toBeCloseTo(60, 6); expect(lens.w).toBeCloseTo(40, 6)
  })
  it('that touch or sit inside each other', () => {
    const sq = shape('s', 'rect', 0, 0), a = o('a', 0, 0)
    expect(count(check('intersect', sq, a))).toEqual([4])
    expect(count(check('union', sq, a))).toEqual([4])
    expect(rings(check('subtract', sq, a))).toBe(4)
    expect(check('subtract', a, sq)).toBeNull()
    const ring = check('subtract', a, o('b', 25, 25, 50, 50))!
    expect(count(ring)).toEqual([4, 4])
    expect(hit(ring, { x: 50, y: 50 }, 0)).toBe(false); expect(hit(ring, { x: 50, y: 10 }, 0)).toBe(true)
  })
  it('that are the same, also when their points are elsewhere', () => {
    const a = o('a', 0, 0), turned = o('b', 0, 0, 100, 100, { rotation: 37 })
    expect(count(check('union', a, o('b', 0, 0)))).toEqual([4])
    expect(check('subtract', a, o('b', 0, 0))).toBeNull()
    expect(check('exclude', a, o('b', 0, 0))).toBeNull()
    // A turned circle built from four curves differs by up to 0.03 from itself.
    expect(count(check('union', a, turned))[0]).toBeLessThan(40)
  })
  it('put back together after they were cut', () => {
    const a = o('a', 0, 0), cut = shape('c', 'rect', 30, -10, 25, 200)
    const left = run('subtract', a, cut)!, middle = run('intersect', { ...a, id: 'm' }, cut)!
    expect(rings(left)).toBe(2)
    const whole = run('union', left, middle)!
    expect(rings(whole)).toBe(1)
    expect(count(whole)[0]).toBeLessThanOrEqual(10)
    expect(stray(whole, [a])).toBeLessThan(0.05)
  })
  it.each(SHAPES)('%s, turned, mirrored and rounded', (kind) => {
    const e = shape('a', kind, 10, 20, 180, 120, { rotation: 25, flipX: true, radius: 12 })
    for (const op of OPS) {
      check(op, e, shape('b', 'ellipse', 90, 60, 120, 90, { rotation: 70 }))
      check(op, shape('c', 'rect', 60, -10, 80, 200, { radii: [30, 0, 10, 60] }), e)
    }
  })
  it('of any size', () => {
    for (const k of [0.01, 1, 400, 1e4]) {
      const out = run('subtract', o('a', 0, 0, 100 * k, 100 * k), shape('b', 'rect', 50 * k, -10 * k, 100 * k, 200 * k))!
      expect(out.w / k).toBeCloseTo(50, 3); expect(out.h / k).toBeCloseTo(100, 3)
      expect(count(out)).toEqual([3])
    }
  })
  it('keep areas right', () => {
    const a = ringsOf(o('a', 0, 0)), b = ringsOf(shape('b', 'heart', 40, 10)), all = Object.fromEntries(OPS.map((op) => [op, total(combine(op, [a, b]))]))
    const [p, q] = [total(a), total(b)]
    expect(all.union + all.intersect).toBeCloseTo(p + q, 0)
    expect(all.subtract + all.intersect).toBeCloseTo(p, 0)
    expect(all.exclude).toBeCloseTo(all.union - all.intersect, 0)
  })
})

describe('paths', () => {
  const eight: PathPt[] = [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }]
  const wave = path('w', [{ x: 0, y: 40, out: { x: 40, y: -60 } }, { x: 120, y: 40, in: { x: 80, y: 140 }, out: { x: 130, y: 90 } }, { x: 60, y: 120, in: { x: 100, y: 150 } }])
  it('that cross themselves, or have holes already', () => {
    const e = path('e', eight), frame = run('subtract', shape('f', 'rect', 0, 0, 200, 200), shape('g', 'ellipse', 50, 50))!
    for (const op of OPS) { check(op, e, shape('b', 'rect', 20, 30, 50, 90)); check(op, frame, wave); check(op, wave, frame); check(op, { ...frame, rotation: 20 }, shape('b', 'star', 60, 60, 150, 150)) }
    expect(rings(check('union', frame, shape('b', 'rect', 40, 40, 120, 120)))).toBe(1)
  })
  it('random ones, many times', () => {
    let seed = 7
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647, pt = () => ({ x: Math.round(next() * 40) * 5, y: Math.round(next() * 40) * 5 })
    for (let k = 0; k < 12; k++) {
      // On a coarse grid, so that corners and edges often fall on each other.
      const some = (id: string) => path(id, Array.from({ length: 3 + Math.floor(next() * 6) }, () => ({ ...pt(), ...(next() < 0.3 ? { in: pt() } : {}), ...(next() < 0.3 ? { out: pt() } : {}) })), { rotation: next() < 0.3 ? 90 : 0 })
      const els = [some('a'), some('b'), ...(k % 3 ? [] : [some('c')])]
      for (const op of OPS) check(op, ...els)
    }
  })
  it('refuses what would take forever', () => {
    const many = (id: string, dx: number) => path(id, Array.from({ length: 5000 }, (_, i) => ({ x: dx + Math.cos(i * 2.4) * (100 + i), y: Math.sin(i * 2.4) * (100 + i) })))
    const start = performance.now()
    expect(() => combine('union', [ringsOf(many('a', 0)), ringsOf(many('b', 10))])).toThrow('too detailed')
    expect(performance.now() - start).toBeLessThan(20_000)
  }, 30_000)
  it('knows points and pieces of an outline', () => {
    const s: Seg[] = [{ a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, { a: { x: 10, y: 0 }, c1: { x: 20, y: 0 }, c2: { x: 0, y: 20 }, b: { x: 0, y: 0 } }]
    expect(ringPoints(s)).toEqual([{ x: 0, y: 0, in: { x: 0, y: 20 } }, { x: 10, y: 0, out: { x: 20, y: 0 } }])
  })
})

describe('combining on a board', () => {
  const low = shape('a', 'rect', 0, 0, 100, 100, { fill: '#ff0000', stroke: '#00ff00', strokeWidth: 3, dash: 'dashed', opacity: 0.5, blend: 'multiply', effects: [{ type: 'layer-blur', blur: 4 }], strokeAlign: 'inside', name: 'Base', rotation: 30 })
  it('keeps the look, place, folder and rotation of the lowest, in one step', () => {
    const b = board([shape('x', 'rect', 500, 0), { ...low, groupId: 'g' }, { ...shape('b', 'ellipse', 50, 50), groupId: 'g' }, shape('y', 'rect', 600, 0)], [{ id: 'g', name: 'Folder' }]), before = b.serialize()
    b.select(['b', 'a'])
    expect(combineSelected(b, 'union')).toEqual({ id: 'a', texts: [] })
    const { elements, selection, groups } = b.get()
    expect(elements.map((e) => e.id)).toEqual(['x', 'a', 'y'])
    const { fill, stroke, strokeWidth, dash, opacity, blend, effects, strokeAlign, name, rotation } = low
    expect(elements[1]).toMatchObject({ type: 'path', closed: true, groupId: 'g', fill, stroke, strokeWidth, dash, opacity, blend, effects, strokeAlign, name, rotation })
    expect([selection, groups.length]).toEqual([['a'], 1])
    b.undo()
    expect(b.serialize()).toBe(before)
    expect(b.get().canUndo).toBe(false)
  })
  it('leaves everything alone when it cannot', () => {
    const b = board([low, shape('b', 'rect', 900, 0), line('l', { x: 0, y: 0 }, { x: 9, y: 9 }), shape('c', 'rect', 10, 10, 9, 9, { locked: true })]), before = b.get().elements
    for (const [ids, op, why] of [[['a'], 'union', 'two or more'], [['a', 'l'], 'union', 'nothing else'], [['a', 'c'], 'union', 'two or more'], [['a', 'b'], 'intersect', 'Nothing would be left'], [['l'], 'flatten', 'closed path to flatten']] as const) {
      b.select([...ids])
      expect(() => combineSelected(b, op)).toThrow(why)
    }
    expect(b.get().elements).toBe(before)
    expect(b.get().canUndo).toBe(false)
  })
  it('keeps connectors attached where they were', () => {
    const b = board([shape('a', 'rect', 0, 0), shape('b', 'rect', 80, 0), line('l', { x: 180, y: 50 }, { x: 400, y: 50 }, { aBind: { id: 'b', nx: 1, ny: 0.5 } }), line('m', { x: 0, y: 50 }, { x: -90, y: 0 }, { aBind: { id: 'a', nx: 0, ny: 0.5 } })])
    b.select(['a', 'b'])
    combineSelected(b, 'union')
    const [e, l, m] = b.get().elements as [PathEl, LineEl, LineEl]
    expect(l.aBind).toEqual({ id: 'a', nx: 1, ny: 0.5 }); expect(m.aBind!.id).toBe('a')
    expect(bindPoint(e, l.aBind!)).toEqual({ x: 180, y: 50 }); expect(m.a).toEqual({ x: 0, y: 50 })
  })
  it('flattens one shape into points, and several into one path with all outlines', () => {
    const round = run('flatten', shape('a', 'rect', 0, 0, 100, 100, { radius: 20, rotation: 45 }))!
    expect(round).toMatchObject({ rotation: 45, x: 0, y: 0, w: 100, h: 100, points: { length: 8 } })
    expect(round.radius).toBeUndefined()
    const two = run('flatten', shape('a', 'rect', 0, 0), shape('b', 'ellipse', 50, 50), shape('c', 'right-triangle', 20, 20, 50, 50, { flipX: true }))!
    expect(count(two)).toEqual([4, 4, 3])
    // None cuts a hole into another, though one was mirrored.
    for (const p of [{ x: 60, y: 60 }, { x: 65, y: 40 }, { x: 120, y: 120 }, { x: 5, y: 5 }]) expect(hit(two, p, 0)).toBe(true)
    const b = board([round])
    b.select(['a'])
    expect(() => combineSelected(b, 'flatten')).toThrow('already')
  })
  it('mirrors the gradient of a mirrored shape', () => {
    const g = (angle: number) => ({ type: 'linear', angle, stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff' }] })
    expect(run('flatten', shape('a', 'rect', 0, 0, 100, 100, { gradient: g(90), flipX: true }))!.gradient!.angle).toBe(-90)
    expect(run('flatten', shape('a', 'rect', 0, 0, 100, 100, { gradient: g(180), flipY: true }))!.gradient!.angle).toBe(0)
  })
})

describe('a path with several outlines', () => {
  const ring = run('subtract', shape('a', 'rect', 0, 0), shape('b', 'rect', 25, 25, 50, 50))!
  it('survives saving, and older files stay as they were', () => {
    const saved = serializeBoard([ring], '#ffffff'), [back] = parseBoard(saved).elements as PathEl[]
    expect(back).toEqual(ring)
    const old = path('p', [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 8 }])
    expect(JSON.parse(serializeBoard(parseBoard(file([old])).elements, '#ffffff')).elements[0]).toEqual(JSON.parse(JSON.stringify(old)))
    expect(elementSvg(old).match(/M/g)).toHaveLength(1)
  })
  it('is read with care', () => {
    const read = (subpaths: unknown) => (parseBoard(file([{ ...ring, subpaths } as PathEl])).elements[0] as PathEl).subpaths
    const good = ring.subpaths![0]
    for (const bad of [7, 'x', {}, [], [7], [[]], [[{ x: 0, y: 0 }]], [[{ x: 0, y: 'x' }, { x: 1, y: 1 }]], [[{ x: null, y: 0 }, { x: 1, y: 1 }]]]) expect(read(bad), JSON.stringify(bad)).toBeUndefined()
    expect(read([[{ x: 0 }], good])).toEqual([good])
    expect(read([[{ x: 0.5, y: 0.5, in: 'no' }, { x: 1e300, y: 0.5 }]])![0][1].x).toBeLessThanOrEqual(1)
    expect(read(Array(MAX_SUBPATHS + 50).fill(good))).toHaveLength(MAX_SUBPATHS)
    const long = Array.from({ length: 4999 }, (_, i) => ({ x: (i % 9) / 9, y: (i % 7) / 7 }))
    expect(read(Array(9).fill(long))!.flat().length).toBeLessThanOrEqual(MAX_SUBPATH_POINTS)
    expect(read([[...long, ...long]])).toBeUndefined()
    // Only paths have them.
    expect(parseBoard(file([{ ...shape('s', 'rect', 0, 0), subpaths: [good] } as El])).elements[0]).not.toHaveProperty('subpaths')
  })
  it('is drawn, clicked, mirrored, turned, scaled and blurred behind with its hole', () => {
    expect(elementSvg(ring)).toMatch(/^<path d="M[^M]+ZM[^M]+Z" fill="#ffffff"/)
    expect(outlinePath(ring).match(/M/g)).toHaveLength(2)
    expect(elementSvg({ ...ring, dash: 'dashed', strokeWidth: 2 }).match(/stroke-dasharray/g)).toHaveLength(2)
    const off = run('subtract', shape('a', 'rect', 0, 0), shape('b', 'rect', 60, 25, 30, 50))!, [m] = flip([off], new Set(['a']), 'x', 50) as PathEl[]
    expect(hit(off, { x: 75, y: 50 }, 0)).toBe(false); expect(hit(off, { x: 25, y: 50 }, 0)).toBe(true)
    expect(hit(m, { x: 25, y: 50 }, 0)).toBe(false); expect(hit(m, { x: 75, y: 50 }, 0)).toBe(true)
    const t = { ...off, rotation: 90 }
    expect(hit(t, { x: 50, y: 75 }, 0)).toBe(false); expect(hit(t, { x: 75, y: 50 }, 0)).toBe(true)
    // The outline counts as part of it, also around the hole.
    expect(hit({ ...ring, strokeWidth: 10 }, { x: 28, y: 50 }, 0)).toBe(true)
    const parts = run('exclude', shape('a', 'rect', 0, 0), shape('b', 'rect', 300, 0))!
    expect(bounds({ ...parts, rotation: 90 })).toMatchObject({ w: 100 })
    expect(reaches({ ...parts, closed: false }, { x: 290, y: -5, w: 20, h: 20 })).toBe(true)
  })
  it('has points that can be edited in every outline, counted through', () => {
    const b = board([ring])
    b.select(['a'])
    const now = () => b.get().elements[0] as PathEl, points = boardPoints(ring)
    expect(points).toHaveLength(8)
    const at = points[5], drag = dragTarget(ring, { kind: 'point', i: 5 }, at)!, moved = drag.to({ x: at.x + 3, y: at.y + 4 }, { shiftKey: false, altKey: false })
    expect(boardPoints(moved)[5].x).toBeCloseTo(at.x + 3); expect(boardPoints(moved)[5].y).toBeCloseTo(at.y + 4)
    expect(pathRings(moved)[0]).toEqual(pathRings(ring)[0])
    const tap = dragTarget(ring, { kind: 'piece', i: 7 }, { x: (points[7].x + points[4].x) / 2, y: (points[7].y + points[4].y) / 2 })!.tap!
    expect([tap.point, count(tap.path)]).toEqual([8, [4, 5]])
    nudgeAt(b, 'a', 6, 2, 0)
    expect(boardPoints(now())[6].x).toBeCloseTo(points[6].x + 2)
    toggleAt(b, 'a', 4)
    expect(now().subpaths![0][0].in).toBeDefined()
    for (const left of [[4, 3], [4, 2], [4]]) { removeAt(b, 'a', 4); expect(count(now())).toEqual(left) }
    b.undo()
    // Without its first outline the next one takes over.
    for (const left of [[3, 2], [2, 2], [2]]) { removeAt(b, 'a', 0); expect(count(now())).toEqual(left) }
    expect(now().subpaths).toBeUndefined()
  })
  it('gets a box around all of its outlines', () => {
    const e = fitRings(ring, [pathRings(ring)[0], [{ x: 150, y: 10 }, { x: 180, y: 10 }, { x: 180, y: 40 }]])
    expect(e).toMatchObject({ x: 0, w: 180, h: 100 })
    expect(segsBox(pathOutlines(e).flat())).toMatchObject({ x: 0, y: 0, w: 180 })
    expect(outlines(e)[1].some((p, i, all) => i > 0 && distToSegment({ x: 165, y: 10 }, all[i - 1], p) < 1e-6)).toBe(true)
  })
})
