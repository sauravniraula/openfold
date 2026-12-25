import { describe, expect, it } from 'vitest'
import { createBoard, type Board } from '../../src/renderer/src/canvas/board'
import { parseBoard, serializeBoard, type El, type FrameEl, type Group, type ShapeEl, type TextEl } from '../../src/renderer/src/canvas/model'
import { joinName, slotValue, splitName } from '../../src/renderer/src/canvas/values'

const rect = (id: string, x = 0, more: Partial<ShapeEl> = {}): ShapeEl => ({
  id, type: 'shape', shape: 'rect', x, y: 0, w: 40, h: 30, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#1f2430', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...more
})
const text = (id: string, more: Partial<TextEl> = {}): TextEl => ({ id, type: 'text', x: 0, y: 200, w: 100, h: 22, rotation: 0, opacity: 1, text: 'Words', fontSize: 16, color: '#1f2430', align: 'left', ...more })
const auto = (id: string): FrameEl => ({ ...rect(id, 500), text: undefined, type: 'frame', w: 200, h: 100, layout: { direction: 'horizontal', gap: 10, padding: [16, 16, 16, 16], align: 'start', distribute: 'start', width: 'hug', height: 'hug' } }) as unknown as FrameEl
const open = (els: El[], groups: Group[] = []) => createBoard(serializeBoard(els, '#fff', groups))
const el = <T extends El = ShapeEl>(b: Board, id: string) => b.pageContent(b.pageOf(id)!)!.elements.find((e) => e.id === id) as T

