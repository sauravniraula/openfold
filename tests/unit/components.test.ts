import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { canHold, instanceAt, roleOf, sizedFrame } from '../../src/renderer/src/canvas/components'
import { follow } from '../../src/renderer/src/canvas/follow'
import { groupPaths, serializeBoard, type El, type Group, type LineEl } from '../../src/renderer/src/canvas/model'

const rect = (id: string, x: number, y: number, extra: object = {}): El => ({
  id, type: 'shape', shape: 'rect', x, y, w: 100, h: 40, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#000000', strokeWidth: 1, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000000', align: 'center', ...extra
}) as El
const frame = (id: string, x: number, y: number, extra: object = {}): El => ({ id, type: 'frame', x, y, w: 200, h: 200, rotation: 0, opacity: 1, fill: '#ffffff', ...extra }) as El
const LAYOUT = { direction: 'vertical', gap: 10, padding: [10, 10, 10, 10], align: 'start', distribute: 'start', width: 'hug', height: 'hug' }
const open = (els: El[], groups: Group[] = []) => createBoard(serializeBoard(els, '#fff', groups))
type B = ReturnType<typeof open>
const get = (b: B, id: string) => b.get().elements.find((e) => e.id === id)!
const set = (b: B, id: string, p: object) => b.patch([id], (e) => ({ ...e, ...p }) as El)
const parts = (b: B, instance: string) => b.groupMembers(instance).map((id) => get(b, id))
/** The part of an instance that copies an element. */
const part = (b: B, instance: string, source: string) => parts(b, instance).find((e) => e.source === source)!
const role = (b: B, id: string) => roleOf(b.get().groups, b.get().groups.find((g) => g.id === id)!)
/** Makes a component from elements, and an instance of it 500 to the right. */
function component(b: B, ...ids: string[]) {
  b.select(ids)
  const main = b.createComponent()!
  return { main, copy: () => copyOf(b, main) }
}
function copyOf(b: B, folder: string) {
  const old = new Set(b.get().groups.map((g) => g.id))
  b.select(b.groupMembers(folder)); b.duplicate(500)
  return b.get().groups.find((g) => !old.has(g.id) && !(g.parentId && !old.has(g.parentId)))!.id
}
const pair = () => { const b = open([rect('a', 0, 0), rect('b', 0, 60)]), { main, copy } = component(b, 'a', 'b'); return { b, main, one: copy() } }

/** Everything that has to be true of every board. */
function sound(b: B) {
  const { elements, groups } = b.get(), again = follow({ elements, groups }, { elements: [...elements], groups: [...groups] })
  again.elements.forEach((e, i) => expect(e).toBe(elements[i]))
  const path = groupPaths(groups), inside = instanceAt(groups), byId = new Map(groups.map((g) => [g.id, g]))
  for (const g of groups) if (g.instance) {
    expect(byId.get(g.instance)?.component).toBe(true)
    // No component is in itself.
    expect(path(g.id)).not.toContain(g.instance)
    expect(parts(b, g.id).map((e) => e.source)).toEqual(b.groupMembers(g.instance))
  }
  for (const e of elements) expect(!!e.source).toBe(!!inside(e.groupId))
  expect(JSON.parse(createBoard(b.serialize()).serialize())).toEqual(JSON.parse(b.serialize()))
}

