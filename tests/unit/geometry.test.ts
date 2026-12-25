import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { ANCHORS, bindPoint, bounds, boxFromPoints, center, corners, hit, nearestAnchor, outline, resizeBox, resizeRotated, resizeTo, resolveBindings, rotate, scaleInto, translate, union, type Handle } from '../../src/renderer/src/canvas/geometry'
import { serializeBoard, SHAPES, type Box, type El, type LineEl, type Pt, type ShapeEl, type ShapeKind } from '../../src/renderer/src/canvas/model'
import { elementSvg, shapePoints } from '../../src/renderer/src/canvas/svg'

const shape = (id: string, kind: ShapeKind, x: number, y: number, w = 100, h = 100, extra: object = {}): El => ({
  id, type: 'shape', shape: kind, x, y, w, h, rotation: 0, opacity: 1, fill: '#fff', stroke: '#000', strokeWidth: 0, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000', align: 'center', ...extra
}) as El
const line = (id: string, a: Pt, b: Pt, extra: object = {}): LineEl => ({ id, type: 'line', a, b, ...boxFromPoints([a, b]), rotation: 0, opacity: 1, stroke: '#000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: false, ...extra }) as LineEl
const draw = (points: [number, number, number][], strokeWidth: number, extra: object = {}): El => ({ id: 'd', type: 'draw', x: 0, y: 0, w: 100, h: 100, rotation: 0, opacity: 1, stroke: '#000', strokeWidth, points, ...extra }) as El
const near = (p: Pt, q: Pt, digits = 6) => { expect(p.x).toBeCloseTo(q.x, digits); expect(p.y).toBeCloseTo(q.y, digits) }
const finite = (e: El) => expect([e.x, e.y, e.w, e.h].every(Number.isFinite), JSON.stringify(e)).toBe(true)

const HANDLES: Record<Handle, [number, number]> = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] }
const names = Object.keys(HANDLES) as Handle[]
const at = (b: Box, [nx, ny]: [number, number], rotation = 0) => rotate({ x: b.x + nx * b.w, y: b.y + ny * b.h }, center(b), rotation)
const opposite = (h: Handle): [number, number] => [1 - HANDLES[h][0], 1 - HANDLES[h][1]]

