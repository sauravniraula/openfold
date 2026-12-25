import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { combineSelected } from '../../src/renderer/src/canvas/combine'
import { lineWith } from '../../src/renderer/src/canvas/geometry'
import { maskFor, masksIn, masksOf, maskSelected, NO_MASKS, unmask } from '../../src/renderer/src/canvas/mask'
import { groupPaths, parseBoard, type El, type ShapeEl, type ShapeKind } from '../../src/renderer/src/canvas/model'

const shape = (id: string, x: number, y: number, w = 100, h = 100, more: object = {}, kind: ShapeKind = 'rect'): ShapeEl => ({ id, type: 'shape', shape: kind, x, y, w, h, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#000000', strokeWidth: 0, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000000', align: 'center', ...more })
const file = (elements: El[], groups: object[] = []) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', groups, elements })
const board = (elements: El[], groups: object[] = []) => createBoard(file(elements, groups))
type Board = ReturnType<typeof board>
const masks = (b: Board) => masksOf(b.get().elements, b.get().groups)
const get = (b: Board, id: string) => b.get().elements.find((e) => e.id === id)!
/** Ids with the folder names around each, bottom to top; a mask has a star. */
const tree = (b: Board) => { const path = groupPaths(b.get().groups), name = (id: string) => b.get().groups.find((g) => g.id === id)!.name; return b.get().elements.map((e) => [...path(e.groupId).map(name), e.id + (e.mask ? '*' : '')].join('/')) }
const mask = (b: Board, ...ids: string[]) => { b.select(ids); return maskSelected(b) }

describe('using a mask', () => {
  it('groups loose elements and undoes as one step', () => {
    const b = board([shape('x', 0, 0), shape('m', 10, 10), shape('y', 0, 0), shape('a', 0, 0)]), before = b.serialize()
    expect(mask(b, 'a', 'm')).toBe('m')
    // What was between them is not in the selection and stays out.
    expect(tree(b)).toEqual(['x', 'y', 'Mask group/m*', 'Mask group/a'])
    expect([...masks(b).ids]).toEqual(['m'])
    b.undo()
    expect(b.serialize()).toBe(before)
    expect(b.get().canUndo).toBe(false)
  })
  it('uses the folder they have to themselves, and makes one inside a folder with more in it', () => {
    const els = [shape('m', 0, 0, 100, 100, { groupId: 'g' }), shape('a', 0, 0, 50, 50, { groupId: 'g' }), shape('b', 0, 0, 50, 50, { groupId: 'g' })], groups = [{ id: 'g', name: 'G' }]
    const b = board(els, groups)
    mask(b, 'm', 'a', 'b')
    expect(tree(b)).toEqual(['G/m*', 'G/a', 'G/b'])
    const upper = board(els, groups)
    mask(upper, 'a', 'b')
    expect(tree(upper)).toEqual(['G/m', 'G/a*', 'G/b'])
    const part = board(els, groups)
    mask(part, 'm', 'a')
    expect(tree(part)).toEqual(['G/Mask group/m*', 'G/Mask group/a', 'G/b'])
  })
  it('takes the lowest out of a folder of its own, so that it covers all the others', () => {
    const b = board([shape('m', 0, 0, 9, 9, { groupId: 'g' }), shape('a', 0, 0, 9, 9, { groupId: 'g' }), shape('b', 0, 0)], [{ id: 'g', name: 'G' }])
    mask(b, 'm', 'a', 'b')
    expect(tree(b)).toEqual(['Mask group/m*', 'Mask group/G/a', 'Mask group/b'])
    for (const id of ['a', 'b']) expect(masks(b).over(get(b, id)).map((e) => e.id)).toEqual(['m'])
  })
  it('needs an outline to cut with, and something to cut', () => {
    const text: El = { ...shape('t', 0, 0), type: 'text' } as unknown as El, line = lineWith({ ...shape('l', 0, 0), type: 'line', a: { x: 0, y: 0 }, b: { x: 9, y: 9 }, startArrow: false, endArrow: false } as never, { x: 0, y: 0 }, { x: 9, y: 9 })
    const b = board([text, line, shape('h', 0, 0, 9, 9, { hidden: true }), shape('k', 0, 0, 9, 9, { locked: true }), shape('a', 0, 0), shape('b', 0, 0)]), before = b.get().elements
    for (const ids of [['a'], ['t', 'a'], ['l', 'a'], ['h', 'a'], ['k', 'a'], []]) { b.select(ids); expect(maskFor(b.selected())).toBeNull(); expect(() => maskSelected(b)).toThrow('two or more') }
    expect(b.get().elements).toBe(before)
    b.select(['k', 'a', 'b'])
    expect(maskFor(b.selected())?.id).toBe('a')
  })
  it('is taken away from the mask, or from what it covers', () => {
    const b = board([shape('m', 0, 0), shape('a', 0, 0), shape('b', 0, 0)])
    mask(b, 'm', 'a', 'b')
    for (const ids of [['m'], ['a'], ['a', 'b'], ['m', 'a', 'b']]) {
      b.select(ids)
      expect(masksIn(b).map((e) => e.id)).toEqual(['m'])
      unmask(b)
      expect(masks(b)).toBe(NO_MASKS)
      expect(tree(b)).toEqual(['Mask group/m', 'Mask group/a', 'Mask group/b'])
      b.undo()
      expect(masks(b).ids.size).toBe(1)
    }
  })
})

describe('what shows', () => {
  const G = [{ id: 'g', name: 'G' }, { id: 'h', name: 'H', parentId: 'g' }]
  const b = board([
    shape('low', 0, 0, 300, 300, { groupId: 'g' }), shape('m', 0, 0, 100, 100, { groupId: 'g', mask: true }, 'ellipse'), shape('a', 50, 0, 200, 200, { groupId: 'g', rotation: 90 }),
    shape('n', 50, 50, 100, 100, { groupId: 'h', mask: true }), shape('b', 0, 0, 300, 300, { groupId: 'h' }), shape('out', 0, 0, 300, 300)
  ], G)
  const show = (id: string, x: number, y: number) => masks(b).shows(get(b, id), { x, y })
  it('is what lies within every mask around it', () => {
    expect(masks(b).over(get(b, 'b')).map((e) => e.id)).toEqual(['m', 'n'])
    expect([show('a', 50, 50), show('a', 2, 2), show('a', 150, 50)]).toEqual([true, false, false])
    expect([show('b', 60, 60), show('b', 40, 40), show('b', 120, 120)]).toEqual([true, false, false])
    for (const id of ['low', 'out']) expect(show(id, 290, 290)).toBe(true)
    expect(show('m', 50, 50)).toBe(false)
  })
  it('has a box, and path data in the box of the element', () => {
    expect(masks(b).cut(get(b, 'a'))).toEqual({ x: 50, y: 0, w: 50, h: 100 })
    expect(masks(b).cut(get(b, 'b'))).toMatchObject({ x: 50, y: 50 })
    expect(masks(b).cut(get(b, 'out'))).toEqual({ x: 0, y: 0, w: 300, h: 300 })
    expect(masks(b).clip(get(b, 'low'))).toBeUndefined()
    // Turned by 90 degrees around 150, 100: the top of the circle at 50, 0 is on the lower left in its own box.
    expect(masks(b).clip(get(b, 'a'))).toMatch(/^M0 200C.*Z$/)
    expect(masks(b).clip(get(b, 'a'))).toBe(masks(b).clip(get(b, 'a')))
  })
  it('is nothing where masks do not meet, or the element is elsewhere', () => {
    const c = board([shape('m', 0, 0, 10, 10, { groupId: 'g', mask: true }), shape('n', 50, 50, 10, 10, { groupId: 'h', mask: true }), shape('a', 0, 0, 99, 99, { groupId: 'h' }), shape('far', 500, 0, 9, 9, { groupId: 'g' })], G)
    expect([masks(c).clip(get(c, 'a')), masks(c).cut(get(c, 'a')), masks(c).cut(get(c, 'far'))]).toEqual(['M0 0Z', null, null])
  })
  it('is everything while the mask is hidden, is open or has nothing above it', () => {
    const on = (more: object) => masks(board([shape('m', 0, 0, 9, 9, { groupId: 'g', mask: true, ...more }), shape('a', 0, 0, 99, 99, { groupId: 'g' })], G.slice(0, 1))).ids.size
    expect([on({}), on({ hidden: true })]).toEqual([1, 0])
    expect(masks(board([shape('a', 0, 0, 9, 9, { groupId: 'g' }), shape('m', 0, 0, 9, 9, { groupId: 'g', mask: true })], G.slice(0, 1))).ids.size).toBe(0)
  })
  it('is all a marquee and the zoom to fit care about', () => {
    b.set({ viewport: { w: 1000, h: 800 } })
    b.selectIn({ x: 200, y: 20, w: 20, h: 20 }, [])
    expect(b.get().selection).toContain('out')
    const c = board([shape('m', 0, 0, 10, 10, { groupId: 'g', mask: true }), shape('a', -500, -500, 1000, 1000, { groupId: 'g' })], G.slice(0, 1))
    c.selectIn({ x: 100, y: 100, w: 50, h: 50 }, [])
    expect(c.get().selection).toEqual([])
    c.selectIn({ x: 5, y: 5, w: 1, h: 1 }, [])
    expect(c.get().selection).toEqual(['m', 'a'])
    c.set({ viewport: { w: 1000, h: 800 } })
    c.fit(['a'])
    expect(c.get().camera.z).toBe(4)
  })
})

describe('keeping a mask', () => {
  const G = [{ id: 'g', name: 'G' }, { id: 'h', name: 'H', parentId: 'g' }], els = [shape('m', 0, 0, 50, 50, { groupId: 'h', mask: true, text: 'Hidden words' }), shape('a', 0, 0, 99, 99, { groupId: 'h' }), shape('c', 0, 0, 99, 99, { groupId: 'g' })]
  it('in files, but only as part of a folder and as a plain mark', () => {
    expect(parseBoard(file(els, G)).elements.map((e) => e.mask)).toEqual([true, undefined, undefined])
    for (const more of [{ mask: 1 }, { mask: 'yes' }, { mask: true, groupId: undefined }]) expect(parseBoard(file([{ ...els[0], ...more } as El], G)).elements[0].mask).toBeUndefined()
  })
  it('when its folder is copied, but not when it is copied alone', () => {
    const b = board(els, G)
    b.select(['m', 'a'])
    b.duplicate()
    expect(tree(b)).toEqual(['G/H/m*', 'G/H/a', 'G/c', expect.stringMatching(/^H\/\w+\*$/), expect.stringMatching(/^H\/\w+$/)])
    b.select(['m'])
    b.duplicate()
    expect(b.selected()[0].mask).toBeUndefined()
  })
  it('when its folder goes or it leaves, it does not start cutting something else', () => {
    const b = board(els, G)
    b.ungroup('h')
    expect(tree(b)).toEqual(['G/m', 'G/a', 'G/c'])
    b.undo()
    expect(tree(b)).toEqual(['G/H/m*', 'G/H/a', 'G/c'])
    b.moveInLayers(['m'], { groupId: null, before: null })
    expect(tree(b)).toEqual(['G/H/a', 'G/c', 'm'])
  })
  it('when it becomes a path or is combined with another shape', () => {
    const b = board([els[0], shape('n', 20, 0, 50, 50, { groupId: 'h' }), els[1]], G)
    b.toPath(['m'])
    expect(tree(b)[0]).toBe('G/H/m*')
    b.undo()
    b.select(['m', 'n'])
    expect(combineSelected(b, 'union')).toEqual({ id: 'm', texts: [] })
    expect(tree(b)).toEqual(['G/H/m*', 'G/H/a'])
    expect(masks(b).cut(get(b, 'a'))).toMatchObject({ w: 70, h: 50 })
  })
})
