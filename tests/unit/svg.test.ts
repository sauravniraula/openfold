import { describe, expect, it } from 'vitest'
import type { DrawEl, El, FrameEl, LineEl, ShapeEl } from '../../src/renderer/src/canvas/model'
import { around, elementSvg, esc } from '../../src/renderer/src/canvas/svg'

const base = { id: 'a', x: 0, y: 0, w: 100, h: 60, rotation: 0, opacity: 1 }
const shape = (extra: object = {}) => ({ ...base, type: 'shape', shape: 'rect', fill: '#fff', stroke: '#000', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000', align: 'center', ...extra }) as ShapeEl
const line = (dx: number, dy: number, extra: object = {}) => ({ ...base, type: 'line', a: { x: 0, y: 0 }, b: { x: dx, y: dy }, w: dx, h: dy, stroke: '#000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: false, ...extra }) as LineEl
const draw = (points: number[][], extra: object = {}) => ({ ...base, type: 'draw', points, stroke: '#000', strokeWidth: 4, ...extra }) as DrawEl
const numbers = (s: string) => (s.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
const attr = (svg: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(svg)?.[1] ?? ''
const dashes = (e: El) => numbers(attr(elementSvg(e), 'stroke-dasharray'))
/** Extent of the outline points of a stroke path. */
function extent(svg: string) {
  const v = numbers(attr(svg, 'd')), xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2)
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
}

describe('dashes', () => {
  it('start and end a line on a dash, at any length', () => {
    for (const dash of ['dashed', 'dotted']) for (const len of [3, 41, 100, 997, 20_000]) {
      const [on, off] = dashes(line(len, 0, { dash, strokeWidth: 3 }))
      const left = (len - on) / (on + off)
      expect(Math.abs(left - Math.round(left)), `${dash} ${len}`).toBeLessThan(0.05)
    }
  })
  it('close an outline without a seam', () => {
    const polygon = 2 * (Math.hypot(50, 60) + 50)
    for (const [e, length] of [[shape({ dash: 'dashed' }), 320], [shape({ dash: 'dashed', radius: 30 }), 80 + 60 * Math.PI], [shape({ dash: 'dotted', shape: 'ellipse', h: 100 }), 100 * Math.PI], [shape({ dash: 'dashed', shape: 'triangle' }), polygon]] as const) {
      const [on, off] = dashes(e), turns = length / (on + off)
      expect(Math.abs(turns - Math.round(turns))).toBeLessThan(0.01)
    }
  })
  it('are left out when there is nothing to draw', () => {
    expect(elementSvg(line(0, 0, { dash: 'dashed', endArrow: true }))).not.toMatch(/dasharray|polyline|NaN/)
    expect(elementSvg(shape({ dash: 'dashed', strokeWidth: 0 }))).not.toContain('dasharray')
  })
})

describe('frames', () => {
  it('have their title above them, unless it is hidden', () => {
    const frame = (extra: object = {}) => elementSvg({ ...base, type: 'frame', name: 'Home', fill: '#ffffff', ...extra } as FrameEl)
    expect(frame()).toContain('>Home</text>')
    expect(frame({ hideTitle: true })).not.toContain('<text')
    expect(frame().startsWith(frame({ hideTitle: true }).slice(0, 20))).toBe(true)
  })
})

describe('shapes', () => {
  it('limit the corner radius to half the short side', () => {
    expect(attr(elementSvg(shape({ radius: 900 })), 'rx')).toBe('30')
    expect(attr(elementSvg(shape({ radius: -5 })), 'rx')).toBe('0')
  })
  it('stay inside their box when almost flat', () => {
    for (const kind of ['star', 'triangle', 'diamond']) for (const [w, h] of [[200, 0.5], [0.5, 200]]) {
      const svg = elementSvg(shape({ shape: kind, w, h })), v = numbers(attr(svg, 'points'))
      expect(svg).toContain('stroke-linejoin="round"')
      v.forEach((n, i) => { expect(n).toBeGreaterThanOrEqual(0); expect(n).toBeLessThanOrEqual(i % 2 ? h : w) })
    }
  })
  it('keep two arrowheads apart on a short line', () => {
    const heads = [...elementSvg(line(12, 0, { startArrow: true, endArrow: true, strokeWidth: 6 })).matchAll(/points="([^"]*)"/g)].map((m) => numbers(m[1]).filter((_, i) => i % 2 === 0))
    expect(heads).toHaveLength(2)
    expect(Math.min(...heads[0])).toBeGreaterThan(Math.max(...heads[1]))
  })
})

describe('strokes', () => {
  it('draw a tap as a round dot centred on the point', () => {
    const svg = elementSvg(draw([[0, 0, 0.5]], { w: 0.01, h: 0.01 }))
    expect(attr(svg, 'd')).toBe('M-1.995 0.005a2 2 0 1 0 4 0a2 2 0 1 0 -4 0Z')
    expect(attr(elementSvg(draw([[0, 0, 0.5], [0, 0, 0.5], [0, 0, 0.5]], { w: 0.01, h: 0.01 })), 'd')).toContain('a2 2')
  })
  it('keep their weight when resized', () => {
    const points = Array.from({ length: 50 }, (_, i) => [i / 49, 0, 0.5])
    for (const w of [20, 200, 5000]) expect(extent(elementSvg(draw(points, { w, h: 0.01 }))).h).toBeCloseTo(4, 0)
  })
  it('follow pen pressure', () => {
    const at = (p: number) => extent(elementSvg(draw(Array.from({ length: 50 }, (_, i) => [i / 49, 0, p]), { w: 200, h: 0.01 }))).h
    expect(at(0.9)).toBeGreaterThan(at(0.1) * 2)
    expect(at(0.01)).toBeGreaterThan(0.5)
  })
  it('handle thousands of points', () => {
    const points = Array.from({ length: 20_000 }, (_, i) => [i / 20_000, 0.5 + 0.5 * Math.sin(i / 50), 0.5])
    const e = draw(points, { w: 2000, h: 300 }), start = performance.now(), svg = elementSvg(e), first = performance.now() - start
    expect(svg).not.toContain('NaN')
    expect(extent(svg).w).toBeGreaterThan(1990)
    // The same drawing somewhere else reuses the path. The best of a few tries, because other programs can interrupt one.
    const again = Math.min(...Array.from({ length: 5 }, (_, i) => {
      const moved = { ...e, x: 500 + i }, t = performance.now(), same = elementSvg(moved)
      const took = performance.now() - t
      expect(same).toBe(svg)
      return took
    }))
    expect(again).toBeLessThan(first / 5)
  })
})

describe('wrapped text', () => {
  const box = (left: number, top: number, width: number) => ({ left, right: left + width, top, height: 16 })
  it('is measured without the empty box that WebKit adds at the end of the line before', () => {
    // As macOS 26.6 reports the first letter of a second line, and the whole line.
    expect(around([box(246, 0, 0), box(0, 17, 10)])).toEqual(box(0, 17, 10))
    expect(around([box(250, 0, 0), box(2, 17, 238)])).toEqual(box(2, 17, 238))
    expect(around([box(231, 0, 0), box(223, 17, 7.2)])).toEqual(box(223, 17, 7.2))
  })
  it('keeps the place of characters that have no width, and joins the boxes of one line', () => {
    expect(around([box(40, 17, 0)])).toEqual(box(40, 17, 0))
    expect(around([box(246, 0, 0), box(0, 17, 0)])).toEqual(box(0, 17, 0))
    expect(around([box(30, 17, 10), box(0, 17, 20)])).toEqual(box(0, 17, 40))
    expect(around([])).toEqual({ left: 0, right: 0, top: 0, height: 0 })
  })
})

describe('markup', () => {
  it('drops characters that are illegal in XML and keeps the rest', () => {
    expect(esc('a\u0000\u0008\u000b\u001f\uffffb')).toBe('ab')
    expect(esc('tab\t line\n 👍🏽 <&>"\'')).toBe('tab\t line\n 👍🏽 &lt;&amp;&gt;&quot;&#39;')
  })
  it('only embeds image data', () => {
    const image = (src: string) => elementSvg({ ...base, type: 'image', src } as El)
    expect(image('data:image/svg+xml,<svg xmlns="x"/>')).toContain('href="data:image/svg+xml,&lt;svg xmlns=&quot;x&quot;/&gt;"')
    for (const src of ['https://example.com/a.png', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd']) expect(image(src)).toBe('')
  })
})