describe('main components and instances', () => {
  it('turns a selection into a component, a whole folder as it is, and its copies into instances', () => {
    const { b, main, one } = pair()
    expect([role(b, main), role(b, one)]).toEqual(['component', 'instance'])
    expect(parts(b, one).map((e) => [e.source, e.x, e.y])).toEqual([['a', 500, 500], ['b', 500, 560]])
    sound(b)
    const c = open([rect('a', 0, 0, { groupId: 'g' }), rect('b', 0, 60, { groupId: 'g' })], [{ id: 'g', name: 'Card' }])
    c.select(['a', 'b'])
    expect(c.createComponent()).toBe('g')
    expect(c.get().groups).toEqual([expect.objectContaining({ id: 'g', name: 'Card', component: true })])
    c.undo()
    expect(c.isDirty()).toBe(false)
  })
  it('follows every change to the main component, as part of the same undo step', () => {
    const { b, main, one } = pair()
    const two = copyOf(b, one), was = b.serialize()
    expect(role(b, two)).toBe('instance')
    set(b, 'a', { fill: '#ff0000', w: 150, rotation: 20 })
    for (const i of [one, two]) expect(part(b, i, 'a')).toMatchObject({ fill: '#ff0000', w: 150, rotation: 20 })
    b.undo()
    expect(b.serialize()).toBe(was)
    set(b, 'b', { y: 100 })
    expect(part(b, one, 'b').y).toBe(600)
    // Adding, restacking and removing.
    b.add([rect('n', 0, 200)])
    b.moveInLayers(['n'], { groupId: main, before: 'b' })
    expect(parts(b, two).map((e) => e.source)).toEqual(['a', 'n', 'b'])
    expect(part(b, one, 'n')).toMatchObject({ x: 500, y: 700 })
    b.select(['a']); b.remove()
    expect(parts(b, one).map((e) => e.source)).toEqual(['n', 'b'])
    b.renameGroup(main, 'Button')
    expect(b.get().groups.find((g) => g.id === one)!.name).toBe('Button')
    sound(b)
  })
  it('stays where it is when the main component moves, and moves on its own', () => {
    const { b, main, one } = pair()
    b.select(b.groupMembers(main)); b.nudge(-300, 7)
    expect(part(b, one, 'a')).toMatchObject({ x: 500, y: 500 })
    b.select(b.groupMembers(one)); b.nudge(10, 20)
    expect(part(b, one, 'b')).toMatchObject({ x: 510, y: 580 })
    expect(get(b, 'a')).toMatchObject({ x: -300, y: 7 })
    b.selectAll(); b.nudge(1, 1)
    expect([get(b, 'a').x, part(b, one, 'a').x]).toEqual([-299, 511])
    set(b, 'a', { x: -289 })
    expect(part(b, one, 'a').x).toBe(521)
    sound(b)
  })
  it('keeps overrides through later changes, and drops them when asked', () => {
    const { b, one } = pair(), a = part(b, one, 'a').id
    set(b, a, { fill: '#00ff00', stroke: '#112233' })
    expect(get(b, a).overrides).toEqual(['fill', 'stroke'])
    set(b, 'a', { fill: '#ff0000', strokeWidth: 9 })
    expect(get(b, a)).toMatchObject({ fill: '#00ff00', stroke: '#112233', strokeWidth: 9 })
    const again = copyOf(b, one)
    expect(part(b, again, 'a')).toMatchObject({ fill: '#00ff00', overrides: ['fill', 'stroke'] })
    b.select([a]); b.resetOverrides()
    expect(get(b, a)).toMatchObject({ fill: '#ff0000', stroke: '#000000' })
    expect(get(b, a).overrides).toBeUndefined()
    b.undo()
    expect(get(b, a)).toMatchObject({ fill: '#00ff00' })
    // The same colour as the main component is no override.
    set(b, a, { fill: '#ff0000' })
    expect(get(b, a).overrides).toEqual(['stroke'])
    sound(b)
  })
  it('gives parts back the place, size and folder they have in the main component', () => {
    const { b, main, one } = pair(), a = part(b, one, 'a').id, was = b.get()
    set(b, a, { x: 900, w: 300, rotation: 40 })
    b.moveInLayers([a], { groupId: null, before: null })
    b.moveInLayers([a], { groupId: main, before: null })
    b.select([a]); b.group(); b.turn(); b.toPath()
    expect(b.get().elements).toBe(was.elements)
    b.add([rect('n', 0, 900)])
    b.moveInLayers(['n'], { groupId: one, before: null })
    expect(get(b, 'n').groupId).toBeUndefined()
    sound(b)
  })
  it('hides a deleted part, and deletes a whole instance', () => {
    const { b, main, one } = pair(), a = part(b, one, 'a').id
    b.select([a]); b.remove()
    expect(get(b, a)).toMatchObject({ hidden: true, overrides: ['hidden'] })
    b.select([a]); b.resetOverrides()
    expect(get(b, a).hidden).toBeUndefined()
    b.select(b.groupMembers(one)); b.remove()
    expect(b.get().groups.map((g) => g.id)).toEqual([main])
    sound(b)
  })
  it('does not take the lock or a hidden main component over', () => {
    const { b, main, one } = pair()
    b.setFlag([main], 'locked', true); b.setFlag([main], 'hidden', true)
    expect(parts(b, one).some((e) => e.locked || e.hidden)).toBe(false)
    b.setFlag([one], 'locked', true)
    expect(parts(b, one).every((e) => e.locked)).toBe(true)
    b.setFlag([main], 'hidden', false); b.setFlag(['a'], 'hidden', true)
    expect(parts(b, one).map((e) => !!e.hidden)).toEqual([true, false])
    sound(b)
  })
  it('glues connectors in an instance to its own parts', () => {
    const bind = (id: string) => ({ id, nx: 0.5, ny: 0.5 })
    const b = open([rect('a', 0, 0), rect('b', 0, 200), rect('z', -400, 0), ...['ab', 'az'].map((k) => ({ id: `l${k}`, type: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1, stroke: '#000', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, aBind: bind(k[0]), bBind: bind(k[1]) }) as El)])
    const { copy } = component(b, 'a', 'b', 'lab', 'laz'), one = copy(), l = part(b, one, 'lab') as LineEl, loose = part(b, one, 'laz') as LineEl
    expect([l.aBind!.id, l.bBind!.id]).toEqual([part(b, one, 'a').id, part(b, one, 'b').id])
    expect([loose.aBind!.id, loose.bBind]).toEqual([part(b, one, 'a').id, undefined])
    set(b, 'b', { x: 60 })
    expect((part(b, one, 'lab') as LineEl).b).toEqual({ x: 610, y: 720 })
    sound(b)
  })
  it('survives the loss of the main component as ordinary elements, and undo brings the link back', () => {
    const { b, main, one } = pair(), look = parts(b, one).map(({ x, y }) => [x, y])
    set(b, part(b, one, 'a').id, { fill: '#00ff00' })
    for (const lose of [() => { b.select(b.groupMembers(main)); b.remove() }, () => { b.select(b.groupMembers(main)); b.ungroup() }]) {
      lose()
      expect(parts(b, one).map(({ x, y }) => [x, y])).toEqual(look)
      expect(parts(b, one)[0]).toMatchObject({ fill: '#00ff00' })
      expect(parts(b, one)[0].source).toBeUndefined()
      expect(role(b, one)).toBeUndefined()
      sound(b)
      b.undo()
      expect(role(b, one)).toBe('instance')
    }
  })
  it('detaches', () => {
    const { b, one } = pair(), a = part(b, one, 'a').id
    b.select(b.groupMembers(one)); b.detach()
    set(b, 'a', { fill: '#ff0000' })
    expect(get(b, a)).toMatchObject({ fill: '#ffffff' })
    set(b, a, { x: 0 })
    expect(get(b, a).x).toBe(0)
    sound(b)
  })
  it('follows live while something is dragged, and starts over with every step', () => {
    const { b, one } = pair(), before = b.get().elements, count = before.length
    b.mark()
    for (const d of [10, 50, 90]) b.update(() => before.map((e) => (e.id === 'b' ? { ...e, x: d } : e)), new Set(['b']))
    expect(part(b, one, 'b').x).toBe(590)
    b.settle()
    expect(b.get().elements).toHaveLength(count)
    expect(part(b, one, 'b').x).toBe(590)
    b.undo()
    expect(b.get().elements).toEqual(before)
  })
})

