import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { areasIn, combineSelected } from '../../src/renderer/src/canvas/combine'
import { maskFor, masksIn, masksOf, maskSelected } from '../../src/renderer/src/canvas/mask'
import { serializeBoard, type El } from '../../src/renderer/src/canvas/model'

const rect = (id: string, x: number, y = 0, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w: 100, h: 100, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#000000', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000000', align: 'center', ...more }) as El
const open = (els: El[]) => createBoard(serializeBoard(els, '#ffffff'))
const byId = (board: ReturnType<typeof open>, id: string) => board.get().elements.find((e) => e.id === id)!

describe('combining and masks with components and auto layout', () => {
  it('a mask in a main component also cuts its instances, and only the main can change it', () => {
    const board = open([rect('a', 0), rect('b', 50)])
    board.select(['a', 'b'])
    maskSelected(board)
    board.selectAll()
    board.createComponent()
    board.duplicate(300)
    const { elements, groups } = board.get(), copies = elements.filter((e) => e.source), masks = masksOf(elements, groups)
    expect(copies.map((e) => [e.source, !!e.mask])).toEqual([['a', true], ['b', false]])
    expect(masks.over(copies[1]).map((e) => e.id)).toEqual([copies[0].id])
    expect(masks.clip(copies[1])).toBe(masks.clip(byId(board, 'b')))
    board.select(copies.map((e) => e.id))
    expect([areasIn(board.selected()), maskFor(board.selected()), masksIn(board)]).toEqual([[], null, []])
    expect(() => combineSelected(board, 'union')).toThrow()
  })
  it('instances follow shapes that are combined in the main component, also when undone and after reloading', () => {
    const board = open([rect('a', 0), rect('b', 50), rect('c', 0, 200)])
    board.selectAll()
    board.createComponent()
    board.duplicate(300)
    board.select(['a', 'b'])
    combineSelected(board, 'exclude')
    const parts = () => board.get().elements.filter((e) => e.source)
    expect(parts().map((e) => [e.source, e.type])).toEqual([['a', 'path'], ['c', 'shape']])
    const main = byId(board, 'a'), copy = parts()[0]
    expect(copy).toMatchObject({ w: main.w, h: main.h, points: (main as { points: unknown }).points, subpaths: (main as { subpaths: unknown }).subpaths })
    const again = createBoard(serializeBoard(board.get().elements, '#ffffff', board.get().groups)).get()
    expect(again.elements).toEqual(board.get().elements)
    board.undo()
    expect(parts().map((e) => [e.source, e.type])).toEqual([['a', 'shape'], ['b', 'shape'], ['c', 'shape']])
  })
  it('shapes combined in an auto layout frame stay in it as one', () => {
    const board = open([rect('a', 0), rect('b', 0, 150), rect('c', 0, 300)])
    board.selectAll()
    board.autoLayout()
    const frame = board.get().elements.find((e) => e.type === 'frame')!
    board.select(['a', 'b'])
    combineSelected(board, 'union')
    const [a, c] = [byId(board, 'a'), byId(board, 'c')]
    expect([a.type, a.frameId, c.frameId]).toEqual(['path', frame.id, frame.id])
    // The gap is what the frame says, not the hole that was left.
    expect(c.y - a.y - a.h).toBeCloseTo((frame as { layout: { gap: number } }).layout.gap)
    board.undo()
    expect(byId(board, 'b').frameId).toBe(frame.id)
  })
})