describe('named sizes and fonts', () => {
  it('splits names into groups', () => {
    expect(['Surface / Paper', 'Paper', ' A/B / C ', 'A /', '/ B'].map(splitName)).toEqual([{ group: 'Surface', name: 'Paper' }, { group: '', name: 'Paper' }, { group: 'A/B', name: 'C' }, { group: '', name: 'A /' }, { group: '', name: 'B' }])
    expect([joinName('A', 'B'), joinName('', ' B ')]).toEqual(['A / B', 'B'])
  })

  it('gives its value to what follows it, on every page and in one step', () => {
    const b = open([rect('a'), rect('b', 100)]), card = b.addSize(14, 'Radius / Card'), first = b.get().page
    b.bind('radius', card, ['a'])
    const other = b.addPage()!
    b.add([rect('c')]); b.bind('radius', card, ['c'])
    b.showPage(first)
    expect([el(b, 'a').radius, el(b, 'c').radius, b.uses().get(card)]).toEqual([14, 14, 2])
    b.setSizes([{ ...b.get().sizes[0], value: 20 }])
    expect([el(b, 'a').radius, el(b, 'b').radius, el(b, 'c').radius, b.get().page]).toEqual([20, 0, 20, first])
    b.undo()
    expect([el(b, 'a').radius, el(b, 'c').radius]).toEqual([14, 14])
    b.redo()
    const back = createBoard(b.serialize())
    expect([el(back, 'c').refs, back.get().sizes, back.pageOf('c')]).toEqual([{ radius: card }, [{ id: card, name: 'Radius / Card', value: 20 }], other])
  })

  it('waits with the other pages until a drag ends', () => {
    const b = open([rect('a')]), size = b.addSize(5), first = b.get().page
    b.bind('radius', size, ['a'])
    const color = b.addColor('#111111')
    b.addPage(); b.add([rect('c', 0, { fill: '#111111', refs: { fill: color } })]); b.bind('radius', size, ['c']); b.showPage(first)
    const steps = b.get().canUndo
    b.mark()
    for (const value of [6, 7, 8]) b.setSizes([{ ...b.get().sizes[0], value }], { live: true })
    b.setColors([{ ...b.get().colors[0], light: '#222222' }], { live: true })
    expect([el(b, 'a').radius, el(b, 'c').radius]).toEqual([8, 5])
    b.settle()
    expect([el(b, 'c').radius, el(b, 'c').fill, el(b, 'c').refs, steps]).toEqual([8, '#222222', { fill: color, radius: size }, true])
    b.undo()
    expect([el(b, 'a').radius, el(b, 'c').radius, el(b, 'c').fill, b.get().sizes[0].value]).toEqual([5, 5, '#111111', 5])
  })

  it('lets go when anything else sets another value, and keeps the look when it is removed', () => {
    const b = open([rect('a')]), wide = b.addSize(80, 'Wide'), line = b.addSize(3, 'Line')
    b.bind('w', wide, ['a']); b.bind('strokeWidth', line, ['a'])
    expect([el(b, 'a').w, el(b, 'a').strokeWidth]).toEqual([80, 3])
    b.patch(['a'], (e) => ({ ...e, w: 81 }))
    expect(el(b, 'a').refs).toEqual({ strokeWidth: line })
    b.setSizes([])
    expect([el(b, 'a').refs, el(b, 'a').strokeWidth, el(b, 'a').w]).toEqual([undefined, 3, 81])
    b.undo(); b.bind('strokeWidth', null, ['a'])
    expect([el(b, 'a').refs, el(b, 'a').strokeWidth]).toEqual([undefined, 3])
    // Dragging a side ends it in the step of the drag.
    b.bind('w', wide, ['a'])
    b.mark(); b.update((els) => els.map((e) => ({ ...e, w: e.w + 9 }))); b.settle()
    expect([el(b, 'a').refs, el(b, 'a').w]).toEqual([undefined, 89])
  })

  it('arranges again what auto layout places', () => {
    const f = auto('f'), b = open([f, rect('a', 520, { frameId: 'f' }), rect('b', 600, { frameId: 'f' })]), gap = b.addSize(12, 'Gap'), pad = b.addSize(22, 'Pad')
    b.bind('gap', gap, ['f']); b.bind('padding', pad, ['f'])
    const row = () => ({ w: el(b, 'f').w, between: el(b, 'b').x - el(b, 'a').x - 40, left: el(b, 'a').x - el(b, 'f').x })
    expect(row()).toEqual({ w: 22 * 2 + 80 + 12, between: 12, left: 22 })
    b.setSizes(b.get().sizes.map((s) => ({ ...s, value: s.value * 2 })))
    expect(row()).toEqual({ w: 44 * 2 + 80 + 24, between: 24, left: 44 })
    expect(el<FrameEl>(b, 'f').refs).toEqual({ gap, padding: pad })
    // A size of its own replaces hugging.
    const w = b.addSize(300); b.bind('w', w, ['f'])
    expect([el(b, 'f').w, el<FrameEl>(b, 'f').layout!.width, el(b, 'f').refs!.w]).toEqual([300, 'fixed', w])
  })

  it('sets text in another size and font', () => {
    // How a text box grows with it needs a browser, see tests/e2e.
    const b = open([rect('a')]), size = b.addSize(32, 'Title'), font = b.addFont('Georgia', 'Heading')
    b.bind('fontSize', size, ['a']); b.bind('font', font, ['a'])
    expect([el(b, 'a').fontSize, el(b, 'a').font]).toEqual([32, 'Georgia'])
    b.setFonts([{ ...b.get().fonts[0], font: undefined }])
    expect([el(b, 'a').font, el(b, 'a').refs]).toEqual([undefined, { fontSize: size, font }])
    expect(createBoard(b.serialize()).get().elements[0].refs).toEqual({ fontSize: size, font })
  })

  it('names a value and follows it in one step', () => {
    const b = open([rect('a', 0, { radius: 9 })])
    b.select(['a'])
    const id = b.nameValue('radius', 9, 'Card')
    expect([el(b, 'a').refs, b.get().sizes]).toEqual([{ radius: id }, [{ id, name: 'Card', value: 9 }]])
    b.nameValue('radius', 9, 'card')
    expect(b.get().sizes[1].name).toBe('card 2')
    b.undo(); b.undo()
    expect([el(b, 'a').refs, b.get().sizes, b.get().canUndo]).toEqual([undefined, [], false])
  })

  it('follows its main component, on another page too, and can be its own', () => {
    const b = open([rect('m', 0, { groupId: 'g' })], [{ id: 'g', name: 'Card', component: true }]), first = b.get().page, size = b.addSize(14), big = b.addSize(30)
    b.select(['m']); const copied = b.copyText()!
    b.addPage(); b.pasteText(copied, { x: 300, y: 0 })
    const part = b.get().elements[0].id
    b.onPage(first, () => b.bind('radius', size, ['m']))
    expect([el(b, part).radius, el(b, part).refs]).toMatchObject([14, { radius: size }])
    b.bind('radius', big, [part])
    b.setSizes([{ ...b.get().sizes[0], value: 15 }, { ...b.get().sizes[1], value: 31 }])
    expect([el(b, 'm').radius, el(b, part).radius, el(b, part).overrides]).toEqual([15, 31, ['radius']])
  })

  it('goes along to another board', () => {
    const from = open([rect('a')]), to = open([])
    from.bind('radius', from.addSize(14, 'Card'), ['a']); from.addSize(3, 'Unused'); from.select(['a'])
    const copied = from.copyText()!
    to.pasteText(copied, { x: 0, y: 0 }); to.pasteText(copied, { x: 300, y: 0 })
    expect(to.get().sizes).toMatchObject([{ name: 'Card', value: 14 }])
    expect(to.uses().get(to.get().sizes[0].id)).toBe(2)
  })

  it('reads only what is sound', () => {
    const read = parseBoard(JSON.stringify({ type: 'canvas-board', version: 1, background: '#fff', sizes: [{ id: 's', name: 'S', value: 5 }, { id: 's', value: 6 }, { id: 'n', value: 'x' }, { id: 'o', name: 's', value: -4 }], fonts: [{ id: 'f', name: 'F', font: 'A"};b' }, 3], elements: [{ ...rect('a', 0, { radius: 5 }), refs: { radius: 's', w: 's', h: 'gone', font: 'f', nonsense: 'x' } }] }))
    expect(read.sizes).toEqual([{ id: 's', name: 'S', value: 5 }, { id: 'o', name: 's 2', value: 0 }])
    expect(read.fonts).toEqual([{ id: 'f', name: 'F', font: 'Ab' }])
    expect(read.elements[0].refs).toEqual({ radius: 's' })
    expect([slotValue(read.elements[0], 'gap'), slotValue(text('t'), 'h'), slotValue(rect('r', 0, { radii: [1, 2, 3, 4] }), 'radius')]).toEqual([undefined, undefined, undefined])
  })
})
