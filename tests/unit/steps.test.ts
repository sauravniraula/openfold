import { describe, expect, it, vi } from 'vitest'
import { createBoard, withFrameContents } from '../../src/renderer/src/canvas/board'
import { follow } from '../../src/renderer/src/canvas/follow'
import { bounds, center, lineWith, translate } from '../../src/renderer/src/canvas/geometry'
import { alike, type Layers } from '../../src/renderer/src/canvas/links'
import { serializeBoard, type El, type Group } from '../../src/renderer/src/canvas/model'
import { stepsFrom } from '../../src/renderer/src/canvas/steps'

// How many elements it is given tells what a step costs.
vi.mock('../../src/renderer/src/canvas/follow', async (load) => {
  const real = await load<typeof import('../../src/renderer/src/canvas/follow')>()
  return { ...real, follow: vi.fn(real.follow) }
})
const LAYOUT = { direction: 'vertical', gap: 10, padding: [10, 10, 10, 10], align: 'start', distribute: 'start', width: 'hug', height: 'hug' }
const rect = (id: string, x: number, y: number, extra: object = {}): El => ({
  id, type: 'shape', shape: 'rect', x, y, w: 40, h: 20, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#000000', strokeWidth: 1, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000000', align: 'center', ...extra
}) as El
const frame = (id: string, x: number, y: number, extra: object = {}): El => ({ id, type: 'frame', x, y, w: 160, h: 120, rotation: 0, opacity: 1, fill: '#ffffff', ...extra }) as El
const line = (id: string, a: string, b?: string): El => ({ id, type: 'line', x: 0, y: 0, w: 50, h: 50, rotation: 0, opacity: 1, stroke: '#000000', strokeWidth: 1, dash: 'solid', a: { x: 0, y: 0 }, b: { x: 50, y: 50 }, startArrow: false, endArrow: true, aBind: { id: a, nx: 1, ny: 0.5 }, ...(b ? { bBind: { id: b, nx: 0, ny: 0.5 } } : {}) }) as El
const open = (els: El[], groups: Group[] = []) => createBoard(serializeBoard(els, '#fff', groups))
type B = ReturnType<typeof open>

/** Numbers that are the same every time. */
function numbers(seed: number) {
  const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const upTo = (n: number) => Math.floor(next() * n)
  return { next, upTo, one: <T>(list: T[]) => list[upTo(list.length)] }
}
/** A board on which folders, frames with and without auto layout, components in components, instances and connectors meet at random. */
function anyBoard({ next, upTo, one }: ReturnType<typeof numbers>): B {
  const els: El[] = []
  for (let i = 0; i < 26; i++) {
    const x = upTo(1200), y = upTo(900), kind = next(), extra = { ...(next() < 0.08 ? { rotation: 30 } : {}), ...(next() < 0.05 ? { hidden: true } : {}) }
    if (kind < 0.25) els.push(frame(`e${i}`, x, y, { ...extra, ...(next() < 0.5 ? { layout: { ...LAYOUT, direction: one(['vertical', 'horizontal']), width: one(['hug', 'fixed']), height: one(['hug', 'fixed']) } } : {}) }))
    else els.push(rect(`e${i}`, x, y, extra))
  }
  for (let i = 0; i < 5; i++) els.push(line(`l${i}`, `e${upTo(26)}`, next() < 0.8 ? `e${upTo(26)}` : undefined))
  const b = open(els)
  const some = () => { const e = one(b.get().elements); b.select(b.expandGroups([e.id, ...(next() < 0.7 ? [one(b.get().elements).id] : [])])) }
  for (let i = 0; i < 22 && b.get().elements.length < 150; i++) {
    some()
    const what = next()
    if (what < 0.25) b.group()
    else if (what < 0.5) b.createComponent()
    else if (what < 0.75) b.duplicate(100 + upTo(300))
    else if (what < 0.85) b.autoLayout()
    else if (what < 0.88) b.patch(b.get().selection.slice(0, 1), (e) => ({ ...e, fill: '#ff0000', opacity: 0.5 }) as El)
    else if (what < 0.92) b.patch(b.get().selection.slice(0, 1), (e) => ({ ...e, locked: true }) as El)
    else {
      // Drops something on a frame.
      const f = one(b.get().elements.filter((e) => e.type === 'frame')), ids = withFrameContents(b.get().elements, b.editable()), from = b.selected()[0]
      if (f && from) { const c = center(bounds(f)), d = center(bounds(from)); b.commit((all) => all.map((e) => (ids.has(e.id) ? translate(e, c.x - d.x, c.y - d.y, ids) : e))) }
    }
  }
  return b
}
/** A step of dragging the selection, as the canvas makes it. */
function moved(els: El[], held: Set<string>, dx: number, dy: number): El[] {
  const still = (e: El) => e.type === 'line' && [e.aBind, e.bBind].some((b) => b && held.has(b.id)) && [e.aBind, e.bBind].some((b) => b && !held.has(b.id))
  return els.map((e) => (held.has(e.id) && !still(e) ? translate(e, dx, dy, held) : e))
}
const byId = (groups: Group[]) => groups.toSorted((a, b) => (a.id < b.id ? -1 : 1))
const differs = (a: El[], b: El[]) => a.flatMap((e, i) => (alike(e, b[i]) ? [] : [[e, b[i]]]))

