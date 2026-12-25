import { describe, expect, it } from 'vitest'
import { cropFor, onPicture, slid, slide, zoomed, zoomOf } from '../../src/renderer/src/canvas/images'
import { masksOf } from '../../src/renderer/src/canvas/mask'
import { parseBoard, type El, type FrameEl, type ImageEl } from '../../src/renderer/src/canvas/model'
import { elementSvg } from '../../src/renderer/src/canvas/svg'

const rect = (id: string, x: number, y: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w: 40, h: 40, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center', ...more })
const frame = (id: string, x: number, y: number, more: object = {}) => ({ id, type: 'frame', x, y, w: 200, h: 200, rotation: 0, opacity: 1, fill: '#ffffff', clip: true, ...more })
const open = (elements: object[], groups: object[] = []) => parseBoard(JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements, groups }))
const cuts = (elements: object[], groups: object[] = []) => {
  const b = open(elements, groups), masks = masksOf(b.elements, b.groups), of = (id: string) => b.elements.find((e) => e.id === id)!
  return { masks, of, clip: (id: string) => masks.clip(of(id)) }
}

describe('a frame that clips its content', () => {
  it('cuts what is on it where it sticks out, and nothing else', () => {
    const { masks, of, clip } = cuts([frame('f', 0, 0), rect('in', 50, 50), rect('over', 170, 50), rect('off', 190, 50), rect('far', 500, 0)])
    // The middle of the box decides what is on a frame.
    expect(clip('over')).toMatch(/^M-170 -50L30 -50L30 150L-170 150(L-170 -50)?Z$/)
    expect([clip('f'), clip('in'), clip('off'), clip('far')]).toEqual([undefined, undefined, undefined, undefined])
    expect(masks.ids.size).toBe(0)
    expect(masks.shows(of('over'), { x: 180, y: 60 })).toBe(true)
    expect(masks.shows(of('over'), { x: 205, y: 60 })).toBe(false)
    expect(masks.cut(of('over'))).toMatchObject({ x: 170, w: 30 })
  })
  it('does so only while it is on and the frame can be seen', () => {
    expect(cuts([frame('f', 0, 0, { clip: undefined }), rect('a', 170, 50)]).clip('a')).toBeUndefined()
    expect(cuts([frame('f', 0, 0, { hidden: true }), rect('a', 170, 50)]).clip('a')).toBeUndefined()
    expect((open([frame('f', 0, 0, { clip: 'yes' })]).elements[0] as FrameEl).clip).toBeUndefined()
  })
  it('reaches through frames on it', () => {
    // The element is on the inner frame, with its middle outside the outer one.
    const { masks, of } = cuts([frame('out', 0, 0), frame('in', 90, 0, { clip: undefined }), rect('a', 240, 50)])
    expect(masks.over(of('a')).map((e) => e.id)).toEqual(['out'])
    expect(masks.over(of('in')).map((e) => e.id)).toEqual(['out'])
    expect(masks.cut(of('a'))).toBeNull()
  })
  it('counts together with masks, which stay masks', () => {
    const { masks, of } = cuts([frame('f', 0, 0), rect('m', 150, 0, { groupId: 'g', mask: true, w: 90, h: 90 }), rect('a', 170, 50, { groupId: 'g' })], [{ id: 'g', name: 'G' }])
    expect(masks.over(of('a')).map((e) => e.id)).toEqual(['m', 'f'])
    expect([...masks.ids]).toEqual(['m'])
    expect(masks.cut(of('a'))).toMatchObject({ x: 170, y: 50, w: 30, h: 40 })
  })
  it('cuts by its round corners, shadows, and what auto layout has on it', () => {
    expect(cuts([frame('f', 0, 0, { radius: 80 }), rect('a', 5, 5)]).clip('a')).toBeDefined()
    expect(cuts([frame('f', 0, 0, { radius: 80 }), rect('a', 80, 80)]).clip('a')).toBeUndefined()
    expect(cuts([frame('f', 0, 0), rect('a', 150, 50, { effects: [{ type: 'drop-shadow', x: 0, y: 0, blur: 30, spread: 0, color: '#000000', opacity: 1 }] })]).clip('a')).toBeDefined()
    const layout = { direction: 'horizontal', gap: 0, padding: [0, 0, 0, 0], align: 'start', distribute: 'start', width: 'fixed', height: 'fixed' }
    expect(cuts([frame('f', 0, 0, { layout }), rect('a', 300, 0, { frameId: 'f' })]).masks.over({ id: 'a' } as El)).toHaveLength(1)
  })
  it('leaves a connector to something outside whole', () => {
    const line = (id: string, to: string, nx = 0) => ({ id, type: 'line', x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1, a: { x: 20, y: 20 }, b: { x: 250, y: 20 }, aBind: { id: 'a', nx: 1, ny: 0.5 }, bBind: { id: to, nx, ny: 0.5 }, stroke: '#000000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true })
    const { masks, of } = cuts([frame('f', 0, 0), rect('a', 0, 0), rect('b', 170, 100), rect('out', 230, 0), line('l1', 'out'), line('l2', 'b', 1)])
    expect(masks.over(of('l1'))).toEqual([])
    expect(masks.over(of('l2')).map((e) => e.id)).toEqual(['f'])
  })
})

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const image = (more: object = {}) => ({ id: 'i', type: 'image', x: 0, y: 0, w: 200, h: 100, rotation: 0, opacity: 1, src: PNG, ...more })
const drawn = (more: object) => elementSvg(open([image(more)]).elements[0])

describe('a picture in its box', () => {
  it('is stretched, fills it, fits into it or shows a part', () => {
    expect(drawn({})).toBe(`<image href="${PNG}" width="200" height="100" preserveAspectRatio="none"/>`)
    expect(drawn({ fit: 'fill' })).toContain('preserveAspectRatio="xMidYMid slice"')
    expect(drawn({ fit: 'fit' })).toContain('preserveAspectRatio="xMidYMid meet"')
    expect(drawn({ crop: { x: 0.25, y: 0, w: 0.5, h: 1 } })).toMatch(/<clipPath.*x="-100" y="0" width="400" height="100" preserveAspectRatio="none"/)
  })
  it('falls back when the file is damaged', () => {
    const read = (more: object) => { const { fit, crop } = open([image(more)]).elements[0] as ImageEl; return { fit, crop } }
    expect(read({ fit: 'cover' })).toEqual({})
    for (const crop of ['x', null, {}, { x: 0, y: 0, w: 0, h: 1 }, { x: 'a', y: 0, w: 1, h: 1 }]) expect(read({ crop, fit: 'fill' })).toEqual({ fit: 'fill' })
    expect(read({ crop: { x: 5, y: -5, w: 0.5, h: 9 } })).toEqual({ crop: { x: 0.5, y: 0, w: 0.5, h: 1 } })
  })
  it('is cropped without distorting it', () => {
    const c = cropFor({ w: 200, h: 100 }, { w: 1000, h: 1000 })
    expect(c).toEqual({ x: 0, y: 0.25, w: 1, h: 0.5 })
    const near = zoomed(c, 2)
    expect(near).toEqual({ x: 0.25, y: 0.375, w: 0.5, h: 0.25 })
    expect([zoomOf(c), zoomOf(near)]).toEqual([1, 2])
    expect(zoomed(near, 0.1).w).toBe(1)
    expect(slid(near, 'x', 1)).toMatchObject({ x: 0.5, y: 0.375 })
    expect([slide(near, 'x'), slide(slid(near, 'y', 0), 'y'), slide(c, 'x')]).toEqual([0.5, 0, 0.5])
    expect(onPicture({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 })).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 })
  })
})
