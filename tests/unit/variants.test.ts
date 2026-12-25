import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { parseBoard, type El } from '../../src/renderer/src/canvas/model'
import { variantName, variantsOf } from '../../src/renderer/src/canvas/variants'

const rect = (id: string, x: number, y: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w: 100, h: 40, rotation: 0, opacity: 1, fill: '#111111', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center', ...more })
const main = (id: string, name: string, more: object = {}) => ({ id, name, component: true, ...more })
/** A button in two states, the second with a ring, and an instance of the first that is 500 to the right. */
const BUTTONS = [
  rect('d-box', 0, 0, { groupId: 'd', name: 'Box' }), rect('d-icon', 10, 10, { groupId: 'd', w: 20, h: 20 }),
  rect('h-ring', -5, 95, { groupId: 'h', name: 'Ring', w: 110, h: 50 }), rect('h-box', 0, 100, { groupId: 'h', name: 'Box', fill: '#333333' }), rect('h-icon', 10, 110, { groupId: 'h', w: 20, h: 20, fill: '#444444' }),
  rect('i-box', 500, 0, { groupId: 'i', name: 'Box', source: 'd-box' }), rect('i-icon', 510, 10, { groupId: 'i', w: 20, h: 20, source: 'd-icon', fill: '#ff0000', overrides: ['fill'] })
]
const GROUPS = [main('d', 'Buttons / Default'), main('h', 'Buttons / Hover'), { id: 'i', name: 'Buttons / Default', instance: 'd' }]
const open = (elements: object[] = BUTTONS, groups: object[] = GROUPS) => createBoard(JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements, groups }))
type Board = ReturnType<typeof createBoard>
const combine = (b: Board) => { b.select(['d-box', 'd-icon', 'h-ring', 'h-box', 'h-icon']); return b.combineVariants() }
const inside = (b: Board, folder: string) => b.get().elements.filter((e) => e.groupId === folder) as (El & { fill: string })[]
const group = (b: Board, id: string) => b.get().groups.find((g) => g.id === id)

describe('combining components as variants', () => {
  it('puts them in one folder that has the name they share', () => {
    const b = open(), before = b.serialize(), set = combine(b)!
    expect(group(b, set)).toMatchObject({ name: 'Buttons', variants: true })
    expect(['d', 'h'].map((id) => group(b, id)!.parentId)).toEqual([set, set])
    expect(variantsOf(b.get().groups, 'd').map((g) => variantName(b.get().groups, g))).toEqual(['Default', 'Hover'])
    // The instances know nothing about it.
    expect(inside(b, 'i')).toHaveLength(2)
    expect(parseBoard(b.serialize()).groups.find((g) => g.id === set)).toMatchObject({ variants: true })
    b.undo()
    expect(b.serialize()).toBe(before)
  })
  it('needs several components, and adds to those that are variants already', () => {
    const b = open([...BUTTONS, rect('p', 0, 300, { groupId: 'gp' })], [...GROUPS, main('gp', 'Buttons / Pressed')])
    b.select(['d-box', 'd-icon'])
    expect(b.combineVariants()).toBeNull()
    b.select(['d-box', 'h-box', 'i-box'])
    expect(b.combineVariants()).toBeNull()
    const set = combine(b)
    expect(combine(b)).toBeNull()
    b.select(['d-box', 'p'])
    expect(b.combineVariants()).toBe(set)
    expect(variantsOf(b.get().groups, 'gp')).toHaveLength(3)
  })
  it('without a shared name take that of the first', () => {
    const b = open(BUTTONS, [main('d', 'Button'), main('h', 'Hovered'), { id: 'i', name: 'Button', instance: 'd' }]), set = combine(b)!
    expect(group(b, set)!.name).toBe('Button')
    expect(variantsOf(b.get().groups, 'd').map((g) => variantName(b.get().groups, g))).toEqual(['Button', 'Hovered'])
  })
})

describe('a set of variants', () => {
  it('is no single thing: each variant is selected on its own', () => {
    const b = open()
    combine(b)
    expect(b.expandGroups(['h-box'])).toEqual(['h-ring', 'h-box', 'h-icon'])
    expect(b.expandGroups(['i-box'])).toEqual(['i-box', 'i-icon'])
  })
  it('is copied as instances here and as variants to another board', () => {
    const b = open(), set = combine(b)!, text = b.copyText()!
    b.duplicate()
    expect(b.get().groups.filter((g) => g.variants).map((g) => g.id)).toEqual([set])
    expect(b.get().groups.filter((g) => g.instance).map((g) => g.instance).sort()).toEqual(['d', 'd', 'h'])
    const other = open([], [])
    other.pasteText(text, { x: 0, y: 0 })
    const [first] = other.get().groups.filter((g) => g.component)
    expect(variantsOf(other.get().groups, first.id)).toHaveLength(2)
  })
})

