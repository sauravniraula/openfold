import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { follow } from '../../src/renderer/src/canvas/follow'
import { bounds } from '../../src/renderer/src/canvas/geometry'
import type { AutoLayout } from '../../src/renderer/src/canvas/links'
import { serializeBoard, type El, type FrameEl, type Group, type LineEl } from '../../src/renderer/src/canvas/model'

const rect = (id: string, x: number, y: number, w = 100, h = 40, extra: object = {}): El => ({
  id, type: 'shape', shape: 'rect', x, y, w, h, rotation: 0, opacity: 1, fill: '#fff', stroke: '#000', strokeWidth: 1, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000', align: 'center', ...extra
}) as El
const kid = (id: string, frameId: string, w = 100, h = 40, extra: object = {}) => rect(id, 0, 0, w, h, { frameId, ...extra })
const LAYOUT: AutoLayout = { direction: 'vertical', gap: 10, padding: [20, 20, 20, 20], align: 'start', distribute: 'start', width: 'hug', height: 'hug' }
const frame = (id: string, x: number, y: number, w = 400, h = 300, layout?: Partial<AutoLayout> | null, extra: object = {}): El =>
  ({ id, type: 'frame', x, y, w, h, rotation: 0, opacity: 1, fill: '#ffffff', ...(layout === null ? {} : { layout: { ...LAYOUT, ...layout } }), ...extra }) as El
const open = (els: El[], groups: Group[] = []) => createBoard(serializeBoard(els, '#fff', groups))
type B = ReturnType<typeof open>
const get = (b: B, id: string) => b.get().elements.find((e) => e.id === id)!
const at = (b: B, id: string) => { const { x, y, w, h } = get(b, id); return [x, y, w, h].map((v) => Math.round(v * 1000) / 1000) }
const order = (b: B) => b.get().elements.map((e) => e.id).join(' ')
const set = (b: B, id: string, p: object) => b.patch([id], (e) => ({ ...e, ...p }) as El)
/** Arranging again must change nothing, down to the identity of every element. */
const stable = (b: B) => {
  const { elements, groups } = b.get(), again = follow({ elements, groups }, { elements: [...elements], groups: [...groups] })
  expect(again.elements.length).toBe(elements.length)
  again.elements.forEach((e, i) => expect(e).toBe(elements[i]))
}