describe('hit testing', () => {
  it.each(['ellipse', 'diamond', 'triangle', 'star'] as const)('ignores the empty corner of a %s', (kind) => {
    const e = shape('a', kind, 0, 0)
    expect(hit(e, { x: 50, y: 50 }, 0)).toBe(true)
    expect(hit(e, { x: 4, y: 4 }, 0)).toBe(false)
    expect(hit(e, { x: 96, y: 4 }, 0)).toBe(false)
  })
  it('follows the notches of a star and the corner radius of a rectangle', () => {
    const s = shape('a', 'star', 0, 0)
    expect(hit(s, { x: 50, y: 69 }, 0)).toBe(true)
    expect(hit(s, { x: 50, y: 75 }, 0)).toBe(false)
    const r = shape('r', 'rect', 0, 0, 100, 100, { radius: 40 })
    expect(hit(r, { x: 5, y: 5 }, 0)).toBe(false)
    expect(hit(r, { x: 13, y: 13 }, 0)).toBe(true)
  })
  it.each(SHAPES)('counts the tolerance and half the stroke around a %s', (kind) => {
    // Straight up from the topmost point of every shape.
    const top = kind === 'rect' || kind === 'ellipse' ? { x: 50, y: 0 } : outline(shape('a', kind, 0, 0) as ShapeEl).reduce((best, p) => (p.y < best.y ? p : best))
    const p = { x: top.x, y: top.y - 3 }
    expect(hit(shape('a', kind, 0, 0), p, 0)).toBe(false)
    expect(hit(shape('a', kind, 0, 0), p, 4)).toBe(true)
    expect(hit(shape('a', kind, 0, 0, 100, 100, { strokeWidth: 8 }), p, 0)).toBe(true)
  })
  it('rotates the outline with the element', () => {
    const e = shape('a', 'triangle', 0, 0, 100, 100, { rotation: 180 })
    expect(hit(e, { x: 5, y: 5 }, 0)).toBe(true)
    expect(hit(e, { x: 5, y: 95 }, 0)).toBe(false)
  })
  it.each(SHAPES)('stays finite and selectable for a flat %s', (kind) => {
    const e = shape('a', kind, 0, 0, 100, 0, { strokeWidth: 2 })
    expect(hit(e, { x: 50, y: 0 }, 0)).toBe(true)
    expect(hit(e, { x: 50, y: 5 }, 0)).toBe(false)
  })
  it('covers the full width of freehand ink', () => {
    const ink = draw([[0, 0.5, 0.5], [1, 0.5, 0.5]], 20)
    expect(hit(ink, { x: 50, y: 68 }, 0)).toBe(true)
    expect(hit(ink, { x: 50, y: 73 }, 0)).toBe(false)
    expect(hit(draw([[0, 0.5, 1], [1, 0.5, 1]], 20), { x: 50, y: 78 }, 0)).toBe(true)
    expect(hit(draw([[0.5, 0.5, 0.5]], 20), { x: 50, y: 65 }, 0)).toBe(true)
    expect(hit(draw([], 20), { x: 50, y: 50 }, 0)).toBe(false)
  })
  it('covers the arrowheads that are drawn', () => {
    const e = line('l', { x: 0, y: 0 }, { x: 300, y: 100 }, { strokeWidth: 12, endArrow: true, startArrow: true })
    const heads = [...elementSvg(e).matchAll(/<polyline points="([^"]+)"/g)].map((m) => m[1].split(' ').map((p) => p.split(',').map(Number)))
    expect(heads).toHaveLength(2)
    for (const [x, y] of heads.flat()) expect(hit(e, { x, y }, 0)).toBe(true)
    const [x, y] = heads[0][0]
    expect(hit({ ...e, endArrow: false }, { x, y }, 0)).toBe(false)
  })
  it('works a billion pixels away', () => {
    const k = 1e9
    expect(hit(shape('a', 'ellipse', k, -k, 100, 100, { rotation: 30 }), { x: k + 50, y: -k + 2 }, 0)).toBe(true)
    expect(hit(shape('a', 'ellipse', k, -k, 100, 100, { rotation: 30 }), { x: k + 5, y: -k + 5 }, 0)).toBe(false)
    const r = resizeRotated({ x: k, y: -k, w: 100, h: 50 }, 30, 'se', { x: k + 300, y: -k + 200 })
    near(at(r, [0, 0], 30), at({ x: k, y: -k, w: 100, h: 50 }, [0, 0], 30), 4)
  })
})

describe('bounds', () => {
  it('handles empty and very long lists', () => {
    expect(union([])).toBeNull()
    expect(boxFromPoints([])).toEqual({ x: 0, y: 0, w: 0, h: 0 })
    expect(boxFromPoints(Array.from({ length: 300_000 }, (_, i) => ({ x: i, y: -i })))).toEqual({ x: 0, y: -299_999, w: 299_999, h: 299_999 })
  })
})