describe('components in components', () => {
  /** B holds an instance of A and a part of its own. */
  function nested() {
    const b = open([rect('a', 0, 0), rect('z', 500, 560)]), a = component(b, 'a'), inner = a.copy(), i = part(b, inner, 'a').id
    b.select([i, 'z'])
    const outer = b.createComponent()!, one = copyOf(b, outer)
    return { b, a: a.main, inner, i, outer, one }
  }
  it('passes changes on through every level', () => {
    const { b, i, one } = nested()
    set(b, 'a', { fill: '#ff0000' })
    expect([get(b, i), part(b, one, i)]).toEqual([expect.objectContaining({ fill: '#ff0000' }), expect.objectContaining({ fill: '#ff0000', x: 1000 })])
    set(b, i, { stroke: '#00ff00' })
    set(b, part(b, one, i).id, { fill: '#0000ff' })
    set(b, 'a', { fill: '#111111', stroke: '#222222', w: 70 })
    expect(part(b, one, i)).toMatchObject({ fill: '#0000ff', stroke: '#00ff00', w: 70 })
    sound(b)
  })
  it('keeps the inner instance when the outer one is detached or its main component goes', () => {
    for (const lose of [(b: B, one: string) => b.detach([one]), (b: B, _: string, outer: string) => { b.select(b.groupMembers(outer)); b.remove() }, (b: B, one: string) => { b.select(b.groupMembers(one)); b.ungroup() }]) {
      const { b, a, i, one, outer } = nested(), id = part(b, one, i).id, own = b.get().groups.find((g) => g.parentId === one)!.id
      set(b, i, { stroke: '#00ff00' })
      lose(b, one, outer)
      expect(b.get().groups.find((g) => g.id === own)).toMatchObject({ instance: a })
      expect(get(b, id)).toMatchObject({ source: 'a', overrides: ['stroke'], stroke: '#00ff00' })
      set(b, 'a', { fill: '#ff0000', stroke: '#123456' })
      expect(get(b, id)).toMatchObject({ fill: '#ff0000', stroke: '#00ff00' })
      sound(b)
    }
  })
  it('never lets a component contain itself', () => {
    const { b, a, outer, one } = nested()
    const { groups } = b.get()
    expect([canHold(groups, a, [one]), canHold(groups, outer, [one]), canHold(groups, a, [outer]), canHold(groups, outer, [])]).toEqual([false, false, false, true])
    const was = b.get().elements
    for (const [what, into] of [[one, a], [one, outer], [outer, a], [copyOf(b, a), a]]) b.moveInLayers([what], { groupId: into, before: null })
    expect(b.get().elements.slice(0, was.length)).toEqual(was)
    sound(b)
  })
  it('finds the main component of what is selected', () => {
    const { b, a, i, outer, one } = nested()
    b.select(b.groupMembers(one))
    expect(b.mainOfSelection()).toBe(outer)
    b.select([part(b, one, i).id]); b.goToMain()
    expect(b.get().selection).toEqual(b.groupMembers(a))
    expect(b.mainOfSelection()).toBeUndefined()
  })
})

