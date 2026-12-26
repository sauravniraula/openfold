import { history, redo, undo } from '@codemirror/commands'
import { EditorState, type Transaction } from '@codemirror/state'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { readSyncMessage, writeSyncStep1, writeUpdate } from 'y-protocols/sync'
import * as Y from 'yjs'
import { CLOSE, MESSAGE, type RoomNote } from '../../src/shared/cloud'
import { fileOfDoc, fillDoc, readBoard, readText, writeText } from '../../src/shared/collab'
import { createBoard, type Board } from '../../src/renderer/src/canvas/board'
import { serializeBoard, type El, type FrameEl, type ShapeEl } from '../../src/renderer/src/canvas/model'
import type { Host, LiveDoc, Other } from '../../src/renderer/src/lib/live'
import type { Splice } from '../../src/renderer/src/lib/merge'
import { bindBoard, bindText, openRoom, Refused, type Binding, type Room } from '../../src/renderer/src/lib/room'

vi.mock('../../src/renderer/src/lib/markdown', () => ({ renderMarkdown: () => '' }))
// The page around the parts under test. `docs.ts` reads settings as soon as it is loaded.
const page = vi.hoisted(() => {
  const window = Object.assign(new EventTarget(), { api: { setDirty() {}, setAutoSave() {} } as Record<string, unknown> }), document = Object.assign(new EventTarget(), { visibilityState: 'visible', createElement: () => ({}), documentElement: { dataset: {}, style: {} } })
  const kept = new Map<string, string>()
  Object.assign(globalThis, { window, document, localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } })
  return { window, document }
})

const rect = (id: string, x: number, more: Partial<ShapeEl> = {}): ShapeEl => ({
  id, type: 'shape', shape: 'rect', x, y: 0, w: 40, h: 30, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#1f2430', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...more
})
const el = <T extends El = ShapeEl>(b: Board, id: string) => b.get().elements.find((e) => e.id === id) as T
const to = (b: Board, id: string, p: object, key?: string) => b.patch([id], (e) => ({ ...e, ...p }) as El, key)

/** A cable between docs. What is sent waits until `flow`, so both can do something without knowing of the other. */
function cable(...docs: Y.Doc[]) {
  const on = new Map(docs.map((d) => [d, [] as Uint8Array[]]))
  let sent = 0
  for (const d of docs) d.on('update', (u: Uint8Array, origin: unknown) => { if (origin !== 'cable') { sent++; for (const [other, list] of on) if (other !== d) list.push(u) } })
  return {
    flow() { for (const [d, list] of on) for (const u of list.splice(0)) Y.applyUpdate(d, u, 'cable') },
    get sent() { return sent }
  }
}
function filled(kind: 'canvas' | 'markdown', content: string, n: number): Y.Doc[] {
  const first = new Y.Doc()
  fillDoc(first, kind, content)
  return Array.from({ length: n }, () => { const d = new Y.Doc(); Y.applyUpdate(d, Y.encodeStateAsUpdate(first), 'cable'); return d })
}

/** An editor as the tab has it, without the page around it. */
async function editor(doc: Y.Doc, text: string) {
  const { replaced } = await import('../../src/renderer/src/components/DocumentEditor')
  let state = EditorState.create({ doc: text, extensions: [history()] })
  const host = { text: () => state.doc.toString(), show: (t: string, steps?: Splice[][]) => { const tr = replaced(state, t, steps); if (tr) state = tr.state } }
  const binding = bindText(doc, host)
  const dispatch = (t: Transaction) => { state = t.state; binding.push() }
  return {
    pull: () => binding.pull(), text: host.text, caret: () => state.selection.main.head,
    type(words: string, at = state.selection.main.head) { dispatch(state.update({ changes: { from: at, insert: words }, selection: { anchor: at + words.length }, userEvent: 'input.type' })) },
    erase(from: number, to: number) { dispatch(state.update({ changes: { from, to } })) },
    undo: () => undo({ state, dispatch }), redo: () => redo({ state, dispatch })
  }
}

