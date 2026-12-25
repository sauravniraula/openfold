import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { bounds, intersects, translate } from '../../src/renderer/src/canvas/geometry'
import { masksOf, maskSelected } from '../../src/renderer/src/canvas/mask'
import { serializeBoard, type El, type Group } from '../../src/renderer/src/canvas/model'
import { createPictures, lookAt, unitsOf } from '../../src/renderer/src/canvas/pictures'
import { useFonts } from '../../src/renderer/src/lib/fonts'

vi.mock('../../src/renderer/src/lib/export', () => ({ boardPicture: vi.fn(async (els: El[]) => ({ svg: '<svg/>', box: { x: els[0].x - 10, y: els[0].y - 10, w: 420, h: 420 } })) }))

const rect = (id: string, x: number, y: number, extra: object = {}): El => ({
  id, type: 'shape', shape: 'rect', x, y, w: 10, h: 10, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#000000', strokeWidth: 1, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000000', align: 'center', ...extra
}) as El
const frame = (id: string, x: number, extra: object = {}): El => ({ id, type: 'frame', name: id, x, y: 0, w: 400, h: 400, rotation: 0, opacity: 1, fill: '#ffffff', ...extra }) as El
/** A frame with 300 small elements on it. */
const full = (id: string, x: number, extra: object = {}) => [frame(id, x, extra), ...Array.from({ length: 300 }, (_, i) => rect(`${id}-${i}`, x + 20 + (i % 20) * 18, 20 + Math.floor(i / 20) * 18))]
const names = (els: El[], groups: Group[] = []) => unitsOf(els, masksOf(els, groups)).map((u) => u.frame.id)

describe('which frames a picture can stand for', () => {
  const [a, ...on] = full('a', 0)
  it('takes a frame with what is on it, and frames on it along', () => {
    const els = [a, ...on, frame('inner', 100, { y: 100, w: 50, h: 50 }), rect('deep', 110, 110), rect('beside', 900, 0)]
    const [unit, more] = unitsOf(els, masksOf(els, []))
    expect(more).toBeUndefined()
    expect(unit.els.map((e) => e.id)).toEqual([a, ...on].map((e) => e.id).concat('inner', 'deep'))
  })
  it('leaves out frames with something a picture cannot show the same', () => {
    expect(names([a, rect('x', 50, 50, { blend: 'multiply' })])).toEqual([])
    expect(names([a, rect('x', 50, 50, { effects: [{ type: 'background-blur', blur: 8 }] })])).toEqual([])
    expect(names([a, { ...rect('x', 50, 50), type: 'doc', kind: 'html', title: '', content: '' } as unknown as El])).toEqual([])
    expect(names([a, rect('x', 50, 50, { effects: [{ type: 'drop-shadow', x: 0, y: 1, blur: 2, spread: 0, color: '#000000', opacity: 0.5 }] })])).toEqual(['a'])
  })
  it('leaves out frames whose elements have something else between them', () => {
    // It reaches over the frame, but its middle is beside it.
    const over = rect('over', 390, 50, { w: 100 })
    expect(names([a, rect('in', 50, 50), over])).toEqual(['a'])
    expect(names([a, over, rect('in', 50, 50)])).toEqual([])
    expect(names([a, { ...over, hidden: true }, rect('in', 50, 50)])).toEqual(['a'])
    expect(names([a, rect('far', 900, 50), rect('in', 50, 50)])).toEqual(['a'])
  })
  it('takes along what auto layout frames on it arrange', () => {
    const inner = frame('inner', 100, { y: 100, w: 100, h: 100, layout: {} }), els = [a, inner, rect('q', 110, 110, { frameId: 'inner' }), rect('outside', 500, 110, { frameId: 'inner' }), rect('p', 10, 10)]
    expect(unitsOf(els, masksOf(els, [])).map((u) => [u.frame.id, u.els.length])).toEqual([['a', 5]])
  })
  it('counts text that runs out of its shape as in between', () => {
    expect(names([a, rect('note', 390, -60, { w: 60, h: 20, text: 'far more words than there is room for in here' }), rect('in', 50, 50)])).toEqual([])
  })
  it('leaves out frames that a mask from elsewhere cuts', () => {
    const groups: Group[] = [{ id: 'g', name: 'g' }]
    expect(names([rect('m', 450, 0, { w: 300, h: 300, mask: true, groupId: 'g' }), { ...a, groupId: 'g' }, rect('in', 50, 50, { groupId: 'g' })], groups)).toEqual([])
  })
})