describe('with auto layout', () => {
  const button = () => {
    const b = open([frame('f', 0, 0, { layout: LAYOUT }), rect('a', 0, 0, { frameId: 'f' }), rect('b', 0, 0, { frameId: 'f' }), rect('z', -500, 0)])
    const { main, copy } = component(b, 'f')
    return { b, main, one: copy() }
  }
  it('arranges each instance by itself', () => {
    const { b, one } = button()
    set(b, 'a', { h: 100 })
    expect([part(b, one, 'f').h, part(b, one, 'b').y - part(b, one, 'f').y]).toEqual([170, 120])
    b.setFlag([part(b, one, 'a').id], 'hidden', true)
    expect([part(b, one, 'f').h, get(b, 'f').h]).toEqual([60, 170])
    b.nudge(0, 0); b.setLayout(['f'], { direction: 'horizontal' })
    expect(part(b, one, 'f')).toMatchObject({ w: 120, h: 60, x: 500, y: 500 })
    sound(b)
  })
  it('makes what is dropped into the main component a part of it, but nothing dropped on an instance', () => {
    const { b, main, one } = button()
    set(b, 'z', { x: 10, y: 45 })
    expect(b.groupMembers(main)).toEqual(['f', 'a', 'z', 'b'])
    expect(parts(b, one).map((e) => e.source)).toEqual(['f', 'a', 'z', 'b'])
    b.add([rect('n', 510, 520)])
    expect(get(b, 'n')).toMatchObject({ x: 510, y: 520 })
    expect(get(b, 'n').frameId).toBeUndefined()
    // Nor an instance dropped on its own main component.
    const two = copyOf(b, main)
    b.select(b.groupMembers(two)); b.nudge(-490, -490)
    expect(part(b, two, 'f').x).toBe(10)
    expect(b.groupMembers(main)).toHaveLength(4)
    sound(b)
  })
  it('arranges instances as one, and follows a child that changes places', () => {
    const { b, main, one } = button(), two = copyOf(b, main)
    b.nudge(0, 300)
    b.select([...b.groupMembers(one), ...b.groupMembers(two)])
    const list = b.autoLayout()!
    expect(part(b, one, 'f').frameId).toBe(list)
    const before = part(b, two, 'f').y
    set(b, 'b', { h: 80 })
    expect(part(b, two, 'f').y).toBe(before + 40)
    b.select(['a']); b.nudge(0, 1)
    expect(parts(b, one).map((e) => e.source)).toEqual(['f', 'b', 'a'])
    sound(b)
  })
})

