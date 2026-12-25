import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { flatten, nearestOn, pathSegs, pointOn, segsBox, splitSeg, type Seg } from '../../src/renderer/src/canvas/curves'
import { fitClosed } from '../../src/renderer/src/canvas/fit'
import { ANCHORS, arrowHeads, bendPoint, bindPoint, bounds, boxFromPoints, center, distToSegment, fitPath, hit, lineSegs, lineWith, oddAnchors, onLine, outline, pathPoints, reaches, rotate, scaleInto, translate, withRoute } from '../../src/renderer/src/canvas/geometry'
import { elementLabel, parseBoard, serializeBoard, SHAPES, type DrawEl, type El, type LineEl, type PathEl, type PathPt, type Pt, type ShapeEl, type ShapeKind } from '../../src/renderer/src/canvas/model'
import { bendPiece, finishPen, dragTarget, insertPoint, isSmooth, pullHandles, readTarget, removeAt, shapePath, shiftHandle, smoothed, straightened, togglePoint } from '../../src/renderer/src/canvas/pen'
import { elbowRoute } from '../../src/renderer/src/canvas/route'
import { snapSpot } from '../../src/renderer/src/canvas/snap'
import { elementSvg } from '../../src/renderer/src/canvas/svg'

const base = { rotation: 0, opacity: 1, stroke: '#000000', strokeWidth: 2, dash: 'solid' as const }
const shape = (id: string, kind: ShapeKind, x: number, y: number, w = 100, h = 100, extra: object = {}): ShapeEl => ({ ...base, id, type: 'shape', shape: kind, x, y, w, h, fill: '#ffffff', radius: 0, text: '', fontSize: 16, color: '#000000', align: 'center', ...extra })
const line = (id: string, a: Pt, b: Pt, extra: object = {}): LineEl => { const l = { ...base, id, type: 'line', a, b, x: 0, y: 0, w: 0, h: 0, startArrow: false, endArrow: false, ...extra } as LineEl; return lineWith(l, a, b) }
const path = (points: PathPt[], closed = true, extra: object = {}): PathEl => fitPath({ ...base, id: 'p', type: 'path', x: 0, y: 0, w: 0, h: 0, points: [], closed, fill: '#ff0000', ...extra } as PathEl, points)
const near = (p: Pt, q: Pt, digits = 5) => { expect(p.x).toBeCloseTo(q.x, digits); expect(p.y).toBeCloseTo(q.y, digits) }
const file = (...elements: unknown[]) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements })
const finite = (e: El) => { const { x, y, w, h } = bounds(e); expect([x, y, w, h].every(Number.isFinite), JSON.stringify(e).slice(0, 300)).toBe(true); expect(elementSvg(e)).not.toMatch(/NaN|Infinity|undefined/) }
const square = (points: Pt[]) => points.every((p, i) => !i || p.x === points[i - 1].x || p.y === points[i - 1].y)
const route = (l: LineEl) => [l.a, ...(l.via ?? []), l.b]
/** A wave with real curves on both sides. */
const WAVE: PathPt[] = [{ x: 0, y: 50, out: { x: 30, y: -40 } }, { x: 100, y: 50, in: { x: 70, y: -40 }, out: { x: 130, y: 140 } }, { x: 200, y: 50, in: { x: 170, y: 140 } }]

describe('curves', () => {
  const s: Seg = { a: { x: 0, y: 0 }, c1: { x: 0, y: 100 }, c2: { x: 100, y: 100 }, b: { x: 100, y: 0 } }
  it('measure exact boxes, not those of their control points', () => {
    expect(segsBox([s])).toEqual({ x: 0, y: 0, w: 100, h: 75 })
    const all = boxFromPoints(flatten(pathSegs(WAVE, false))), box = segsBox(pathSegs(WAVE, false))
    near(all, box, 1); near({ x: all.w, y: all.h }, { x: box.w, y: box.h }, 1)
  })
  it('split without changing the line, and find the nearest place', () => {
    const [p, q] = splitSeg(s, 0.3)
    for (const t of [0, 0.25, 0.5, 1]) { near(pointOn(p, t), pointOn(s, 0.3 * t)); near(pointOn(q, t), pointOn(s, 0.3 + 0.7 * t)) }
    const hit = nearestOn([s], { x: 50, y: 200 })
    expect(hit.t).toBeCloseTo(0.5, 3)
    expect(hit.dist).toBeCloseTo(125, 3)
  })
})