describe('a text in two windows', () => {
  it('loses no character when both type in the same place at once', async () => {
    const [a, b] = filled('markdown', 'Hello', 2), net = cable(a, b), one = await editor(a, 'Hello'), two = await editor(b, 'Hello')
    let seed = 11
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    one.type('', 5); two.type('', 5)
    for (let i = 0; i < 400; i++) {
      const who = random(2) ? one : two
      who.type(who === one ? 'a' : 'b')
      if (!random(4)) net.flow()
      if (!random(4)) one.pull()
      if (!random(4)) two.pull()
    }
    net.flow(); net.flow(); one.pull(); two.pull()
    expect(one.text()).toBe(two.text())
    expect(one.text()).toBe(readText(a))
    const count = (c: string) => one.text().split(c).length - 1
    expect(count('a') + count('b')).toBe(400)
    expect(one.text().replace(/[ab]/g, '')).toBe('Hello')
  })
  it('takes back only what was typed here, and keeps the caret', async () => {
    const [a, b] = filled('markdown', 'one two', 2), net = cable(a, b), one = await editor(a, 'one two'), two = await editor(b, 'one two')
    one.type('MINE ', 4)
    net.flow(); two.pull()
    two.type('YOURS ', 0); two.erase(two.text().length - 3, two.text().length)
    net.flow(); one.pull()
    expect(one.text()).toBe('YOURS one MINE ')
    expect(one.caret()).toBe('YOURS one MINE '.length)
    one.undo()
    expect(one.text()).toBe('YOURS one ')
    one.redo()
    expect(one.text()).toBe('YOURS one MINE ')
    one.undo(); one.undo()
    net.flow(); two.pull()
    expect(two.text()).toBe('YOURS one ')
  })
  it('puts what was typed before joining on top of what the others wrote', async () => {
    const [a] = filled('markdown', 'one two three', 1)
    let text = 'one two'
    const binding = bindText(a, { text: () => text, show: (t) => { text = t } }, 'one two')
    text = 'zero one two'
    expect(binding.pending).toBe(true)
    binding.pull(); binding.push()
    expect([text, readText(a), binding.pending]).toEqual(['zero one two three', 'zero one two three', false])
  })
  it('shows only \\n and leaves the line endings of the file as they are', async () => {
    const [a] = filled('markdown', 'one\r\ntwo\r\n', 1), one = await editor(a, 'one\ntwo\n')
    one.pull()
    one.type('!\nmore', 3)
    expect(fileOfDoc(a, 'markdown')).toBe('one!\r\nmore\r\ntwo\r\n')
  })
})

describe('an editor for someone who may only read', () => {
  it('takes no change but those of others', async () => {
    const { onlyRead, replaced } = await import('../../src/renderer/src/components/DocumentEditor')
    const state = EditorState.create({ doc: 'abc', extensions: [onlyRead] })
    expect(state.update({ changes: { from: 0, insert: 'x' } }).state.doc.toString()).toBe('abc')
    expect(replaced(state, 'abcd')!.state.doc.toString()).toBe('abcd')
    expect(state.readOnly).toBe(true)
  })
  it('shows where others are, moving along with the text', async () => {
    const { carets, setCarets } = await import('../../src/renderer/src/components/DocumentEditor')
    let state = EditorState.create({ doc: 'one two', extensions: [carets] })
    state = state.update({ effects: setCarets.of([{ name: 'Ada', color: 3, anchor: 4, head: 7 }, { name: 'Bob', color: 1, anchor: 99, head: 99 }]) }).state
    const where = () => { const out: number[][] = []; state.field(carets).between(0, 100, (from, to) => void out.push([from, to])); return out }
    expect(where()).toEqual([[4, 7], [7, 7], [7, 7]])
    state = state.update({ changes: { from: 0, insert: 'xx' } }).state
    expect(where()).toEqual([[6, 9], [9, 9], [9, 9]])
  })
})