describe('instances with a size of their own', () => {
  /** A row with an icon, a part that fills the rest and a button at the end. */
  const row = (root: object = {}) => {
    const b = open([frame('f', 0, 0, { layout: { ...LAYOUT, direction: 'horizontal', width: 'fixed' }, ...root }), rect('i', 0, 0, { w: 20, frameId: 'f' }), rect('m', 0, 0, { frameId: 'f', fillWidth: true }), rect('z', 0, 0, { w: 30, frameId: 'f' })])
    const { main, copy } = component(b, 'f')
    return { b, main, one: copy() }
  }
  const box = (b: B, i: string, source: string) => { const e = part(b, i, source), f = part(b, i, 'f'); return [e.x - f.x, e.w] }
  it('arranges the parts again inside, and goes on following the main component', () => {
    const { b, one } = row(), f = part(b, one, 'f').id
    expect(box(b, one, 'm')).toEqual([40, 110])
    set(b, f, { w: 400 })
    expect(get(b, f)).toMatchObject({ w: 400, h: 60, x: 500, y: 500, overrides: ['w'] })
    expect([box(b, one, 'm'), box(b, one, 'z')]).toEqual([[40, 310], [360, 30]])
    sound(b)
    set(b, 'i', { w: 50, fill: '#ff0000' }); set(b, 'z', { h: 90 }); set(b, 'f', { w: 250, fill: '#eeeeee' })
    expect(part(b, one, 'i')).toMatchObject({ w: 50, fill: '#ff0000' })
    expect(get(b, f)).toMatchObject({ w: 400, h: 110, fill: '#eeeeee' })
    expect(box(b, one, 'm')).toEqual([70, 280])
    // A new part of the main component finds its place in it.
    b.add([rect('n', 60, 30, { w: 10 })])
    expect(get(b, 'n').frameId).toBe('f')
    expect(box(b, one, 'm')[1]).toBe(260)
    sound(b)
  })
  it('keeps it when copied, saved, moved and undone, until it is reset', () => {
    const { b, main, one } = row(), f = part(b, one, 'f').id, was = b.serialize()
    set(b, f, { w: 400, h: 100 })
    const two = copyOf(b, one)
    expect(part(b, two, 'f')).toMatchObject({ w: 400, h: 100, overrides: ['w', 'h'] })
    expect(createBoard(b.serialize()).get().elements.find((e) => e.id === f)).toMatchObject({ w: 400, h: 100, overrides: ['w', 'h'] })
    b.select(b.groupMembers(main)); b.nudge(7, 7)
    expect(get(b, f)).toMatchObject({ x: 500, y: 500, w: 400 })
    b.undo(); b.undo(); b.undo()
    expect(b.serialize()).toBe(was)
    b.redo()
    b.select(b.groupMembers(one)); b.resetOverrides()
    expect(get(b, f)).toMatchObject({ w: 200, h: 60, x: 500 })
    expect(get(b, f).overrides).toBeUndefined()
    // Given the size of the main component again, there is nothing of its own.
    set(b, f, { w: 300 }); set(b, f, { w: 200 })
    expect(get(b, f).overrides).toBeUndefined()
    sound(b)
  })
  it('moves the side that is dragged, also when turned, and starts over with every step', () => {
    for (const rotation of [0, 90]) {
      const { b, one } = row({ rotation }), f = part(b, one, 'f') as Extract<El, { type: 'frame' }>, before = b.get().elements
      const end = (e: El) => ({ x: e.x + e.w / 2 + (rotation ? 0 : e.w / 2), y: e.y + e.h / 2 + (rotation ? e.w / 2 : 0) })
      b.mark()
      for (const by of [10, 60, 60, 100]) b.update(() => before.map((e) => (e.id === f.id ? ({ ...e, w: e.w + by, x: e.x - (rotation ? by / 2 : by), y: e.y - (rotation ? by / 2 : 0) } as El) : e)))
      b.settle()
      const now = get(b, f.id)
      expect(now).toMatchObject({ w: 300, overrides: ['w'] })
      expect(end(now)).toEqual({ x: expect.closeTo(end(f).x), y: expect.closeTo(end(f).y) })
      sound(b)
      b.undo()
      expect(b.get().elements).toEqual(before)
    }
  })
  it('fills a frame it is in, which nothing the main component fills changes', () => {
    const { b, main, one } = row(), two = copyOf(b, main), f = part(b, one, 'f').id
    b.select([...b.groupMembers(one), ...b.groupMembers(two)])
    const list = b.autoLayout()!
    set(b, list, { w: 632 })
    set(b, f, { fillWidth: true })
    expect([get(b, f).w, box(b, one, 'm')[1], part(b, two, 'f').w]).toEqual([600, 510, 200])
    set(b, 'i', { fill: '#ff0000' }); set(b, 'f', { w: 220 })
    expect([get(b, f).w, part(b, two, 'f').w]).toEqual([600, 220])
    expect(get(b, f).overrides).toBeUndefined()
    sound(b)
    set(b, f, { w: 250 })
    expect(get(b, f)).toMatchObject({ w: 250, fillWidth: undefined, overrides: ['w'] })
    sound(b)
  })
  it('goes with an instance in another component, and stays when that is detached', () => {
    const { b, one } = row(), f = part(b, one, 'f').id
    set(b, f, { w: 400 })
    b.select(b.groupMembers(one)); b.autoLayout()
    const outer = b.createComponent()!, copy = copyOf(b, outer), inner = part(b, copy, f)
    expect(inner).toMatchObject({ w: 400 })
    set(b, inner.id, { w: 10 })
    expect(get(b, inner.id).w).toBe(400)
    set(b, 'z', { w: 60 })
    expect(part(b, copy, part(b, one, 'm').id).w).toBe(280)
    b.detach([copy])
    set(b, 'f', { w: 240 })
    expect(get(b, inner.id)).toMatchObject({ w: 400, source: 'f', overrides: ['w'] })
    sound(b)
  })
  it('is only for components that are one frame with layout, and for one whole instance at a time', () => {
    const { b, one } = row(), all = parts(b, one), f = part(b, one, 'f')
    const sized = (els: El[]) => sizedFrame(b.get(), els)?.id
    expect([sized(all), sized([f]), sized([all[1]]), sized(all.slice(0, 2)), sized([get(b, 'f')]), sized([])]).toEqual([f.id, f.id, undefined, undefined, undefined, undefined])
    set(b, f.id, { w: 400 })
    b.setLayout(['f'], null)
    expect(part(b, one, 'f')).toMatchObject({ w: 200, overrides: undefined })
    expect(sized(parts(b, one))).toBeUndefined()
    sound(b)
    const c = pair()
    expect(sizedFrame(c.b.get(), parts(c.b, c.one))).toBeUndefined()
  })
})