describe('resizing', () => {
  const box = { x: 10, y: 20, w: 120, h: 80 }
  const drags = [{ x: 260, y: 190 }, { x: 70, y: 55 }, { x: -900, y: -900 }, { x: 900, y: 900 }]

  it.each(names)('keeps the side opposite %s fixed at any angle, even when dragged past it', (h) => {
    for (const rotation of [0, 30, 90, 215]) for (const p of drags) for (const ratio of [false, true]) {
      const r = resizeRotated(box, rotation, h, p, { ratio })
      near(at(r, opposite(h), rotation), at(box, opposite(h), rotation))
      expect(Math.min(r.w, r.h)).toBeGreaterThanOrEqual(4 - 1e-9)
      if (ratio) expect(r.w / r.h).toBeCloseTo(1.5)
    }
  })
  it.each(names)('keeps the centre fixed when resizing %s from the centre', (h) => {
    for (const rotation of [0, 30]) for (const p of drags) near(center(resizeRotated(box, rotation, h, p, { fromCenter: true })), center(box))
  })
  it.each(names)('does not move anything when %s is grabbed but not dragged', (h) => {
    for (const rotation of [0, 30, 270]) {
      let b: Box = box
      for (let i = 0; i < 50; i++) b = resizeRotated(b, rotation, h, at(b, HANDLES[h], rotation))
      near(b, box); near({ x: b.w, y: b.h }, { x: 120, y: 80 })
    }
  })
  it('keeps both sides above the minimum with a side handle and a locked ratio', () => {
    const r = resizeBox({ x: 0, y: 0, w: 1000, h: 10 }, 'e', { x: 0, y: 0 }, { ratio: true })
    expect(r).toMatchObject({ w: 400, h: 4 })
  })
  it('does not enlarge something thinner than the minimum on the first move', () => {
    const thin = { x: 0, y: 0, w: 200, h: 2 }
    expect(resizeBox(thin, 'se', { x: 200, y: 2 }, { ratio: true })).toEqual(thin)
    expect(resizeBox(thin, 'se', { x: 201, y: 2 })).toEqual({ x: 0, y: 0, w: 201, h: 2 })
    expect(resizeBox(thin, 'se', { x: 100, y: 1 }, { ratio: true })).toEqual({ x: 0, y: 0, w: 100, h: 1 })
  })
  it('gives a resized box another height without moving its fixed corner', () => {
    const r = resizeTo(box, 40, 'nw', { w: 200, h: 33 })
    near(at(r, [1, 1], 40), at(box, [1, 1], 40))
  })
})

describe('group scaling', () => {
  const from = { x: 0, y: 0, w: 200, h: 100 }

  it('scales elements and line endpoints together', () => {
    const to = { x: 10, y: 10, w: 400, h: 50 }
    expect(scaleInto(shape('a', 'rect', 100, 50, 100, 50), from, to)).toMatchObject({ x: 210, y: 35, w: 200, h: 25 })
    expect(scaleInto(line('l', { x: 200, y: 0 }, { x: 0, y: 100 }), from, to)).toMatchObject({ a: { x: 410, y: 10 }, b: { x: 10, y: 60 }, x: 10, y: 10, w: 400, h: 50 })
  })
  it('stretches a quarter-turned element along the direction the group is stretched', () => {
    const e = shape('a', 'rect', 50, 0, 100, 100, { rotation: 90, w: 60, h: 20, x: 70, y: 40 })
    const before = bounds(e), after = bounds(scaleInto(e, from, { ...from, w: 400 }))
    near(after, { x: before.x * 2, y: before.y })
    near({ x: after.w, y: after.h }, { x: before.w * 2, y: before.h })
  })
  it('scales a rotated element evenly when the group keeps its ratio', () => {
    const e = shape('a', 'rect', 20, 20, 60, 30, { rotation: 33 })
    const r = scaleInto(e, from, { x: 0, y: 0, w: 400, h: 200 })
    near({ x: r.w, y: r.h }, { x: 120, y: 60 })
    near(center(r), { x: 100, y: 70 })
  })
  it('resizes along the local axes when given the element’s own box', () => {
    const e = shape('a', 'rect', 0, 0, 60, 30, { rotation: 90 })
    expect(scaleInto(e, e, { x: 0, y: 0, w: 90, h: 30 })).toMatchObject({ x: 0, y: 0, w: 90, h: 30 })
  })
  it('leaves an axis without extent alone', () => {
    const l = line('l', { x: 50, y: 0 }, { x: 50, y: 100 }), flat = shape('a', 'rect', 50, 0, 0, 100, { rotation: 0 })
    for (const h of names) {
      const zero = { x: 50, y: 0, w: 0, h: 100 }, to = resizeBox(zero, h, { x: -300, y: -300 })
      for (const e of [l, flat]) { const r = scaleInto(e, zero, to); finite(r); expect(r.x).toBe(50); expect(r.w).toBe(0) }
      const point = { x: 50, y: 0, w: 0, h: 0 }
      finite(scaleInto(l, point, resizeBox(point, h, { x: 300, y: 300 }, { ratio: true })))
    }
  })
})

