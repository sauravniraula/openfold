import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBoard, MAX_ZOOM, MIN_ZOOM } from '../../src/renderer/src/canvas/board'
import { bindPoint, bounds } from '../../src/renderer/src/canvas/geometry'
import { elementLabel, layerTree, parseBoard, serializeBoard, type El, type Group, type LineEl } from '../../src/renderer/src/canvas/model'
import { elementSvg } from '../../src/renderer/src/canvas/svg'

const rect = (id: string, x: number, y: number, w = 100, h = 100, extra: object = {}): El => ({
  id, type: 'shape', shape: 'rect', x, y, w, h, rotation: 0, opacity: 1, fill: '#fff', stroke: '#000', strokeWidth: 1, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000', align: 'center', ...extra
}) as El
const frame = (id: string, x: number, y: number, w = 400, h = 400, extra: object = {}): El => ({ id, type: 'frame', x, y, w, h, rotation: 0, opacity: 1, fill: '#ffffff', ...extra }) as El
const line = (id: string, extra: object = {}): El => ({ id, type: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, x: 0, y: 0, w: 10, h: 0, rotation: 0, opacity: 1, stroke: '#000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, ...extra }) as El
const right = (id: string) => ({ id, nx: 1, ny: 0.5 }), left = (id: string) => ({ id, nx: 0, ny: 0.5 })

const make = (...els: El[]) => createBoard(serializeBoard(els, '#fff'))
type B = ReturnType<typeof make>
const get = (b: B, id: string) => b.get().elements.find((e) => e.id === id)!
const order = (b: B) => b.get().elements.map((e) => e.id).join('')
const shift = (id: string, dx: number) => (els: El[]) => els.map((e) => (e.id === id ? { ...e, x: e.x + dx } : e))
const file = (...elements: unknown[]) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#fff', elements })

afterEach(() => { vi.useRealTimers() })

describe('board files', () => {
  const all: El[] = [
    frame('f', 0, 0), rect('r', 10, 10, 50, 50, { name: 'Box', groupId: 'g', locked: true }),
    { id: 's', type: 'sticky', x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1, text: 'hi', fontSize: 16, color: '#111111', align: 'left', fill: '#ffe58a' },
    { id: 't', type: 'text', x: 1e9, y: -1e9, w: 1, h: 1, rotation: 45, opacity: 0.5, text: 'x', fontSize: 20, color: '#111111', align: 'right', weight: 600 },
    { id: 'd', type: 'draw', x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1, points: [[0, 0, 0.5], [1, 1, 0.7]], stroke: '#000', strokeWidth: 3 },
    line('l', { a: { x: 60, y: 35 }, b: { x: 200, y: 0 }, x: 60, y: 0, w: 140, h: 35, aBind: right('r') }),
    { id: 'i', type: 'image', x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1, src: 'data:image/png;base64,AA==' },
    { id: 'm', type: 'doc', kind: 'markdown', title: 'Note', content: '# A', x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1 }
  ]
  it('reopens every element type unchanged, with or without a byte order mark', () => {
    const text = serializeBoard(all, 'none', [{ id: 'g', name: 'Folder' }])
    expect(JSON.parse(createBoard(text).serialize())).toEqual(JSON.parse(text))
    expect(parseBoard('\uFEFF' + text).elements).toHaveLength(all.length)
  })
  it('refuses elements that cannot be placed or have lost their content', () => {
    const { points: _, ...noPoints } = all[4] as never as Record<string, unknown>
    const bad = [
      null, 5, [], {}, { ...all[1], type: 'constructor' }, { ...all[1], w: -5 }, { ...all[1], x: '1' }, { ...all[1], id: 7 },
      noPoints, { ...all[4], points: [] }, { ...all[4], points: [[0, null, 1]] }, { ...all[4], points: [null] },
      { ...all[5], a: undefined }, { ...all[5], b: { x: 1 } }, { ...all[6], src: 3 }, { ...all[7], content: null }, { ...all[7], kind: 'exe' }
    ]
    for (const e of bad) expect(() => parseBoard(file(all[0], e)), JSON.stringify(e)).toThrow('damaged element (number 2)')
    for (const text of ['null', '[]', '3', '{"type":"canvas-board","version":1,"elements":{}}']) expect(() => parseBoard(text)).toThrow('This is not a Canvas board file.')
    expect(() => parseBoard(serializeBoard(all, '#fff').slice(0, -40))).toThrow('damaged or incomplete')
  })
  it('replaces damaged styling with defaults so drawing and labels never fail', () => {
    const junk = { name: {}, groupId: 4, locked: 'yes', opacity: 9, fill: {}, stroke: 'url(https://example.com/x#y)', strokeWidth: -4, dash: 'zigzag', radius: null, text: null, fontSize: 0, color: 1, align: 'up', shape: 'blob', title: {}, startArrow: 1 }
    const { elements } = parseBoard(file(...all.map((e) => ({ ...e, ...junk }))))
    expect(elements).toHaveLength(all.length)
    for (const e of elements) {
      expect(typeof elementLabel(e)).toBe('string')
      expect(elementSvg(e)).not.toMatch(/NaN|undefined|\[object|example\.com/)
      expect(e).toMatchObject({ opacity: 1, name: undefined, groupId: undefined, locked: undefined })
    }
    expect(parseBoard(JSON.stringify({ type: 'canvas-board', version: 1, elements: [], background: 'url(https://example.com)' })).background).toBe('#f6f7f9')
  })
  it('keeps fields it does not know', () => {
    expect(JSON.parse(createBoard(file({ ...all[1], later: { a: 1 } })).serialize()).elements[0].later).toEqual({ a: 1 })
  })
  it('makes ids unique and safe, keeping connectors on the first owner', () => {
    const { elements } = parseBoard(file(rect('Some id/1', 0, 0), rect('b', 300, 0), rect('b', 900, 0), rect('__proto__', 0, 0), line('l', { aBind: right('Some id/1'), bBind: left('b') })))
    const l = elements[4] as LineEl
    expect(new Set(elements.map((e) => e.id)).size).toBe(5)
    for (const e of elements) expect(e.id).toMatch(/^[a-z0-9-]{1,64}$/)
    expect([l.aBind!.id, l.bBind!.id]).toEqual([elements[0].id, 'b'])
    expect([l.a, l.b]).toEqual([{ x: 100, y: 50 }, { x: 300, y: 50 }])
  })
  it('drops connections to missing or unsuitable elements', () => {
    const { elements } = parseBoard(file(line('k'), line('l', { aBind: right('gone'), bBind: left('l') }), line('m', { aBind: left('k'), bBind: { id: 'k' } })))
    for (const e of elements as LineEl[]) expect([e.aBind, e.bBind]).toEqual([undefined, undefined])
  })
  it('refuses absurd element counts and thins absurd strokes', () => {
    expect(() => parseBoard(`{"type":"canvas-board","version":1,"elements":[${'0,'.repeat(50_000)}0]}`)).toThrow('up to 50000')
    const points = Array.from({ length: 120_000 }, (_, i) => [i / 120_000, 0, 0.5])
    const [d] = parseBoard(file({ ...all[4], points })).elements
    expect(d.type === 'draw' && d.points.length).toBe(40_000)
  })
})

describe('history', () => {
  it('merges quick edits with one key, and splits them on a pause, a new selection or a save', () => {
    vi.useFakeTimers()
    const b = make(rect('a', 0, 0), rect('b', 0, 0))
    b.select(['a'])
    b.nudge(1, 0); b.nudge(1, 0)
    vi.advanceTimersByTime(1000)
    b.nudge(1, 0)
    b.select(['b'])
    b.nudge(5, 0)
    b.markSaved(b.snapshot())
    b.nudge(5, 0)
    const seen = () => [get(b, 'a').x, get(b, 'b').x]
    const steps = [seen()]
    while (b.get().canUndo) { b.undo(); steps.push(seen()) }
    expect(steps).toEqual([[3, 10], [3, 5], [3, 0], [2, 0], [0, 0]])
    while (b.get().canRedo) b.redo()
    expect(seen()).toEqual([3, 10])
  })
  it('drops redo after a new edit, but not after a gesture that changed nothing', () => {
    const b = make(rect('a', 0, 0))
    b.commit(shift('a', 5)); b.undo()
    b.mark(); b.settle()
    expect(b.get()).toMatchObject({ canUndo: false, canRedo: true })
    b.redo()
    expect(get(b, 'a').x).toBe(5)
    b.undo()
    b.commit(shift('a', 9))
    expect(b.get().canRedo).toBe(false)
  })
  it('does not record or mark dirty when a command changes nothing', () => {
    const b = make(rect('a', 0, 0), rect('b', 0, 200))
    b.select(['b']); b.order('front'); b.ungroup()
    b.select(['a', 'b']); b.align('left')
    expect(b.get().canUndo).toBe(false)
    expect(b.isDirty()).toBe(false)
  })
  it('undoes background changes, merged while a colour is being picked', () => {
    const b = make(rect('a', 0, 0))
    const paint = (background: string) => { b.commit((e) => e, 'background'); b.set({ background }) }
    paint('#fff')
    expect(b.get().canUndo).toBe(false)
    paint('#111'); paint('#222')
    expect(b.get().canUndo).toBe(true)
    expect(b.isDirty()).toBe(true)
    b.undo()
    expect(b.get()).toMatchObject({ background: '#fff', canUndo: false, canRedo: true })
    expect(b.isDirty()).toBe(false)
    b.redo()
    expect(b.get().background).toBe('#222')
  })
  it('undo during a gesture abandons it and ignores the rest of the drag', () => {
    const b = make(rect('a', 0, 0))
    b.commit(shift('a', 1))
    b.commit(shift('a', 1)); b.undo()
    b.mark()
    b.update(shift('a', 50))
    b.undo()
    expect(get(b, 'a').x).toBe(1)
    b.update(shift('a', 70))
    b.update((els) => [...els, rect('ghost', 0, 0)])
    b.settle()
    expect(b.get().elements.map((e) => e.x)).toEqual([1])
    b.redo()
    expect(get(b, 'a').x).toBe(2)
    b.undo(); b.undo()
    expect(get(b, 'a').x).toBe(0)
    expect(b.isDirty()).toBe(false)
    b.mark(); b.update(shift('a', 3)); b.settle()
    expect(get(b, 'a').x).toBe(3)
  })
  it('keeps a command issued during a gesture', () => {
    const b = make(rect('a', 0, 0), rect('b', 0, 0))
    b.mark(); b.update(shift('a', 5))
    b.commit(shift('b', 7))
    b.update(shift('a', 5)); b.settle()
    expect([get(b, 'a').x, get(b, 'b').x]).toEqual([10, 7])
    b.undo(); b.undo()
    expect([get(b, 'a').x, get(b, 'b').x]).toEqual([0, 0])
  })
  it('is clean whenever the content matches what was saved', () => {
    const b = make(rect('a', 0, 0))
    const saving = b.snapshot()
    b.add([rect('b', 0, 0)])
    b.markSaved(saving)
    expect(b.isDirty()).toBe(true)
    b.select(['b']); b.remove()
    expect(b.isDirty()).toBe(false)
  })
  it('forgets erased elements, so nothing stale stays selected', () => {
    const b = make(rect('a', 0, 0), rect('b', 0, 0))
    b.select(['a', 'b']); b.set({ editing: { id: 'a', mode: 'text' } })
    b.mark(); b.update((els) => els.filter((e) => e.id !== 'a')); b.settle()
    expect(b.get()).toMatchObject({ selection: ['b'], editing: null })
  })
  it('caps the history', () => {
    const b = make(rect('a', 0, 0))
    for (let i = 0; i < 250; i++) b.commit(shift('a', 1))
    while (b.get().canUndo) b.undo()
    expect(get(b, 'a').x).toBe(50)
  })
})

describe('arranging', () => {
  it('aligns and distributes groups as one unit', () => {
    const b = make(rect('a', 0, 0), rect('b', 150, 50, 100, 100, { groupId: 'g' }), rect('c', 300, 0, 100, 100, { groupId: 'g' }), rect('d', 900, 0))
    b.select(['a', 'b', 'c', 'd'])
    b.distribute('x')
    expect(['a', 'b', 'c', 'd'].map((id) => get(b, id).x)).toEqual([0, 375, 525, 900])
    b.align('left')
    expect(['a', 'b', 'c', 'd'].map((id) => get(b, id).x)).toEqual([0, 0, 150, 0])
    b.select(['b', 'c'])
    b.align('top')
    expect(get(b, 'b').y).toBe(50)
  })
  it('aligns a frame with its contents, even when both are selected', () => {
    const b = make(rect('a', 0, 0), frame('f', 500, 0), rect('in', 550, 50))
    b.select(['a', 'f', 'in'])
    b.align('left')
    expect([get(b, 'f').x, get(b, 'in').x]).toEqual([0, 50])
  })
  it('keeps connectors glued while aligning and nudging', () => {
    const b = make(rect('a', 0, 0), rect('b', 300, 200), rect('c', 700, 0), line('l', { aBind: right('a'), bBind: left('b') }), line('m', { aBind: right('b'), bBind: left('c') }))
    const check = () => {
      for (const [id, s, e] of [['l', 'a', 'b'], ['m', 'b', 'c']]) {
        const l = get(b, id) as LineEl
        expect([l.aBind?.id, l.bBind?.id]).toEqual([s, e])
        expect([l.a, l.b]).toEqual([bindPoint(get(b, s), l.aBind!), bindPoint(get(b, e), l.bBind!)])
      }
    }
    b.select(['a', 'b', 'l']); b.align('top'); check()
    b.select(['b', 'l', 'm']); b.nudge(10, 5); check()
    expect(get(b, 'b')).toMatchObject({ x: 310, y: 5 })
    b.select(['l']); b.nudge(10, 0)
    expect((get(b, 'l') as LineEl).aBind).toBeUndefined()
  })
  it('moves the free end of a half-connected line with its shape', () => {
    const b = make(rect('a', 0, 0), line('l', { aBind: right('a'), b: { x: 200, y: 0 } }))
    b.select(['a', 'l']); b.nudge(10, 10)
    expect(get(b, 'l')).toMatchObject({ a: { x: 110, y: 60 }, b: { x: 210, y: 10 }, aBind: right('a') })
  })
  it('leaves locked elements where they are', () => {
    const b = make(rect('a', 0, 0), rect('b', 50, 0, 100, 100, { locked: true }), rect('c', 90, 0))
    b.select(['a', 'b', 'c']); b.align('left'); b.nudge(5, 0)
    expect(['a', 'b', 'c'].map((id) => get(b, id).x)).toEqual([5, 50, 5])
  })
  it('orders a frame together with its contents', () => {
    const b = make(frame('f', 0, 0), rect('a', 10, 10), rect('x', 900, 0), rect('y', 900, 0))
    b.select(['f'])
    b.order('front'); expect(order(b)).toBe('xyfa')
    b.order('backward'); expect(order(b)).toBe('xfay')
    b.order('back'); expect(order(b)).toBe('faxy')
    b.order('forward'); expect(order(b)).toBe('xfay')
  })
  it('never sends contents behind their own frame', () => {
    const b = make(rect('x', 900, 0), frame('f', 0, 0), frame('g', 0, 0, 200, 200), rect('a', 10, 10), rect('b', 20, 20))
    b.select(['b'])
    b.order('back'); expect(order(b)).toBe('xfgba')
    b.order('backward'); expect(order(b)).toBe('xfgba')
    b.select(['g'])
    b.order('back'); expect(order(b)).toBe('xfgba')
  })
  it('steps past a whole group instead of landing inside it', () => {
    const b = make(rect('a', 0, 0), rect('b', 0, 0, 9, 9, { groupId: 'g' }), rect('c', 0, 0, 9, 9, { groupId: 'g' }), rect('d', 0, 0))
    b.select(['a'])
    b.order('forward'); expect(order(b)).toBe('bcad')
    b.order('backward'); expect(order(b)).toBe('abcd')
    b.select(['b', 'c'])
    b.order('forward'); expect(order(b)).toBe('adbc')
  })
})

describe('frames', () => {
  it('counts elements by their centre, through nested and rotated frames', () => {
    const b = make(frame('f', 0, 0), frame('g', 300, 0, 180, 180), rect('mostly', 390, 100), rect('barely', 360, 300, 100, 100))
    b.select(['f']); b.nudge(1, 0)
    expect(['g', 'mostly', 'barely'].map((id) => get(b, id).x)).toEqual([301, 391, 360])
    // The corner of the axis-aligned bounds is outside the rotated frame.
    const r = make(frame('f', 0, 0, 400, 400, { rotation: 45 }), rect('corner', -60, -60, 20, 20), rect('tip', 190, -70, 20, 20))
    r.select(['f']); r.nudge(1, 0)
    expect([get(r, 'corner').x, get(r, 'tip').x]).toEqual([-60, 191])
  })
  it('keeps connectors that leave a moving frame', () => {
    const b = make(frame('f', 0, 0), rect('a', 100, 100), rect('b', 450, 100), line('l', { aBind: right('a'), bBind: left('b') }))
    b.select(['f']); b.nudge(10, 0)
    expect(get(b, 'l')).toMatchObject({ aBind: right('a'), bBind: left('b'), a: { x: 210, y: 150 }, b: { x: 450, y: 150 } })
  })
  it('deletes contents but not locked ones', () => {
    const b = make(frame('f', 0, 0), rect('a', 10, 10), rect('k', 20, 20, 50, 50, { locked: true }), rect('x', 900, 0))
    b.select(['f', 'k']); b.remove()
    expect(order(b)).toBe('kx')
    b.undo()
    expect(order(b)).toBe('fakx')
  })
  it('slides a newly drawn frame under what it surrounds, above a larger frame', () => {
    const b = make(rect('x', 900, 0), frame('f', 0, 0, 400, 400), rect('a', 150, 150, 50, 50), rect('b', 200, 200, 50, 50))
    b.add([frame('n', 100, 100, 0, 0)])
    b.update((els) => els.map((e) => (e.id === 'n' ? { ...e, w: 200, h: 200 } : e)))
    b.settle()
    expect(order(b)).toBe('xfnab')
    b.undo()
    expect(order(b)).toBe('xfab')
    b.add([frame('n', 100, 100, 200, 200)])
    expect(order(b)).toBe('xfnab')
  })
})

describe('copies', () => {
  it('duplicates in order and selects the frame, not its contents', () => {
    const b = make(frame('f', 0, 0), rect('a', 10, 10, 50, 50, { groupId: 'g' }), rect('b', 80, 10, 50, 50, { groupId: 'g' }), line('l', { aBind: right('a'), bBind: left('b') }))
    b.select(['f']); b.duplicate()
    const [f2, a2, b2, l2] = b.get().elements.slice(4)
    expect([f2.type, a2.x, b2.x, l2.type]).toEqual(['frame', 30, 100, 'line'])
    expect([(l2 as LineEl).aBind!.id, (l2 as LineEl).bBind!.id]).toEqual([a2.id, b2.id])
    expect(a2.groupId).toBe(b2.groupId)
    expect(a2.groupId).not.toBe('g')
    expect(b.get().selection).toEqual([f2.id])
    b.undo()
    expect(b.get().elements).toHaveLength(4)
  })
  it('releases one group member and connectors to things left behind', () => {
    const b = make(rect('a', 0, 0, 50, 50, { groupId: 'g' }), rect('b', 80, 0, 50, 50, { groupId: 'g' }), line('l', { aBind: right('a'), bBind: left('b') }))
    b.select(['a', 'l']); b.duplicate()
    const [a2, l2] = b.get().elements.slice(3)
    expect(a2.groupId).toBeUndefined()
    expect(l2).toMatchObject({ aBind: { id: a2.id }, bBind: undefined, b: { x: 100, y: 45 } })
  })
  it('steps aside when pasting repeatedly at one point', () => {
    const b = make(rect('a', 0, 0), rect('b', 200, 0))
    b.select(['a', 'b'])
    const text = b.copyText()!
    for (let i = 0; i < 3; i++) expect(b.pasteText(text, { x: 150, y: 50 })).toBe(true)
    expect(b.get().elements.map((e) => [e.x, e.y])).toEqual([[0, 0], [200, 0], [20, 20], [220, 20], [40, 40], [240, 40], [60, 60], [260, 60]])
    expect(new Set(b.get().elements.map((e) => e.id)).size).toBe(8)
  })
  it('pastes into another board, and ignores damaged clipboards', () => {
    const from = make(rect('a', 0, 0), line('l', { aBind: right('a') }), rect('b', 900, 0)), to = make()
    from.select(['a', 'l'])
    expect(to.pasteText(from.copyText()!, { x: 1e7, y: -1e7 })).toBe(true)
    const [a, l] = to.get().elements
    expect((l as LineEl).aBind!.id).toBe(a.id)
    expect(a.x).toBeGreaterThan(9e6)
    for (const bad of ['{"type":"canvas-clipboard"', '{"type":"canvas-clipboard"}', '{"type":"canvas-clipboard","elements":[{}]}'])
      expect(to.pasteText(bad, { x: 0, y: 0 })).toBe(false)
    expect(to.get().elements).toHaveLength(2)
  })
})

describe('selection', () => {
  const b = make(rect('a', 0, 0, 100, 100, { groupId: 'g' }), rect('k', 200, 0, 100, 100, { groupId: 'g', locked: true }), rect('h', 400, 0, 100, 100, { groupId: 'g', hidden: true }), rect('m', 600, 0, 100, 100, { groupId: 'g' }), rect('solo', 0, 900), rect('hid', 0, 900, 10, 10, { hidden: true }), frame('f', -500, -500, 520, 520))
  it('marquee takes whole groups without locked members, and frames only when enclosed', () => {
    b.selectIn({ x: 10, y: 10, w: 10, h: 10 }, ['solo'])
    expect(b.get().selection).toEqual(['solo', 'a', 'h', 'm'])
    b.selectIn({ x: 190, y: 0, w: 350, h: 50 }, [])
    expect(b.get().selection).toEqual([])
    b.selectIn({ x: -500, y: -500, w: 520, h: 520 }, [])
    expect(b.get().selection).toEqual(['a', 'h', 'm', 'f'])
  })
  it('selects everything visible and unlocked', () => {
    b.selectAll()
    expect(b.get().selection).toEqual(['a', 'h', 'm', 'solo', 'f'])
  })
})

describe('camera', () => {
  const view = (b: B, w = 1000, h = 800) => { b.set({ viewport: { w, h } }); return b }
  const shows = (b: B, e: El) => { const v = b.viewBox(), r = bounds(e); return r.x >= v.x && r.y >= v.y && r.x + r.w <= v.x + v.w && r.y + r.h <= v.y + v.h }

  it('stays within the zoom limits and ignores impossible positions', () => {
    const b = view(make())
    b.zoomAt(1e9); expect(b.get().camera.z).toBe(MAX_ZOOM)
    b.zoomAt(0); expect(b.get().camera.z).toBe(MIN_ZOOM)
    const c = b.get().camera
    b.zoomAt(NaN); b.setCamera({ x: Infinity, y: 0, z: 1 })
    expect(b.get().camera).toBe(c)
    b.setCamera({ x: 5e12, y: -5e12, z: 1 })
    expect(b.get().camera).toEqual({ x: 5e12, y: -5e12, z: 1 })
  })
  it('returns to the origin when there is nothing to fit', () => {
    const b = view(make(rect('h', 0, 0, 10, 10, { hidden: true })))
    b.setCamera({ x: 1e6, y: 1e6, z: 3 })
    b.fit()
    expect(b.get().camera).toEqual({ x: -500, y: -400, z: 1 })
  })
  it('fits tiny content, small windows and distant content', () => {
    const tiny = view(make(rect('a', 5, 5, 0, 0)))
    tiny.fit(['a'])
    expect(tiny.get().camera).toEqual({ x: 5 - 125, y: 5 - 100, z: 4 })
    const small = view(make(rect('a', 0, 0)), 150, 120)
    small.fit()
    expect(small.get().camera.z).toBeGreaterThan(0.5)
    expect(shows(small, get(small, 'a'))).toBe(true)
  })
  it('lands on something visible when content is too spread out', () => {
    const b = view(make(rect('a', -1e6, 0), rect('b', 1e6, 0), rect('c', 3e5, 0)))
    b.fit()
    expect(b.get().camera.z).toBe(MIN_ZOOM)
    expect(shows(b, get(b, 'c'))).toBe(true)
    const huge = view(make(rect('a', -1e308, 0, 1e308, 10), rect('b', 1e308, 0)))
    huge.fit()
    expect(Object.values(huge.get().camera).every(Number.isFinite)).toBe(true)
  })
  it('never clamps coordinates', () => {
    const b = make(rect('a', -4e9, 7e9))
    b.select(['a']); b.nudge(-1e10, 1e10)
    expect(get(createBoard(b.serialize()), 'a')).toMatchObject({ x: -1.4e10, y: 1.7e10 })
  })
})

describe('layers', () => {
  const at = (id: string, groupId?: string, extra: object = {}) => rect(id, 0, 0, 100, 100, { groupId, ...extra })
  const board = (groups: Group[], ...els: El[]) => createBoard(serializeBoard(els, '#fff', groups))
  /** The layer tree from bottom to top, such as "a G(b c)". */
  const show = (b: B) => {
    const { elements, groups } = b.get(), tree = layerTree(elements, groups)
    const rows = (folder?: string): string => tree.get(folder)!.map((n) => (n.el ? n.id : `${groups.find((g) => g.id === n.id)!.name}(${rows(n.id)})`)).join(' ')
    return rows()
  }
  const nested = () => board([{ id: 'o', name: 'O' }, { id: 'i', name: 'I', parentId: 'o' }], at('a'), at('b', 'i'), at('c', 'i'), at('d', 'o'), at('e'))
  const undoes = (b: B, from: string, to: string) => {
    expect(show(b)).toBe(to)
    expect(b.isDirty()).toBe(true)
    b.undo(); expect(show(b)).toBe(from)
    expect(b.isDirty()).toBe(false)
    b.redo(); expect(show(b)).toBe(to)
  }

  it('opens files without folders and names the ones only elements mention', () => {
    const old = createBoard(file(at('a', 'g'), at('x'), at('b', 'g')))
    expect(old.get().groups).toMatchObject([{ id: 'g', name: 'Group' }])
    expect(show(old)).toBe('x Group(a b)')
    expect(old.isDirty()).toBe(false)
    expect(make(at('a')).serialize()).not.toContain('groups')
  })
  it('gathers a split folder at its frame, so the frame stays under its contents', () => {
    const b = createBoard(file(frame('f', 0, 0, 400, 400, { groupId: 'g' }), rect('in', 10, 10), rect('z', 900, 0, 9, 9, { groupId: 'g' })))
    expect(show(b)).toBe('Group(f z) in')
  })
  it('repairs damaged folders', () => {
    const open = (groups: unknown, ...els: El[]) => createBoard(JSON.stringify({ type: 'canvas-board', version: 1, elements: els, groups }))
    expect(show(open([{ id: 'x', name: 'X', parentId: 'y' }, { id: 'y', name: 'Y', parentId: 'x' }, { id: 's', name: 'S', parentId: 's' }], at('a', 'x'), at('b', 's')))).toMatch(/^(Y\(X\(a\)\)|X\(a\)) S\(b\)$/)
    expect(show(open([null, 4, { id: 'g', name: 7, parentId: 'gone' }, { id: 'g', name: 'Twice' }, { id: 'empty', name: 'E' }], at('a', 'g')))).toBe('Group(a)')
    expect(show(open('junk', at('a', 'g')))).toBe('Group(a)')
    // A folder may not share an id with an element.
    const b = open([{ id: 'a', name: 'A' }, { id: 'k', name: 'K', parentId: 'a' }], at('a', 'k'), at('b', 'a'))
    expect(show(b)).toBe('A(K(a) b)')
    expect(b.get().groups.some((g) => g.id === 'a')).toBe(false)
    const deep = Array.from({ length: 50_000 }, (_, i) => ({ id: `g${i}`, name: 'D', parentId: i ? `g${i - 1}` : undefined }))
    expect(open(deep, at('a', 'g49999'), at('b', 'g7')).get().groups).toHaveLength(100)
  })
  it('saves and reopens folders', () => {
    const b = nested(), again = createBoard(b.serialize())
    expect(show(again)).toBe('a O(I(b c) d) e')
    expect(again.get().groups).toEqual(b.get().groups)
  })
  it('groups, nests whole folders and gathers members', () => {
    const b = make(at('a'), at('b'), at('c'), at('d'))
    b.select(['a', 'c'])
    const inner = b.group('  Inner ')
    undoes(b, 'a b c d', 'b Inner(a c) d')
    b.markSaved(b.snapshot())
    b.select(['a', 'c', 'd'])
    const outer = b.group({ type: 'click' } as never)
    undoes(b, 'b Inner(a c) d', 'b Group(Inner(a c) d)')
    expect(b.get().groups).toMatchObject([{ id: inner, parentId: outer }, { id: outer, parentId: undefined }])
    expect(b.groupMembers(outer!)).toEqual(['a', 'c', 'd'])
    b.select([])
    expect(b.group()).toBeNull()
  })
  it('groups inside the folder the selection shares', () => {
    const b = nested()
    b.select(['c', 'd']); b.group('N')
    undoes(b, 'a O(I(b c) d) e', 'a O(I(b) N(c d)) e')
    b.undo(); b.select(['b', 'e']); b.group('N')
    expect(show(b)).toBe('a O(I(c) d) N(b e)')
  })
  it('ungroups one level, or the folder around a single element', () => {
    const b = nested()
    b.select(b.expandGroups(['b'])); b.ungroup()
    undoes(b, 'a O(I(b c) d) e', 'a I(b c) d e')
    b.undo(); b.select(['b']); b.ungroup()
    expect(show(b)).toBe('a O(b c d) e')
  })
  it('treats a folder with a locked member as whole', () => {
    const b = board([{ id: 'g', name: 'G' }], at('a', 'g'), at('k', 'g', { locked: true }), at('b'))
    b.select([...b.expandGroups(['a']), 'b'])
    expect(b.get().selection).toEqual(['a', 'b'])
    b.group('N')
    expect(show(b)).toBe('N(G(a k) b)')
  })
  it('renames folders', () => {
    const b = nested()
    b.renameGroup('i', ' Icons ')
    undoes(b, 'a O(I(b c) d) e', 'a O(Icons(b c) d) e')
    b.markSaved(b.snapshot())
    b.renameGroup('i', 'Icons'); b.renameGroup('i', '  '); b.renameGroup('gone', 'x')
    expect(b.isDirty()).toBe(false)
  })
  it('locks and hides elements and whole folders in one step', () => {
    const b = nested()
    b.setFlag(['o', 'e'], 'hidden', true)
    expect(b.get().elements.filter((e) => e.hidden).map((e) => e.id)).toEqual(['b', 'c', 'd', 'e'])
    b.setFlag(['i'], 'hidden', false); b.setFlag(['i'], 'hidden', false)
    expect(b.get().elements.filter((e) => e.hidden).map((e) => e.id)).toEqual(['d', 'e'])
    b.undo(); b.undo()
    expect(b.isDirty()).toBe(false)
  })
  it('selects through the outermost folder', () => {
    const b = nested()
    expect(b.expandGroups(['b'])).toEqual(['b', 'c', 'd'])
  })
  it('moves rows directly beneath the given one', () => {
    const cases: [string[], string | null, string | null, string][] = [
      [['a'], null, null, 'O(I(b c) d) e a'],
      [['e'], null, 'a', 'e a O(I(b c) d)'],
      [['a'], 'o', null, 'O(I(b c) d a) e'],
      [['a'], 'i', 'c', 'O(I(b a c) d) e'],
      [['e', 'a'], 'o', 'i', 'O(a e I(b c) d)'],
      [['i'], null, 'a', 'I(b c) a O(d) e'],
      [['i', 'b'], null, null, 'a O(d) e I(b c)'],
      [['b', 'c'], 'o', null, 'a O(d b c) e'],
      // Dropped on itself, or under a row that is moving too.
      [['d', 'i'], 'o', 'i', 'a O(I(b c) d) e'],
      // The row above belongs to an open folder.
      [['e'], null, 'b', 'a e O(I(b c) d)'],
      // Not possible: into itself, into its own child, or next to something that is not there.
      [['o'], 'o', null, 'a O(I(b c) d) e'],
      [['o'], 'i', null, 'a O(I(b c) d) e'],
      [['a'], 'gone', null, 'a O(I(b c) d) e'],
      [['a'], 'o', 'e', 'a O(I(b c) d) e'],
      [['a'], null, 'gone', 'a O(I(b c) d) e'],
      [['gone'], null, null, 'a O(I(b c) d) e']
    ]
    for (const [ids, groupId, before, to] of cases) {
      const b = nested()
      b.moveInLayers(ids, { groupId, before })
      expect(show(b), JSON.stringify([ids, groupId, before])).toBe(to)
      if (to === 'a O(I(b c) d) e') expect(b.isDirty()).toBe(false)
      else undoes(b, 'a O(I(b c) d) e', to)
    }
  })
  it('removes folders that become empty, and brings them back on undo', () => {
    const b = nested()
    b.select(['b', 'c']); b.remove()
    undoes(b, 'a O(I(b c) d) e', 'a O(d) e')
    b.mark(); b.update((els) => els.filter((e) => e.id !== 'd')); b.settle()
    expect(b.get().groups).toEqual([])
  })
  it('copies whole folders with names and nesting, and nothing of partial ones', () => {
    const b = nested()
    b.select(['b', 'c', 'd']); b.duplicate()
    expect(show(b).replace(/[0-9a-f-]{12}/g, '*')).toBe('a O(I(b c) d) e O(I(* *) *)')
    expect(new Set(b.get().groups.map((g) => g.id)).size).toBe(4)
    b.undo()
    expect(b.isDirty()).toBe(false)
    b.select(['b', 'c', 'e'])
    const to = nested()
    to.pasteText(b.copyText()!, { x: 900, y: 900 })
    expect(show(to).replace(/[0-9a-f-]{12}/g, '*')).toBe('a O(I(b c) d) e I(* *) *')
    // Dragging a copy adds the clones through a gesture.
    const drag = nested()
    drag.mark(); const copies = drag.cloneElements(drag.get().elements.slice(1, 4), 0, 0)
    drag.update((els) => [...els, ...copies]); drag.settle()
    expect(show(drag).replace(/[0-9a-f-]{12}/g, '*')).toBe('a O(I(b c) d) e O(I(* *) *)')
  })
  it('restacks within a folder and never splits one', () => {
    const b = nested()
    b.select(['b']); b.order('front'); expect(show(b)).toBe('a O(I(c b) d) e')
    b.order('forward'); expect(show(b)).toBe('a O(I(c b) d) e')
    b.select(['b', 'c']); b.order('forward'); expect(show(b)).toBe('a O(d I(c b)) e')
    b.select(['a']); b.order('forward'); expect(show(b)).toBe('O(d I(c b)) a e')
    b.select(['b', 'c', 'd']); b.order('front'); expect(show(b)).toBe('a e O(d I(c b))')
  })
  it('brings a folder of frame contents along with the frame', () => {
    const b = board([{ id: 'g', name: 'G' }], frame('f', 0, 0), at('a', 'g'), at('b', 'g'), rect('x', 900, 0))
    b.select(['f']); b.order('front')
    expect(show(b)).toBe('x f G(a b)')
    b.select(['a', 'b']); b.order('back')
    expect(show(b)).toBe('x f G(a b)')
  })
  it('puts a frame drawn around folder members into the folder', () => {
    const b = board([{ id: 'g', name: 'G' }], rect('a', 900, 0, 50, 50, { groupId: 'g' }), rect('b', 20, 20, 50, 50, { groupId: 'g' }))
    b.add([frame('n', 0, 0, 0, 0)])
    b.update((els) => els.map((e) => (e.id === 'n' ? { ...e, w: 100, h: 100 } : e)))
    b.settle()
    expect(show(b)).toBe('G(a n b)')
  })
  it('aligns nested folders and loose elements as units', () => {
    const b = board([{ id: 'o', name: 'O' }, { id: 'i', name: 'I', parentId: 'o' }], rect('a', 50, 0), rect('b', 200, 0, 50, 50, { groupId: 'i' }), rect('c', 300, 0, 50, 50, { groupId: 'i' }), rect('d', 400, 0, 50, 50, { groupId: 'o' }))
    b.select(['a', 'b', 'c', 'd']); b.align('left')
    expect(b.get().elements.map((e) => e.x)).toEqual([50, 50, 150, 250])
    b.select(['b', 'c', 'd']); b.align('left')
    expect(b.get().elements.map((e) => e.x)).toEqual([50, 50, 150, 250])
  })
  it('keeps the tree sound through random edits, undo and reopening', () => {
    let seed = 7
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const sound = (b: B) => {
      const { elements, groups } = b.get(), byId = new Map(groups.map((g) => [g.id, g]))
      expect(new Set([...elements, ...groups].map((x) => x.id)).size).toBe(elements.length + groups.length)
      for (const g of groups) {
        let up: Group | undefined = g, steps = 0
        while (up?.parentId) { up = byId.get(up.parentId); expect(up && ++steps < 200).toBe(true) }
        const where = b.groupMembers(g.id).map((id) => elements.findIndex((e) => e.id === id))
        expect(where.length).toBeGreaterThan(0)
        expect(where.at(-1)! - where[0]).toBe(where.length - 1)
      }
    }
    for (let round = 0; round < 25; round++) {
      const b = make(...Array.from({ length: 12 }, (_, i) => (i % 5 ? rect(`e${i}`, rnd(600), rnd(600), 50, 50, rnd(6) ? {} : { locked: true }) : frame(`e${i}`, rnd(400), rnd(400), 200, 200))))
      const states = [b.serialize()]
      for (let step = 0; step < 40; step++) {
        const { elements, groups } = b.get(), rows = [...elements, ...groups].map((x) => x.id), any = () => rows[rnd(rows.length)]
        if (!rows.length) break
        const picked = elements.filter(() => !rnd(3)).map((e) => e.id)
        b.select(rnd(2) ? picked : b.expandGroups(picked))
        const was = b.serialize()
        ;[
          () => b.group(), () => b.group(), () => b.ungroup(), () => b.order((['front', 'back', 'forward', 'backward'] as const)[rnd(4)]),
          () => b.moveInLayers([any(), any()], { groupId: rnd(3) && groups.length ? groups[rnd(groups.length)].id : null, before: rnd(2) ? any() : null }),
          () => { if (elements.length < 40) b.duplicate() }, () => { if (!rnd(4)) b.remove() }, () => b.setFlag([any()], 'locked', !!rnd(2)), () => b.add([frame(`n${round}-${step}`, rnd(400), rnd(400), 200, 200)])
        ][rnd(9)]()
        sound(b)
        if (b.serialize() !== was) states.push(b.serialize())
      }
      expect(JSON.parse(createBoard(b.serialize()).serialize())).toEqual(JSON.parse(b.serialize()))
      const back = [b.serialize()]
      while (b.get().canUndo) { b.undo(); back.push(b.serialize()) }
      expect(back).toEqual(states.reverse())
      expect(b.isDirty()).toBe(false)
    }
  })
})

it('stays responsive with 5,000 elements', () => {
  const els: El[] = []
  for (let i = 0; i < 5000; i++) {
    const x = (i % 100) * 150, y = Math.floor(i / 100) * 150
    if (i % 100 === 0) els.push(frame(`e${i}`, x, y, 1000, 140))
    else if (i % 10 === 5) els.push(line(`e${i}`, { aBind: right(`e${i - 1}`), bBind: left(`e${i - 2}`) }))
    else els.push(rect(`e${i}`, x, y, 100, 100, i % 7 ? {} : { groupId: `g${i % 50}` }))
  }
  // Processor time, so a busy machine does not fail the test.
  const time = (fn: () => void) => { const t = process.cpuUsage(); fn(); return process.cpuUsage(t).user / 1000 }
  const text = serializeBoard(els, '#fff')
  let b!: B
  const took: Record<string, number> = { open: time(() => { b = createBoard(text) }) }
  b.set({ viewport: { w: 1000, h: 800 } })
  took.selectAll = time(() => b.selectAll())
  took.fit = time(() => b.fit(b.get().selection))
  took.marquee = time(() => b.selectIn({ x: 0, y: 0, w: 20_000, h: 20_000 }, []))
  took.nudge = time(() => b.nudge(1, 1))
  took.align = time(() => b.align('top'))
  took.distribute = time(() => b.distribute('x'))
  took.back = time(() => { b.select(['e4999']); b.order('back') })
  b.selectAll()
  took.backward = time(() => b.order('backward'))
  took.group = time(() => b.group())
  took.moveInLayers = time(() => b.moveInLayers(['e4999', 'e10'], { groupId: b.get().groups[0].id, before: null }))
  took.setFlag = time(() => b.setFlag(b.get().selection, 'hidden', true))
  took.gesture = time(() => { b.mark(); b.update((els) => els.map((e) => ({ ...e }))); b.settle() })
  took.duplicate = time(() => b.duplicate())
  took.undo = time(() => b.undo())
  took.dirty = time(() => { b.isDirty() })
  if (process.env.TIMINGS) console.log(took)
  // Generous: this catches quadratic work, it does not measure the machine.
  for (const [name, ms] of Object.entries(took)) expect(ms, name).toBeLessThan(400)
})
