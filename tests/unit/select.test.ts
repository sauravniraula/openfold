import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { serializeBoard, type El, type Group } from '../../src/renderer/src/canvas/model'
import { clicked, entered, inside, outside, thingsOf } from '../../src/renderer/src/canvas/select'

const box = (id: string, x: number, y: number, w: number, h: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w, h, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#1f2430', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...more }) as El
const frame = (id: string, x: number, y: number, w: number, h: number, more: object = {}) => box(id, x, y, w, h, { type: 'frame', ...more })
function open(els: El[], groups: Group[] = []) {
  const b = createBoard(serializeBoard(els, '#fff', groups)), el = (id: string) => b.get().elements.find((e) => e.id === id)!
  return { b, on: () => [...b.get().selection].sort().join(), click: (id: string) => b.select(clicked(b.get(), el(id))), into: (id: string) => { const next = entered(b.get(), el(id)); if (next) b.select(next); return !!next } }
}
/** A folder with a folder in it. */
const NESTED = () => open([box('a', 0, 0, 10, 10, { groupId: 'in' }), box('b', 20, 0, 10, 10, { groupId: 'in' }), box('c', 40, 0, 10, 10, { groupId: 'out' }), box('z', 90, 0, 10, 10)], [{ id: 'out', name: 'Out' }, { id: 'in', name: 'In', parentId: 'out' }])

describe('selecting', () => {
  it('takes the outermost folder and goes one level further in each time', () => {
    const { on, click, into } = NESTED()
    click('a'); expect(on()).toBe('a,b,c')
    expect(into('a')).toBe(true); expect(on()).toBe('a,b')
    // The clicks of the next double-click change nothing.
    click('a'); expect(on()).toBe('a,b')
    into('a'); expect(on()).toBe('a')
    expect(into('a')).toBe(false)
    // Next to it, then one level up, then elsewhere and back.
    click('b'); expect(on()).toBe('b')
    click('c'); expect(on()).toBe('c')
    click('a'); expect(on()).toBe('a,b')
    click('z'); expect(on()).toBe('z')
    click('a'); expect(on()).toBe('a,b,c')
  })

  it('edits what is in nothing at once, also when it was not selected', () => {
    const { on, into } = NESTED()
    expect([into('z'), on()]).toEqual([false, ''])
    expect([into('a'), on()]).toEqual([true, 'a,b'])
  })

  it('lets clicks through the outermost frame, and takes frames on it first', () => {
    const { on, click, into } = open([frame('screen', 0, 0, 400, 400), frame('card', 20, 20, 100, 100), box('t', 30, 30, 20, 20), box('s', 200, 200, 20, 20)])
    click('screen'); expect(on()).toBe('screen')
    click('s'); expect(on()).toBe('s')
    click('t'); expect(on()).toBe('card')
    into('t'); expect(on()).toBe('t')
    expect(into('t')).toBe(false)
    click('card'); expect(on()).toBe('card')
    click('screen'); expect(on()).toBe('screen')
  })

  it('does not stop at a frame that is all of its folder', () => {
    const { b, on, click, into } = open([frame('f', 0, 0, 200, 200, { groupId: 'g' }), box('a', 10, 10, 20, 20, { groupId: 'k' }), box('b', 50, 10, 20, 20, { groupId: 'k' })], [{ id: 'g', name: 'Screen' }, { id: 'k', name: 'Row', parentId: 'g' }])
    click('a'); expect(on()).toBe('a,b,f')
    expect(thingsOf(b.get()).map((t) => t.id)).toEqual(['g'])
    into('a'); expect(on()).toBe('a,b')
    into('a'); expect(on()).toBe('a')
    b.select([]); click('f'); expect(on()).toBe('a,b,f')
    // Its own area leads to the frame itself.
    into('f'); expect(on()).toBe('f')
    expect(into('f')).toBe(false)
  })

  it('leaves out locked members and never opens a set of variants as one', () => {
    const { on, click } = open([box('a', 0, 0, 10, 10, { groupId: 'x' }), box('lock', 20, 0, 10, 10, { groupId: 'x', locked: true }), box('b', 40, 0, 10, 10, { groupId: 'y' })], [{ id: 'set', name: 'Button', variants: true }, { id: 'x', name: 'Normal', component: true, parentId: 'set' }, { id: 'y', name: 'Hover', component: true, parentId: 'set' }])
    click('a'); expect(on()).toBe('a')
    click('b'); expect(on()).toBe('b')
  })

  it('counts folders and frames with their contents as one', () => {
    const { b } = open([frame('f', 0, 0, 100, 100), box('i', 10, 10, 20, 20), box('a', 200, 0, 10, 10, { groupId: 'g' }), box('c', 220, 0, 10, 10, { groupId: 'g' }), box('z', 300, 0, 10, 10)], [{ id: 'g', name: 'Pair' }])
    b.select(['f', 'i', 'a', 'c', 'z'])
    expect(thingsOf(b.get()).map((t) => [t.id, t.members.length])).toEqual([['f', 1], ['g', 2], ['z', 1]])
    b.select(['a']); expect(thingsOf(b.get()).map((t) => t.id)).toEqual(['a'])
  })

  it('goes in and out by keyboard', () => {
    const { b } = NESTED(), step = (to: string[] | null) => { if (to) b.select(to); return to && [...to].sort().join() }
    b.select(['a', 'b', 'c'])
    expect(step(inside(b.get()))).toBe('c')
    b.select(['a', 'b']); expect(step(inside(b.get()))).toBe('b')
    expect(inside(b.get())).toBeNull()
    expect([step(outside(b.get())), step(outside(b.get())), step(outside(b.get()))]).toEqual(['a,b', 'a,b,c', null])
  })
})