describe('anchors', () => {
  it.each(SHAPES)('sit on the visible outline of a rotated %s', (kind) => {
    const e = shape('a', kind, 30, 40, 160, 90, { rotation: 25 })
    for (const [nx, ny] of ANCHORS) {
      const p = bindPoint(e, { id: 'a', nx, ny })
      const inward = { x: p.x + (center(e).x - p.x) * 0.02, y: p.y + (center(e).y - p.y) * 0.02 }
      const outward = { x: p.x - (center(e).x - p.x) * 0.02, y: p.y - (center(e).y - p.y) * 0.02 }
      expect(hit(e, inward, 0), `${nx},${ny}`).toBe(true)
      expect(hit(e, outward, 0), `${nx},${ny}`).toBe(false)
    }
  })
  it('puts star anchors on its tips and lower notch', () => {
    const pts = shapePoints('star', 100, 100)
    expect(ANCHORS.map(([nx, ny]) => bindPoint(shape('a', 'star', 0, 0), { id: 'a', nx, ny }))).toEqual([0, 2, 5, 8].map((i) => ({ x: expect.closeTo(pts[i].x), y: expect.closeTo(pts[i].y) })))
  })
  const a = shape('a', 'rect', 0, 0), p = { x: 100, y: 50 }
  it('skips hidden elements, lines and drawings, but not locked elements', () => {
    expect(nearestAnchor([{ ...a, hidden: true }, line('l', p, p), draw([[1, 0.5, 0.5]], 2)], p, 10)).toBeNull()
    expect(nearestAnchor([{ ...a, locked: true }], p, 10)?.bind).toEqual({ id: 'a', nx: 1, ny: 0.5 })
    expect(nearestAnchor([a], { x: 111, y: 50 }, 10)).toBeNull()
  })
  it('prefers the topmost element and skips anchors buried under another one', () => {
    expect(nearestAnchor([a, { ...a, id: 'b' }], p, 10)?.bind.id).toBe('b')
    const cover = shape('c', 'rect', 60, 20, 100, 60)
    expect(nearestAnchor([a, cover], p, 10)).toBeNull()
    expect(nearestAnchor([cover, a], p, 10)?.bind.id).toBe('a')
    expect(nearestAnchor([a, { ...cover, fill: 'none' } as El], p, 10)?.bind.id).toBe('a')
    expect(nearestAnchor([a, { ...cover, hidden: true }], p, 10)?.bind.id).toBe('a')
    // The corner of an ellipse's box covers nothing.
    expect(nearestAnchor([a, shape('c', 'ellipse', 95, 45, 200, 200)], p, 10)?.bind.id).toBe('a')
  })
  it('keeps anchors of elements that only touch', () => {
    expect(nearestAnchor([a, shape('b', 'rect', 100, 0, 100, 300)], p, 10)?.bind.id).toBe('a')
  })
})

