import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { bindPoint, bounds, hit, resizeBox, resizeRotated, rotate, center } from '../../src/renderer/src/canvas/geometry'
import { parseBoard, serializeBoard, type El, type LineEl } from '../../src/renderer/src/canvas/model'
import { snapMove, snapPoint } from '../../src/renderer/src/canvas/snap'
import { elementSvg } from '../../src/renderer/src/canvas/svg'

const rect = (id: string, x: number, y: number, w = 100, h = 100, extra: object = {}): El => ({
  id, type: 'shape', shape: 'rect', x, y, w, h, rotation: 0, opacity: 1, fill: '#fff', stroke: '#000', strokeWidth: 1, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000', align: 'center', ...extra
}) as El
const line = (id: string, extra: object = {}): El => ({ id, type: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, x: 0, y: 0, w: 10, h: 0, rotation: 0, opacity: 1, stroke: '#000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, ...extra }) as El
const on = { threshold: 6, objects: true, grid: false }

describe('snapping', () => {
  it('aligns edges and centres within the threshold', () => {
    const s = snapMove({ x: 104, y: 300, w: 50, h: 50 }, [{ x: 100, y: 0, w: 100, h: 100 }], on)
    expect(s.dx).toBe(-4)
    expect(s.guides.some((g) => g.type === 'line' && g.axis === 'x' && g.at === 100)).toBe(true)
    expect(snapMove({ x: 123, y: 300, w: 50, h: 50 }, [{ x: 100, y: 0, w: 100, h: 100 }], on).dx).toBe(2)
  })
  it('leaves boxes alone beyond the threshold or when disabled', () => {
    const others = [{ x: 100, y: 0, w: 100, h: 100 }]
    expect(snapMove({ x: 110, y: 300, w: 33, h: 50 }, others, on).dx).toBe(0)
    expect(snapMove({ x: 104, y: 300, w: 50, h: 50 }, others, { ...on, objects: false })).toEqual({ dx: 0, dy: 0, guides: [] })
  })
  it('repeats the gap between neighbours', () => {
    const s = snapMove({ x: 283, y: 7, w: 100, h: 77 }, [{ x: 0, y: 0, w: 100, h: 100 }, { x: 140, y: 0, w: 100, h: 100 }], on)
    expect(s.dx).toBe(-3)
    expect(s.guides.filter((g) => g.type === 'gap')).toHaveLength(2)
  })
  it('falls back to the grid', () => {
    expect(snapMove({ x: 27, y: 52, w: 10, h: 10 }, [], { ...on, grid: true })).toMatchObject({ dx: -7, dy: 8 })
    expect(snapPoint({ x: 27, y: 52 }, { x: true, y: false }, [], { ...on, grid: true })).toMatchObject({ dx: -7, dy: 0 })
  })
})

describe('geometry', () => {
  it('resizes from each side, with ratio and from the centre', () => {
    const b = { x: 0, y: 0, w: 100, h: 50 }
    expect(resizeBox(b, 'e', { x: 150, y: 0 })).toEqual({ x: 0, y: 0, w: 150, h: 50 })
    expect(resizeBox(b, 'nw', { x: -100, y: 0 }, { ratio: true })).toEqual({ x: -100, y: -50, w: 200, h: 100 })
    expect(resizeBox(b, 'e', { x: 120, y: 0 }, { fromCenter: true })).toEqual({ x: -20, y: 0, w: 140, h: 50 })
  })
  it('keeps the opposite corner fixed when resizing a rotated box', () => {
    const b = { x: 0, y: 0, w: 100, h: 50 }, before = rotate({ x: 0, y: 0 }, center(b), 30)
    const r = resizeRotated(b, 30, 'se', { x: 180, y: 140 })
    const after = rotate({ x: r.x, y: r.y }, center(r), 30)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
  })
  it('hits rotated shapes and lines', () => {
    expect(hit(rect('a', 0, 0, 200, 20, { rotation: 90 }), { x: 100, y: 90 }, 0)).toBe(true)
    expect(hit(rect('a', 0, 0, 200, 20, { rotation: 90 }), { x: 10, y: 10 }, 0)).toBe(false)
    expect(hit(line('l'), { x: 5, y: 3 }, 4)).toBe(true)
  })
})

describe('board', () => {
  const make = (els: El[]) => createBoard(serializeBoard(els, '#fff'))
  const byId = (b: ReturnType<typeof make>, id: string) => b.get().elements.find((e) => e.id === id)!

  it('keeps connectors attached, and releases them when the target is deleted', () => {
    const b = make([rect('a', 0, 0), rect('b', 300, 0), line('l', { aBind: { id: 'a', nx: 1, ny: 0.5 }, bBind: { id: 'b', nx: 0, ny: 0.5 } })])
    b.select(['b'])
    b.nudge(50, 20)
    const l = byId(b, 'l') as LineEl
    expect(l.a).toEqual({ x: 100, y: 50 })
    expect(l.b).toEqual(bindPoint(byId(b, 'b'), l.bBind!))
    expect(l.b).toEqual({ x: 350, y: 70 })
    b.remove()
    expect((byId(b, 'l') as LineEl).bBind).toBeUndefined()
    expect((byId(b, 'l') as LineEl).b).toEqual({ x: 350, y: 70 })
  })
  it('undoes and redoes, and returns to clean at the saved state', () => {
    const b = make([rect('a', 0, 0)])
    b.select(['a'])
    b.nudge(5, 0)
    expect(b.isDirty()).toBe(true)
    b.undo()
    expect(byId(b, 'a').x).toBe(0)
    expect(b.isDirty()).toBe(false)
    b.redo()
    expect(byId(b, 'a').x).toBe(5)
  })
  it('moves frame contents with the frame', () => {
    const b = make([rect('out', 900, 0), { ...rect('f', 0, 0, 400, 400), type: 'frame' } as El, rect('in', 50, 50)])
    b.select(['f'])
    b.nudge(10, 10)
    expect([byId(b, 'in').x, byId(b, 'out').x]).toEqual([60, 900])
  })
  it('remaps groups and connectors when duplicating', () => {
    const b = make([rect('a', 0, 0, 100, 100, { groupId: 'g' }), line('l', { groupId: 'g', aBind: { id: 'a', nx: 1, ny: 0.5 } })])
    b.select(['a', 'l'])
    b.duplicate()
    const [, , a2, l2] = b.get().elements
    expect(a2.groupId).not.toBe('g')
    expect(l2.groupId).toBe(a2.groupId)
    expect((l2 as LineEl).aBind!.id).toBe(a2.id)
  })
  it('distributes evenly and reorders', () => {
    const b = make([rect('a', 0, 0), rect('b', 110, 0), rect('c', 400, 0)])
    b.select(['a', 'b', 'c'])
    b.distribute('x')
    expect(b.get().elements.map((e) => e.x)).toEqual([0, 200, 400])
    b.select(['a'])
    b.order('forward')
    expect(b.get().elements.map((e) => e.id)).toEqual(['b', 'a', 'c'])
    b.order('front')
    expect(b.get().elements.map((e) => e.id)).toEqual(['b', 'c', 'a'])
  })
  it('zooms around a fixed point', () => {
    const b = make([])
    b.set({ viewport: { w: 800, h: 600 } })
    const world = () => { const c = b.get().camera; return [c.x + 200 / c.z, c.y + 100 / c.z] }
    const before = world()
    b.zoomAt(3, { x: 200, y: 100 })
    world().forEach((v, i) => expect(v).toBeCloseTo(before[i]))
  })
  it('round-trips paste and rejects unrelated text', () => {
    const b = make([rect('a', 0, 0)])
    b.select(['a'])
    expect(b.pasteText(b.copyText()!, { x: 500, y: 500 })).toBe(true)
    expect(bounds(b.get().elements[1])).toEqual({ x: 450, y: 450, w: 100, h: 100 })
    expect(b.pasteText('hello', { x: 0, y: 0 })).toBe(false)
  })
})

describe('files and svg', () => {
  it('rejects files that are not valid boards', () => {
    expect(() => parseBoard('{"nodes":[]}')).toThrow(/not a Canvas board/)
    expect(() => parseBoard('{"type":"canvas-board","version":2,"elements":[]}')).toThrow(/version 2/)
    expect(() => parseBoard('{"type":"canvas-board","version":1,"elements":[{"id":"a","type":"shape","x":null}]}')).toThrow(/damaged/)
    expect(parseBoard('').elements).toEqual([])
  })
  it('escapes values taken from board files', () => {
    const svg = elementSvg(rect('a', 0, 0, 10, 10, { fill: '"/><script>alert(1)</script>' }))
    expect(svg).not.toContain('<script>')
  })
})