describe('shapes', () => {
  const kinds = SHAPES.filter((k) => k !== 'rect' && k !== 'ellipse')
  it.each(kinds)('%s fills its box exactly and is drawn as hit testing sees it', (kind) => {
    for (const [w, h] of [[160, 90], [40, 300], [300, 20]]) {
      const e = shape('a', kind, 0, 0, w, h), box = boxFromPoints(outline(e))
      // A star does not reach every side.
      if (kind !== 'star') { near(box, { x: 0, y: 0 }, 1); near({ x: box.w, y: box.h }, { x: w, y: h }, 1) }
      finite(e)
      expect(elementSvg(e)).toMatch(/^<(polygon|path) /)
      expect(elementSvg(e)).not.toMatch(/marker|filter|style=|class=/)
    }
  })
  it.each(SHAPES)('%s has anchors on its outline that connectors reach', (kind) => {
    const e = shape('a', kind, 10, 20, 170, 80, { rotation: 20 })
    for (const [nx, ny] of ANCHORS) {
      const p = bindPoint(e, { id: 'a', nx, ny }), q = rotate(p, center(e), -20)
      if (kind === 'rect' || kind === 'ellipse') continue
      const pts = outline(e).map((o) => ({ x: o.x + 10, y: o.y + 20 }))
      expect(Math.min(...pts.slice(1).map((b, i) => distToSegment(q, pts[i], b)))).toBeLessThan(0.05)
    }
  })
  it('ignore clicks in the empty parts of their box', () => {
    const misses: [ShapeKind, Pt][] = [['cross', { x: 10, y: 10 }], ['heart', { x: 50, y: 6 }], ['right-triangle', { x: 80, y: 20 }], ['speech-bubble', { x: 80, y: 95 }], ['block-arrow', { x: 10, y: 10 }], ['cloud', { x: 3, y: 3 }], ['cylinder', { x: 1, y: 1 }], ['parallelogram', { x: 4, y: 10 }]]
    for (const [kind, p] of misses) {
      expect(hit(shape('a', kind, 0, 0), p, 0), kind).toBe(false)
      expect(hit(shape('a', kind, 0, 0), { x: 40, y: 60 }, 0), kind).toBe(true)
    }
  })
  it('keep the front edge of a cylinder empty, so it does not cover the body', () => {
    const svg = elementSvg(shape('a', 'cylinder', 0, 0, 100, 100, { dash: 'dashed' }))
    expect(svg.match(/<path /g)).toHaveLength(2)
    expect(svg.match(/fill="none"/g)).toHaveLength(1)
  })
})