describe('copying and files', () => {
  it('pastes an instance on the same board', () => {
    const { b, main, one } = pair()
    set(b, part(b, one, 'a').id, { fill: '#00ff00' })
    for (const from of [main, one]) {
      b.select(b.groupMembers(from))
      expect(b.pasteText(b.copyText()!, { x: 2000, y: 0 })).toBe(true)
      expect(b.get().groups.at(-1)).toMatchObject({ instance: main })
    }
    expect(get(b, b.get().selection[0])).toMatchObject({ fill: '#00ff00', source: 'a' })
    sound(b)
  })
  it('pastes ordinary elements, or a component of its own, on another board', () => {
    const { b, main, one } = pair(), c = open([rect('a', 0, 0)], [])
    b.select(b.groupMembers(one)); c.pasteText(b.copyText()!, { x: 0, y: 900 })
    expect(c.get().groups.map((g) => [g.component, g.instance])).toEqual([[undefined, undefined]])
    expect(c.get().elements.some((e) => e.source || e.overrides)).toBe(false)
    sound(c)
    const d = open([])
    b.select([...b.groupMembers(main), ...b.groupMembers(one)]); d.pasteText(b.copyText()!, { x: 0, y: 0 })
    const [x, y] = d.get().groups
    expect([x.component, y.instance]).toEqual([true, x.id])
    set(d, d.groupMembers(x.id)[0], { fill: '#ff0000' })
    expect(parts(d, y.id)[0]).toMatchObject({ fill: '#ff0000' })
    sound(d)
  })
  it('makes a cut main component one again when it is pasted', () => {
    const { b, main } = pair()
    b.select(b.groupMembers(main))
    const text = b.copyText()!
    b.remove(); b.pasteText(text, { x: 0, y: 0 })
    expect(b.get().groups.filter((g) => g.component)).toHaveLength(1)
    sound(b)
  })
  it('makes ordinary copies of single parts', () => {
    const { b, one } = pair()
    b.select([part(b, one, 'a').id]); b.duplicate()
    expect(get(b, b.get().selection[0]).source).toBeUndefined()
    sound(b)
  })
  it('repairs files with missing mains, circles and foreign parts without losing anything', () => {
    const inst = (id: string, g: string, source: string) => rect(id, 0, 0, { groupId: g, source, overrides: ['fill', 'x', 7, 'fill'] })
    const b = open([
      rect('a', 0, 0, { groupId: 'm' }), inst('b', 'i', 'a'), inst('c', 'i', 'a'), rect('d', 0, 0, { groupId: 'i' }), inst('e', 'lost', 'a'), inst('l', 'x2', 'k'), inst('k', 'x1', 'l'),
      inst('s', 'self', 's'), inst('q', '', 'a')
    ], [
      { id: 'm', name: 'M', component: true }, { id: 'i', name: 'I', instance: 'm' }, { id: 'lost', name: 'L', instance: 'nope' }, { id: 'both', name: '', component: true, instance: 'm' },
      { id: 'x', name: 'X', component: true }, { id: 'x1', name: 'X1', instance: 'y', parentId: 'x' }, { id: 'y', name: 'Y', component: true }, { id: 'x2', name: 'X2', instance: 'x', parentId: 'y' },
      { id: 'self', name: 'S', component: 'yes', instance: 'self' }, { id: 5, instance: {} }
    ] as never)
    expect(b.get().elements).toHaveLength(9)
    expect(get(b, 'b')).toMatchObject({ source: 'a', overrides: ['fill'] })
    for (const id of ['c', 'd', 'e', 's', 'q']) expect(get(b, id).source).toBeUndefined()
    const { groups } = b.get(), links = groups.filter((g) => g.instance).map((g) => g.id)
    expect(links).toContain('i')
    expect(links.filter((id) => id === 'x1' || id === 'x2')).toHaveLength(1)
    for (const g of groups) if (g.instance) expect(groupPaths(groups)(g.id)).not.toContain(g.instance)
  })
})