it('shows pictures only while they are much finer than the screen, and lets them stand in a little closer', () => {
  expect([0.03, 0.0625, 0.063, 0.125, 0.126, 0.25, 0.251, 1].map((z) => lookAt(z, 2))).toEqual([0.25, 0.25, 0.5, 0.5, 'stand-in', 'stand-in', 0, 0])
  expect([0.125, 0.25, 0.3, 0.5, 0.51].map((z) => lookAt(z, 1))).toEqual([0.25, 0.5, 'stand-in', 'stand-in', 0])
})

describe('showing them', () => {
  let made = 0, fail = false, size = 8, unreadable = false, open = 0
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    ;[made, fail, size, unreadable, open] = [0, false, 8, false, 0]
    const make = URL.createObjectURL.bind(URL), drop = URL.revokeObjectURL.bind(URL)
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { open++; return make(b as Blob) })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => { open--; drop(u) })
    vi.stubGlobal('window', { devicePixelRatio: 2, api: { svgToPng: async () => { made++; if (fail) throw 'no'; return { length: size, slice: () => new Uint8Array(1) } } } })
    vi.stubGlobal('Image', class { src = ''; decode = async () => { if (unreadable) throw 'no' } })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
  async function start(els: El[] = [...full('a', 0), ...full('b', 1000)], z = 0.05, groups: Group[] = []) {
    const board = createBoard(serializeBoard(els, '#fff', groups)), pictures = createPictures(board)
    board.setCamera({ x: 0, y: 0, z })
    const close = pictures.open(), wait = () => vi.advanceTimersByTimeAsync(10_000)
    await wait()
    /** The elements drawn so far, as the canvas keeps them. */
    let drawn = new Set<string>()
    const view = (live?: string, area = { x: -1e5, y: -1e5, w: 2e5, h: 2e5 }) => {
      const { elements, groups, camera } = board.get(), v = pictures.view(elements, groups, lookAt(camera.z), area, (id) => drawn.has(id), live)
      drawn = new Set(elements.filter((e, i) => !v?.hides(i) && intersects(bounds(e), area)).map((e) => e.id))
      return v
    }
    const shown = (live?: string) => view(live)?.pictures.map((p) => p.id) ?? []
    return { board, pictures, close, wait, view, shown }
  }

  it('hides exactly the elements that are in a picture', async () => {
    const { board, view } = await start([...full('a', 0), rect('alone', 700, 0), ...full('b', 1000)]), v = view()!
    expect(v.pictures.map((p) => [p.id, p.z])).toEqual([['a', 1], ['b', 303]])
    expect(board.get().elements.filter((_, i) => !v.hides(i)).map((e) => e.id)).toEqual(['alone'])
  })
  it('makes none for a board with few elements, and shows none up close', async () => {
    const few = await start([frame('a', 0), rect('x', 50, 50)])
    expect([made, few.shown()]).toEqual([0, []])
    const near = await start(undefined, 1)
    expect([made > 0, near.shown()]).toEqual([true, []])
  })
  it('shows a change at once, and has a new picture later', async () => {
    const { board, shown, wait } = await start()
    board.patch(['a-5'], (e) => ({ ...e, fill: '#ff0000' }) as El)
    expect(shown()).toEqual(['b'])
    const before = made
    await wait()
    expect(shown()).toEqual(['a', 'b'])
    // At both scales, and only of the frame that changed.
    expect(made - before).toBe(2)
    board.undo()
    expect(shown()).toEqual(['b'])
  })
  it('shows what is added, removed and reordered at once', async () => {
    const { board, shown, wait } = await start()
    board.add([rect('new', 50, 50)])
    expect(shown()).toEqual(['b'])
    await wait()
    expect(shown()).toEqual(['a', 'b'])
    board.select(['new'])
    board.remove()
    expect(shown()).toEqual(['b'])
    await wait()
    board.select(['b-3'])
    board.order('front')
    expect(shown()).toEqual(['a'])
  })
  it('keeps a frame live while something on it is edited', async () => {
    const { shown } = await start()
    expect(shown('b-7')).toEqual(['a'])
  })
  it('moves the picture of a frame that is moved with all that is on it', async () => {
    const { board, view, wait } = await start(), was = view()!.pictures[0].box, before = made
    board.commit((els) => els.map((e) => (e.id === 'a' || e.id.startsWith('a-') ? translate(e, 30, -20) : e)))
    expect(view()!.pictures[0]).toMatchObject({ id: 'a', box: { ...was, x: was.x + 30, y: was.y - 20 } })
    await wait()
    expect(view()!.pictures[0]).toMatchObject({ id: 'a', box: { ...was, x: was.x + 30, y: was.y - 20 } })
    expect(made).toBe(before)
  })
  it('shows elements when something is moved in between them', async () => {
    const { board, shown } = await start([...full('a', 0).slice(0, 100), rect('loose', 700, 50), ...full('a', 0).slice(100), ...full('b', 1000)])
    expect(shown()).toEqual(['a', 'b'])
    board.patch(['loose'], (e) => translate(e, -302, 0))
    expect(shown()).toEqual(['b'])
  })
  describe('a little closer', () => {
    const left = { x: -50, y: -50, w: 500, h: 500 }, all = { x: -50, y: -50, w: 1600, h: 500 }
    it('lets pictures stand in until nothing moves', async () => {
      const { board, view, wait } = await start(), ids = (area: typeof all) => view(undefined, area)?.pictures.map((p) => p.id) ?? []
      expect(ids(all)).toEqual(['a', 'b'])
      board.set({ viewport: { w: 400, h: 200 } })
      board.setCamera({ x: 0, y: 0, z: 0.2 })
      expect(ids(all)).toEqual(['a', 'b'])
      await wait()
      expect(ids(all)).toEqual([])
    })
    it('keeps the elements during a short way, and shows only pictures on a long one', async () => {
      const { board, view, wait } = await start(undefined, 0.2), ids = (area: typeof all) => view(undefined, area)?.pictures.map((p) => p.id) ?? []
      board.set({ viewport: { w: 300, h: 100 } })
      ids(all)
      await wait()
      expect(ids(all)).toEqual([])
      board.setCamera({ x: 10, y: 0, z: 0.2 })
      expect(ids(all)).toEqual([])
      expect(ids(left)).toEqual(['a', 'b'])
    })
    it('brings back only what is in view', async () => {
      const { board, view, wait } = await start(undefined, 0.2)
      board.set({ viewport: { w: 100, h: 100 } })
      view()
      await wait()
      expect(view()!.pictures.map((p) => p.id)).toEqual(['b'])
    })
    it('comes to rest', async () => {
      const { pictures, view, wait } = await start(undefined, 0.2)
      view()
      await wait()
      view()
      await wait()
      const { version } = pictures.store.getState()
      view()
      await wait()
      expect(pictures.store.getState().version).toBe(version)
    })
  })
  describe('masks', () => {
    const groups: Group[] = [{ id: 'g', name: 'g' }, { id: 'h', name: 'h', parentId: 'g' }]
    it('that are made around a frame cut it at once, and undo brings the picture back', async () => {
      const { board, shown, wait } = await start([rect('m', 450, 0, { w: 100, h: 100, groupId: 'g' }), ...full('a', 0).map((e) => ({ ...e, groupId: 'g' }) as El), ...full('b', 1000)], undefined, [groups[0]])
      expect(shown()).toEqual(['a', 'b'])
      board.select(board.get().elements.filter((e) => e.groupId === 'g').map((e) => e.id))
      maskSelected(board)
      expect(shown()).toEqual(['b'])
      await wait()
      expect(shown()).toEqual(['b'])
      board.undo()
      shown()
      await wait()
      expect(shown()).toEqual(['a', 'b'])
    })
    it('that lose a folder show it again at once, though no element changes', async () => {
      const a = full('a', 0), into = (i: number, groupId: string, extra = {}) => { a[i] = { ...a[i], groupId, ...extra } as El }
      into(1, 'g', { mask: true })
      into(2, 'g')
      into(3, 'h')
      const { board, shown } = await start([...a, ...full('b', 1000)], undefined, groups)
      expect(shown()).toEqual(['a', 'b'])
      board.moveInLayers(['h'], { groupId: null, before: 'a-3' })
      expect(shown()).toEqual(['b'])
    })
    it('are drawn again once what they cut is gone', async () => {
      const a = full('a', 0)
      a[300] = { ...a[300], groupId: 'g', mask: true } as El
      const { board, shown } = await start([...a, rect('x', 700, 0, { groupId: 'g' }), ...full('b', 1000)], undefined, [groups[0]])
      expect(shown()).toEqual(['a', 'b'])
      board.select(['x'])
      board.remove()
      expect(shown()).toEqual(['b'])
    })
    it('of a frame that clips count from the moment it lies beneath', async () => {
      const { board, shown, wait } = await start([frame('c', 2000, { clip: true, w: 300, h: 500 }), rect('d', 2100, 100, { blend: 'multiply' }), ...full('a', 0), ...full('b', 1000)])
      expect(shown()).toEqual(['a', 'b'])
      board.commit((els) => els.map((e) => (e.id === 'c' || e.id === 'd' ? translate(e, -2000, 0) : e)))
      expect(shown()).toEqual(['b'])
      await wait()
      expect(shown()).toEqual(['b'])
    })
  })
  it('stacks frames right that are moved over others whose elements lie between theirs', async () => {
    const [a, ...onA] = full('a', 0), [b, ...onB] = full('b', 1000), { board, shown, wait } = await start([a, b, ...onA, ...onB])
    expect(shown()).toEqual(['a', 'b'])
    board.commit((els) => els.map((e) => (e.id === 'b' || e.id.startsWith('b-') ? translate(e, -700, 0) : e)))
    expect(shown()).toEqual([])
    await wait()
    expect(shown()).toEqual([])
  })
  it('takes pictures with other letters off the screen', async () => {
    const { pictures, shown } = await start(), { version } = pictures.store.getState()
    useFonts.setState((s) => ({ version: s.version + 1 }))
    expect(pictures.store.getState().version).toBeGreaterThan(version)
    expect(shown()).toEqual([])
  })
  it('lets go of pictures that cannot be read, and of all when the board becomes small', async () => {
    const { board, wait } = await start()
    expect(open).toBe(4)
    board.select(board.get().elements.filter((e) => e.id.startsWith('b')).map((e) => e.id))
    board.remove()
    await wait()
    expect(open).toBe(0)
    unreadable = true
    await start()
    expect(open).toBe(0)
  })
  it('drops what is furthest away when there is too much, and makes it when the view gets there', async () => {
    size = 20 << 20
    const { board, shown, wait } = await start(Array.from({ length: 6 }, (_, i) => full(`f${i}`, i * 50_000)).flat())
    expect(shown()).toContain('f0')
    expect(shown()).not.toContain('f5')
    expect(open).toBeLessThanOrEqual(3)
    board.setCamera({ x: 250_000, y: 0, z: 0.05 })
    await wait()
    expect(shown()).toContain('f5')
    expect(open).toBeLessThanOrEqual(3)
    const before = made
    await wait()
    expect(made).toBe(before)
  })
  describe('of several pages', () => {
    const two = async () => {
      const t = await start(), first = t.board.get().page
      const second = t.board.addPage('Second')!
      t.board.add([...full('c', 0), ...full('d', 1000)])
      const show = (id: string) => { t.board.showPage(id); t.board.setCamera({ x: 0, y: 0, z: 0.05 }) }
      show(second)
      await t.wait()
      return { ...t, first, second, show }
    }
    it('are there at once when someone comes back', async () => {
      const { first, second, show, shown, wait } = await two(), before = made
      expect([shown(), open]).toEqual([['c', 'd'], 8])
      show(first)
      expect(shown()).toEqual(['a', 'b'])
      await wait()
      show(second)
      expect(shown()).toEqual(['c', 'd'])
      await wait()
      expect(made).toBe(before)
    })
    it('are made again where the page was changed meanwhile', async () => {
      const { board, first, show, shown, wait } = await two(), before = made
      board.onPage(first, () => board.patch(['a-5'], (e) => ({ ...e, fill: '#ff0000' }) as El))
      show(first)
      expect(shown()).toEqual(['b'])
      await wait()
      expect([shown(), made - before, open]).toEqual([['a', 'b'], 2, 8])
    })
    it('are let go with their page and with the board', async () => {
      const { board, pictures, first, wait } = await two()
      board.removePage(first)
      board.addPage()
      await wait()
      expect(open).toBe(4)
      pictures.clear()
      expect(open).toBe(0)
    })
    it('make room for those of the open page', async () => {
      size = 14 << 20
      const { board, shown } = await two()
      expect(board.get().pages).toHaveLength(2)
      expect(shown()).toEqual(['c', 'd'])
      expect(open).toBe(4)
    })
  })
  it('stays with the elements when no picture can be made', async () => {
    fail = true
    const { shown, wait } = await start(), before = made
    expect(shown()).toEqual([])
    await wait()
    expect(made).toBe(before)
  })
  it('makes none after it was closed', async () => {
    const { board, close, wait } = await start(), before = made
    close()
    board.patch(['a-5'], (e) => ({ ...e, fill: '#ff0000' }) as El)
    await wait()
    expect(made).toBe(before)
  })
})
