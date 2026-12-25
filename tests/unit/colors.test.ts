import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { adopt, freeName, type BoardColor } from '../../src/renderer/src/canvas/colors'
import { parseBoard, type El } from '../../src/renderer/src/canvas/model'

const INK: BoardColor = { id: 'ink', name: 'Ink', light: '#111111', dark: '#eeeeee' }, PAPER: BoardColor = { id: 'paper', name: 'Paper', light: '#ffffff' }
const shape = (id: string, x: number, y: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w: 40, h: 40, rotation: 0, opacity: 1, fill: '#111111', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center', refs: { fill: 'ink' }, ...more })
const frame = (id: string, x: number, more: object = {}) => ({ id, type: 'frame', x, y: 0, w: 300, h: 300, rotation: 0, opacity: 1, fill: '#ffffff', ...more })
const file = (elements: object[], more: object = {}) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', colors: [INK, PAPER], elements, ...more })
const at = (b: ReturnType<typeof createBoard>, id: string) => b.get().elements.find((e) => e.id === id) as El & { fill: string; stroke: string; color: string }
const fills = (b: ReturnType<typeof createBoard>, ...ids: string[]) => ids.map((id) => at(b, id).fill)

describe('named colours in a file', () => {
  it('are read, and what is damaged falls back', () => {
    const read = (colors: unknown) => parseBoard(file([], { colors })).colors
    expect(read([INK, PAPER])).toEqual([INK, { ...PAPER, dark: undefined }])
    for (const bad of [null, 'x', {}, [null, 5, 'a', {}, { id: 'a', name: 'A' }, { id: 'a', light: 'url(#x)' }, { id: '', light: '#000000' }]]) expect(read(bad)).toEqual([])
    expect(read([{ id: 'a', light: '#000000', dark: 'nonsense"' }, { id: 'a', light: '#ffffff' }, { id: 'b', name: ' color ', light: '#ffffff' }])).toEqual([{ id: 'a', name: 'Color', light: '#000000', dark: undefined }, { id: 'b', name: 'color 2', light: '#ffffff', dark: undefined }])
  })
  it('hold only where the colour next to them is one of theirs', () => {
    // As when another program, or a version that does not know links, changed the plain colour or the list.
    const b = createBoard(file([shape('ok', 0, 0), shape('changed', 100, 0, { fill: '#ff0000' }), shape('gone', 200, 0, { refs: { fill: 'nope', stroke: 'ink' } }), shape('odd', 300, 0, { refs: { fill: 7, x: 'ink' } })]))
    expect(at(b, 'ok').refs).toEqual({ fill: 'ink' })
    expect(at(b, 'changed')).toMatchObject({ fill: '#ff0000', refs: undefined })
    expect(at(b, 'gone')).toMatchObject({ fill: '#111111', refs: { stroke: 'ink' } })
    expect(at(b, 'odd').refs).toBeUndefined()
    expect(parseBoard(JSON.stringify({ type: 'canvas-board', version: 1, elements: [shape('a', 0, 0)] })).elements[0].refs).toBeUndefined()
  })
  it('come back as they were saved', () => {
    const b = createBoard(file([frame('f', 0, { theme: 'dark', refs: { fill: 'paper' } }), shape('a', 10, 10)])), text = b.serialize()
    expect(JSON.parse(text)).toMatchObject({ colors: [INK, PAPER], elements: [{ theme: 'dark' }, { fill: '#eeeeee', refs: { fill: 'ink' } }] })
    expect(createBoard(text).serialize()).toBe(text)
    expect(JSON.parse(createBoard(file([], { colors: [] })).serialize())).not.toHaveProperty('colors')
  })
})

describe('changing a named colour', () => {
  it('changes every use, in one step', () => {
    const more = { effects: [{ type: 'drop-shadow', x: 0, y: 1, blur: 2, spread: 0, color: '#111111', opacity: 1, ref: 'ink' }], gradient: { type: 'linear', angle: 0, stops: [{ at: 0, color: '#111111', ref: 'ink' }, { at: 1, color: '#111111' }] }, text: 'One two', spans: [{ from: 0, to: 3, color: '#111111', ref: 'ink' }] }
    const b = createBoard(file([shape('a', 0, 0, { refs: { fill: 'ink', color: 'ink' } }), shape('b', 100, 0, { refs: undefined, ...more })])), before = b.serialize()
    b.setColors([{ ...INK, light: '#222222' }, PAPER])
    expect(at(b, 'a')).toMatchObject({ fill: '#222222', color: '#222222', stroke: '#111111' })
    expect(at(b, 'b')).toMatchObject({ fill: '#111111', effects: [{ color: '#222222' }], gradient: { stops: [{ color: '#222222' }, { color: '#111111' }] }, spans: [{ color: '#222222', ref: 'ink' }] })
    expect(b.isDirty()).toBe(true)
    b.undo()
    expect(b.serialize()).toBe(before)
    b.redo()
    expect(at(b, 'a').fill).toBe('#222222')
  })
  it('ends the link of what gets another colour, and removing one keeps the look', () => {
    const b = createBoard(file([frame('f', 0, { theme: 'dark' }), shape('a', 10, 10), shape('b', 500, 0)]))
    b.patch(['b'], (e) => ({ ...e, fill: '#00ff00' }) as El)
    expect(at(b, 'b')).toMatchObject({ fill: '#00ff00', refs: undefined })
    b.setColors([PAPER])
    expect(at(b, 'a')).toMatchObject({ fill: '#eeeeee', refs: undefined })
    b.undo()
    expect(at(b, 'a')).toMatchObject({ fill: '#eeeeee', refs: { fill: 'ink' } })
  })
  it('steps of a drag are one change', () => {
    const b = createBoard(file([shape('a', 0, 0)]))
    b.mark()
    for (const light of ['#200000', '#300000', '#400000']) b.setColors([{ ...INK, light }], { live: true })
    expect(at(b, 'a').fill).toBe('#400000')
    b.undo()
    expect([at(b, 'a').fill, b.get().colors.length, b.get().canUndo]).toEqual(['#111111', 2, false])
  })
})

describe('a dark frame', () => {
  it('shows the dark values, and the innermost theme decides', () => {
    const b = createBoard(file([frame('f', 0, { theme: 'dark', w: 600, refs: { fill: 'ink' }, fill: '#111111' }), frame('in', 300, { theme: 'light' }), frame('plain', 0, { w: 100, h: 100 }), shape('a', 10, 10), shape('b', 310, 10), shape('c', 900, 10), shape('d', 200, 200, { refs: undefined })]))
    expect(fills(b, 'f', 'a', 'b', 'c', 'd')).toEqual(['#eeeeee', '#eeeeee', '#111111', '#111111', '#111111'])
    b.patch(['f'], (e) => ({ ...e, theme: undefined }) as El)
    expect(fills(b, 'f', 'a')).toEqual(['#111111', '#111111'])
    b.undo()
    expect(fills(b, 'f', 'a')).toEqual(['#eeeeee', '#eeeeee'])
  })
  it('colours what is moved onto it, also during the drag, and leaves the rest alone', () => {
    const b = createBoard(file([frame('f', 0, { theme: 'dark' }), shape('a', 500, 10), shape('still', 50, 200)])), still = at(b, 'still')
    b.mark()
    b.update((els) => els.map((e) => (e.id === 'a' ? { ...e, x: 100 } : e)))
    expect(at(b, 'a').fill).toBe('#eeeeee')
    b.update((els) => els.map((e) => (e.id === 'a' ? { ...e, x: 700 } : e)))
    expect(at(b, 'a').fill).toBe('#111111')
    b.update((els) => els.map((e) => (e.id === 'a' ? { ...e, x: 120 } : e)))
    b.settle()
    expect(at(b, 'a')).toMatchObject({ fill: '#eeeeee', refs: { fill: 'ink' } })
    expect(at(b, 'still')).toBe(still)
  })
  it('counts for what auto layout has on it', () => {
    const layout = { direction: 'vertical', gap: 0, padding: [0, 0, 0, 0], align: 'start', distribute: 'start', width: 'fixed', height: 'fixed' }
    const b = createBoard(file([frame('f', 0, { theme: 'dark' }), frame('col', 10, { w: 100, h: 60, layout }), shape('a', 10, 0, { frameId: 'col' }), shape('b', 10, 50, { frameId: 'col' })]))
    expect(fills(b, 'a', 'b')).toEqual(['#eeeeee', '#eeeeee'])
  })
})

describe('named colours in components', () => {
  const groups = [{ id: 'm', name: 'M', component: true }, { id: 'i', name: 'M', instance: 'm' }]
  const make = (part: object = {}) => createBoard(file([frame('f', 500, { theme: 'dark' }), shape('a', 0, 0, { groupId: 'm' }), shape('b', 600, 0, { groupId: 'i', source: 'a', ...part })], { groups }))
  it('are dark in an instance on a dark frame without becoming an override', () => {
    const b = make()
    expect(fills(b, 'a', 'b')).toEqual(['#111111', '#eeeeee'])
    b.patch(['a'], (e) => ({ ...e, strokeWidth: 5 }) as El)
    b.setColors([{ ...INK, dark: '#dddddd' }, PAPER])
    b.patch(['f'], (e) => ({ ...e, theme: undefined }) as El)
    b.patch(['f'], (e) => ({ ...e, theme: 'dark' }) as El)
    expect(at(b, 'b')).toMatchObject({ fill: '#dddddd', strokeWidth: 5, overrides: undefined })
    // Another named colour on the main component reaches the instance.
    b.patch(['a'], (e) => ({ ...e, fill: PAPER.light, refs: { fill: 'paper' } }) as El)
    expect(at(b, 'b')).toMatchObject({ fill: '#ffffff', refs: { fill: 'paper' }, overrides: undefined })
  })
  it('can be an override, linked or not', () => {
    const b = make()
    b.patch(['b'], (e) => ({ ...e, fill: PAPER.light, refs: { fill: 'paper' } }) as El)
    expect(at(b, 'b')).toMatchObject({ overrides: ['fill'], refs: { fill: 'paper' } })
    b.patch(['a'], (e) => ({ ...e, stroke: INK.light, refs: { fill: 'ink', stroke: 'ink' } }) as El)
    expect(at(b, 'b')).toMatchObject({ fill: '#ffffff', stroke: '#eeeeee', refs: { fill: 'paper', stroke: 'ink' }, overrides: ['fill'] })
    b.select(['b']); b.resetOverrides()
    expect(at(b, 'b')).toMatchObject({ fill: '#eeeeee', refs: { fill: 'ink', stroke: 'ink' }, overrides: undefined })
  })
})

describe('taking named colours to another board', () => {
  const copyOf = (b: ReturnType<typeof createBoard>, id: string) => { b.select([id]); return b.copyText()! }
  it('brings those that are used, and finds the ones that are there already', () => {
    const from = createBoard(file([frame('f', 0, { theme: 'dark' }), shape('a', 10, 10)])), text = copyOf(from, 'a')
    expect(JSON.parse(text).colors).toEqual([INK])
    const to = createBoard(file([], { colors: [] }))
    expect(to.pasteText(text, { x: 0, y: 0 })).toBe(true)
    expect(to.get().colors).toEqual([INK])
    expect(to.get().elements[0]).toMatchObject({ fill: '#111111', refs: { fill: 'ink' } })
    to.undo()
    expect([to.get().colors, to.get().elements]).toEqual([[], []])
    const twin = createBoard(file([], { colors: [{ ...INK, id: 'other' }] }))
    twin.pasteText(text, { x: 0, y: 0 })
    expect([twin.get().colors.length, twin.get().elements[0].refs]).toEqual([1, { fill: 'other' }])
  })
  it('keeps two apart that only share a name or an id', () => {
    const { colors, elements } = adopt([shape('a', 0, 0) as unknown as El], [INK], [{ id: 'ink', name: 'ink', light: '#abcdef' }])
    expect(colors).toEqual([{ id: 'ink', name: 'ink', light: '#abcdef' }, { ...INK, id: 'ink-2', name: 'Ink 2' }])
    expect(elements[0].refs).toEqual({ fill: 'ink-2' })
    expect(freeName(colors, ' INK ')).toBe('INK 3')
  })
})