describe('curved lines', () => {
  const l = line('l', { x: 0, y: 0 }, { x: 200, y: 0 }, { route: 'curve', bend: { x: 0, y: -0.25 }, endArrow: true })
  it('pass through the handle, and their box, hits and marquee follow the curve', () => {
    near(bendPoint(l), { x: 100, y: -50 })
    expect(l).toMatchObject({ x: 0, y: -50, w: 200, h: 50 })
    expect(onLine(l, { x: 100, y: -50 }, 1)).toBe(true)
    expect(hit(l, { x: 100, y: 0 }, 5)).toBe(false)
    expect(reaches(l, { x: 90, y: -30, w: 20, h: 25 })).toBe(false)
    expect(reaches(l, { x: 90, y: -60, w: 20, h: 25 })).toBe(true)
  })
  it('keep their form when moved, turned and scaled', () => {
    near(bendPoint(translate(l, 30, 40) as LineEl), { x: 130, y: -10 })
    near(bendPoint(lineWith(l, { x: 0, y: 0 }, { x: 0, y: 200 })), { x: 50, y: 100 })
    const wide = scaleInto(l, { x: 0, y: -50, w: 200, h: 50 }, { x: 0, y: -50, w: 100, h: 100 }) as LineEl
    near(bendPoint(wide), { x: 50, y: -50 }); near(wide, { x: 0, y: -50 }); near({ x: wide.w, y: wide.h }, { x: 100, y: 100 })
    const slanted = line('s', { x: 10, y: 0 }, { x: 150, y: 90 }, { route: 'curve', bend: { x: 0.2, y: 0.6 } }), from = bounds(slanted), to = { x: -40, y: 7, w: 310, h: 44 }, r = bounds(scaleInto(slanted, from, to))
    near(r, to); near({ x: r.w, y: r.h }, { x: to.w, y: to.h })
  })
  it('point arrowheads along the end of the curve', () => {
    const [[p, tip, q]] = arrowHeads(l), back = { x: (p.x + q.x) / 2 - tip.x, y: (p.y + q.y) / 2 - tip.y }
    expect(tip).toEqual({ x: 200, y: 0 })
    // The curve comes down at 45 degrees.
    expect(back.x).toBeCloseTo(back.y, 5)
    expect(back.x).toBeLessThan(0)
  })
  it('stretch dashes over the length of the curve', () => {
    const [, on, off] = /stroke-dasharray="([\d.]+) ([\d.]+)"/.exec(elementSvg({ ...l, dash: 'dashed' }))!.map(Number)
    const pts = flatten(lineSegs(l)), len = pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0), turns = (len - on) / (on + off)
    expect(len).toBeGreaterThan(225)
    expect(Math.abs(turns - Math.round(turns))).toBeLessThan(0.01)
  })
  it('are drawn as before when straight', () => {
    const plain = line('l', { x: 0, y: 0 }, { x: 200, y: 0 })
    expect(plain).not.toHaveProperty('via')
    expect(elementSvg(plain)).toBe('<line x1="0" y1="0" x2="200" y2="0" stroke="#000000" stroke-width="2" stroke-linecap="round"/>')
    expect(Object.keys(withRoute(withRoute(plain, 'elbow'), 'straight')).sort()).toEqual(Object.keys(plain).sort())
  })
})

