import { describe, expect, it } from 'vitest'
import { createBoard, type Board } from '../../src/renderer/src/canvas/board'
import { parseBoard, serializeBoard, type El, type FrameEl, type Group, type ShapeEl } from '../../src/renderer/src/canvas/model'

const rect = (id: string, x: number, y: number, more: Partial<ShapeEl> = {}): ShapeEl => ({
  id, type: 'shape', shape: 'rect', x, y, w: 40, h: 30, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#1f2430', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...more
})
const open = (els: El[], groups: Group[] = []) => createBoard(serializeBoard(els, '#fff', groups))
const ids = (b: Board, page = b.get().page) => b.pageContent(page)!.elements.map((e) => e.id)
const el = (b: Board, id: string) => b.pageContent(b.pageOf(id)!)!.elements.find((e) => e.id === id) as ShapeEl
const names = (b: Board) => b.get().pages.map((p) => p.name)
const again = (b: Board) => createBoard(b.serialize())

describe('pages', () => {
  it('starts with one that files do not mention', () => {
    const b = open([rect('a', 0, 0)]), file = JSON.parse(b.serialize())
    expect(names(b)).toEqual(['Page 1'])
    expect(file).not.toHaveProperty('pages')
    expect([file.version, file.page]).toEqual([1, undefined])
    b.renamePage(b.get().page, ' Cover ')
    expect(JSON.parse(b.serialize())).toMatchObject({ version: 1, page: { name: 'Cover' } })
    expect(names(again(b))).toEqual(['Cover'])
  })

  it('keeps every page in the file, with a version that older apps refuse', () => {
    const b = open([rect('a', 0, 0)])
    b.addPage('Second')
    b.add([rect('b', 5, 5)])
    b.commit((e) => e); b.set({ background: '#123456' })
    const file = JSON.parse(b.serialize()), back = again(b)
    expect([file.version, file.elements.length, file.pages.length]).toEqual([2, 1, 1])
    expect(names(back)).toEqual(['Page 1', 'Second'])
    expect(back.get().elements.map((e) => e.id)).toEqual(['a'])
    const { id } = back.get().pages[1]
    expect(back.pageContent(id)).toMatchObject({ background: '#123456', elements: [{ id: 'b', x: 5 }] })
    expect(back.isDirty()).toBe(false)
    expect(JSON.parse(back.serialize())).toEqual(file)
  })

  it('writes one element per line, without empty space', () => {
    const b = open([rect('a', 0, 0), rect('b', 5, 5, { text: 'two\nlines' })])
    b.addPage('Second')
    b.add([rect('c', 5, 5)])
    const lines = b.serialize().split('\n')
    expect(lines.filter((l) => l.startsWith('{"id":'))).toHaveLength(3)
    expect(lines).toContain('"background": "#fff",')
    expect(lines.every((l) => l === l.trim())).toBe(true)
  })

  it('reads damaged pages without losing the board', () => {
    const page = (more: object) => ({ id: 'p', name: 'P', background: '#fff', elements: [rect('a', 0, 0)], ...more })
    const file = (pages: unknown) => JSON.stringify({ type: 'canvas-board', version: 2, background: '#fff', elements: [rect('a', 0, 0)], pages })
    const { pages } = parseBoard(file([page({}), page({ id: 'p', name: '' }), page({ id: 'Bad id!', name: 3 }), 7, null]))
    expect(pages).toHaveLength(4)
    expect(new Set(pages.map((p) => p.id)).size).toBe(4)
    // An id is on one page only.
    expect(new Set(pages.flatMap((p) => p.elements.map((e) => e.id))).size).toBe(4)
    expect(pages.map((p) => p.name)).toEqual(['Page 1', 'P', 'Page 3', 'Page 4'])
    for (const odd of [undefined, 'x', {}, []]) expect(parseBoard(file(odd)).pages).toHaveLength(1)
    expect(() => parseBoard(file([page({ elements: 5 })]))).toThrow()
  })

  it('switches without a change, and each page keeps its camera', () => {
    const b = open([rect('a', 0, 0)]), first = b.get().page
    b.set({ viewport: { w: 800, h: 600 } })
    b.setCamera({ x: 7, y: 8, z: 2 }); b.select(['a'])
    const second = b.addPage()!
    b.markSaved(b.snapshot())
    b.setCamera({ x: 1, y: 2, z: 3 })
    b.showPage(first)
    expect([b.get().camera, b.get().selection, b.isDirty()]).toEqual([{ x: 7, y: 8, z: 2 }, [], false])
    b.showPage(second)
    expect(b.get().camera).toEqual({ x: 1, y: 2, z: 3 })
    b.showPage('nowhere')
    expect(b.get().page).toBe(second)
  })

  it('undoes on the page where something was changed', () => {
    const b = open([rect('a', 0, 0)]), first = b.get().page
    b.patch(['a'], (e) => ({ ...e, x: 50 }))
    const second = b.addPage()!
    b.add([rect('b', 0, 0)])
    b.showPage(first)
    b.undo()
    expect([b.get().page, ids(b)]).toEqual([second, []])
    b.undo()
    expect([names(b), b.get().page]).toEqual([['Page 1'], first])
    b.undo()
    expect(el(b, 'a').x).toBe(0)
    b.redo(); b.redo(); b.redo()
    expect([names(b).length, b.get().page, ids(b), el(b, 'a').x, b.get().canRedo]).toEqual([2, second, ['b'], 50, false])
  })

  it('renames, moves and removes pages, but never the last', () => {
    const b = open([rect('a', 0, 0)]), first = b.get().page, two = b.addPage('Two')!
    b.showPage(first)
    // A new one comes last, whichever is open.
    const three = b.addPage('Three')!
    expect(names(b)).toEqual(['Page 1', 'Two', 'Three'])
    b.renamePage(two, '  '); b.movePage(three, 0); b.movePage(three, 0)
    expect(names(b)).toEqual(['Three', 'Page 1', 'Two'])
    expect(JSON.parse(b.serialize()).elements).toEqual([])
    b.showPage(first)
    expect(b.removePage(first)).toBe(true)
    expect([names(b), b.get().page]).toEqual([['Three', 'Two'], two])
    b.undo()
    expect([names(b), b.get().page, ids(b)]).toEqual([['Three', 'Page 1', 'Two'], first, ['a']])
    b.removePage(first); b.removePage(two)
    expect([b.removePage(three), names(b)]).toEqual([false, ['Three']])
  })

  it('duplicates a page with ids of its own', () => {
    const b = open([rect('a', 0, 0, { groupId: 'g' }), rect('c', 60, 0, { groupId: 'g' })], [{ id: 'g', name: 'Pair' }]), first = b.get().page
    const copy = b.duplicatePage(first)!
    expect([names(b), b.get().page, b.get().groups.map((g) => g.name)]).toEqual([['Page 1', 'Page 1 2'], copy, ['Pair']])
    expect(new Set([...ids(b), ...ids(b, first), 'g', b.get().groups[0].id]).size).toBe(6)
    b.undo()
    expect(names(b)).toEqual(['Page 1'])
  })

  it('moves elements to another page with their frame, folder and connectors', () => {
    const frame = { ...rect('f', 0, 0, { w: 300, h: 300 }), type: 'frame' } as unknown as FrameEl
    const line = { id: 'l', type: 'line', x: 0, y: 0, w: 0, h: 0, rotation: 0, opacity: 1, stroke: '#000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, aBind: { id: 'a', nx: 1, ny: 0.5 }, bBind: { id: 'c', nx: 0, ny: 0.5 } } as El
    const b = open([frame, rect('a', 20, 20, { groupId: 'g' }), rect('c', 120, 20, { groupId: 'g' }), line, rect('z', 900, 0)], [{ id: 'g', name: 'Pair' }]), first = b.get().page
    const to = b.addPage('To', false)!, at = b.get().elements.find((e) => e.id === 'l')
    expect(b.get().page).toBe(first)
    expect(b.moveToPage(to, ['f']).sort()).toEqual(['a', 'c', 'f', 'l'])
    expect([ids(b), b.get().groups]).toEqual([['z'], []])
    expect(b.pageContent(to)!.groups.map((g) => g.name)).toEqual(['Pair'])
    expect(b.pageContent(to)!.elements.find((e) => e.id === 'l')).toEqual(at)
    b.undo()
    expect([ids(b).length, ids(b, to)]).toEqual([5, []])
    // One of a folder leaves it.
    b.moveToPage(to, ['a'])
    expect([el(b, 'a').groupId, el(b, 'c').groupId, b.pageOf('a')]).toEqual([undefined, 'g', to])
    expect([b.moveToPage(to, []), b.moveToPage('nowhere', ['z']), b.moveToPage(first, ['z'])]).toEqual([[], [], []])
  })

  it('works on another page without anyone noticing, even during a drag', () => {
    const b = open([rect('a', 0, 0)]), first = b.get().page, to = b.addPage('To', false)!
    b.select(['a'])
    b.mark()
    b.update((els) => els.map((e) => ({ ...e, x: 30 })))
    const camera = b.get().camera
    expect(b.onPage(to, () => { b.add([rect('n', 0, 0)]); b.setCamera({ x: 9, y: 9, z: 1 }); return ids(b) })).toEqual(['n'])
    expect([b.get().page, b.get().selection, b.get().camera]).toEqual([first, ['a'], camera])
    b.update((els) => els.map((e) => ({ ...e, x: 60 })))
    b.settle()
    expect([el(b, 'a').x, ids(b, to)]).toEqual([60, ['n']])
    expect(() => b.onPage(to, () => { throw new Error('no') })).toThrow('no')
    expect(b.get().page).toBe(first)
    expect(ids(again(b), to)).toEqual(['n'])
  })

  it('frames a page that was changed before anyone opened it', () => {
    const b = open([rect('a', 0, 0)])
    b.set({ viewport: { w: 1000, h: 700 } }); b.fit()
    const to = b.addPage('To', false)!
    b.onPage(to, () => b.add([rect('far', 5000, 5000)], { select: false }))
    b.showPage(to)
    const v = b.viewBox()
    expect(v.x < 5000 && v.x + v.w > 5040 && v.y < 5000 && v.y + v.h > 5030).toBe(true)
  })

  it('keeps a path that is being drawn when another page opens', () => {
    const b = open([]), first = b.get().page, to = b.addPage('To', false)!
    b.set({ tool: 'pen', pen: { points: [{ x: 0, y: 0 }, { x: 50, y: 50 }] } })
    b.showPage(to)
    expect([b.get().pen, ids(b), ids(b, first).length]).toEqual([null, [], 1])
  })
})

describe('components on other pages', () => {
  /** A main component on the first page, and an instance of it on the second. */
  const pair = () => {
    const b = open([rect('m', 10, 20, { fill: '#ff0000', groupId: 'main' }), rect('t', 10, 60, { text: 'Label', groupId: 'main' })], [{ id: 'main', name: 'Button', component: true }]), first = b.get().page
    b.select(['m', 't'])
    const copied = b.copyText()!, second = b.addPage('Second')!
    b.pasteText(copied, { x: 500, y: 500 })
    return { b, first, second, group: b.get().groups[0].id, part: (source: string) => b.pageContent(second)!.elements.find((e) => e.source === source) as ShapeEl }
  }

  it('makes an instance when a component is pasted on another page', () => {
    const { b, part } = pair()
    expect(b.get().groups).toMatchObject([{ name: 'Button', instance: 'main' }])
    expect([part('m').fill, part('t').text]).toEqual(['#ff0000', 'Label'])
    // Nothing of the component itself stays behind, and places are exact.
    expect(b.get().elements).toHaveLength(2)
    expect([part('t').x - part('m').x, part('t').y - part('m').y, part('m').x % 1]).toEqual([0, 40, 0])
    const back = again(b)
    expect(back.pageContent(back.get().pages[1].id)).toEqual(b.pageContent(b.get().page))
  })

  it('follows a change of the main component, except what is its own, in one step', () => {
    const { b, first, second, part } = pair(), was = { x: part('m').x, y: part('m').y }
    b.patch([part('t').id], (e) => ({ ...e, stroke: '#0a0a0a' }) as El)
    b.showPage(first)
    b.patch(['m', 't'], (e) => ({ ...e, x: e.x + 300, fill: '#00ff00', stroke: '#0b0b0b' }) as El)
    expect([part('m').stroke, part('t').fill, part('t').stroke, part('t').text]).toEqual(['#0b0b0b', '#00ff00', '#0a0a0a', 'Label'])
    expect({ x: part('m').x, y: part('m').y }).toEqual(was)
    b.undo()
    expect([part('m').fill, el(b, 'm').fill, b.get().page]).toEqual(['#ff0000', '#ff0000', first])
    b.redo()
    expect(part('m').fill).toBe('#00ff00')
    // Also at the end of a drag.
    b.mark(); b.update((els) => els.map((e) => (e.id === 't' ? { ...e, y: e.y + 25 } : e))); b.settle()
    expect(part('t').y - part('m').y).toBe(65)
    b.add([rect('extra', 340, 20)]); b.moveInLayers(['extra'], { groupId: 'main', before: null })
    expect(b.pageContent(second)!.elements).toHaveLength(3)
  })

  it('goes on when either of them moves to another page', () => {
    const { b, first, second, part } = pair(), was = part('m')
    b.showPage(first)
    const third = b.addPage('Third', false)!
    b.moveToPage(third, ['m', 't'])
    expect([ids(b), b.pageOf('main'), part('m')]).toEqual([[], third, was])
    b.onPage(third, () => b.patch(['m'], (e) => ({ ...e, fill: '#0000ff' }) as El))
    expect(part('m').fill).toBe('#0000ff')
    // To the page of its instance.
    b.onPage(third, () => b.moveToPage(second, ['m', 't']))
    expect([part('m').fill, part('m').x]).toEqual(['#0000ff', was.x])
    b.showPage(b.pageOf('main')!)
    b.patch(['m'], (e) => ({ ...e, fill: '#101010' }) as El)
    expect(part('m').fill).toBe('#101010')
    // A part alone keeps its place in the instance.
    expect(b.moveToPage(first, [part('m').id])).toEqual([])
  })

  it('leaves ordinary elements when the main component or its page goes', () => {
    for (const end of ['delete', 'page'] as const) {
      const { b, first, second } = pair()
      b.showPage(first)
      if (end === 'page') b.removePage(first); else { b.select(['m', 't']); b.remove() }
      const { groups, elements } = b.pageContent(second)!
      expect([groups[0].instance, elements.map((e) => e.source), elements.length]).toEqual([undefined, [undefined, undefined], 2])
      b.undo()
      expect(b.pageContent(second)!.groups[0].instance).toBe('main')
    }
  })

  it('passes a change on through components in components', () => {
    const { b, first, second, group } = pair()
    // The instance on the second page becomes part of a component, which the first page has an instance of.
    b.select(ids(b)); b.add([rect('box', 480, 480)], { select: false }); b.select(ids(b))
    const outer = b.createComponent('Card')!
    b.select(b.groupMembers(outer))
    const copied = b.copyText()!
    b.showPage(first)
    b.pasteText(copied, { x: 2000, y: 0 })
    expect(b.get().groups.find((g) => g.instance === outer)).toBeTruthy()
    b.patch(['m'], (e) => ({ ...e, fill: '#abcdef' }) as El)
    const on = (page: string) => b.pageContent(page)!.elements.filter((e) => (e as ShapeEl).fill === '#abcdef').length
    expect([on(first), on(second), group.length > 0]).toEqual([2, 1, true])
  })

  it('finds the main component, and switches to a variant that is elsewhere', () => {
    const b = open([rect('a', 0, 0, { groupId: 'ga' }), rect('h', 100, 0, { fill: '#222222', groupId: 'gh' })], [{ id: 'ga', name: 'Normal', component: true }, { id: 'gh', name: 'Hover', component: true }]), first = b.get().page
    b.select(['a', 'h']); b.combineVariants()
    b.select(['a'])
    const copied = b.copyText()!
    b.addPage()
    b.pasteText(copied, { x: 40, y: 40 })
    const before = b.get().elements[0]
    b.switchVariant('gh')
    expect([b.get().elements.length, b.get().groups[0].instance, b.get().elements[0]]).toMatchObject([1, 'gh', { fill: '#222222', x: before.x, y: before.y }])
    expect(b.mainOfSelection()).toBe('gh')
    b.goToMain()
    expect([b.get().page, b.get().selection]).toEqual([first, ['h']])
  })

  it('gives an instance a size of its own when the main component is elsewhere', () => {
    const frame = { ...rect('f', 0, 0, { w: 200, h: 100, groupId: 'main' }), type: 'frame', layout: { direction: 'horizontal', gap: 8, padding: [8, 8, 8, 8], align: 'start', distribute: 'packed', width: 'fixed', height: 'fixed' } } as unknown as FrameEl
    const b = open([frame, rect('t', 8, 8, { groupId: 'main', frameId: 'f' })], [{ id: 'main', name: 'Bar', component: true }])
    b.select(['f', 't'])
    const copied = b.copyText()!
    b.addPage()
    b.pasteText(copied, { x: 300, y: 300 })
    expect(b.sized(b.get().elements)).toMatchObject({ type: 'frame', source: 'f' })
    expect(b.sized([])).toBeUndefined()
  })

  it('copies a page with its components and instances', () => {
    const { b, first, second } = pair()
    const copy = b.duplicatePage(second)!
    expect(b.pageContent(copy)!.groups[0].instance).toBe('main')
    const other = b.duplicatePage(first)!
    expect(b.pageContent(other)!.groups[0]).toMatchObject({ component: true, name: 'Button' })
    b.showPage(first)
    b.patch(['m'], (e) => ({ ...e, fill: '#010203' }) as El)
    expect([copy, other].map((p) => (b.pageContent(p)!.elements[0] as ShapeEl).fill)).toEqual(['#010203', '#ff0000'])
  })
})