describe('switching an instance to another variant', () => {
  const ready = () => { const b = open(); combine(b); b.select(['i-box', 'i-icon']); return b }
  it('keeps its place, its overrides and the ids of what is in both', () => {
    const b = ready(), before = b.serialize()
    b.switchVariant('h')
    expect(group(b, 'i')).toMatchObject({ instance: 'h', name: 'Buttons / Hover' })
    const [ring, box, icon] = inside(b, 'i')
    // The top left corner stays where it was, so the ring starts there.
    expect(ring).toMatchObject({ source: 'h-ring', x: 500, y: 0, w: 110 })
    expect(box).toMatchObject({ id: 'i-box', source: 'h-box', x: 505, y: 5, fill: '#333333', overrides: undefined })
    expect(icon).toMatchObject({ id: 'i-icon', source: 'h-icon', x: 515, y: 15, fill: '#ff0000', overrides: ['fill'] })
    expect(new Set(b.get().selection)).toEqual(new Set([ring.id, 'i-box', 'i-icon']))
    b.undo()
    expect(b.serialize()).toBe(before)
    b.redo()
    // Back again, everything is as it was, without the ring.
    b.select(inside(b, 'i').map((e) => e.id))
    b.switchVariant('d')
    expect(JSON.parse(b.serialize()).elements).toEqual(JSON.parse(before).elements)
  })
  it('then follows its new main component only', () => {
    const b = ready()
    b.switchVariant('h')
    b.patch(['h-box', 'h-icon'], (e) => ({ ...e, fill: '#00ff00' }) as El)
    b.patch(['d-box'], (e) => ({ ...e, fill: '#0000ff' }) as El)
    expect(inside(b, 'i').map((e) => e.fill)).toEqual(['#111111', '#00ff00', '#ff0000'])
    b.nudge(7, 0)
    expect(inside(b, 'i').map((e) => e.x)).toEqual([507, 512, 522])
  })
  it('works for several at once and leaves everything else alone', () => {
    const b = ready()
    b.duplicate(200)
    const copy = b.instances()[0].id
    b.select(b.get().elements.filter((e) => e.source).map((e) => e.id))
    b.switchVariant('h')
    expect([group(b, 'i')!.instance, group(b, copy)!.instance]).toEqual(['h', 'h'])
    expect(inside(b, copy)[0]).toMatchObject({ x: 700, y: 200 })
    const now = b.get()
    b.switchVariant('h')
    b.switchVariant('nope')
    expect(b.get().elements).toBe(now.elements)
    // Components that are not variants of each other cannot be switched.
    const c = open()
    c.select(['i-box', 'i-icon'])
    c.switchVariant('h')
    expect(group(c, 'i')!.instance).toBe('d')
  })
  it('keeps connectors attached and its place in an auto layout frame', () => {
    const layout = { direction: 'horizontal', gap: 10, padding: [0, 0, 0, 0], align: 'start', distribute: 'start', width: 'hug', height: 'hug' }
    const row = { id: 'row', type: 'frame', x: 0, y: 400, w: 210, h: 40, rotation: 0, opacity: 1, fill: '#ffffff', layout }
    const parts = [rect('i1', 0, 400, { groupId: 'i', source: 'd-box', frameId: 'row', name: 'Box' }), rect('i2', 10, 410, { groupId: 'i', source: 'd-icon', frameId: 'row', w: 20, h: 20 }), rect('next', 110, 400, { frameId: 'row' })]
    const line = { id: 'line', type: 'line', x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1, a: { x: 0, y: 700 }, b: { x: 50, y: 440 }, bBind: { id: 'i1', nx: 0.5, ny: 1 }, stroke: '#000000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true }
    const b = open([...BUTTONS.slice(0, 5), row, ...parts, line], GROUPS)
    combine(b)
    b.select(['i1', 'i2'])
    b.switchVariant('h')
    const by = Object.fromEntries(b.get().elements.map((e) => [e.id, e]))
    expect(inside(b, 'i').every((e) => e.frameId === 'row')).toBe(true)
    expect(inside(b, 'i').map((e) => [e.x, e.y])).toEqual([[0, 400], [5, 405], [15, 415]])
    expect([by.next.x, by.row.w, by.row.h]).toEqual([120, 220, 50])
    expect(by.line).toMatchObject({ bBind: { id: 'i1' }, b: { x: 55, y: 445 } })
  })
  it('copes with folders inside a component', () => {
    const b = open(
      [rect('a', 0, 0, { groupId: 'ad' }), rect('b', 0, 100, { groupId: 'bd' }), rect('c', 0, 160, { groupId: 'b0' }), rect('x', 300, 0, { groupId: 'xd', source: 'a', fill: '#ff0000', overrides: ['fill'] })],
      [main('a0', 'A'), { id: 'ad', name: 'Deep', parentId: 'a0' }, main('b0', 'B'), { id: 'bd', name: 'Deep', parentId: 'b0' }, { id: 'i', name: 'A', instance: 'a0' }, { id: 'xd', name: 'Deep', parentId: 'i', source: 'ad' }]
    )
    b.select(['a', 'b', 'c'])
    b.combineVariants()
    b.select(['x'])
    b.switchVariant('b0')
    const deep = b.get().groups.find((g) => g.parentId === 'i')!
    expect(deep.source).toBe('bd')
    expect(inside(b, deep.id)).toMatchObject([{ id: 'x', source: 'b', fill: '#ff0000', x: 300, y: 0 }])
    expect(inside(b, 'i')).toMatchObject([{ source: 'c', x: 300, y: 60 }])
  })
})