describe('elbow connectors', () => {
  const sides = { top: { nx: 0.5, ny: 0 }, right: { nx: 1, ny: 0.5 }, bottom: { nx: 0.5, ny: 1 }, left: { nx: 0, ny: 0.5 } }, names = Object.keys(sides) as (keyof typeof sides)[]
  const out = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } }
  const connect = (a: El, b: El, from: keyof typeof sides, to: keyof typeof sides) =>
    createBoard(file(a, b, { ...line('l', { x: 0, y: 0 }, { x: 1, y: 1 }), route: 'elbow', aBind: { id: 'a', ...sides[from] }, bBind: { id: 'b', ...sides[to] } }))
  const lineOf = (b: ReturnType<typeof createBoard>) => b.get().elements.find((e) => e.id === 'l') as LineEl

  it('leave every side straight out and go around both shapes, wherever they are', () => {
    for (const [x, y] of [[300, 0], [300, 200], [-300, 40], [0, 300], [40, -260], [130, 30], [-160, -160]]) for (const from of names) for (const to of names) {
      const a = shape('a', 'rect', 0, 0), b = shape('b', 'ellipse', x, y), l = lineOf(connect(a, b, from, to)), pts = route(l), why = `${from} to ${to} at ${x},${y}: ${JSON.stringify(pts)}`
      expect(square(pts), why).toBe(true)
      expect(pts.length, why).toBeLessThan(8)
      const first = { x: Math.sign(pts[1].x - pts[0].x), y: Math.sign(pts[1].y - pts[0].y) }, last = { x: Math.sign(pts.at(-2)!.x - pts.at(-1)!.x), y: Math.sign(pts.at(-2)!.y - pts.at(-1)!.y) }
      expect([first, last], why).toEqual([out[from], out[to]])
      for (const e of [a, b]) expect(reaches(l, { x: e.x + 1, y: e.y + 1, w: e.w - 2, h: e.h - 2 }), why).toBe(false)
      expect(bounds(l)).toEqual(boxFromPoints(pts))
    }
  })
  it('turn in the middle of the gap, also a narrow one', () => {
    expect(lineOf(connect(shape('a', 'rect', 0, 0), shape('b', 'rect', 300, 80), 'right', 'left')).via).toEqual([{ x: 200, y: 50 }, { x: 200, y: 130 }])
    expect(lineOf(connect(shape('a', 'rect', 0, 0), shape('b', 'rect', 110, 80), 'right', 'left')).via).toEqual([{ x: 105, y: 50 }, { x: 105, y: 130 }])
  })
  it('follow their shapes, also when only their size changes, and reopen the same', () => {
    const b = connect(shape('a', 'rect', 0, 0), shape('b', 'rect', 300, 80), 'right', 'left')
    b.select(['b']); b.nudge(0, 100)
    expect(lineOf(b).via).toEqual([{ x: 200, y: 50 }, { x: 200, y: 230 }])
    b.patch(['a'], (e) => ({ ...e, rotation: 90 }))
    // The right side now faces down.
    expect(route(lineOf(b))[1]).toMatchObject({ x: 50 })
    const again = createBoard(b.serialize())
    expect(again.get().elements).toEqual(b.get().elements.map((e) => expect.objectContaining(JSON.parse(JSON.stringify(e)))))
    expect(again.isDirty()).toBe(false)
    b.undo(); b.undo()
    expect(lineOf(b).via).toEqual([{ x: 200, y: 50 }, { x: 200, y: 130 }])
  })
  it('take the longer direction first without shapes, and survive overlapping ones', () => {
    expect(elbowRoute({ x: 0, y: 0 }, { x: 100, y: 40 })).toEqual([{ x: 50, y: 0 }, { x: 50, y: 40 }])
    expect(elbowRoute({ x: 0, y: 0 }, { x: 40, y: 100 })).toEqual([{ x: 0, y: 50 }, { x: 40, y: 50 }])
    expect(elbowRoute({ x: 0, y: 0 }, { x: 100, y: 0 })).toEqual([])
    expect(elbowRoute({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual([])
    for (const from of names) for (const to of names) {
      const l = lineOf(connect(shape('a', 'rect', 0, 0), shape('b', 'rect', 30, 20), from, to))
      expect(square(route(l))).toBe(true)
      finite(l)
    }
  })
  it('stay fast on a large board', () => {
    const els: El[] = Array.from({ length: 1000 }, (_, i) => shape(`s${i}`, 'rect', (i % 40) * 200, Math.floor(i / 40) * 200))
    const lines = Array.from({ length: 900 }, (_, i) => ({ ...line(`l${i}`, { x: 0, y: 0 }, { x: 1, y: 1 }), route: 'elbow', aBind: { id: `s${i}`, ...sides.right }, bBind: { id: `s${i + 41}`, ...sides.left } }))
    const b = createBoard(file(...els, ...lines))
    b.select(['s500'])
    const t = performance.now()
    for (let i = 0; i < 20; i++) b.nudge(1, 1)
    // Only the lines of the moved shape are worked out again.
    expect((performance.now() - t) / 20).toBeLessThan(15)
  })
})

describe('paths', () => {
  it('have a box around the drawn curve and keep their place when refitted at an angle', () => {
    const e = path(WAVE, false)
    near(e, { x: 0, y: e.y }); expect(e.h).toBeLessThan(180); expect(e.w).toBeCloseTo(200)
    const turned = { ...e, rotation: 35 }, before = pathPoints(turned).map((p) => rotate(p, center(turned), 35))
    const moved = fitPath(turned, pathPoints(turned).map((p, i) => (i === 2 ? { ...p, x: 400 } : p))), after = pathPoints(moved).map((p) => rotate(p, center(moved), 35))
    near(after[0], before[0]); near(after[1], before[1])
    const real = bounds(turned), pts = boxFromPoints(outline(turned).map((p) => rotate({ x: p.x + turned.x, y: p.y + turned.y }, center(turned), 35)))
    near(real, pts, 1); near({ x: real.w, y: real.h }, { x: pts.w, y: pts.h }, 1)
  })
  it('are hit on the line when open and inside when closed', () => {
    const zig = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]
    expect(hit(path(zig, false), { x: 70, y: 30 }, 2)).toBe(false)
    expect(hit(path(zig, false), { x: 60, y: 60 }, 2)).toBe(false)
    expect(hit(path(zig), { x: 70, y: 30 }, 0)).toBe(true)
    expect(hit(path(zig), { x: 50, y: 51 }, 2)).toBe(true)
    expect(reaches(path(zig, false), { x: 10, y: 40, w: 50, h: 50 })).toBe(false)
    expect(elementSvg(path(zig, false))).toContain('fill="none"')
    expect(elementSvg(path(zig))).toMatch(/d="M0 0L100 0L100 100L0 0Z" fill="#ff0000"/)
  })
  it('gain a point without changing, and toggle between corner and smooth', () => {
    const more = insertPoint(WAVE, false, 1, 0.4), before = flatten(pathSegs(WAVE, false))
    expect(more).toHaveLength(4)
    expect(isSmooth(more[2])).toBe(true)
    for (const p of before.filter((_, i) => i % 7 === 0)) expect(nearestOn(pathSegs(more, false), p).dist).toBeLessThan(0.05)
    const corners = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], round = togglePoint(corners, 0, true)
    expect(isSmooth(round[0])).toBe(true)
    expect(togglePoint(round, 0, true)).toEqual(corners)
    expect(togglePoint(corners, 0, false)[0]).not.toHaveProperty('in')
    expect(insertPoint(corners, true, 2, 0.5)[3]).toEqual({ x: 50, y: 50 })
  })
  it('turn both handles of a smooth point unless told otherwise', () => {
    const pts: PathPt[] = pullHandles([{ x: 0, y: 0 }], 0, { x: 10, y: 0 }, false)
    expect(pts[0].in).toEqual({ x: -10, y: 0 })
    const both = shiftHandle(pts, 0, 'out', { x: 0, y: 20 }, false)
    near(both[0].in!, { x: 0, y: -20 })
    const free = shiftHandle(pts, 0, 'out', { x: 0, y: 20 }, true)
    expect(free[0].in).toEqual({ x: -10, y: 0 })
    // Once broken, the handles stay independent.
    expect(shiftHandle(free, 0, 'out', { x: 5, y: 5 }, false)[0].in).toEqual({ x: -10, y: 0 })
  })
  it('are dragged on the board even when rotated', () => {
    const e = { ...path([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }]), rotation: 90 }, drag = dragTarget(e, readTarget('point:1')!, { x: 0, y: 0 })!
    const next = drag.to({ x: 200, y: 200 }, { shiftKey: false, altKey: false }), world = pathPoints(next).map((p) => rotate(p, center(next), 90))
    near(world[1], { x: 200, y: 200 })
    near(world[0], drag.others[0])
    expect(readTarget('se')).toBeNull()
    expect(dragTarget(e, { kind: 'point', i: 9 }, { x: 0, y: 0 })).toBeNull()
  })
  it('come from the pen as one undo step, and a single point leaves nothing', () => {
    const b = createBoard('')
    b.set({ pen: { points: [{ x: 5, y: 5 }] } })
    finishPen(b)
    expect(b.get()).toMatchObject({ elements: [], pen: null, canUndo: false })
    b.set({ pen: { points: [{ x: 5, y: 5 }, { x: 60, y: 5 }, { x: 60, y: 90 }] } })
    b.undo()
    expect(b.get().pen!.points).toHaveLength(2)
    b.set({ pen: { points: [{ x: 5, y: 5 }, { x: 60, y: 5 }, { x: 60, y: 90 }] } })
    finishPen(b, true)
    expect(b.get().elements).toMatchObject([{ type: 'path', closed: true, x: 5, y: 5, w: 55, h: 85 }])
    const { id } = b.get().elements[0]
    removeAt(b, id, 0)
    expect(b.get().elements).toMatchObject([{ x: 60, w: 0.01, h: 85 }])
    removeAt(b, id, 0)
    expect(b.get().elements).toEqual([])
    b.undo(); b.undo(); b.undo()
    expect(b.get()).toMatchObject({ elements: [], canUndo: false })
  })
})