describe('steps of a drag', () => {
  const rounds = Number(process.env.STEP_ROUNDS ?? 150)
  it('come to the same as going through the whole board', { timeout: 600_000 }, () => {
    let short = 0, long = 0
    for (let seed = 1; seed <= rounds; seed++) {
      const n = numbers(seed), b = anyBoard(n), base: Layers = { elements: b.get().elements, groups: b.get().groups }, step = stepsFrom(base)
      for (let drag = 0; drag < 8; drag++) {
        const ids = [n.one(base.elements).id, ...(n.next() < 0.3 ? [n.one(base.elements).id] : [])]
        b.select(n.next() < 0.7 ? b.expandGroups(ids) : ids)
        const held = withFrameContents(base.elements, b.editable()), resizes = n.next() < 0.25
        if (!held.size) continue
        let now = base.elements
        for (let k = 0; k < 5; k++) {
          const f = n.one(base.elements.filter((e) => e.type === 'frame')), first = base.elements.find((e) => held.has(e.id))!
          const d = f && n.next() < 0.5 ? { x: center(f).x - center(first).x + n.upTo(20), y: center(f).y - center(first).y + n.upTo(40) } : { x: n.upTo(300) - 150, y: n.upTo(300) - 150 }
          const one = b.selected()[0]
          const elements = !resizes ? moved(base.elements, held, d.x, d.y) : base.elements.map((e) => (e !== one ? e : e.type === 'line' ? { ...lineWith(e, e.a, { x: e.b.x + d.x, y: e.b.y + d.y }), bBind: undefined } : { ...e, w: e.w + Math.abs(d.x), h: e.h + Math.abs(d.y) }))
          const how = { live: true, held: resizes ? undefined : held, now }
          const whole = follow(base, { elements, groups: base.groups }, how), fast = step(elements, how)
          now = whole.elements
          if (!fast) { long++; continue }
          short++
          const where = `seed ${seed}, drag ${drag}, step ${k}`
          expect(fast.map((e) => e.id), where).toEqual(whole.elements.map((e) => e.id))
          expect(byId(whole.groups), where).toEqual(byId(base.groups))
          expect(differs(fast, whole.elements), where).toEqual([])
        }
      }
    }
    // The point is that few steps need the whole board, although so many things meet here.
    expect(short / (short + long)).toBeGreaterThan(0.5)
    if (process.env.STEP_ROUNDS) console.log({ short, long })
  })

  /** 3,000 elements far away, half of them in folders. */
  const crowd = () => Array.from({ length: 3000 }, (_, i) => rect(`far-${i}`, 5000 + (i % 60) * 60, Math.floor(i / 60) * 40, i % 2 ? { groupId: `g${Math.floor(i / 20)}` } : {}))
  const get = (b: B, id: string) => b.get().elements.find((e) => e.id === id)!
  /** Drags elements, and returns how many elements each step after the first looked at. */
  function drag(b: B, ids: string[], ...by: [number, number][]) {
    const held = withFrameContents(b.get().elements, ids), before = b.get().elements, looked: number[] = []
    b.mark()
    for (const [x, y] of [[4, 4], ...by]) {
      vi.mocked(follow).mockClear()
      b.update(() => moved(before, held, x, y), held)
      looked.push(vi.mocked(follow).mock.calls.reduce((n, [, next]) => n + next.elements.length, 0))
    }
    return { looked: looked.slice(1), before }
  }

  it('look at nothing else when something is dragged on its own, or a folder or an instance as a whole', () => {
    const b = open([rect('a', 0, 0), rect('b', 0, 60), rect('c', 300, 0), ...crowd()])
    b.select(['a', 'b'])
    const main = b.createComponent()!
    b.duplicate(100)
    const copy = b.get().selection, start = b.serialize()
    for (const ids of [['c'], copy, b.groupMembers(main), b.groupMembers('g3')]) {
      const { looked, before } = drag(b, ids, [20, 10], [35, 5])
      expect(looked).toEqual([0, 0])
      expect(b.get().elements.filter((e, i) => e !== before[i]).map((e) => e.id).sort()).toEqual([...ids].sort())
      b.settle()
      // One step to undo, and nothing left behind.
      b.undo()
      expect(b.serialize()).toBe(start)
    }
  })
  it('look at the instances when a part of their component is dragged, which follow live', () => {
    const b = open([rect('a', 0, 0), rect('b', 0, 60), ...crowd()])
    b.select(['a', 'b'])
    b.createComponent()
    b.duplicate(100)
    const part = b.get().elements.find((e) => e.source === 'b')!
    const { looked } = drag(b, ['b'], [20, 10], [35, 5])
    expect(looked).toEqual([4, 4])
    expect(get(b, part.id)).toMatchObject({ x: part.x + 35, y: part.y + 5 })
    b.settle()
    expect(get(b, part.id)).toMatchObject({ x: part.x + 35, y: part.y + 5 })
    b.undo()
    expect(get(b, part.id)).toEqual(part)
  })
  it('look at one frame when a child changes places in it, and at the lines glued to it', () => {
    const b = open([frame('f', 0, 0, { layout: LAYOUT }), ...['a', 'b', 'c'].map((id, i) => rect(id, 10, 10 + i * 30, { frameId: 'f' })), rect('d', 300, 0), line('l', 'b', 'd'), ...crowd()])
    const order = () => b.get().elements.filter((e) => e.frameId === 'f').map((e) => e.id)
    const { looked, before } = drag(b, ['a'], [0, 10], [0, 45])
    expect(Math.max(...looked)).toBeLessThan(10)
    expect(order()).toEqual(['b', 'a', 'c'])
    expect(get(b, 'b').y).toBe(10)
    expect(get(b, 'l')).toMatchObject({ a: { x: 50, y: 20 } })
    b.putBack(before); b.settle()
    expect(order()).toEqual(['a', 'b', 'c'])
    expect(b.isDirty()).toBe(false)
  })
  it('show named colours as the frame underneath has them', () => {
    const b = open([frame('dark', 0, 0, { theme: 'dark' }), rect('a', 400, 0), ...crowd()])
    const ink = b.addColor('#111111')
    b.setColors([{ ...b.get().colors[0], dark: '#eeeeee' }])
    b.patch(['a'], (e) => ({ ...e, fill: '#111111', refs: { fill: ink } }) as El)
    const { looked } = drag(b, ['a'], [-350, 20])
    expect(looked).toEqual([0])
    expect(get(b, 'a')).toMatchObject({ x: 50, fill: '#eeeeee' })
    b.settle()
    expect(get(b, 'a')).toMatchObject({ x: 50, fill: '#eeeeee' })
  })
})
