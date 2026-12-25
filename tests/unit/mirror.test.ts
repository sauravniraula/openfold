import { describe, expect, it } from 'vitest'
import { flip } from '../../src/renderer/src/canvas/arrange'
import { bendPoint, bounds, center, hit, pathPoints } from '../../src/renderer/src/canvas/geometry'
import type { El, LineEl, PathEl } from '../../src/renderer/src/canvas/model'
import { createBoard } from '../../src/renderer/src/canvas/board'

const base = { rotation: 0, opacity: 1, stroke: '#000000', strokeWidth: 2, dash: 'solid' as const }
const board = (els: object[]) => createBoard(JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements: els }))
const curve = { ...base, id: 'c', type: 'line', x: 0, y: 0, w: 1, h: 1, a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, route: 'curve', bend: { x: 0.1, y: -0.4 }, startArrow: false, endArrow: true }
const leaf = { ...base, id: 'p', type: 'path', x: 10, y: 20, w: 80, h: 40, fill: '#ff0000', closed: true, points: [{ x: 0, y: 1, out: { x: 0, y: 0.2 } }, { x: 1, y: 0, in: { x: 0.4, y: 0 } }, { x: 1, y: 1 }] }

describe('mirroring curves and paths', () => {
  it.each(['x', 'y'] as const)('puts the middle of a curve on the other side (%s)', (axis) => {
    const [l] = board([curve]).get().elements as LineEl[], m = bendPoint(l), at = 30
    const n = flip([l], new Set(['c']), axis, at)[0] as LineEl, k = bendPoint(n)
    expect(k.x).toBeCloseTo(axis === 'x' ? 2 * at - m.x : m.x)
    expect(k.y).toBeCloseTo(axis === 'y' ? 2 * at - m.y : m.y)
    expect(bounds(n).w).toBeCloseTo(bounds(l).w)
    expect(bounds(n).h).toBeCloseTo(bounds(l).h)
  })
  it.each(['x', 'y'] as const)('mirrors path points with their handles (%s)', (axis) => {
    for (const rotation of [0, 35]) {
      const [p] = board([{ ...leaf, rotation }]).get().elements as PathEl[], c = center(p)
      const n = flip([p], new Set(['p']), axis, axis === 'x' ? c.x : c.y)[0] as PathEl
      expect(center(n).x).toBeCloseTo(c.x)
      expect(n.rotation).toBe((360 - rotation) % 360)
      pathPoints(p).forEach((q, i) => {
        const r = pathPoints(n)[i], across = (v: { x: number; y: number }) => (axis === 'x' ? { x: 2 * c.x - v.x, y: v.y } : { x: v.x, y: 2 * c.y - v.y })
        for (const k of ['in', 'out'] as const) expect(!!r[k]).toBe(!!q[k])
        expect(r.x).toBeCloseTo(across(q).x)
        expect(r.y).toBeCloseTo(across(q).y)
        if (q.out) expect(r.out!.y).toBeCloseTo(across(q.out).y)
      })
      expect(flip([n], new Set(['p']), axis, axis === 'x' ? c.x : c.y)[0]).toMatchObject({ rotation, x: expect.closeTo(p.x), y: expect.closeTo(p.y) })
    }
  })
  it('is clicked where a mirrored shape is drawn', () => {
    const shape = (more: object) => board([{ ...base, id: 's', type: 'shape', shape: 'right-triangle', radius: 0, x: 0, y: 0, w: 100, h: 100, fill: '#ff0000', text: '', fontSize: 16, color: '#000000', align: 'center', ...more }]).get().elements[0] as El
    const left = { x: 8, y: 30 }, right = { x: 92, y: 30 }
    expect([hit(shape({}), left, 0), hit(shape({}), right, 0)]).toEqual([true, false])
    expect([hit(shape({ flipX: true }), left, 0), hit(shape({ flipX: true }), right, 0)]).toEqual([false, true])
  })
})