const nothing = { put: async () => {}, get: async () => null }
type Seat = { board: Board; binding: Binding; doc: Y.Doc }
/** Boards of several people, each joined to a doc of their own. */
async function table(els: El[], n = 2, pictures = nothing as Parameters<typeof bindBoard>[2]) {
  const file = serializeBoard(els, '#ffffff'), docs = filled('canvas', file, n), net = cable(...docs)
  const seats: Seat[] = docs.map((doc) => {
    const seat = { doc, board: createBoard(file) } as Seat
    seat.binding = bindBoard(doc, seat.board, pictures, () => { seat.binding.pull(); seat.binding.push() })
    return seat
  })
  for (const s of seats) await s.binding.ready
  /** Everyone writes what they did, and gets what the others did, until nothing is left. */
  const settle = () => { for (let i = 0; i < 6; i++) { for (const s of seats) s.binding.push(); net.flow(); for (const s of seats) s.binding.pull() } }
  settle()
  return { seats, boards: seats.map((s) => s.board), net, settle }
}
/** How many different boards there are. The order of the fields of an element says nothing. */
const sorted = (v: unknown): unknown => (typeof v !== 'object' || !v ? v : Array.isArray(v) ? v.map(sorted) : Object.fromEntries(Object.entries(v).sort().map(([k, x]) => [k, sorted(x)])))
const files = (boards: Board[]) => new Set(boards.map((b) => JSON.stringify(sorted(JSON.parse(b.serialize()))))).size