describe('limits', () => {
  /** Components of which each has `n` instances of the one before it, straight from a file. */
  const chain = (length: number, circle = false) => {
    const groups: Group[] = [], els: El[] = []
    for (let i = 0; i < length; i++) {
      groups.push({ id: `m${i}`, name: 'M', component: true })
      els.push(rect(`e${i}`, 0, 0, { groupId: `m${i}` }))
      if (i || circle) groups.push({ id: `i${i}`, name: 'I', parentId: `m${i}`, instance: `m${(i || length) - 1}` })
      if (i || circle) els.push(rect(`p${i}`, 0, 0, { groupId: `i${i}`, source: `e${(i || length) - 1}` }))
    }
    return open(els, groups)
  }
  it('reads long chains, and lets one instance of a long circle go', () => {
    const count = (b: B) => b.get().groups.filter((g) => g.instance).length
    expect(count(chain(5000))).toBe(4999)
    const b = chain(5000, true)
    expect(count(b)).toBe(4999)
    expect(b.get().elements).toHaveLength(10_000)
  })
  it('does nothing when a change would fill the board through its instances', () => {
    const b = open([rect('a', 0, 0)])
    let { main } = component(b, 'a')
    // Each component holds ten instances of the one before: 10, 100, 1,000 and 10,000 parts.
    for (let level = 0; level < 4; level++) {
      const copies = Array.from({ length: 10 }, () => copyOf(b, main))
      b.select(copies.flatMap((id) => b.groupMembers(id)))
      const next = b.createComponent()
      if (!next) break
      main = next
    }
    const { elements, groups } = b.get()
    expect(elements.length).toBeLessThanOrEqual(50_000)
    b.add(Array.from({ length: 5 }, (_, i) => rect(`n${i}`, 0, 0)))
    const was = b.get().elements
    b.moveInLayers(['n0', 'n1', 'n2', 'n3', 'n4'], { groupId: groups[0].id, before: null })
    expect(b.get().elements).toBe(was)
    b.undo()
    expect(b.get().elements).toEqual(elements)
  })
})