describe('closing a drawing', () => {
  const stroke = (at: (t: number) => Pt, n = 300, jitter = 0.4) => Array.from({ length: n }, (_, i) => { const p = at(i / (n - 1)), k = Math.sin(i * 12.9898) * 43758.5453, r = (k - Math.floor(k) - 0.5) * 2 * jitter; return { x: p.x + r, y: p.y - r } })
  const off = (raw: Pt[], pts: PathPt[]) => { const segs = pathSegs(pts, true); return Math.max(...raw.map((p) => nearestOn(segs, p).dist)) }
  it('keeps a circle round with few points', () => {
    const raw = stroke((t) => ({ x: 100 * Math.cos(t * 6.1), y: 100 * Math.sin(t * 6.1) })), pts = fitClosed(raw)!
    expect(pts.length).toBeLessThanOrEqual(12)
    expect(off(raw, pts)).toBeLessThan(5)
    expect(pts.every(isSmooth)).toBe(true)
  })
  it('keeps the corners of a square and drops an overshoot', () => {
    const corners = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }, { x: 0, y: -18 }]
    const pts = fitClosed(stroke((t) => { const k = Math.min(3, Math.floor(t * 4)), u = t * 4 - k; return { x: corners[k].x + (corners[k + 1].x - corners[k].x) * u, y: corners[k].y + (corners[k + 1].y - corners[k].y) * u } }))!
    expect(pts.length).toBeLessThanOrEqual(6)
    for (const c of corners.slice(0, 4)) expect(Math.min(...pts.map((p) => Math.hypot(p.x - c.x, p.y - c.y)))).toBeLessThan(6)
  })
  it('stays limited for long scribbles and refuses strokes that surround nothing', () => {
    const pts = fitClosed(stroke((t) => ({ x: Math.cos(t * 6.28) * (200 + 60 * Math.sin(t * 90)), y: Math.sin(t * 6.28) * (200 + 60 * Math.sin(t * 90)) }), 20_000))!
    expect(pts.length).toBeLessThanOrEqual(40)
    expect(fitClosed([{ x: 0, y: 0 }])).toBeNull()
    expect(fitClosed(stroke((t) => ({ x: t * 300, y: 0 })))).toBeNull()
    expect(fitClosed(Array(50).fill({ x: 3, y: 3 }))).toBeNull()
  })
  it('replaces the drawing in place as one step', () => {
    const raw = stroke((t) => ({ x: 50 + 50 * Math.cos(t * 6.2), y: 50 + 50 * Math.sin(t * 6.2) })), draw = { id: 'd', type: 'draw', x: 0, y: 0, w: 100, h: 100, rotation: 30, opacity: 0.5, name: 'Blob', stroke: '#112233', strokeWidth: 3, points: raw.map((p) => [p.x / 100, p.y / 100, 0.5]) } as DrawEl
    const b = createBoard(serializeBoard([draw, shape('a', 'rect', 0, 0)], '#ffffff')), was = bounds({ ...draw, rotation: 0 })
    b.select(['d'])
    expect(b.closeShape()).toEqual(['d'])
    const [e] = b.get().elements as [PathEl]
    expect(e).toMatchObject({ id: 'd', type: 'path', closed: true, name: 'Blob', opacity: 0.5, stroke: '#112233', strokeWidth: 3, rotation: 30, fill: 'none' })
    near(center(e), center(was), -1)
    b.undo()
    expect(b.get().elements[0]).toEqual(draw)
    expect(b.get().canUndo).toBe(false)
  })
})