describe('a board in two windows', () => {
  it('sends nothing for what only was opened, and nothing back for what arrived', async () => {
    const { seats: [one, two], boards: [a, b], net, settle } = await table([rect('x', 0), rect('y', 100)])
    expect(net.sent).toBe(0)
    to(a, 'x', { x: 5 })
    settle()
    expect([net.sent, el(b, 'x').x, one.binding.pending, two.binding.pending]).toEqual([1, 5, false, false])
    settle()
    expect(net.sent).toBe(1)
  })
  it('settles when what follows from a change is worked out by both', async () => {
    const layout = { direction: 'vertical', gap: 10, padding: [0, 0, 0, 0], align: 'start', distribute: 'start', width: 'hug', height: 'hug' } as FrameEl['layout']
    const frame = { id: 'f', type: 'frame', x: 0, y: 0, w: 40, h: 70, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#c9ced8', strokeWidth: 1, dash: 'solid', layout } as FrameEl
    const line = { id: 'l', type: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, aBind: { id: 'k', nx: 1, ny: 0.5 }, bBind: { id: 'q', nx: 0, ny: 0.5 }, x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1, stroke: '#000000', strokeWidth: 2, dash: 'solid', route: 'elbow', startArrow: false, endArrow: true } as El
    const { boards: [a, b], net, settle } = await table([frame, rect('k', 0, { frameId: 'f' }), rect('m', 0, { frameId: 'f' }), rect('q', 300), line])
    a.add([rect('n', 0, { y: 80, frameId: 'f' })]); to(b, 'k', { h: 60 }); to(b, 'q', { y: 200 })
    settle()
    const sent = net.sent
    settle()
    expect(net.sent).toBe(sent)
    expect(files([a, b])).toBe(1)
    a.undo(); settle()
    expect(files([a, b])).toBe(1)
    expect(el(b, 'q').y).toBe(200)
  })
  it('undoes only one’s own changes', async () => {
    const { boards: [a, b], settle } = await table([rect('x', 0), rect('z', 200)])
    to(a, 'x', { x: 30 }); settle()
    b.add([rect('y', 100)]); to(b, 'z', { fill: '#ff0000' }); settle()
    a.undo(); settle()
    for (const board of [a, b]) expect([el(board, 'x').x, el(board, 'y').x, el(board, 'z').fill]).toEqual([0, 100, '#ff0000'])
    b.select(['x']); b.remove(); settle()
    a.redo(); settle()
    expect([files([a, b]), el(a, 'x')]).toEqual([1, undefined])
  })
  it('keeps both changes of one element, though only one can win in the document', async () => {
    for (let round = 0; round < 6; round++) {
      const { boards: [a, b, c], net, settle } = await table([rect('x', 0, { text: 'note' })], 3)
      to(a, 'x', { x: 70 }); to(b, 'x', { fill: '#ff0000' }); to(c, 'x', { text: 'note!' })
      settle()
      expect(el(a, 'x')).toMatchObject({ x: 70, fill: '#ff0000', text: 'note!' })
      expect(files([a, b, c])).toBe(1)
      const { sent } = net
      settle()
      expect(net.sent).toBe(sent)
    }
  })
  it('loses nothing that two people type into one element at once', async () => {
    const { seats, boards: [a, b], net, settle } = await table([rect('x', 0)])
    let seed = 5
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let i = 0; i < 120; i++) {
      const i0 = random(2), board = [a, b][i0]
      to(board, 'x', { text: i0 ? `${el(board, 'x').text}b` : `a${el(board, 'x').text}` }, 'typing')
      seats[i0].binding.push()
      if (!random(3)) net.flow()
      if (!random(3)) seats[random(2)].binding.pull()
    }
    settle()
    expect(files([a, b])).toBe(1)
    expect(el(a, 'x').text.replace(/[^ab]/g, '')).toHaveLength(120)
  })
  it('does not write over what others changed during a drag', async () => {
    const { seats: [one, two], boards: [a, b], net, settle } = await table([rect('x', 0), rect('y', 100)])
    const before = a.get().elements, drag = (x: number) => { a.update(() => before.map((e) => (e.id === 'x' ? { ...e, x } : e))); one.binding.push(); net.flow() }
    a.mark(); a.hold(true); drag(10)
    two.binding.pull(); to(b, 'x', { fill: '#ff0000' }); to(b, 'y', { x: 500 }); two.binding.push(); net.flow()
    one.binding.pull()
    // Not shown before the drag is over.
    expect(el(a, 'y').x).toBe(100)
    drag(20)
    two.binding.pull()
    expect([el(b, 'x').x, el(b, 'x').fill, el(b, 'y').x]).toEqual([20, '#ff0000', 500])
    a.hold(false); a.settle(); settle()
    expect(el(a, 'x')).toMatchObject({ x: 20, fill: '#ff0000' })
    expect([files([a, b]), el(a, 'y').x]).toEqual([1, 500])
    a.undo(); settle()
    expect([el(b, 'x').x, el(b, 'x').fill, el(b, 'y').x]).toEqual([0, '#ff0000', 500])
  })
  it('gives variables the same names on both sides', async () => {
    const { boards: [a, b], settle } = await table([rect('x', 0)])
    a.addColor('#111111'); b.addColor('#222222'); settle()
    expect(files([a, b])).toBe(1)
    expect(new Set(a.get().colors.map((c) => c.name)).size).toBe(2)
    a.undo(); settle()
    expect([files([a, b]), a.get().colors.length]).toEqual([1, 1])
    b.undo(); settle()
    expect([files([a, b]), a.get().colors.length]).toEqual([1, 0])
  })
  it('comes to the same on both sides whatever they do', async () => {
    let seed = 42
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let round = 0; round < 12; round++) {
      const { seats, boards, net, settle } = await table(Array.from({ length: 6 }, (_, i) => rect(`e${i}`, i * 100)))
      for (let step = 0; step < 60; step++) {
        const n = random(2), b = boards[n], els = b.get().elements, some = els[random(els.length || 1)]?.id
        const acts = [
          () => to(b, some, { x: random(900) }), () => to(b, some, { fill: `#00000${random(9)}` }), () => b.add([rect(`n${round}-${step}`, random(900))]), () => { b.select([some]); b.remove() },
          () => { b.select([some]); b.order(random(2) ? 'front' : 'back') }, () => { b.selectAll(); b.group() }, () => { b.selectAll(); b.ungroup() }, b.undo, b.undo, b.redo, () => { if (b.get().pages.length < 3) b.addPage() },
          () => { const { pages } = b.get(); if (pages.length > 1) b.removePage(pages[random(pages.length)].id) }, () => { const { pages } = b.get(); b.showPage(pages[random(pages.length)].id) }, () => b.addColor(`#1111${random(90) + 10}`),
          () => { const { pages, page } = b.get(), other = pages.find((p) => p.id !== page); if (other && some) b.moveToPage(other.id, [some]) }
        ]
        if (some || random(2)) acts[some ? random(acts.length) : 2]()
        if (!random(3)) seats[random(2)].binding.push()
        if (!random(3)) net.flow()
        if (!random(3)) seats[random(2)].binding.pull()
      }
      settle()
      const { sent } = net
      settle()
      expect(net.sent, `round ${round}`).toBe(sent)
      const [one, two] = boards.map((b) => sorted(JSON.parse(b.serialize())))
      expect(one, `round ${round}`).toEqual(two)
      // Whoever opens it next sees the same.
      expect(sorted(JSON.parse(createBoard(fileOfDoc(seats[0].doc, 'canvas')).serialize())), `round ${round}`).toEqual(one)
      expect(JSON.stringify(readBoard(seats[0].doc))).toBe(JSON.stringify(readBoard(seats[1].doc)))
    }
  })
})

