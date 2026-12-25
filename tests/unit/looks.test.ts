import { describe, expect, it } from 'vitest'
import { flip } from '../../src/renderer/src/canvas/arrange'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { flatten } from '../../src/renderer/src/canvas/curves'
import { boxFromPoints, hit } from '../../src/renderer/src/canvas/geometry'
import { parseBoard, type Effect, type El, type ShapeEl, type ShapeKind } from '../../src/renderer/src/canvas/model'
import { cornerRadii, shapeSegs } from '../../src/renderer/src/canvas/outline'
import { effectReach, elementSvg } from '../../src/renderer/src/canvas/svg'

const shape = (more: object = {}, kind: ShapeKind = 'rect') => ({ id: 's', type: 'shape', shape: kind, x: 0, y: 0, w: 200, h: 100, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#000000', strokeWidth: 4, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000000', align: 'center', ...more }) as ShapeEl
const read = (more: object) => parseBoard(JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements: [shape(more)] })).elements[0] as ShapeEl
const shadow = (more: object = {}): Effect => ({ type: 'drop-shadow', x: 3, y: 4, blur: 10, spread: 0, color: '#000000', opacity: 0.5, ...more }) as Effect

describe('corners', () => {
  it('shrink together when they do not fit', () => {
    expect(cornerRadii({ w: 200, h: 100, radius: 500 })).toEqual([50, 50, 50, 50])
    expect(cornerRadii({ w: 200, h: 100, radii: [100, 0, 0, 100] })).toEqual([50, 0, 0, 50])
    expect(cornerRadii({ w: 0, h: 0, radii: [9, 9, 9, 9] })).toEqual([0, 0, 0, 0])
  })
  it('can differ, and clicks follow them', () => {
    const e = shape({ radii: [50, 0, 0, 0], strokeWidth: 0 })
    expect(hit(e, { x: 4, y: 4 }, 0)).toBe(false)
    expect(hit(e, { x: 196, y: 4 }, 0)).toBe(true)
    const [m] = flip([e], new Set(['s']), 'x', 100) as ShapeEl[]
    expect(m.radii).toEqual([0, 50, 0, 0])
    expect(hit(m, { x: 196, y: 4 }, 0)).toBe(false)
  })
  it.each(['triangle', 'star', 'hexagon', 'cross', 'block-arrow', 'diamond'] as const)('of a %s are cut, never pushed out', (kind) => {
    const sharp = shapeSegs(kind, 200, 100), round = shapeSegs(kind, 200, 100, 20), box = boxFromPoints(flatten(round)), all = boxFromPoints(flatten(sharp))
    expect(round.length).toBeGreaterThan(sharp.length)
    expect(box.x).toBeGreaterThanOrEqual(all.x - 0.01); expect(box.w).toBeLessThanOrEqual(all.w + 0.02)
    // Every piece starts where the last one ended.
    round.forEach((s, i) => { const p = round.at(i - 1)!.b; expect(Math.hypot(s.a.x - p.x, s.a.y - p.y)).toBeLessThan(1e-6) })
    expect(shapeSegs(kind, 200, 100, 1e9).every((s) => [s.a.x, s.a.y, s.b.x, s.b.y].every(Number.isFinite))).toBe(true)
  })
  it('take the angle into account, so that a right angle becomes a quarter circle', () => {
    const [first] = shapeSegs('cross', 300, 300, 10).filter((s) => s.c1)
    expect(Math.hypot(first.b.x - first.a.x, first.b.y - first.a.y)).toBeCloseTo(10 * Math.SQRT2)
    expect(Math.hypot(first.c1!.x - first.a.x, first.c1!.y - first.a.y)).toBeCloseTo(5.523, 2)
  })
})

describe('looks from a file', () => {
  it('are kept, and what is damaged is left out', () => {
    const good = { effects: [shadow(), { type: 'background-blur', blur: 9 }], blend: 'multiply', radii: [1, 2, 3, 4], strokeAlign: 'inside', gradient: { type: 'radial', angle: 0, stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff' }] } }
    expect(read(good)).toMatchObject(good)
    const bad = read({ effects: [{ type: 'explode' }, 7, { type: 'drop-shadow', blur: 1e9, color: 'url(https://example.com/x)', opacity: 'x' }], blend: 'url(x)', radii: [1, 2, 'x', 4], strokeAlign: 'under', gradient: { stops: [{ at: 0, color: '#ff0000' }] } })
    expect(bad.effects).toEqual([{ type: 'drop-shadow', x: 0, y: 0, blur: 500, spread: 0, color: '#000000', opacity: 0.25 }])
    expect([bad.blend, bad.radii, bad.strokeAlign, bad.gradient]).toEqual([undefined, undefined, undefined, undefined])
    expect(read({ effects: Array(50).fill(shadow()) }).effects).toHaveLength(8)
  })
})

describe('markup', () => {
  it('of a plain element has no filters, clips or ids', () => {
    expect(elementSvg(shape())).toBe('<rect width="200" height="100" rx="0" fill="#ffffff" stroke="#000000" stroke-width="4" stroke-linejoin="round"/>')
    expect(elementSvg(shape({ effects: [{ type: 'background-blur', blur: 9 }] }))).not.toContain('filter')
  })
  it('refers only to ids that are in it, which start with the key', () => {
    const e = shape({ rotation: 30, effects: [shadow({ spread: 2 }), shadow({ type: 'inner-shadow', spread: -2 }), { type: 'layer-blur', blur: 4 }], gradient: { type: 'linear', angle: 90, stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff' }] }, strokeAlign: 'outside' })
    const svg = elementSvg(e, false, 'k7'), ids = [...svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]), used = [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1])
    expect(ids).toHaveLength(3)
    expect(ids.every((id) => id.startsWith('k7-'))).toBe(true)
    expect(new Set(used)).toEqual(new Set(ids))
    expect(svg).not.toMatch(/NaN|undefined|Infinity/)
    // Runs across the whole width.
    expect(svg).toContain('x1="0" y1="50" x2="200" y2="50"')
  })
  it('keeps the shadow of a translucent element out of the element itself', () => {
    const svg = (fill: string) => elementSvg(shape({ fill, effects: [shadow()] }))
    for (const fill of ['#ffffff66', '#fff6', 'rgba(255, 255, 255, 0.4)', 'rgb(255 255 255 / 40%)']) expect(svg(fill), fill).toContain('operator="out"')
    for (const fill of ['#ffffff', '#fff', 'none', 'white', 'rgb(255, 255, 255)']) expect(svg(fill), fill).not.toContain('operator="out"')
  })
  it('escapes colours', () => {
    const e = shape({ effects: [shadow({ color: '"><script>' })], gradient: { type: 'linear', angle: 0, stops: [{ at: 0, color: '"><b>' }, { at: 1, color: '#fff' }] } })
    expect(elementSvg(e as El)).not.toMatch(/<script|<b>/)
  })
  it('knows how far effects reach', () => {
    expect(effectReach(shape())).toBe(0)
    expect(effectReach(shape({ effects: [shadow({ x: -20, spread: 5 }), { type: 'layer-blur', blur: 10 }] }))).toBe(15 + 5 + 20 + 15)
  })
})

it('draws new shapes as outlines', () => {
  expect(createBoard('').get().style.fill).toBe('none')
})