describe('snapping points', () => {
  const on = { threshold: 6, objects: true, grid: false }, tri = shape('t', 'triangle', 0, 0)
  it('lands on anchors first, then on edges, other points and the grid', () => {
    const spots = oddAnchors(tri), boxes = [bounds(tri)]
    const at = (p: Pt, opts = on) => { const s = snapSpot(p, boxes, spots, opts); return { x: p.x + s.dx, y: p.y + s.dy, guides: s.guides.length } }
    expect(at({ x: 78, y: 53 })).toMatchObject({ x: 75, y: 50, guides: 2 })
    expect(at({ x: 103, y: 220 })).toEqual({ x: 100, y: 220, guides: 1 })
    expect(at({ x: 303, y: 218 }, { ...on, grid: true })).toEqual({ x: 300, y: 220, guides: 0 })
    expect(at({ x: 78, y: 53 }, { ...on, objects: false })).toEqual({ x: 78, y: 53, guides: 0 })
    // Lines up with another point of the same path from afar.
    const s = snapSpot({ x: 402, y: 900 }, [], [{ x: 400, y: 500 }], on)
    expect(s).toMatchObject({ dx: -2, dy: 0, guides: [{ type: 'line', axis: 'x', at: 400, from: 500, to: 900 }] })
  })
  it('knows the anchors of rotated boxes and of paths', () => {
    expect(oddAnchors(shape('r', 'rect', 0, 0))).toEqual([])
    expect(oddAnchors(shape('r', 'rect', 0, 0, 100, 100, { rotation: 45 }))).toHaveLength(4)
    near(oddAnchors(path([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }]))[1], { x: 50, y: 50 })
    // An open path that never crosses its middle still offers places on its line.
    const corner = path([{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }], false)
    for (const p of oddAnchors(corner)) expect(hit(corner, p, 0.01)).toBe(true)
  })
})