describe('arranging', () => {
  it('stacks children with gap and padding, and hugs them', () => {
    const b = open([frame('f', 100, 100), kid('a', 'f'), kid('b', 'f', 60, 30)])
    expect([at(b, 'f'), at(b, 'a'), at(b, 'b')]).toEqual([[100, 100, 140, 120], [120, 120, 100, 40], [120, 170, 60, 30]])
    b.setLayout(['f'], { direction: 'horizontal', padding: [1, 2, 3, 4], align: 'end' })
    expect([at(b, 'f'), at(b, 'a'), at(b, 'b')]).toEqual([[100, 100, 176, 44], [104, 101, 100, 40], [214, 111, 60, 30]])
    stable(b)
  })
  it('places children in a frame of a fixed size, on both axes', () => {
    const fixed = { width: 'fixed', height: 'fixed', direction: 'horizontal' } as const
    const x = (p: Partial<AutoLayout>) => { const b = open([frame('f', 0, 0, 400, 200, { ...fixed, ...p }), kid('a', 'f'), kid('b', 'f')]); stable(b); return [get(b, 'a').x, get(b, 'b').x, get(b, 'a').y] }
    expect(x({})).toEqual([20, 130, 20])
    expect(x({ distribute: 'center', align: 'center' })).toEqual([95, 205, 80])
    expect(x({ distribute: 'end', align: 'end' })).toEqual([170, 280, 140])
    expect(x({ distribute: 'space-between' })).toEqual([20, 280, 20])
  })
  it('keeps children that do not fit, however far they stick out', () => {
    const b = open([frame('f', 0, 0, 100, 60, { width: 'fixed', height: 'fixed' }), kid('a', 'f'), kid('b', 'f'), kid('c', 'f')])
    expect(at(b, 'c')).toEqual([20, 120, 100, 40])
    set(b, 'f', { h: 50 })
    expect(['a', 'b', 'c'].map((id) => get(b, id).frameId)).toEqual(['f', 'f', 'f'])
    b.select(['f']); b.nudge(5, 0)
    expect(at(b, 'c')).toEqual([25, 120, 100, 40])
    b.remove()
    expect(b.get().elements).toEqual([])
  })
  it('arranges again when a child changes, is hidden, locked, added or removed, in one undo step each', () => {
    const b = open([frame('f', 0, 0), kid('a', 'f'), kid('b', 'f'), kid('c', 'f')])
    const seen = () => ['f', 'a', 'b', 'c'].map((id) => get(b, id) && at(b, id)), start = seen(), steps = [start]
    for (const change of [
      () => set(b, 'a', { h: 100 }), () => b.setFlag(['b'], 'hidden', true), () => b.setFlag(['b'], 'hidden', false), () => b.setFlag(['c'], 'locked', true),
      () => { b.select(['b']); b.remove() }, () => b.add([rect('n', 25, 25)])
    ]) { change(); stable(b); steps.push(seen()) }
    expect(steps[1]).toEqual([[0, 0, 140, 240], [20, 20, 100, 100], [20, 130, 100, 40], [20, 180, 100, 40]])
    expect(steps[2][3]).toEqual([20, 130, 100, 40])
    // A locked child stays where it is and leaves no gap.
    expect(steps[4].slice(0, 1)).toEqual([[0, 0, 140, 190]])
    expect(get(b, 'n').frameId).toBe('f')
    for (const s of steps.slice(0, -1).reverse()) { b.undo(); expect(seen()).toEqual(s) }
    expect(b.get().canUndo).toBe(false)
    expect(b.isDirty()).toBe(false)
    while (b.get().canRedo) b.redo()
    expect(seen()).toEqual(steps.at(-1))
  })
  it('sizes nested frames from the inside out and carries what sits on ordinary frames', () => {
    const b = open([
      frame('o', 0, 0, 10, 10, { direction: 'horizontal' }), frame('i', 0, 0, 10, 10, {}, { frameId: 'o' }), kid('a', 'i'), kid('b', 'i'),
      frame('p', 500, 0, 80, 80, null, { frameId: 'o' }), rect('on', 510, 10, 20, 20)
    ])
    expect(at(b, 'i')).toEqual([20, 20, 140, 130])
    expect([at(b, 'p'), at(b, 'on')]).toEqual([[170, 20, 80, 80], [180, 30, 20, 20]])
    expect(at(b, 'o')).toEqual([0, 0, 270, 170])
    set(b, 'a', { w: 200, h: 60 })
    expect([at(b, 'p'), at(b, 'on'), at(b, 'o')]).toEqual([[270, 20, 80, 80], [280, 30, 20, 20], [0, 0, 370, 190]])
    stable(b)
  })
  it('uses the outer box of turned children, and turns with a turned frame', () => {
    const b = open([frame('f', 0, 0), kid('a', 'f', 100, 40, { rotation: 90 }), kid('b', 'f')])
    expect(bounds(get(b, 'a'))).toMatchObject({ x: expect.closeTo(20), y: expect.closeTo(20), w: expect.closeTo(40), h: expect.closeTo(100) })
    const { w, h } = get(b, 'f')
    b.select(['f']); b.turn()
    expect(bounds(get(b, 'f'))).toMatchObject({ w: expect.closeTo(h), h: expect.closeTo(w) })
    set(b, 'b', { w: 160 })
    // Down the frame is to the left on screen now.
    expect(get(b, 'b').x + get(b, 'b').w / 2).toBeLessThan(get(b, 'a').x)
    stable(b)
  })
  it('leaves connectors on what they are glued to', () => {
    const glue = (id: string, a: string, c: string): El => ({ id, type: 'line', a: { x: 0, y: 0 }, b: { x: 9, y: 9 }, x: 0, y: 0, w: 9, h: 9, rotation: 0, opacity: 1, stroke: '#000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, aBind: { id: a, nx: 1, ny: 0.5 }, bBind: { id: c, nx: 0, ny: 0.5 } }) as El
    const b = open([frame('f', 0, 0), kid('a', 'f'), kid('b', 'f'), rect('z', 600, 0), glue('in', 'a', 'b'), glue('out', 'b', 'z')])
    set(b, 'a', { h: 90 })
    const ends = (id: string) => { const l = get(b, id) as LineEl; return [l.a, l.b] }
    expect(ends('in')).toEqual([{ x: 120, y: 65 }, { x: 20, y: 140 }])
    expect(ends('out')).toEqual([{ x: 120, y: 140 }, { x: 600, y: 20 }])
    expect(get(b, 'f').h).toBe(180)
    stable(b)
  })
  it('treats a folder in the frame as one', () => {
    const b = open([frame('f', 0, 0), kid('a', 'f'), rect('g1', 0, 200, 30, 30, { frameId: 'f', groupId: 'g' }), rect('g2', 50, 210, 30, 30, { frameId: 'f', groupId: 'g' }), kid('c', 'f')], [{ id: 'g', name: 'G' }])
    expect([at(b, 'g1'), at(b, 'g2'), at(b, 'c')]).toEqual([[20, 70, 30, 30], [70, 80, 30, 30], [20, 120, 100, 40]])
  })
  it('keeps the size of an empty frame and of a locked one', () => {
    const b = open([frame('f', 0, 0, 300, 200), frame('l', 500, 0, 300, 200, {}, { locked: true }), kid('a', 'l')])
    expect([at(b, 'f'), at(b, 'l'), at(b, 'a')]).toEqual([[0, 0, 300, 200], [500, 0, 300, 200], [520, 20, 100, 40]])
  })
  it('stops hugging in the direction in which someone sizes the frame', () => {
    const b = open([frame('f', 0, 0), kid('a', 'f')])
    set(b, 'f', { w: 300 })
    expect(at(b, 'f')).toEqual([0, 0, 300, 80])
    expect((get(b, 'f') as FrameEl).layout).toMatchObject({ width: 'fixed', height: 'hug' })
  })
})

describe('joining, leaving and order', () => {
  const three = () => open([frame('f', 0, 0), kid('a', 'f'), kid('b', 'f'), kid('c', 'f'), rect('z', 400, 0)])
  it('goes by where the centre is when something is moved', () => {
    const b = three()
    b.patch(['z'], (e) => ({ ...e, x: 30, y: 60 }))
    expect(order(b)).toBe('f a z b c')
    expect(at(b, 'z')).toEqual([20, 70, 100, 40])
    b.patch(['a'], (e) => ({ ...e, x: 400 }))
    expect(get(b, 'a').frameId).toBeUndefined()
    expect(at(b, 'a')).toEqual([400, 20, 100, 40])
    expect(at(b, 'z')).toEqual([20, 20, 100, 40])
    b.undo(); b.undo()
    expect(order(b)).toBe('f a b c z')
    stable(b)
  })
  it('follows the pointer during a drag, with the place kept free, and ends as one step', () => {
    const b = three(), before = b.get().elements, held = new Set(['a'])
    const drag = (dy: number) => b.update(() => before.map((e) => (e.id === 'a' ? { ...e, y: e.y + dy } : e)), held)
    b.mark()
    drag(30)
    expect([at(b, 'a')[1], at(b, 'b')[1]]).toEqual([50, 70])
    drag(60)
    expect([at(b, 'a')[1], at(b, 'b')[1], at(b, 'c')[1]]).toEqual([80, 20, 120])
    drag(120)
    expect(order(b)).toBe('f b c a z')
    b.settle()
    expect(at(b, 'a')).toEqual([20, 120, 100, 40])
    b.undo()
    expect(b.get().elements).toEqual(before)
    // Dragging there and back is no change.
    b.mark(); drag(120); drag(3); b.settle()
    expect(b.get().canUndo).toBe(false)
    expect(b.isDirty()).toBe(false)
  })
  it('lets go of a child that is dragged out and takes it back in', () => {
    const b = three(), before = b.get().elements, held = new Set(['b'])
    const drag = (dx: number) => b.update(() => before.map((e) => (e.id === 'b' ? { ...e, x: e.x + dx } : e)), held)
    b.mark(); drag(300)
    expect([at(b, 'f')[3], at(b, 'c')[1]]).toEqual([130, 70])
    drag(20)
    expect(at(b, 'c')[1]).toBe(120)
    drag(300); b.settle()
    expect(get(b, 'b')).toMatchObject({ x: 320, frameId: undefined })
    expect(at(b, 'f')[3]).toBe(130)
  })
  it('steps with the arrow keys, and stays put across the direction', () => {
    const b = three()
    b.select(['a']); b.nudge(0, 1)
    expect(order(b)).toBe('f b a c z')
    b.nudge(1, 0)
    expect(at(b, 'a')).toEqual([20, 70, 100, 40])
    b.nudge(0, 1); b.nudge(0, 1)
    expect(order(b)).toBe('f b c a z')
    b.select(['c', 'a']); b.nudge(0, -1)
    expect(order(b)).toBe('f c a b z')
  })
  it('follows the layer order, and leaves when put beneath the frame', () => {
    const b = three()
    b.moveInLayers(['a'], { groupId: null, before: null })
    expect(at(b, 'c')[1]).toBe(70)
    b.undo()
    b.moveInLayers(['c'], { groupId: null, before: 'f' })
    expect(get(b, 'c').frameId).toBeUndefined()
    b.undo()
    // The frame itself takes its children along.
    b.moveInLayers(['f'], { groupId: null, before: null })
    expect(order(b)).toBe('z f a b c')
    expect(get(b, 'a').frameId).toBe('f')
  })
  it('puts a duplicate next to the original, also at the end', () => {
    const b = three()
    b.select(['c']); b.duplicate()
    expect(b.get().elements.slice(1, 5).map((e) => e.y)).toEqual([20, 70, 120, 170])
    expect(b.get().selection).toEqual([b.get().elements[4].id])
    b.select(['a']); b.duplicate()
    expect(b.get().elements[1].id).toBe('a')
    expect(b.get().elements[2]).toMatchObject({ y: 70, frameId: 'f' })
  })
  it('copies a whole frame with its children', () => {
    const b = three()
    b.select(['f']); b.duplicate(500)
    const copies = b.get().elements.slice(5)
    expect(copies.map((e) => e.frameId)).toEqual([undefined, ...Array(3).fill(copies[0].id)])
    expect(b.pasteText(b.copyText()!, { x: -500, y: 0 })).toBe(true)
    stable(b)
  })
  it('does not align children away from their places', () => {
    const b = three()
    b.setLayout(['f'], { align: 'center' }); set(b, 'b', { w: 60 })
    const before = b.get().elements
    b.select(['a', 'b', 'c']); b.align('left')
    expect(b.get().elements).toBe(before)
  })
  it('puts what is dropped into the folder of the frame, so that any order is possible', () => {
    const b = open([frame('f', 0, 0, 10, 10, {}, { groupId: 'g' }), kid('a', 'f', 100, 40, { groupId: 'g' }), kid('b', 'f', 100, 40, { groupId: 'g' }), rect('z', 500, 0)], [{ id: 'g', name: 'G' }])
    b.patch(['z'], (e) => ({ ...e, x: 30, y: 60 }))
    expect(order(b)).toBe('f a z b')
    expect(get(b, 'z').groupId).toBe('g')
    b.patch(['z'], (e) => ({ ...e, x: 500 }))
    expect(get(b, 'z').groupId).toBeUndefined()
  })
  it('prefers the frame on top, and ignores children of frames that move along', () => {
    const b = open([frame('f', 0, 0, 400, 400, { width: 'fixed', height: 'fixed' }), frame('p', 0, 0, 200, 200, null, { frameId: 'f' }), rect('z', 600, 0)])
    b.patch(['z'], (e) => ({ ...e, x: 60, y: 60 }))
    expect(get(b, 'z').frameId).toBeUndefined()
    b.patch(['p', 'z'], (e) => ({ ...e, x: e.x + 900 }))
    expect([get(b, 'p').frameId, get(b, 'z').frameId]).toEqual([undefined, undefined])
  })
})

describe('turning it on and off', () => {
  it('reads direction, gap and padding from an ordinary frame, which keeps its size', () => {
    const b = open([frame('f', 0, 0, 400, 100, null), rect('b', 142, 30), rect('a', 30, 30)])
    b.select(['f'])
    expect(b.autoLayout()).toBe('f')
    expect((get(b, 'f') as FrameEl).layout).toEqual({ direction: 'horizontal', gap: 12, padding: [30, 30, 30, 30], align: 'start', distribute: 'start', width: 'fixed', height: 'fixed' })
    expect([at(b, 'f'), at(b, 'a'), at(b, 'b')]).toEqual([[0, 0, 400, 100], [30, 30, 100, 40], [142, 30, 100, 40]])
    expect(order(b)).toBe('f a b')
    b.setLayout(['f'], null)
    expect(get(b, 'a').frameId).toBeUndefined()
    b.undo(); b.undo()
    expect(b.isDirty()).toBe(false)
  })
  it('wraps other selections in a frame', () => {
    const b = open([rect('a', 0, 0), rect('b', 0, 60), rect('z', 500, 0)])
    b.select(['a', 'b'])
    const id = b.autoLayout()!
    expect(at(b, id)).toEqual([-16, -16, 132, 132])
    expect(get(b, 'b').frameId).toBe(id)
    expect(b.get().selection).toEqual([id])
    b.select(['b']); const inner = b.autoLayout()!
    expect(get(b, inner).frameId).toBe(id)
    expect(get(b, 'b').frameId).toBe(inner)
    stable(b)
  })
})

describe('filling the frame', () => {
  const fixed = (p: Partial<AutoLayout> = {}) => ({ width: 'fixed', height: 'fixed', ...p }) as const
  it('gives the free space along the direction to those that fill it, in equal parts, and all of it across', () => {
    const b = open([frame('f', 0, 0, 400, 200, fixed({ direction: 'horizontal' })), kid('a', 'f'), kid('b', 'f', 5, 5, { fillWidth: true, fillHeight: true }), kid('c', 'f', 5, 40, { fillWidth: true })])
    expect([at(b, 'a'), at(b, 'b'), at(b, 'c')]).toEqual([[20, 20, 100, 40], [130, 20, 120, 160], [260, 20, 120, 40]])
    set(b, 'f', { w: 300 })
    expect([at(b, 'b')[2], at(b, 'c')]).toEqual([70, [210, 20, 70, 40]])
    // Spreading the children leaves the gap when nothing is left to spread, and nothing gets smaller than a line.
    b.setLayout(['f'], { distribute: 'space-between' })
    expect(at(b, 'c')).toEqual([210, 20, 70, 40])
    set(b, 'f', { w: 60 })
    expect(at(b, 'c')[2]).toBe(1)
    stable(b)
  })
  it('makes children as wide as the widest in a frame that hugs them, and leaves their size along it', () => {
    const b = open([frame('f', 0, 0), kid('a', 'f', 160), kid('b', 'f', 300, 40, { fillWidth: true, fillHeight: true })])
    expect([at(b, 'f'), at(b, 'b')]).toEqual([[0, 0, 200, 130], [20, 70, 160, 40]])
    set(b, 'a', { w: 90 })
    expect([at(b, 'f')[2], at(b, 'b')[2]]).toEqual([130, 90])
    b.select(['a']); b.remove()
    expect(at(b, 'b')).toEqual([20, 20, 90, 40])
    stable(b)
  })
  it('goes through nested frames, whose content counts for a frame that hugs them', () => {
    const row = (id: string, w: number) => [frame(id, 0, 0, 10, 10, { direction: 'horizontal', padding: [0, 0, 0, 0] }, { frameId: 'f', fillWidth: true }), kid(`${id}1`, id, w), kid(`${id}2`, id, 1, 40, { fillWidth: true })]
    const b = open([frame('f', 0, 0), ...row('p', 100), ...row('q', 60)])
    set(b, 'q1', { w: 180 })
    // The second row is wider now, so the first one follows, and what fills it.
    expect([at(b, 'f')[2], at(b, 'p')[2], at(b, 'p2')[2] - at(b, 'q2')[2]]).toEqual([at(b, 'q')[2] + 40, at(b, 'q')[2], 80])
    set(b, 'f', { w: 500 })
    expect([at(b, 'p')[2], at(b, 'p2')]).toEqual([460, [130, 20, 350, 40]])
    stable(b)
  })
  it('stops when someone sizes the child, and when it leaves', () => {
    const b = open([frame('f', 0, 0, 400, 300, fixed()), kid('a', 'f', 10, 40, { fillWidth: true }), kid('b', 'f', 10, 40, { fillWidth: true })])
    set(b, 'a', { w: 90 })
    expect(get(b, 'a')).toMatchObject({ w: 90, fillWidth: undefined })
    b.undo()
    expect(get(b, 'a')).toMatchObject({ w: 360, fillWidth: true })
    set(b, 'a', { x: 900 })
    expect(get(b, 'a')).toMatchObject({ w: 360, fillWidth: undefined, frameId: undefined })
    // During a drag the last size counts, and going back to the start is no change.
    const before = b.get().elements, drag = (w: number) => b.update(() => before.map((e) => (e.id === 'b' ? ({ ...e, w } as El) : e)))
    b.mark(); drag(200); drag(200)
    expect(get(b, 'b')).toMatchObject({ w: 200, fillWidth: undefined })
    drag(360); b.settle()
    expect(get(b, 'b')).toMatchObject({ w: 360, fillWidth: true })
  })
  it('works for dividers and in turned frames, but not for what is turned in its frame', () => {
    const line = { id: 'l', type: 'line', frameId: 'f', fillWidth: true, a: { x: 0, y: 0 }, b: { x: 30, y: 0 }, x: 0, y: 0, w: 30, h: 0, rotation: 0, opacity: 1, stroke: '#000', strokeWidth: 1, dash: 'solid', startArrow: false, endArrow: false } as El
    const b = open([frame('f', 0, 0, 400, 300, fixed()), line, kid('r', 'f', 100, 40, { rotation: 90, fillWidth: true })])
    expect(get(b, 'l')).toMatchObject({ a: { x: 20, y: 20 }, b: { x: 380, y: 20 }, w: 360 })
    expect(at(b, 'r').slice(2)).toEqual([100, 40])
    const t = open([frame('f', 0, 0, 400, 300, fixed(), { rotation: 30 }), kid('a', 'f', 10, 40, { rotation: 30, fillWidth: true, fillHeight: true })])
    expect(at(t, 'a').slice(2)).toEqual([360, 260])
    const { x, y, w, h } = get(t, 'a'), f = get(t, 'f')
    expect([x + w / 2 - f.x, y + h / 2 - f.y]).toEqual([expect.closeTo(200), expect.closeTo(150)])
    stable(t)
  })
  it('is left out of files that do not use it, and ignored when damaged', () => {
    const b = open([frame('f', 0, 0), kid('a', 'f', 100, 40, { fillWidth: 'yes', fillHeight: 1 })])
    expect(b.serialize()).not.toMatch(/fillWidth|fillHeight|maxLines|hideTitle/)
    expect(at(b, 'a')).toEqual([20, 20, 100, 40])
  })
})

describe('files', () => {
  it('leaves boards without auto layout alone', () => {
    const text = serializeBoard([frame('f', 0, 0, 400, 300, null), rect('a', 10, 10)], '#fff')
    expect(JSON.parse(createBoard(text).serialize())).toEqual(JSON.parse(text))
  })
  it('reads its own files back unchanged', () => {
    const b = open([frame('o', 0, 0, 10, 10, {}, { rotation: 30 }), frame('i', 0, 0, 10, 10, { direction: 'horizontal' }, { frameId: 'o' }), kid('a', 'i'), kid('b', 'o')])
    expect(JSON.parse(createBoard(b.serialize()).serialize())).toEqual(JSON.parse(b.serialize()))
  })
  it('replaces damaged settings and drops links that lead nowhere or in circles', () => {
    const bad = { direction: 'up', gap: 1e300, padding: [1, 'x', -5, null], align: {}, distribute: 7, width: 'big', height: 'hug' }
    const b = open([
      frame('f', 0, 0, 100, 100, bad as never), kid('a', 'gone'), rect('p', 0, 0, 5, 5), kid('q', 'p'),
      frame('x', 0, 0, 50, 50, {}, { frameId: 'y' }), frame('y', 0, 0, 50, 50, {}, { frameId: 'x' }), frame('s', 0, 0, 50, 50, {}, { frameId: 's' }),
      frame('n', 0, 0, 9, 9, null, { layout: 'yes' })
    ])
    expect((get(b, 'f') as FrameEl).layout).toEqual({ direction: 'vertical', gap: 10_000, padding: [1, 0, 0, 0], align: 'start', distribute: 'start', width: 'fixed', height: 'hug' })
    expect(['a', 'q', 's'].map((id) => get(b, id).frameId)).toEqual([undefined, undefined, undefined])
    expect([get(b, 'x').frameId, get(b, 'y').frameId].filter(Boolean)).toHaveLength(1)
    expect((get(b, 'n') as FrameEl).layout).toBeUndefined()
    for (const e of b.get().elements) for (const v of [e.x, e.y, e.w, e.h]) expect(Number.isFinite(v)).toBe(true)
    stable(b)
  })
})

it('stays settled through random edits, and undo returns every state exactly', () => {
  let seed = 7
  const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n }
  for (let round = 0; round < 25; round++) {
    const b = open([
      frame('o', 0, 0, 500, 500, { direction: round % 2 ? 'horizontal' : 'vertical', width: round % 3 ? 'hug' : 'fixed' }, { rotation: round % 5 ? 0 : 30 }), frame('i', 0, 0, 100, 100, { direction: 'horizontal' }, { frameId: 'o' }),
      kid('a', 'i'), kid('b', 'i', 50, 50), frame('p', 0, 0, 90, 90, null, { frameId: 'o' }), rect('d', 5, 5, 20, 20), kid('c', 'o', 70, 70, { rotation: 20 }), rect('e', 900, 0), rect('g', 900, 200)
    ])
    const states = [b.serialize()]
    for (let k = 0; k < 25; k++) {
      const els = b.get().elements, e = els[rnd(els.length)]
      if (!e) break
      b.select([e.id, ...(rnd(3) ? [] : [els[rnd(els.length)].id])])
      ;[
        () => b.nudge(rnd(400) - 200, rnd(400) - 200), () => set(b, e.id, { w: 30.5 + 7 * k }), () => b.duplicate(), () => b.group(), () => b.ungroup(), () => b.order('forward'), () => b.order('back'),
        () => b.setFlag([e.id], 'hidden', !e.hidden), () => b.remove(), () => b.autoLayout(), () => b.turn(), () => b.flip('x'), () => b.setLayout([e.id], { distribute: 'space-between', width: 'fixed' }),
        () => b.moveInLayers([e.id], { groupId: null, before: null }), () => set(b, e.id, { fillWidth: true }), () => set(b, e.id, { fillHeight: true }), () => b.setLayout([e.id], { width: 'hug', height: 'hug' })
      ][rnd(17)]()
      stable(b)
      const at = new Map(b.get().elements.map((x, i) => [x.id, i]))
      for (const x of b.get().elements) if (x.frameId) expect(at.get(x.frameId)).toBeLessThan(at.get(x.id)!)
      if (b.serialize() !== states.at(-1)) states.push(b.serialize())
    }
    expect(JSON.parse(createBoard(b.serialize()).serialize())).toEqual(JSON.parse(b.serialize()))
    for (const s of states.slice(0, -1).reverse()) { b.undo(); expect(b.serialize()).toBe(s) }
  }
})