describe('connectors', () => {
  const RIGHT = { nx: 1, ny: 0.5 }, LEFT = { nx: 0, ny: 0.5 }, TOP = { nx: 0.5, ny: 0 }
  const setup = (extra: El[] = [], order: 'under' | 'over' = 'over') => {
    const els = [shape('a', 'rect', 0, 0), shape('b', 'triangle', 300, 0), line('l', { x: 100, y: 50 }, { x: 325, y: 50 }, { aBind: { id: 'a', ...RIGHT }, bBind: { id: 'b', ...LEFT } })]
    const b = createBoard(serializeBoard(order === 'over' ? [...els, ...extra] : [...extra, ...els], '#fff'))
    const get = <T extends El = El>(id: string) => b.get().elements.find((e) => e.id === id) as T
    const attached = () => {
      const l = get<LineEl>('l')
      near(l.a, bindPoint(get('a'), l.aBind!)); near(l.b, bindPoint(get('b'), l.bBind!))
      expect({ x: l.x, y: l.y, w: l.w, h: l.h }).toEqual(boxFromPoints([l.a, l.b]))
    }
    return { b, get, attached }
  }

  it('follow move, resize, rotation, group scaling, undo and redo', () => {
    const { b, get, attached } = setup()
    const start = get<LineEl>('l')
    b.select(['b']); b.nudge(40, 90); attached()
    b.patch(['b'], (e) => ({ ...e, ...resizeRotated(e, 0, 'se', { x: 700, y: 500 }) })); attached()
    b.patch(['a'], (e) => ({ ...e, rotation: 70 })); attached()
    const from = union(['a', 'b'].map((id) => bounds(get(id))))!
    b.patch(['a', 'b', 'l'], (e) => scaleInto(e, from, { x: -50, y: 0, w: 900, h: 80 })); attached()
    const end = get<LineEl>('l')
    for (let i = 0; i < 4; i++) { b.undo(); attached() }
    expect(get('l')).toEqual(start)
    for (let i = 0; i < 4; i++) { b.redo(); attached() }
    expect(get('l')).toEqual(end)
  })
  it('stay on the far element when moved together with the near one', () => {
    const { b, get, attached } = setup()
    b.select(['a', 'l']); b.nudge(10, 60)
    expect(get<LineEl>('l').bBind?.id).toBe('b')
    attached()
  })
  it('stay attached to something outside a frame that moves', () => {
    const frame = { ...shape('f', 'rect', -50, -50, 300, 300), type: 'frame' } as El
    const { b, get, attached } = setup([frame], 'under')
    b.select(['f']); b.nudge(0, 25)
    expect(get('a').y).toBe(25)
    expect(get<LineEl>('l').bBind?.id).toBe('b')
    attached()
  })
  it('come loose when moved alone', () => {
    const { b, get } = setup()
    b.select(['l']); b.nudge(0, 10)
    expect(get('l')).toMatchObject({ a: { x: 100, y: 60 }, b: { x: 325, y: 60 }, aBind: undefined, bBind: undefined })
  })
  it('duplicate with what was copied and let go of the rest', () => {
    const { b, get } = setup()
    b.select(['a', 'l']); b.duplicate()
    const [a2, l2] = b.get().elements.slice(3) as [El, LineEl]
    expect(l2.aBind).toEqual({ id: a2.id, ...RIGHT })
    expect(l2.bBind).toBeUndefined()
    expect(l2.b).toEqual({ x: 345, y: 70 })
    expect(get<LineEl>('l').bBind?.id).toBe('b')
  })
  it('release one end when its element is deleted and reattach on undo', () => {
    const { b, get, attached } = setup()
    b.select(['b']); b.remove()
    expect(get<LineEl>('l')).toMatchObject({ b: { x: 325, y: 50 }, bBind: undefined, aBind: { id: 'a' } })
    b.undo(); attached()
  })
  it('can join two sides of the same shape', () => {
    const loop = line('l', { x: 0, y: 0 }, { x: 0, y: 0 }, { aBind: { id: 'a', ...RIGHT }, bBind: { id: 'a', ...TOP } })
    const [, l] = resolveBindings([shape('a', 'rect', 10, 0), loop]) as [El, LineEl]
    expect([l.a, l.b]).toEqual([{ x: 110, y: 50 }, { x: 60, y: 0 }])
    const moved = translate(l, 5, 5, new Set(['a', 'l'])) as LineEl
    expect([moved.aBind, moved.bBind]).toEqual([l.aBind, l.bBind])
  })
  it('never attach to a line, itself included', () => {
    const self = line('l', { x: 0, y: 0 }, { x: 100, y: 0 }, { bBind: { id: 'l', nx: 0.5, ny: 0.5 } })
    const [once] = resolveBindings([self]) as [LineEl]
    expect(once).toMatchObject({ b: { x: 100, y: 0 }, bBind: undefined })
  })
  it('leaves the list untouched when nothing moved', () => {
    const { b } = setup()
    expect(resolveBindings(b.get().elements)).toBe(b.get().elements)
  })
  it('marks corners in order for rotated boxes', () => {
    near(corners(shape('a', 'rect', 0, 0, 100, 50, { rotation: 180 }))[0], { x: 100, y: 50 })
  })
})