describe('pictures', () => {
  const picture = (n: number) => `data:image/png;base64,${btoa(String.fromCharCode(...Array.from({ length: 15_000 }, (_, i) => (i * n) % 251)))}`
  const image = (id: string, src: string) => ({ id, type: 'image', src, x: 0, y: 0, w: 10, h: 10, rotation: 0, opacity: 1 }) as El
  const src = (b: Board, id: string) => el<Extract<El, { type: 'image' }>>(b, id)?.src
  function shelf() {
    const all = new Map<string, Uint8Array>(), log: string[] = []
    return { all, log, put: async (sha: string, bytes: Uint8Array) => { log.push('put'); all.set(sha, bytes) }, get: async (sha: string) => { log.push('get'); return all.get(sha) ?? null } }
  }
  const quiet = () => new Promise((done) => setTimeout(done, 20))

  it('of the file are neither sent nor fetched', async () => {
    const pictures = shelf(), { boards: [a, b], settle } = await table([image('i', picture(3))], 2, pictures)
    // This document was filled with the picture in it, as the server never does. What is shown stays the same.
    to(a, 'i', { x: 5 }); settle(); await quiet(); settle()
    expect([src(b, 'i') === picture(3), el(b, 'i').x, pictures.log]).toEqual([true, 5, []])
  })
  it('are stored before anything refers to them, once, and the others fetch them', async () => {
    const pictures = shelf(), { seats: [one], boards: [a, b], net, settle } = await table([rect('x', 0)], 2, pictures)
    a.add([image('i', picture(5))]); to(a, 'x', { x: 9 })
    one.binding.push()
    // Later edits do not get ahead of it.
    expect([net.sent, one.binding.pending]).toEqual([0, true])
    await quiet(); settle()
    expect(JSON.stringify(readBoard(one.doc))).toMatch(/"src":"blob:image\/png;[0-9a-f]{64}"/)
    await quiet(); settle()
    expect([src(b, 'i') === picture(5), el(b, 'x').x]).toEqual([true, 9])
    to(a, 'i', { x: 50 }); to(b, 'i', { y: 60 }); settle(); await quiet(); settle()
    expect(el(b, 'i')).toMatchObject({ x: 50, y: 60 })
    expect([src(a, 'i') === picture(5), pictures.log]).toEqual([true, ['put', 'get']])
    a.undo(); a.undo(); a.undo(); settle()
    expect([src(b, 'i'), b.get().elements.length]).toEqual([undefined, 1])
  })
  it('that the server refuses do not hold up everything else', async () => {
    const { seats: [one], boards: [a, b], settle } = await table([rect('x', 0)], 2, { put: async () => { throw new Refused('Too large') }, get: async () => null })
    a.add([image('i', picture(7))]); to(a, 'x', { x: 9 })
    one.binding.push(); await quiet(); settle()
    expect([el(b, 'x').x, src(b, 'i'), src(a, 'i') === picture(7), one.binding.pending]).toEqual([9, undefined, true, true])
  })
})