describe('files', () => {
  const all: El[] = [
    ...SHAPES.map((k, i) => shape(`s${i}`, k, i * 10, 0)), path(WAVE, false), { ...path(WAVE), id: 'q', rotation: 30 },
    line('c', { x: 0, y: 0 }, { x: 90, y: 40 }, { route: 'curve', bend: { x: 0.1, y: 0.4 } }), line('e', { x: 0, y: 0 }, { x: 90, y: 40 }, { route: 'elbow', endArrow: true })
  ]
  it('reopen every new element unchanged, with a name', () => {
    const text = serializeBoard(all, '#ffffff')
    expect(JSON.parse(createBoard(text).serialize())).toEqual(JSON.parse(text))
    for (const e of parseBoard(text).elements) { finite(e); expect(elementLabel(e)).toMatch(/^[A-Z][a-z]+/) }
  })
  it('repair damaged routes, bends and points, and never produce endless numbers', () => {
    const l = all.at(-1) as LineEl, p = path(WAVE)
    const odd = [
      { ...l, route: 'zigzag' }, { ...l, route: 'curve', bend: 'x' }, { ...l, route: 'curve', bend: { x: 1e300, y: -1e300 } }, { ...l, via: [null, { x: 'a' }] }, { ...l, route: 'elbow', a: { x: -1e308, y: 0 }, b: { x: 1e308, y: 1e308 } },
      { ...l, route: 'curve', a: { x: 1e308, y: 1e308 }, b: { x: -1e308, y: 1 } }, { ...p, w: 0, h: 0 }, { ...p, x: 1e308, w: 1e308 }, { ...p, points: [{ x: 1e300, y: 0 }, { x: -1e300, y: 1, in: { x: 1 } }] },
      { ...p, points: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }, { ...p, points: [{ x: 0, y: 0, in: 5, out: null }, { x: 1, y: 1 }], closed: 'yes', fill: 'url(#a)' }, { ...p, rotation: 1e308 }
    ]
    const { elements } = parseBoard(file(...odd))
    elements.forEach(finite)
    expect(elements[0]).not.toHaveProperty('route')
    expect(elements[3]).toMatchObject({ via: l.via })
    expect(elements[10]).toMatchObject({ closed: false, fill: 'none', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] })
    for (const points of [null, [], [{ x: 0, y: 0 }], [{ x: 0, y: 0 }, { x: null, y: 1 }], [[0, 0], [1, 1]]]) expect(() => parseBoard(file({ ...p, points }))).toThrow('damaged element')
  })
  it('measure a wrong box again', () => {
    const [e] = parseBoard(file({ ...path(WAVE), x: 0, y: 0, w: 100, h: 100, points: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }] })).elements
    expect(e).toMatchObject({ x: 0, y: 0, w: 300, h: 200, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] })
  })
  it('let connectors attach to paths', () => {
    const { elements } = parseBoard(file({ ...path([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }]) }, line('l', { x: 0, y: 0 }, { x: 500, y: 0 }, { aBind: { id: 'p', nx: 1, ny: 0.5 } })))
    near((elements[1] as LineEl).a, { x: 50, y: 50 })
  })
})

