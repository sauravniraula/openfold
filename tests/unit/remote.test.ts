import { describe, expect, it } from 'vitest'
import { createBoard, type Board } from '../../src/renderer/src/canvas/board'
import { serializeBoard, type El, type FrameEl, type Group, type ShapeEl } from '../../src/renderer/src/canvas/model'
import { difference, sharing, withDelta, type Snap } from '../../src/renderer/src/canvas/remote'
import { merged, movedBy, splice, spliced } from '../../src/renderer/src/lib/merge'

const rect = (id: string, x: number, y = 0, more: Partial<ShapeEl> = {}): ShapeEl => ({
  id, type: 'shape', shape: 'rect', x, y, w: 40, h: 30, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#1f2430', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...more
})
const frame = (id: string, more: Partial<FrameEl> = {}): FrameEl => ({ id, type: 'frame', x: 0, y: 0, w: 400, h: 300, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#c9ced8', strokeWidth: 1, dash: 'solid', ...more })
const line = (id: string, a: string, b: string): El => ({ id, type: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, aBind: { id: a, nx: 1, ny: 0.5 }, bBind: { id: b, nx: 0, ny: 0.5 }, x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1, stroke: '#000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true })
const el = <T extends El = ShapeEl>(b: Board, id: string) => b.get().elements.find((e) => e.id === id) as T
const order = (b: Board) => b.get().elements.map((e) => e.id).join(' ')
const to = (b: Board, id: string, p: Partial<ShapeEl>, key?: string) => b.patch([id], (e) => ({ ...e, ...p }) as El, key)

/** Two people on one board. `pass` gives one what the other has done, without anything in between. */
function pair(els: El[], groups: Group[] = []) {
  const text = serializeBoard(els, '#fff', groups), a = createBoard(text), b = createBoard(text)
  let agreed = a.snapshot()
  const pass = (from: Board, into: Board) => {
    const now = from.snapshot()
    into.applyRemote(agreed, now)
    agreed = now
  }
  return { a, b, toA: () => pass(b, a), toB: () => pass(a, b) }
}

describe('two changes of one text', () => {
  it('finds the one place that differs, without cutting a character in half', () => {
    expect(splice('abc', 'abc')).toBeNull()
    expect(splice('hello', 'help')).toEqual({ at: 3, del: 2, ins: 'p' })
    // Both start with the same half.
    expect(splice('a😀b', 'a😁b')).toEqual({ at: 1, del: 2, ins: '😁' })
    // Both end with the same half.
    expect(splice('x\u{1F600}', 'x\u{1FA00}')!.ins).toBe('\u{1FA00}')
  })
  it('keeps both', () => {
    expect(merged('one two', 'one big two', 'one two!')).toBe('one big two!')
    expect(merged('one two', 'one two!', 'ONE two')).toBe('ONE two!')
    expect([...merged('ab', 'aXb', 'aYb')].sort().join('')).toBe('XYab')
    expect(merged('one two three', 'one three', 'one TWO three')).toBe('one TWOhree')
    expect(merged('same', 'both did', 'both did')).toBe('both did')
  })
  it('never loses what either typed', () => {
    let seed = 7
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let i = 0; i < 3000; i++) {
      const was = 'abcdefghij'.slice(0, random(11)), change = (c: string) => { const at = random(was.length + 1), del = random(was.length - at + 1); return spliced(was, { at, del, ins: c.repeat(random(4)) }) }
      const x = change('X'), y = change('Y'), out = merged(was, x, y), count = (s: string, c: string) => s.split(c).length
      expect([count(out, 'X'), count(out, 'Y')], `${was} ${x} ${y}`).toEqual([count(x, 'X'), count(y, 'Y')])
    }
  })
  it('moves places along', () => {
    const s = { at: 3, del: 2, ins: 'xyz' }
    expect([0, 3, 4, 5, 9].map((n) => movedBy(n, s))).toEqual([0, 3, 6, 6, 10])
    expect([movedBy(3, { at: 3, del: 0, ins: 'x' }), movedBy(3, { at: 3, del: 0, ins: 'x' }, true)]).toEqual([3, 4])
  })
})

describe('the difference between two states', () => {
  it('leads from one to the other exactly, whatever was added, taken out or moved', () => {
    let seed = 3
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let round = 0; round < 200; round++) {
      const some = (from: El[]) => {
        const next = from.filter(() => random(5)).map((e) => (random(3) ? e : { ...e, x: random(1000) }))
        for (let i = random(4); i > 0; i--) next.splice(random(next.length + 1), 0, rect(`n${round}-${i}`, random(100)))
        for (let i = random(3); i > 0 && next.length; i--) next.splice(random(next.length), 0, ...next.splice(random(next.length), 1))
        return next
      }
      const was = { ...createBoard('').snapshot(), elements: Array.from({ length: 12 }, (_, i) => rect(`e${i}`, i)) as El[] }, now = { ...was, elements: some(was.elements) }
      const d = difference(was, now)
      expect((d ? withDelta(was, d) : was).elements).toEqual(now.elements)
    }
  })
  it('takes fields away that are gone, because types are told apart by them', () => {
    const was = { ...createBoard('').snapshot(), elements: [rect('a', 0)] as El[] }, { text: _text, ...rest } = rect('a', 0)
    const next = withDelta(was, difference(was, { ...was, elements: [{ ...rest, type: 'path', points: [], closed: true } as never as El] })!)
    expect('text' in next.elements[0]).toBe(false)
  })
  it('finds the same objects again', () => {
    const s: Snap = createBoard(serializeBoard([rect('a', 0), rect('b', 5)], '#fff')).snapshot(), copy: Snap = JSON.parse(JSON.stringify(s))
    const back = sharing(copy, s)
    expect([back.elements === s.elements, back.pages === s.pages, back.others === s.others]).toEqual([true, true, true])
  })
})

describe('what others change', () => {
  it('shows without an undo step, and keeps selection, camera and what is being edited', () => {
    const { a, b, toA } = pair([rect('x', 0), rect('y', 100, 0, { text: 'hi' })])
    a.setCamera({ x: 7, y: 8, z: 2 })
    a.set({ selection: ['y'], editing: { id: 'y', mode: 'text' }, textRange: { id: 'y', from: 2, to: 2 } })
    to(b, 'x', { x: 50 }); to(b, 'y', { text: 'oh hi' })
    const view = a.get()
    toA()
    expect([el(a, 'x').x, el(a, 'y').text]).toEqual([50, 'oh hi'])
    expect(a.get()).toMatchObject({ selection: ['y'], editing: { id: 'y', mode: 'text' }, canUndo: false, canRedo: false })
    expect(a.get().camera).toBe(view.camera)
    // The caret stays behind the words it was behind.
    expect(a.get().textRange).toMatchObject({ from: 5, to: 5 })
  })
  it('ends what was going on with something that is gone', () => {
    const { a, b, toA } = pair([rect('x', 0), rect('y', 100)])
    a.set({ selection: ['x', 'y'], editing: { id: 'y', mode: 'text' } })
    b.select(['y']); b.remove()
    toA()
    expect(a.get()).toMatchObject({ selection: ['x'], editing: null })
  })
  it('stays out of undo: only one’s own change goes back', () => {
    const { a, b, toA, toB } = pair([rect('x', 0), rect('z', 200)])
    to(a, 'x', { x: 30 })
    toB()
    b.add([rect('y', 100)]); to(b, 'z', { fill: '#ff0000' })
    toA()
    a.undo()
    expect([el(a, 'x').x, el(a, 'y').x, el(a, 'z').fill]).toEqual([0, 100, '#ff0000'])
    expect(a.get()).toMatchObject({ canUndo: false, canRedo: true })
    to(b, 'z', { fill: '#00ff00' })
    toA()
    a.redo()
    expect([el(a, 'x').x, el(a, 'y').x, el(a, 'z').fill]).toEqual([30, 100, '#00ff00'])
  })
  it('keeps another field that someone else set on the same element', () => {
    const { a, b, toA, toB } = pair([rect('x', 0)])
    to(a, 'x', { x: 30 }); toB()
    to(b, 'x', { fill: '#ff0000' }); toA()
    a.undo()
    expect(el(a, 'x')).toMatchObject({ x: 0, fill: '#ff0000' })
  })
  it('breaks nothing when what one changed was deleted by someone else', () => {
    const { a, b, toA, toB } = pair([rect('x', 0), rect('y', 100)])
    to(a, 'x', { x: 30 }); to(a, 'x', { fill: '#ff0000' }); toB()
    b.select(['x']); b.remove(); toA()
    expect(order(a)).toBe('y')
    a.undo(); a.undo(); a.redo()
    expect(order(a)).toBe('y')
    expect(a.get().elements).toHaveLength(1)
    to(a, 'y', { x: 5 }); a.undo()
    expect(el(a, 'y').x).toBe(100)
  })
  it('takes back one’s own words and leaves those of others', () => {
    const { a, b, toA, toB } = pair([rect('x', 0, 0, { text: 'note' })])
    to(a, 'x', { text: 'my note' }); toB()
    to(b, 'x', { text: 'my note, yours' }); toA()
    a.undo()
    expect(el(a, 'x').text).toBe('note, yours')
    a.redo()
    expect(el(a, 'x').text).toBe('my note, yours')
  })
  it('keeps what is typed at the same time and not sent yet', () => {
    const { a, b, toA } = pair([rect('x', 0, 0, { text: 'one' })])
    to(a, 'x', { text: 'one two' }); to(b, 'x', { text: 'zero one' })
    toA()
    expect(el(a, 'x').text).toBe('zero one two')
  })
  it('goes back through many steps, with changes of others between all of them', () => {
    const { a, b, toA, toB } = pair([rect('a', 0), rect('b', 0)])
    for (let i = 1; i <= 60; i++) { to(a, 'a', { x: i }); toB(); to(b, 'b', { x: i }); if (i % 3 === 0) b.add([rect(`n${i}`, i)]); toA() }
    for (let i = 59; i >= 0; i--) { a.undo(); expect([el(a, 'a').x, el(a, 'b').x]).toEqual([i, 60]) }
    expect(a.get()).toMatchObject({ canUndo: false, canRedo: true })
    toB()
    to(b, 'b', { x: 99 }); toA()
    for (let i = 1; i <= 60; i++) a.redo()
    expect([el(a, 'a').x, el(a, 'b').x, a.get().elements.length, a.get().canRedo]).toEqual([60, 99, 22, false])
  })
  it('restacks and adds in the right place, also in the past', () => {
    const { a, b, toA, toB } = pair(['a', 'b', 'c', 'd'].map((id, i) => rect(id, i * 100)))
    to(a, 'a', { x: 5 }); toB()
    b.select(['b']); b.order('front'); b.add([rect('n', 900)]); toA()
    expect(order(a)).toBe('a c d b n')
    a.undo()
    expect([order(a), el(a, 'a').x]).toEqual(['a c d b n', 0])
  })
  it('moves connectors with what they are glued to, whoever moved it', () => {
    const { a, b, toA, toB } = pair([rect('p', 0), rect('q', 200), line('l', 'p', 'q')])
    to(a, 'p', { y: 100 }); toB()
    to(b, 'q', { y: 300 }); toA()
    expect(el(a, 'l')).toMatchObject({ a: { x: 40, y: 115 }, b: { x: 200, y: 315 }, y: 115, h: 200 })
    a.undo()
    expect(el(a, 'l')).toMatchObject({ a: { x: 40, y: 15 }, b: { x: 200, y: 315 }, y: 15, h: 300 })
  })
  it('closes the gap in an auto layout frame after an undo', () => {
    const layout = { direction: 'vertical', gap: 10, padding: [0, 0, 0, 0], align: 'start', distribute: 'start', width: 'hug', height: 'hug' } as const
    const { a, b, toA, toB } = pair([frame('f', { layout: { ...layout, padding: [0, 0, 0, 0] } }), rect('k', 0, 0, { frameId: 'f' })])
    a.add([rect('mine', 0, 35, { frameId: 'f' })]); toB()
    b.add([rect('yours', 0, 75, { frameId: 'f' })]); toA()
    expect(['k', 'mine', 'yours'].map((id) => el(a, id).y)).toEqual([0, 40, 80])
    a.undo()
    expect([el(a, 'k').y, el(a, 'yours').y, el<FrameEl>(a, 'f').h]).toEqual([0, 40, 70])
  })
  it('brings pages, and opens another when the open one is deleted', () => {
    const { a, b, toA, toB } = pair([rect('x', 0)])
    const second = b.addPage('Second')!
    b.add([rect('y', 5)]); toA()
    expect([a.get().pages.map((p) => p.name), order(a)]).toEqual([['Page 1', 'Second'], 'x'])
    a.showPage(second)
    to(a, 'y', { x: 9 }); toB()
    b.renamePage(second, 'Two'); toA()
    a.undo()
    expect([el(a, 'y').x, a.get().pages[1].name, a.get().page]).toEqual([5, 'Two', second])
    a.redo(); toB()
    b.removePage(second); toA()
    expect([a.get().pages.length, order(a)]).toEqual([1, 'x'])
    a.undo(); a.undo()
    expect([a.get().pages.length, order(a)]).toEqual([1, 'x'])
  })
  it('does not put an element on two pages', () => {
    const { a, b, toA, toB } = pair([rect('x', 0), rect('y', 50)])
    const second = a.addPage('Second', false)!, third = a.addPage('Third', false)!
    a.moveToPage(second, ['x']); toB()
    b.showPage(second); b.moveToPage(third, ['x']); toA()
    a.undo()
    const all = () => a.get().pages.map((p) => a.pageContent(p.id)!.elements.map((e) => e.id).join())
    // Taking back the page that the other one put it on leaves it there.
    expect(all()).toEqual(['y', 'x'])
    expect(a.get().canUndo).toBe(false)
  })
  it('brings colours and the background', () => {
    const { a, b, toA } = pair([rect('x', 0)])
    to(a, 'x', { x: 3 })
    b.addColor('#ff0000', 'Red'); b.commit((e) => e); b.set({ background: '#123456' })
    toA()
    a.undo()
    expect([a.get().colors[0].name, a.get().background, el(a, 'x').x]).toEqual(['Red', '#123456', 0])
  })
  it('leaves a running drag alone, which then is one step', () => {
    const { a, b, toA } = pair([rect('x', 0), rect('y', 100)])
    const before = a.get().elements
    a.mark()
    a.update(() => before.map((e) => (e.id === 'x' ? { ...e, x: 10 } : e)))
    expect(a.busy()).toBe(true)
    to(b, 'y', { x: 500 }); toA()
    a.update((els) => els.map((e) => (e.id === 'x' ? { ...e, x: 20 } : e)))
    a.settle()
    expect([el(a, 'x').x, el(a, 'y').x, a.busy()]).toEqual([20, 500, false])
    a.undo()
    expect([el(a, 'x').x, el(a, 'y').x, a.get().canUndo]).toEqual([0, 500, false])
    a.mark(); a.update((els) => els.map((e) => ({ ...e, x: 1 }) as El)); to(b, 'y', { y: 7 }); toA(); a.cancel(); a.settle()
    expect([el(a, 'x').x, el(a, 'y').x, el(a, 'y').y]).toEqual([0, 500, 7])
  })
  it('is quick on a board with thousands of elements and a long history', () => {
    const { a } = pair(Array.from({ length: 5000 }, (_, i) => rect(`e${i}`, i * 50)))
    const cost = (fn: (i: number) => void) => { const start = performance.now(); for (let i = 0; i < 200; i++) fn(i); return performance.now() - start }
    const own = cost((i) => to(a, 'e1', { y: i + 1 }))
    const others = cost((i) => { const now = a.snapshot(); a.applyRemote(now, { ...now, elements: now.elements.map((e) => (e.id === 'e2' ? { ...e, y: i + 1 } : e)) }) })
    const back = cost(() => a.undo())
    expect([el(a, 'e1').y, el(a, 'e2').y]).toEqual([0, 200])
    // Measured against changes made here, because machines differ. Putting each into 200 steps would take far longer.
    expect([others / own, back / own].map((n) => n < 15), `${own} ${others} ${back}`).toEqual([true, true])
  })
})

describe('a board one may only look at', () => {
  it('changes in no way, but can be looked at, selected and copied', () => {
    const { a, b, toA, toB } = pair([rect('x', 0, 0, { text: 'hi' }), rect('y', 100)])
    to(a, 'x', { x: 5 }); toB()
    const second = a.addPage('Second', false)!
    a.setReadOnly(true)
    const was = a.serialize(), tries: (() => unknown)[] = [
      a.undo, a.redo, () => to(a, 'x', { x: 9 }), () => a.add([rect('n', 0)]), () => { a.select(['x']); a.remove() }, () => a.duplicate(), () => a.nudge(1, 1), () => a.group(), () => a.addPage(), () => a.renamePage(second, 'No'),
      () => a.removePage(second), () => a.addColor('#fff'), () => a.setColors([], { live: true }), () => a.addSize(3), () => a.set({ background: '#000000' }), () => { a.mark(); a.update(() => []); a.settle() }, () => a.putBack([]),
      () => a.pasteText(b.copyText() ?? '', { x: 0, y: 0 }), () => a.autoLayout(), () => a.createComponent(), () => a.onPage(second, () => a.add([rect('n', 0)])), () => a.moveToPage(second, ['x']), () => a.setFlag(['x'], 'hidden', true)
    ]
    b.select(['x'])
    for (const t of tries) { t(); expect(a.serialize(), String(t)).toBe(was) }
    a.select(['x'])
    expect(a.copyText()).toContain('"hi"')
    a.set({ editing: { id: 'x', mode: 'text' }, tool: 'rect' })
    expect(a.get()).toMatchObject({ editing: null, tool: 'select', selection: ['x'] })
    a.showPage(second)
    expect(a.get().page).toBe(second)
    a.showPage(a.get().pages[0].id)
    to(b, 'y', { x: 700 }); toA()
    expect(el(a, 'y').x).toBe(700)
    a.setReadOnly(false)
    to(a, 'x', { x: 9 })
    expect(el(a, 'x').x).toBe(9)
  })
})
