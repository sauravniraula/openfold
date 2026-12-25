import { describe, expect, it } from 'vitest'
import { isFolder, openFolder } from '../../src/renderer/src/canvas/arrange'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { ANCHORS, bindPoint, bounds, center, hit, union } from '../../src/renderer/src/canvas/geometry'
import { SHAPES, serializeBoard, type El, type Group, type LineEl, type Pt } from '../../src/renderer/src/canvas/model'
import { snapAngle, snapMove } from '../../src/renderer/src/canvas/snap'
import { elementSvg } from '../../src/renderer/src/canvas/svg'

const base = { rotation: 0, opacity: 1 }
const rect = (id: string, x: number, y: number, w = 100, h = 60, extra: object = {}): El => ({
  ...base, id, type: 'shape', shape: 'rect', x, y, w, h, fill: '#fff', stroke: '#000', strokeWidth: 1, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000', align: 'center', ...extra
}) as El
const frame = (id: string, x: number, y: number, w = 400, h = 300, extra: object = {}): El => ({ ...base, id, type: 'frame', x, y, w, h, fill: '#fff', ...extra }) as El
const line = (id: string, a: Pt, b: Pt, extra: object = {}): El => ({ ...base, id, type: 'line', a, b, x: 0, y: 0, w: 0, h: 0, stroke: '#000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, ...extra }) as El
const image = (id: string, x: number, y: number, extra: object = {}): El => ({ ...base, id, type: 'image', src: 'data:image/png;base64,AA==', x, y, w: 80, h: 40, ...extra }) as El
const right = (id: string) => ({ id, nx: 1, ny: 0.5 }), left = (id: string) => ({ id, nx: 0, ny: 0.5 })

const make = (els: El[], groups: Group[] = []) => createBoard(serializeBoard(els, '#fff', groups))
type B = ReturnType<typeof make>
const get = <T extends El = El>(b: B, id: string) => b.get().elements.find((e) => e.id === id) as T
/** Runs an action on a selection and checks that it is exactly one undo step. */
function once(b: B, ids: string[], act: () => void) {
  const was = b.serialize()
  b.select(ids)
  act()
  const now = b.serialize()
  expect(now).not.toBe(was)
  b.undo()
  expect(b.serialize()).toBe(was)
  expect(b.get().canUndo).toBe(false)
  b.redo()
  expect(b.serialize()).toBe(now)
}

describe('flip', () => {
  it.each(['x', 'y'] as const)('mirrors every shape and drawing exactly, turned or not (%s)', (axis) => {
    let seed = 5
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const stroke = { ...base, id: 'd', type: 'draw', x: 20, y: 30, w: 90, h: 50, rotation: 25, points: [[0, 0, 0.5], [0.7, 0.2, 0.5], [1, 1, 0.5]], stroke: '#000', strokeWidth: 4 } as El
    for (const e of [...SHAPES.flatMap((shape) => [0, 30, 90, 215].map((rotation) => rect('d', 20, 30, 90, 50, { shape, rotation }))), stroke]) {
      // The second one is off to a side, so the mirror is not in the middle of the first.
      const b = make([e, rect('o', 300, 200)]), box = union([e, get(b, 'o')].map(bounds))!, at = center(box)[axis]
      once(b, ['d', 'o'], () => b.flip(axis))
      const n = get(b, 'd')
      let inside = 0
      for (let i = 0; i < 300; i++) {
        const p = { x: rnd(160) - 20, y: rnd(160) - 20 }, q = axis === 'x' ? { x: 2 * at - p.x, y: p.y } : { x: p.x, y: 2 * at - p.y }
        // Points right on an edge can fall either way by rounding.
        if (hit(e, p, 0.01) !== hit(e, p, -0.01)) continue
        inside += +hit(e, p, 0)
        expect(hit(n, q, 0), `${e.type} ${'shape' in e ? e.shape : ''} ${e.rotation} ${JSON.stringify(p)}`).toBe(hit(e, p, 0))
      }
      expect(inside).toBeGreaterThan(5)
    }
  })
  it('returns to the start when done twice', () => {
    const els = [rect('t', 13, 7, 90, 51, { shape: 'triangle', rotation: 33 }), image('i', 200, 90), rect('r', 0, 200, 60, 60, { rotation: 300 })]
    for (const axis of ['x', 'y'] as const) {
      const b = make(els)
      b.selectAll(); b.flip(axis); b.flip(axis)
      b.get().elements.forEach((e, i) => {
        const { x, y, rotation, ...rest } = e, was = els[i]
        expect([x, y, rotation]).toEqual([was.x, was.y, was.rotation].map((v) => expect.closeTo(v, 6)))
        expect(JSON.parse(JSON.stringify(rest))).toMatchObject({ type: was.type, w: was.w, h: was.h })
        expect('flipX' in e && e.flipX).toBeFalsy()
        expect('flipY' in e && e.flipY).toBeFalsy()
      })
    }
  })
  it('mirrors pictures and outlines but never text', () => {
    const b = make([image('i', 0, 0), rect('t', 200, 0, 100, 80, { shape: 'triangle' })])
    once(b, ['i', 't'], () => { b.flip('x') })
    expect(elementSvg(get(b, 'i'))).toBe('<g transform="translate(80 0) scale(-1 1)"><image href="data:image/png;base64,AA==" width="80" height="40" preserveAspectRatio="none"/></g>')
    // A triangle is its own mirror image from left to right.
    expect(elementSvg(get(b, 't'))).not.toContain('scale(')
    b.select(['t']); b.flip('y')
    expect(elementSvg(get(b, 't'))).toMatch(/^<g transform="translate\(0 80\) scale\(1 -1\)"><polygon [^>]*><\/g>$/)
    expect(createBoard(b.serialize()).serialize()).toBe(b.serialize())
    for (const type of ['sticky', 'text', 'doc']) {
      const text = { ...base, id: 'w', type, kind: 'markdown', title: 'T', content: 'c', x: 0, y: 0, w: 100, h: 40, rotation: 20, text: 'Words', fontSize: 16, color: '#000', align: 'left', fill: '#ffe58a' } as never as El
      const c = make([text, rect('r', 300, 0)])
      c.select(['w', 'r']); c.flip('x')
      const n = get(c, 'w')
      expect(n).toMatchObject({ rotation: 340 })
      expect(bounds(n).x + bounds(n).w).toBeCloseTo(union([text, rect('r', 300, 0)].map(bounds))!.x + 400 - bounds(text).x, 6)
      expect(Object.keys(n).filter((k) => k.startsWith('flip'))).toEqual([])
    }
  })
  it('ignores marks a file puts where they do not belong', () => {
    const b = createBoard(serializeBoard([{ ...frame('f', 0, 0), flipX: true } as El, { ...image('i', 0, 0), flipX: 'yes' } as never], '#fff'))
    expect(b.serialize()).not.toContain('flip')
  })
  it('swaps the sides of connectors between what is mirrored, selected or not', () => {
    for (const ids of [['a', 'b'], ['a', 'b', 'l']]) {
      const b = make([rect('a', 0, 0), rect('b', 300, 200, 50, 50), line('l', { x: 0, y: 0 }, { x: 0, y: 0 }, { aBind: right('a'), bBind: left('b') })])
      once(b, ids, () => b.flip('x'))
      expect(get(b, 'a').x).toBe(250)
      expect(get(b, 'b').x).toBe(0)
      expect(get<LineEl>(b, 'l')).toMatchObject({ aBind: left('a'), bBind: right('b'), a: { x: 250, y: 30 }, b: { x: 50, y: 225 } })
    }
  })
  it('keeps connectors to the rest of the board on their sides', () => {
    const b = make([rect('t', 0, 0, 100, 60, { shape: 'triangle' }), rect('b', 300, 0), line('l', { x: 0, y: 0 }, { x: 0, y: 0 }, { aBind: right('t'), bBind: left('b') })])
    once(b, ['t', 'l'], () => b.flip('y'))
    expect(get<LineEl>(b, 'l')).toMatchObject({ aBind: right('t'), bBind: left('b'), b: { x: 300, y: 30 } })
    expect(get(b, 't')).toMatchObject({ x: 0, y: 0, flipY: true })
    // The connector alone is held at both ends, so there is nothing to mirror.
    const was = b.serialize()
    b.select(['l']); b.flip('x'); b.turn()
    expect(b.serialize()).toBe(was)
  })
  it('keeps anchors on the drawn outline', () => {
    for (const shape of SHAPES) for (const flags of [{ flipX: true }, { flipY: true }, { flipX: true, flipY: true }]) {
      const e = rect('a', 10, 20, 100, 60, { shape, rotation: 30, strokeWidth: 0, ...flags })
      for (const [nx, ny] of ANCHORS) expect(hit(e, bindPoint(e, { id: 'a', nx, ny }), 0.01), `${shape} ${nx} ${ny}`).toBe(true)
    }
    expect(bindPoint(rect('t', 0, 0, 100, 60, { shape: 'triangle', flipY: true }), { id: 't', nx: 1, ny: 0.5 })).toEqual({ x: 75, y: 30 })
  })
  it('takes the contents of a frame along and leaves locked elements', () => {
    const b = make([frame('f', 0, 0), rect('in', 20, 30), rect('k', 200, 30, 100, 60, { locked: true })])
    once(b, ['f'], () => b.flip('x'))
    expect(b.get().elements.map((e) => e.x)).toEqual([0, 280, 200])
  })
  it('is no step when nothing changes', () => {
    const b = make([rect('a', 0.1, 0.2, 33.3, 44.4), line('l', { x: 0, y: 9 }, { x: 50, y: 9 })])
    b.select(['a']); b.flip('x'); b.flip('y')
    b.select(['l']); b.flip('y')
    b.select([]); b.flip('x'); b.turn(); b.match('w')
    expect(b.get().canUndo).toBe(false)
  })
})

describe('turning by 90 degrees', () => {
  it('turns a selection as one and is exact after a full circle', () => {
    const els = [frame('f', 0, 0, 400, 300), rect('in', 20.25, 30.5), rect('r', 500, 0, 100, 60, { rotation: 45 }), line('l', { x: 0, y: 0 }, { x: 0, y: 0 }, { aBind: right('in'), bBind: left('r') }), line('free', { x: 10, y: 400 }, { x: 60, y: 500 })]
    const b = make(els), was = b.serialize()
    b.select(['f', 'r', 'free'])
    const box = () => union(b.selected().map(bounds))!, first = box()
    b.turn()
    expect([box().w, box().h]).toEqual([expect.closeTo(first.h, 6), expect.closeTo(first.w, 6)])
    expect(center(box())).toEqual({ x: expect.closeTo(center(first).x, 6), y: expect.closeTo(center(first).y, 6) })
    expect(b.get().elements.map((e) => e.rotation)).toEqual([90, 90, 135, 0, 0])
    b.turn(); b.turn(); b.turn()
    const { elements } = JSON.parse(b.serialize())
    JSON.parse(was).elements.forEach((e: Record<string, unknown>, i: number) => { for (const k of ['x', 'y', 'w', 'h', 'rotation']) expect(elements[i][k], `${e.id} ${k}`).toBeCloseTo(e[k] as number, 6) })
    const one = make([rect('a', 0, 0)])
    once(one, ['a'], () => one.turn())
    expect(get(one, 'a')).toMatchObject({ x: 0, y: 0, rotation: 90 })
  })
})

describe('matching sizes', () => {
  it('follows the largest and keeps the top left corner', () => {
    const b = make([rect('a', 0, 0, 100, 60), rect('b', 200, 100, 180, 20), image('c', 400, 0)])
    once(b, ['a', 'b', 'c'], () => b.match('w'))
    expect(b.get().elements.map((e) => [e.x, e.w, e.h])).toEqual([[0, 180, 60], [200, 180, 20], [400, 180, 40]])
    b.match('h')
    expect(b.get().elements.map((e) => [e.y, e.w, e.h])).toEqual([[0, 180, 60], [100, 180, 60], [0, 180, 60]])
  })
  it('goes by what is seen of an element lying on its side', () => {
    const b = make([rect('a', 0, 0, 200, 60), rect('r', 300, 0, 100, 40, { rotation: 90 })])
    const { x, y, h } = bounds(get(b, 'r'))
    once(b, ['a', 'r'], () => b.match('w'))
    expect(get(b, 'r')).toMatchObject({ w: 100, h: 200 })
    expect(bounds(get(b, 'r'))).toEqual({ x: expect.closeTo(x, 6), y: expect.closeTo(y, 6), w: expect.closeTo(200, 6), h: expect.closeTo(h, 6) })
  })
  it('scales folders as one, frames without their contents, and leaves connectors alone', () => {
    const b = make([frame('f', 0, 0, 400, 300), rect('in', 10, 10), rect('p', 500, 0, 100, 50, { groupId: 'g' }), rect('q', 600, 0, 100, 50, { groupId: 'g' }), line('l', { x: 0, y: 900 }, { x: 2000, y: 900 })], [{ id: 'g', name: 'G' }])
    once(b, ['f', 'p', 'q', 'l'], () => b.match('w'))
    expect(b.get().elements.map((e) => [e.x, e.w])).toEqual([[0, 400], [10, 100], [500, 200], [700, 200], [0, 2000]])
  })
})

describe('folders', () => {
  const nested = () => make([rect('a', 0, 0, 9, 9, { groupId: 'i' }), rect('b', 20, 0, 9, 9, { groupId: 'i' }), rect('x', 90, 0, 9, 9)], [{ id: 'o', name: 'O' }, { id: 'i', name: 'I', parentId: 'o' }])
  it('ungroups exactly the given folder, even when its parent holds nothing else', () => {
    const b = nested()
    once(b, ['x'], () => b.ungroup('i'))
    expect(b.get().groups).toEqual([{ id: 'o', name: 'O' }])
    expect(b.get().elements.map((e) => [e.id, e.x, e.groupId])).toEqual([['a', 0, 'o'], ['b', 20, 'o'], ['x', 90, undefined]])
    b.undo(); b.ungroup('i')
    expect(b.get().selection).toEqual(['a', 'b'])
    // A selection dissolves the outermost folder first, and stays selected.
    const c = nested()
    c.select(['a', 'b']); c.ungroup({ type: 'click' })
    expect(c.get().groups).toEqual([{ id: 'i', name: 'I' }])
    expect(c.get().selection).toEqual(['a', 'b'])
  })
  it('knows which folder is being worked in', () => {
    const b = make([rect('a', 0, 0, 9, 9, { groupId: 'i' }), rect('b', 0, 0, 9, 9, { groupId: 'i' }), rect('c', 0, 0, 9, 9, { groupId: 'o' }), rect('k', 0, 0, 9, 9, { groupId: 'o', locked: true }), rect('x', 0, 0, 9, 9)], [{ id: 'o', name: 'O' }, { id: 'i', name: 'I', parentId: 'o' }])
    const around = (...ids: string[]) => openFolder(b.get().elements, b.get().groups, ids).map((e) => e.id).join('')
    expect([around('a'), around('a', 'b'), around('c'), around('a', 'c')]).toEqual(['ab', 'abck', 'abck', 'abck'])
    // Everything that can be selected is selected, or the selection reaches outside.
    expect([around('a', 'b', 'c'), around('a', 'x'), around('x'), around()]).toEqual(['', '', '', ''])
  })
  it('recognizes a selection that is a folder already', () => {
    const b = nested(), is = (...ids: string[]) => isFolder(b.get().elements, b.get().groups, ids)
    expect([is('a', 'b'), is('a'), is('a', 'x'), is('a', 'b', 'x'), is()]).toEqual([true, false, false, false, false])
  })
})

describe('snapping', () => {
  const own = { at: { x: 0, y: 0 }, reach: 50 }, by = (rotation: number, x = 100) => ({ at: { x, y: 0 }, reach: 30, rotation })
  it('turns to steps of 45 degrees when close', () => {
    for (const [from, to] of [[44, 45], [2.5, 0], [-2, 0], [133, 135], [359, 360], [2.6, 2.6], [30, 30]]) expect(snapAngle(from, own, []).deg).toBeCloseTo(to, 9)
    expect(snapAngle(-46, own, []).guides).toEqual([{ type: 'angle', ...own, deg: -45, label: '315°' }])
    expect(snapAngle(30, own, []).guides).toEqual([])
  })
  it('turns to the angles of others and at right angles to them, with a guide on the closest', () => {
    for (const [from, to] of [[21, 20], [111.5, 110], [-71, -70], [199, 200]]) expect(snapAngle(from, own, [by(20)]).deg).toBe(to)
    const others = [by(20, 500), by(20, 100), by(110, 300)]
    for (const list of [others, [...others].reverse()]) expect(snapAngle(19, own, list).guides).toEqual([{ type: 'angle', ...own, deg: 20, label: '20°' }, { type: 'angle', at: { x: 100, y: 0 }, reach: 30, deg: 20 }])
    // The nearer of a step and a neighbour, and no neighbour for plain upright.
    expect(snapAngle(44.4, own, [by(43)]).deg).toBe(45)
    expect(snapAngle(43.9, own, [by(43)]).deg).toBe(43)
    expect(snapAngle(1, own, [by(0)]).guides).toHaveLength(1)
    expect(snapAngle(46, own, [by(45)]).guides).toHaveLength(2)
  })
  it('moves by visual bounds and to the middle of a frame', () => {
    const f = bounds(frame('f', 0, 0, 600, 420)), r = bounds(rect('r', 230, 170, 140, 60, { rotation: 30 })), on = { threshold: 6, objects: true, grid: false }
    expect(snapMove({ ...r, x: r.x + 4, y: r.y + 13 }, [f], on)).toMatchObject({ dx: expect.closeTo(-4, 6) })
  })
})