it('stays sound through random edits, and undo returns every state exactly', () => {
  let seed = 11
  const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n }
  for (let round = 0; round < 40; round++) {
    const b = open([
      frame('f', 0, 0, round % 2 ? { layout: LAYOUT } : {}), rect('a', 10, 10, round % 2 ? { frameId: 'f' } : {}), rect('b', 10, 60, round % 2 ? { frameId: 'f' } : {}), rect('c', 400, 0), rect('d', 400, 80)
    ])
    const states = [b.serialize()]
    for (let k = 0; k < 30; k++) {
      const { elements: els, groups } = b.get()
      if (!els.length) break
      const e = els[rnd(els.length)], g = groups[rnd(groups.length || 1)]
      b.select(rnd(2) || !g ? [e.id, ...(rnd(3) ? [] : [els[rnd(els.length)].id])] : b.groupMembers(g.id))
      ;[
        () => b.createComponent(), () => b.createComponent(), () => b.duplicate(rnd(300)), () => b.duplicate(rnd(300)), () => b.nudge(rnd(500) - 250, rnd(500) - 250), () => set(b, e.id, { w: 30 + k }), () => set(b, e.id, { fill: `#${100000 + k}` }),
        () => b.group(), () => b.ungroup(), () => b.remove(), () => b.detach(), () => b.resetOverrides(), () => b.setFlag([e.id], 'hidden', !e.hidden), () => b.moveInLayers([e.id], { groupId: g?.id ?? null, before: null }),
        () => g && b.moveInLayers([g.id], { groupId: groups[rnd(groups.length)].id, before: null }), () => b.order('front'), () => b.autoLayout(), () => b.pasteText(b.copyText() ?? '', { x: rnd(900), y: rnd(900) }), () => b.turn(), () => b.add([rect(`n${round}-${k}`, rnd(600), rnd(600))]),
        () => set(b, e.id, { fillWidth: true }), () => set(b, e.id, { h: 50 + k }), () => b.setLayout([e.id], { width: 'fixed' })
      ][rnd(23)]()
      if (b.get().elements.length > 400) { b.undo(); continue }
      sound(b)
      if (b.serialize() !== states.at(-1)) states.push(b.serialize())
    }
    for (const s of states.slice(0, -1).reverse()) { b.undo(); expect(b.serialize()).toBe(s) }
  }
})