/** The room of the server, as far as a client can tell. */
class Socket {
  static OPEN = 1
  static all: Socket[] = []
  static server = new Y.Doc()
  static answers = true
  static turnsAway = false
  /** What the server says before anything else. */
  static first: RoomNote | null = null
  readyState = 0
  binaryType = ''
  onopen?: () => void
  onmessage?: (e: { data: ArrayBuffer | string }) => void
  onclose?: (e: { code: number; reason: string }) => void
  got: number[] = []
  questions = 0
  private mayEdit = true
  constructor(readonly url: string) {
    Socket.all.push(this)
    queueMicrotask(() => {
      if (Socket.turnsAway) return this.end(1006)
      this.readyState = 1
      if (Socket.first) this.note(Socket.first)
      this.onopen?.()
      this.say((e) => { encoding.writeVarUint(e, MESSAGE.sync); writeSyncStep1(e, Socket.server) })
    })
    Socket.server.on('update', (u: Uint8Array, origin: unknown) => { if (origin !== this) this.say((e) => { encoding.writeVarUint(e, MESSAGE.sync); writeUpdate(e, u) }) })
  }
  say(write: (e: encoding.Encoder) => void) { const e = encoding.createEncoder(); write(e); this.give(encoding.toUint8Array(e)) }
  give(data: Uint8Array | string) { if (this.readyState === 1) this.onmessage?.({ data: typeof data === 'string' ? data : data.slice().buffer }) }
  note(note: RoomNote) { if (note.type === 'access') this.mayEdit = note.canEdit; this.give(new Uint8Array([MESSAGE.note, ...new TextEncoder().encode(JSON.stringify(note))])) }
  send(data: Uint8Array | string) {
    if (!Socket.answers) return
    if (typeof data === 'string') return this.give('pong')
    const d = decoding.createDecoder(data), type = decoding.readVarUint(d)
    this.got.push(type)
    if (type !== MESSAGE.sync) return
    if (data[d.pos] === 0) this.questions++
    // Everything but a question is an edit, and one of a viewer is passed over.
    if (!this.mayEdit && data[d.pos] !== 0) return
    const e = encoding.createEncoder()
    encoding.writeVarUint(e, MESSAGE.sync)
    readSyncMessage(d, e, Socket.server, this)
    if (encoding.length(e) > 1) this.give(encoding.toUint8Array(e))
  }
  end(code: number, reason = '') { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code, reason }) }
  close() { this.end(1000) }
}

