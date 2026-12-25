import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { strokeReach } from '../../src/renderer/src/canvas/geometry'
import { parseBoard, type El, type FrameEl, type ShapeEl } from '../../src/renderer/src/canvas/model'
import { elementSvg } from '../../src/renderer/src/canvas/svg'

const rect = (more: object = {}) => ({ id: 'a', type: 'shape', shape: 'rect', x: 0, y: 0, w: 100, h: 60, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center', ...more })
const frame = (more: object = {}) => ({ id: 'f', type: 'frame', x: 0, y: 0, w: 100, h: 60, rotation: 0, opacity: 1, fill: '#ffffff', ...more })
const file = (e: object) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements: [e] })
const read = <T extends El>(e: object) => parseBoard(file(e)).elements[0] as T
const RING = { color: '#2f5bea', width: 5, dash: 'solid', align: 'outside' } as const

describe('strokes in a file', () => {
  it('are read, and what is damaged falls back', () => {
    expect(read<ShapeEl>(rect({ strokeWidths: [0, 0, 1, 0], strokes: [RING] }))).toMatchObject({ strokeWidths: [0, 0, 1, 0], strokes: [RING] })
    for (const bad of ['x', 3, null, [1, 2], [1, 2, 3, 'a']]) expect(read<ShapeEl>(rect({ strokeWidths: bad, strokes: bad === null ? null : 'x' }))).toMatchObject({ strokeWidths: undefined, strokes: undefined })
    expect(read<ShapeEl>(rect({ strokeWidths: [-5, 1e9, 0, 0] })).strokeWidths).toEqual([0, 1000, 0, 0])
    expect(read<ShapeEl>(rect({ strokes: [{}, null, { color: 'url(#x)"', width: -1, dash: 'wavy', align: 'up' }] })).strokes).toEqual([{ color: '#1f2430', width: 1, dash: 'solid', align: undefined }, { color: '#1f2430', width: 0, dash: 'solid', align: undefined }])
    expect(read<ShapeEl>(rect({ strokes: Array(50).fill(RING) })).strokes).toHaveLength(8)
    // Only boxes have sides.
    expect(read(rect({ shape: 'star', strokeWidths: [1, 2, 3, 4] }))).not.toHaveProperty('strokeWidths')
  })
  it('leave an old frame as it was', () => {
    const f = read<FrameEl>(frame())
    expect(f).toMatchObject({ stroke: '#c9ced8', strokeWidth: 1, dash: 'solid' })
    expect(elementSvg(f)).toContain('rx="2" fill="#ffffff" stroke="#c9ced8" stroke-width="1"')
    expect(strokeReach(f)).toBe(0)
    const saved = JSON.parse(createBoard(file(frame())).serialize()).elements[0]
    for (const k of ['stroke', 'strokeWidth', 'dash']) expect(saved).not.toHaveProperty(k)
    expect(JSON.parse(createBoard(file(frame({ strokeWidth: 0 }))).serialize()).elements[0]).toMatchObject({ stroke: '#c9ced8', strokeWidth: 0 })
  })
})

describe('drawing strokes', () => {
  it('puts further ones beneath the first, and each on its side', () => {
    const svg = elementSvg(read(rect({ strokes: [{ ...RING, width: 3, color: '#aaaaaa' }, RING] })))
    const at = ['fill="#ffffff"', '#2f5bea', '#aaaaaa', '#111111'].map((s) => svg.indexOf(s))
    expect(at.every((v, i) => v >= 0 && (!i || v > at[i - 1]))).toBe(true)
    expect(svg.match(/<clipPath id="el-s\d"/g)).toHaveLength(2)
    // One without a width takes no part.
    expect(elementSvg(read(rect({ strokes: [{ ...RING, width: 0 }] })))).not.toContain('#2f5bea')
  })
  it('draws a box with a width per side as what is between two boxes', () => {
    const d = (more: object) => /fill-rule="evenodd" d="([^"]+)"/.exec(elementSvg(read(rect(more))))?.[1]
    expect(d({ strokeWidths: [0, 0, 4, 0], strokeAlign: 'inside' })).toBe('M0 0H100V60H0V0ZM0 0H100V56H0V0Z')
    expect(d({ strokeWidths: [1, 2, 3, 4], strokeAlign: 'outside' })).toBe('M-4 -1H102V63H-4V-1ZM0 0H100V60H0V0Z')
    expect(d({ strokeWidths: [2, 2, 2, 2] })).toBe('M-1 -1H101V61H-1V-1ZM1 1H99V59H1V1Z')
    // Rounded corners stay round where both sides have a width, and get narrower towards one that has none.
    expect(d({ strokeWidths: [4, 0, 0, 2], strokeAlign: 'inside', radius: 10 })).toContain('A8 6 0 0 1 10 4')
    // Wider than the box: it is full, and nothing turns inside out.
    expect(d({ strokeWidths: [100, 100, 100, 100], strokeAlign: 'inside' })).toBe('M0 0H100V60H0V0ZM50 30H50V30H50V30Z')
    expect(d({ strokeWidths: [0, 0, 0, 0] })).toBeUndefined()
  })
  it('draws dashed sides as lines, only where there is a width', () => {
    const svg = elementSvg(read(rect({ strokeWidths: [0, 0, 2, 0], strokeAlign: 'inside', dash: 'dashed' })))
    expect(svg.match(/<line /g)).toHaveLength(1)
    expect(svg).toMatch(/x1="0" y1="59" x2="100" y2="59" stroke="#111111" stroke-width="2" stroke-dasharray/)
  })
  it('knows how far they reach', () => {
    expect(strokeReach(read(rect({ strokes: [RING] })))).toBe(5)
    expect(strokeReach(read(rect({ strokes: [{ ...RING, align: 'inside' }] })))).toBe(1)
    expect(strokeReach(read(frame({ strokeWidth: 6 })))).toBe(3)
  })
})
