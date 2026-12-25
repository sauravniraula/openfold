import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { inkReach } from '../../src/renderer/src/canvas/geometry'
import { pictureBox } from '../../src/renderer/src/canvas/images'
import { masksOf } from '../../src/renderer/src/canvas/mask'
import { parseBoard, type El, type ImageEl, type ShapeEl } from '../../src/renderer/src/canvas/model'
import { shapePath } from '../../src/renderer/src/canvas/pen'
import { elementSvg } from '../../src/renderer/src/canvas/svg'

/** Strokes, line ends, clipping, variants and sizes of their own, where one meets another. */
const file = (elements: object[], groups: object[] = []) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements, groups })
const read = <T extends El>(e: object) => parseBoard(file([e])).elements[0] as T
const rect = (id: string, x: number, y: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w: 100, h: 40, rotation: 0, opacity: 1, fill: '#111111', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center', ...more })
const path = (more: object = {}) => ({ id: 'p', type: 'path', x: 0, y: 0, w: 100, h: 60, rotation: 0, opacity: 1, closed: true, fill: '#ffffff', stroke: '#111111', strokeWidth: 2, dash: 'solid', points: [{ x: 0, y: 1 }, { x: 0.5, y: 0 }, { x: 1, y: 1 }], ...more })
const frame = (id: string, x: number, y: number, more: object = {}) => ({ id, type: 'frame', x, y, w: 200, h: 60, rotation: 0, opacity: 1, fill: '#ffffff', ...more })
const RING = { color: '#2f5bea', width: 5, dash: 'solid', align: 'outside' } as const

describe('several strokes with ends and corners', () => {
  it('have them on every stroke of a path', () => {
    const svg = elementSvg(read(path({ cap: 'square', join: 'miter', strokes: [{ color: '#2f5bea', width: 6, dash: 'dashed' }, RING] })))
    expect(svg.match(/stroke-linejoin="miter"/g)).toHaveLength(3)
    expect(svg).not.toContain('stroke-linejoin="round"')
    expect(svg.match(/stroke-linecap="square"/g)).toHaveLength(1)
    expect(elementSvg(read(path({ strokes: [RING] }))).match(/stroke-linejoin="round"/g)).toHaveLength(2)
  })
  it('reach as far as the widest, and further with pointed corners', () => {
    const wide = path({ strokes: [{ color: '#2f5bea', width: 20, dash: 'solid' }] })
    expect(inkReach(read(wide))).toBe(10)
    expect(inkReach(read({ ...wide, join: 'miter' }))).toBeGreaterThan(12)
  })
  it('stay on a shape that becomes a path, which leaves behind what belongs to its words', () => {
    const p = shapePath(read<ShapeEl>(rect('a', 0, 0, { text: 'a', maxLines: 2, lineHeight: 1, strokes: [RING], strokeWidths: [1, 2, 3, 4] })))
    expect(p.strokes).toEqual([RING])
    for (const k of ['maxLines', 'lineHeight', 'text', 'strokeWidths']) expect(p).not.toHaveProperty(k)
  })
})

it('a frame that clips also cuts pointed corners near its edge', () => {
  const clip = (join?: string) => {
    const { elements, groups } = parseBoard(file([frame('f', 0, 0, { h: 200, clip: true }), path({ x: 12, y: 12, w: 60, h: 80, strokeWidth: 12, join })]))
    return masksOf(elements, groups).clip(elements[1])
  }
  expect(clip()).toBeUndefined()
  expect(clip('miter')).toBeDefined()
})

it('all of a picture is found, however it lies in its box', () => {
  const at = (more: object) => pictureBox({ x: 5, y: 5, w: 100, h: 100, ...more } as ImageEl, { w: 40, h: 20 })
  expect(at({})).toEqual({ x: 0, y: 0, w: 100, h: 100 })
  expect(at({ fit: 'fit' })).toEqual({ x: 0, y: 25, w: 100, h: 50 })
  expect(at({ fit: 'fill' })).toEqual({ x: -50, y: 0, w: 200, h: 100 })
  expect(at({ crop: { x: 0.5, y: 0.25, w: 0.25, h: 0.5 } })).toEqual({ x: -200, y: -50, w: 400, h: 200 })
})

describe('variants that are one frame with layout', () => {
  const LAYOUT = { direction: 'horizontal', gap: 10, padding: [10, 10, 10, 10], align: 'center', distribute: 'center', width: 'fixed', height: 'hug' }
  /** A row in two states whose frames have other names, and an instance of the first. */
  const rows = (more: object = {}) => {
    const kids = (g: string, w: number) => [rect(`${g}-a`, 0, 0, { groupId: g, frameId: `${g}-f`, w }), rect(`${g}-b`, 60, 0, { groupId: g, frameId: `${g}-f`, w: 30, fill: '#222222' })]
    const b = createBoard(file([
      frame('d-f', 0, 0, { groupId: 'd', name: 'Default', layout: LAYOUT, ...more }), ...kids('d', 40),
      frame('h-f', 0, 300, { groupId: 'h', name: 'Hover', fill: '#eeeeee', layout: LAYOUT, ...more, w: 240 }), ...kids('h', 80)
    ], [{ id: 'd', name: 'Row / Default', component: true }, { id: 'h', name: 'Row / Hover', component: true }]))
    b.select(b.groupMembers('d')); b.duplicate(500)
    b.select([...b.groupMembers('d'), ...b.groupMembers('h')]); b.combineVariants()
    const i = b.get().groups.find((g) => g.instance)!.id, parts = () => b.get().elements.filter((e) => e.groupId === i), f = parts()[0].id
    return { b, i, f, parts, get: () => b.get().elements.find((e) => e.id === f)! as Extract<El, { type: 'frame' }> }
  }
  /** The upper left corner of an element that may be turned. */
  const corner = (e: El) => {
    const t = (e.rotation * Math.PI) / 180, x = -e.w / 2, y = -e.h / 2
    return [e.x + e.w / 2 + Math.cos(t) * x - Math.sin(t) * y, e.y + e.h / 2 + Math.sin(t) * x + Math.cos(t) * y].map((v) => expect.closeTo(v, 4) as number)
  }
  const place = (e: El) => { const t = (e.rotation * Math.PI) / 180, x = -e.w / 2, y = -e.h / 2; return [e.x + e.w / 2 + Math.cos(t) * x - Math.sin(t) * y, e.y + e.h / 2 + Math.sin(t) * x + Math.cos(t) * y] }

  for (const rotation of [0, 90, 30]) it(`keep the size an instance has of its own, and its place, turned by ${rotation}`, () => {
    const { b, i, f, parts, get } = rows({ rotation })
    // As resizing does it: the corner stays.
    b.patch([f], (e) => { const p = place(e), n = { ...e, w: 400 } as El, q = place(n); return { ...n, x: n.x + p[0] - q[0], y: n.y + p[1] - q[1] } as El })
    const before = get(), was = b.serialize()
    expect(before).toMatchObject({ w: 400, overrides: ['w'] })
    b.switchVariant('h', [i])
    expect(get()).toMatchObject({ w: 400, fill: '#eeeeee', overrides: ['w'], layout: { width: 'fixed' } })
    expect(place(get())).toEqual(corner(before))
    // The parts lie in the middle of the wider frame.
    const [, a, z] = parts()
    if (!rotation) expect([a.x - get().x, a.w, z.x - get().x]).toEqual([140, 80, 230])
    b.switchVariant('d', [i])
    expect(place(get())).toEqual(corner(before))
    expect(get()).toMatchObject({ w: 400, fill: '#ffffff' })
    b.undo(); b.undo()
    expect(b.serialize()).toBe(was)
  })
  it('without a size of its own take that of the other variant', () => {
    const { b, i, get } = rows(), { x, y } = get()
    b.switchVariant('h', [i])
    expect(get()).toMatchObject({ x, y, w: 240, overrides: undefined })
  })
  it('go on filling the frame they are in', () => {
    const { b, i, f, get } = rows()
    b.select(b.groupMembers(i))
    const list = b.autoLayout()!
    b.patch([list], (e) => ({ ...e, w: 632 }) as El)
    b.patch([f], (e) => ({ ...e, fillWidth: true }) as El)
    const { w } = get()
    expect(w).toBeGreaterThan(500)
    b.switchVariant('h', [i])
    expect(get()).toMatchObject({ w, fillWidth: true, frameId: list, fill: '#eeeeee', overrides: undefined })
  })
  it('clip what the instance shows at its own size', () => {
    const { b, i, f, parts } = rows({ clip: true })
    const cuts = () => { const { elements, groups } = b.get(), masks = masksOf(elements, groups); return parts().map((e) => masks.over(e).map((m) => m.id)) }
    expect(cuts()).toEqual([[], [], []])
    b.patch([f], (e) => ({ ...e, w: 60 }) as El)
    expect(cuts()).toEqual([[], [f], [f]])
    b.switchVariant('h', [i])
    expect(cuts()).toEqual([[], [f], [f]])
  })
})