describe('the connection', () => {
  let text: string, told: LiveDoc, said: string[], others: Other[], calls: string[], room: Room | null
  const last = () => Socket.all.at(-1)!, wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
  const type = (t: string) => { text = t; room!.changed() }
  function start(opened = text, canEdit = true) {
    const host: Host = {
      kind: 'markdown', path: () => '/w/a.md', text: () => text, show: (t) => { text = t }, dirty() {}, readOnly() {}, say: (t) => void said.push(t),
      version: (v) => void calls.push(`version ${v}`), gone: () => void calls.push('gone'), alone() {}
    }
    room = openRoom({ url: 'wss://x/live', blobs: 'https://x/files/1/blobs', canEdit, me: { id: 'me', name: 'Me', image: null } }, host, opened, { tell: (p) => { told = { ...told, ...p } }, others: (o) => { others = o } })
  }
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Socket)
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 200, ok: true })))
    Object.assign(Socket, { all: [], server: new Y.Doc(), answers: true, turnsAway: false, first: null })
    fillDoc(Socket.server, 'markdown', 'server text')
    text = 'server text'; said = []; others = []; calls = []; room = null
    told = { state: 'connecting', canEdit: true, unsent: false, people: [] }
  })
  afterEach(() => { room?.leave(); vi.useRealTimers(); vi.unstubAllGlobals() })

  it('shows what the room has, and sends what was typed before', async () => {
    writeText(Socket.server, 'server text, newer')
    text = 'My server text'
    start('server text')
    expect(told).toMatchObject({ state: 'connecting', unsent: true })
    await wait()
    expect([text, readText(Socket.server), told.state]).toEqual(['My server text, newer', 'My server text, newer', 'live'])
    // Sending is not enough: the server has to have said that it has it.
    expect(told.unsent).toBe(true)
    await wait(400)
    expect(told.unsent).toBe(false)
  })
  it('is unsent until the server has it', async () => {
    start(); await wait(); await wait(400)
    Socket.answers = false
    type('server text!')
    await wait(400)
    expect([told.unsent, readText(Socket.server)]).toEqual([true, 'server text'])
  })
  it('asks soon after one change, and once a second while they go on, since the server stores each time', async () => {
    start(); await wait(5000)
    const before = last().questions
    for (let i = 1; i <= 100; i++) { type(`server text${'!'.repeat(i)}`); await wait(50); if (i === 10) expect([last().questions - before, told.unsent]).toEqual([1, true]) }
    expect(last().questions - before).toBe(5)
    await wait(1000)
    expect([last().questions - before, told.unsent]).toEqual([6, false])
  })
  it('keeps what is written offline, and sends it when it is back', async () => {
    start(); await wait(); await wait(400)
    last().end(1006); await wait()
    expect(told.state).toBe('offline')
    type('server text, offline')
    writeText(Socket.server, 'The server text')
    expect(told.unsent).toBe(true)
    await wait(600)
    expect([Socket.all.length, told.state, text, readText(Socket.server)]).toEqual([2, 'live', 'The server text, offline', 'The server text, offline'])
    await wait(400)
    expect(told.unsent).toBe(false)
  })
  it('waits longer each time, and not at all when the computer is online again or the window is looked at', async () => {
    start(); await wait()
    Socket.turnsAway = true
    last().end(1006)
    await wait(60_000)
    const tries = Socket.all.length
    expect(tries).toBeGreaterThan(5)
    expect(tries).toBeLessThan(12)
    page.window.dispatchEvent(new Event('online')); await wait()
    expect(Socket.all.length).toBe(tries + 1)
    Socket.turnsAway = false
    page.window.dispatchEvent(new Event('focus')); await wait()
    expect([Socket.all.length, told.state]).toEqual([tries + 2, 'live'])
  })
  it('finds out when a connection is dead', async () => {
    start(); await wait(); await wait(400)
    Socket.answers = false
    await wait(40_000)
    expect(Socket.all.length).toBeGreaterThan(1)
  })
  it('stops for good when the access is gone, and nothing can be changed any more', async () => {
    start(); await wait(); await wait(400)
    last().end(CLOSE.forbidden)
    expect(told).toMatchObject({ state: 'forbidden', canEdit: false })
    expect(said).toHaveLength(1)
    type('server text, no'); await wait(60_000)
    page.window.dispatchEvent(new Event('online')); await wait(1000)
    expect([Socket.all.length, readText(Socket.server)]).toEqual([1, 'server text'])
  })
  it.each([[CLOSE.signedOut, 'signed-out'], [1003, 'broken']])('says so and stops when closed with %i', async (code, state) => {
    start(); await wait()
    last().end(code, 'Why')
    await wait(60_000)
    expect([told.state, told.canEdit, said.length, Socket.all.length]).toEqual([state, false, 1, 1])
  })
  it.each([[401, 'signed-out', []], [403, 'forbidden', []], [404, 'offline', ['gone']]])('finds out why it is turned away with %i', async (status, state, heard) => {
    start(); await wait()
    vi.stubGlobal('fetch', vi.fn(async () => ({ status })))
    Socket.turnsAway = true
    last().end(1006)
    await wait(2000)
    expect([told.state, calls]).toEqual([state, heard])
  })
  it('tells the tab that the file is gone', async () => {
    start(); await wait()
    last().end(CLOSE.gone)
    await wait(60_000)
    expect([calls, Socket.all.length]).toEqual([['gone'], 1])
  })
  it('says when a document is too large, and goes on when it is changed', async () => {
    start(); await wait()
    type('server text, much larger')
    last().end(CLOSE.tooLarge)
    await wait(60_000)
    expect([told.state, told.canEdit, told.unsent, said.length, Socket.all.length]).toEqual(['too-large', true, true, 1, 1])
    type('small'); await wait(2500); await wait(400)
    expect([Socket.all.length, told.state, told.unsent, readText(Socket.server)]).toEqual([2, 'live', false, 'small'])
  })
  it('sends nothing of someone who may only read, until that changes', async () => {
    start(text, false); await wait()
    expect(told).toMatchObject({ state: 'live', canEdit: false })
    type('server text, no'); await wait(1000)
    expect([readText(Socket.server), told.unsent]).toEqual(['server text', false])
    text = 'server text'
    last().note({ type: 'access', canEdit: true })
    expect(told.canEdit).toBe(true)
    type('server text, yes'); await wait(1000)
    expect(readText(Socket.server)).toBe('server text, yes')
    last().note({ type: 'access', canEdit: false })
    expect(told.canEdit).toBe(false)
    last().note({ type: 'saved', version: 'v2' })
    expect(calls).toEqual(['version v2'])
  })
  it.each(['before it was ever connected', 'while it was offline'])('keeps what was typed %s as unsent when the person may only read by then', async (when) => {
    if (when === 'while it was offline') { start(); await wait(); await wait(400); last().end(1006) } else start()
    type('server text, mine')
    expect(told.unsent).toBe(true)
    Socket.first = { type: 'access', canEdit: false }
    await wait(1000)
    expect([told.state, told.canEdit, told.unsent, text, readText(Socket.server)]).toEqual(['live', false, true, 'server text, mine', 'server text'])
    // Nor does it ask the server again and again whether it has it.
    const asked = last().got.length
    await wait(20_000)
    expect(last().got.length - asked).toBeLessThan(3)
    last().note({ type: 'access', canEdit: true })
    last().say((e) => { encoding.writeVarUint(e, MESSAGE.sync); writeSyncStep1(e, Socket.server) })
    type('server text, mine!'); await wait(1000)
    expect([told.unsent, readText(Socket.server)]).toEqual([false, 'server text, mine!'])
  })
  it('knows who else is here and where they are, whatever they send', async () => {
    start(); await wait()
    const doc = new Y.Doc(), theirs = new Awareness(doc), place = (i: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(Socket.server.getText('text'), i))
    const say = (state: object | null) => { theirs.setLocalState(state as never); last().say((e) => { encoding.writeVarUint(e, MESSAGE.awareness); encoding.writeVarUint8Array(e, encodeAwarenessUpdate(theirs, [doc.clientID])) }) }
    const ada = { id: 'ada', name: 'Ada', image: null }
    say({ user: ada, caret: { anchor: place(0), head: place(6) } })
    expect(told.people).toEqual([ada])
    expect(others).toMatchObject([{ user: ada, caret: { anchor: 0, head: 6 } }])
    // Where they are moves with the text.
    type('My server text')
    writeText(Socket.server, 'Oh My server text')
    expect(others[0].caret).toEqual({ anchor: 6, head: 12 })
    say({ user: ada, pointer: { x: 'far', y: null }, selection: [3, 'a'], caret: { anchor: 'x', head: {} }, page: 7 })
    expect(others).toEqual([{ client: doc.clientID, user: ada, selection: ['a'] }])
    // Another window of the same person is no one else.
    say({ user: { id: 'me', name: 'Me', image: null } })
    expect([told.people, others.length]).toEqual([[], 1])
    say({ user: 'nobody' })
    expect(others).toEqual([])
    say({ user: ada }); last().end(1006)
    expect([told.people, others]).toEqual([[], []])
    theirs.destroy()
  })
  it('leaves without a trace', async () => {
    start(); await wait()
    const s = last()
    room!.leave()
    expect(s.readyState).toBe(3)
    page.window.dispatchEvent(new Event('online')); await wait(60_000)
    expect(Socket.all).toHaveLength(1)
    room = null
  })
})