describe('curving paths and shapes', () => {
  const corners: PathPt[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }]
  it('flows through every point, keeps handles that were pulled, and can be taken back', () => {
    const closed = smoothed(corners, true), open = smoothed(corners, false)
    expect(closed.every(isSmooth)).toBe(true)
    expect(open.map((p) => [!!p.in, !!p.out])).toEqual([[false, true], [true, true], [true, true], [true, false]])
    for (const pts of [closed, open]) expect(straightened(pts)).toEqual(corners)
    const own = { x: 100, y: 0, out: { x: 140, y: 0 } }
    expect(smoothed([corners[0], own, corners[2]], false)[1]).toBe(own)
    expect(smoothed(corners.slice(0, 2), false)).toEqual(corners.slice(0, 2))
  })
  it.each([[corners, 1], [smoothed(corners, true), 1], [smoothed(corners, true), 3]])('bends a piece through the pointer', (pts, i) => {
    for (const t of [0.2, 0.5, 0.8]) {
      const to = { x: 170, y: 33 }, bent = bendPiece(pts, true, i, t, to, false)
      near(pointOn(pathSegs(bent, true)[i], t), to)
      expect(bent.map(({ x, y }) => ({ x, y }))).toEqual(corners)
      // Smooth points stay smooth, corners stay corners.
      expect(bent.map(isSmooth)).toEqual(pts.map(isSmooth))
    }
  })
  it('starts bending where the piece is, and adds a point when it is only clicked', () => {
    const e = { ...path(corners), rotation: 30 }, drag = dragTarget(e, readTarget('piece:1')!, center(e))!
    expect(drag.point).toBeUndefined()
    expect(drag.tap).toMatchObject({ point: 2, path: { points: { length: 5 } } })
    const still = drag.to(drag.from, { shiftKey: false, altKey: false }) as PathEl
    near(center(still), center(e)); near({ x: still.w, y: still.h }, { x: e.w, y: e.h })
  })
  it.each(SHAPES.flatMap((s) => [[s, 0], [s, 200]] as [ShapeKind, number][]))('turns a %s with radius %i into the same path', (kind, radius) => {
    const e = shape('s', kind, 40, 60, 160, 90, { radius, rotation: 25, flipX: true, name: 'Mine' }), p = shapePath(e)
    expect(p).toMatchObject({ id: 's', type: 'path', closed: true, name: 'Mine', fill: e.fill, stroke: e.stroke, strokeWidth: e.strokeWidth, rotation: 25 })
    expect(p).not.toHaveProperty('text')
    finite(p)
    // Inside and outside are the same all over.
    let same = 0, all = 0
    // A rounded corner stays one point.
    if (kind === 'rect') expect(p).toMatchObject({ points: { length: 4 }, ...(radius ? { radius } : {}) })
    for (let x = 0; x <= 240; x += 7) for (let y = 0; y <= 210; y += 7) { all++; if (hit(e, { x, y }, 0) === hit(p, { x, y }, 0)) same++ }
    expect(same / all).toBeGreaterThan(0.99)
  })
  it('changes shapes and paths in one undo step each, and stops editing points that are gone', () => {
    const board = createBoard(file(shape('a', 'rect', 0, 0, 200, 100), shape('b', 'star', 300, 0), shape('c', 'heart', 600, 0, 100, 100, { locked: true })))
    expect(board.toPath(['a', 'b', 'c'])).toEqual(['a', 'b'])
    expect(board.get().elements.map((e) => e.type)).toEqual(['path', 'path', 'shape'])
    board.curvePaths(true, ['b'])
    expect((board.get().elements[1] as PathEl).points.every((q) => q.in && q.out)).toBe(true)
    board.set({ editing: { id: 'a', mode: 'points' } })
    board.undo(); board.undo()
    expect(board.get().elements.map((e) => e.type)).toEqual(['shape', 'shape', 'shape'])
    expect(board.get().editing).toBeNull()
  })
})
