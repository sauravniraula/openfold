import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { messageYjsSyncStep1, messageYjsSyncStep2, readSyncMessage, writeSyncStep1, writeUpdate } from 'y-protocols/sync'
import * as Y from 'yjs'
import { CLOSE, MESSAGE, type LiveRoom, type Peer, type RoomNote } from '../../../shared/cloud'
import { readBoard, readText, writeBoard, writeText } from '../../../shared/collab'
import type { Board } from '../canvas/board'
import type { El, PageContent } from '../canvas/model'
import { contentOf, difference, withDelta, type Snap } from '../canvas/remote'
import { createWire } from '../canvas/wire'
import { waitFor, type Host, type LiveDoc, type Other } from './live'
import { merged, type Splice } from './merge'
import { fetchPatiently } from './patient'

/**
 * The connection of one open document to its room, and what keeps the tab and the shared document the same. Everything
 * someone does goes into the Yjs document first, connected or not, and from there to the server.
 */

export interface Room {
  /** The tab holds something else than before. */
  changed(): void
  /** Sends at once what would wait for a moment. */
  hurry(): void
  point(at: { x: number; y: number } | null): void
  caret(at: Other['caret'] | null): void
  leave(): void
}
interface Told { tell(p: Partial<LiveDoc>): void; others(all: Other[]): void }

/** What was written here. Everything else in the document came from others. */
export const HERE = Symbol('here')
const THERE = Symbol('there')
const FRAME = 50

/** Keeps a tab and the document in step. `push` brings changes of the tab into the document, `pull` those of others into the tab. */
export interface Binding {
  /** Before anything else, once. */
  ready: Promise<void>
  push(): void
  pull(): void
  /** Whether the tab has something that is not in the document. */
  readonly pending: boolean
  end(): void
}

/** `agreed` is what the document held when it was last looked at. The first time, that is what the tab was opened with. */
export function bindText(doc: Y.Doc, host: Pick<Host, 'text' | 'show'>, agreed = host.text()): Binding {
  // How the text changed, not only into what: several changes at once in different places leave the caret between them where it is.
  let steps: Splice[][] = []
  doc.getText('text').observe(({ delta }, t) => {
    let at = 0
    const step: Splice[] = []
    for (const { retain = 0, delete: del = 0, insert } of delta) {
      if (del || typeof insert === 'string') step.push({ at, del, ins: typeof insert === 'string' ? insert : '' })
      at += retain + del
    }
    if (t.origin !== HERE) steps.push(step)
  })
  return {
    ready: Promise.resolve(),
    get pending() { return host.text() !== agreed },
    push() {
      const text = host.text()
      if (text === agreed) return
      const now = readText(doc), next = merged(agreed, now, text)
      writeText(doc, next, HERE)
      agreed = next
      if (next !== text) host.show(next)
    },
    pull() {
      const now = readText(doc), mine = host.text(), next = merged(agreed, now, mine)
      if (next !== mine) host.show(next, mine === agreed ? steps : undefined)
      agreed = now
      steps = []
    },
    end() {}
  }
}

const elementsIn = (s: Snap) => s.pages.flatMap((p) => contentOf(s, p.id)!.elements)
/** Whether two states hold the same, told by identity. */
const same = (a: Snap, b: Snap) => a.colors === b.colors && a.sizes === b.sizes && a.fonts === b.fonts && a.pages === b.pages && a.pages.every((p) => { const x = contentOf(a, p.id), y = contentOf(b, p.id); return !!x && !!y && x.elements === y.elements && x.groups === y.groups && x.background === y.background })
const uses = (v: unknown, strings: ReadonlySet<string>): boolean => (typeof v === 'string' ? strings.has(v) : typeof v === 'object' && v !== null && Object.values(v).some((x) => uses(x, strings)))
/** Without elements whose pictures cannot be stored. */
function lacking(s: Snap, pictures: ReadonlySet<string>): Snap {
  if (!pictures.size) return s
  const some = (c: PageContent): PageContent => ({ elements: c.elements.filter((e) => !uses(e, pictures)), groups: c.groups, background: c.background })
  return { ...s, ...some(s), others: Object.fromEntries(Object.entries(s.others).map(([id, c]) => [id, some(c)])) }
}

interface Pictures { put(sha: string, bytes: Uint8Array, mime: string): Promise<void>; get(sha: string): Promise<Uint8Array | null> }
/** A picture that the server will never take. */
export class Refused extends Error {}

/**
 * `later` is called when `push` or `pull` can go on: a drag is over, or a picture has arrived.
 *
 * An element is replaced as a whole in the document, and of two people who change one at the same moment the last one wins.
 * Whoever lost sees that the other one did not know the change, and makes it again on top. So nobody's change disappears, and as
 * only one of them does so, it ends there.
 */
export function bindBoard(doc: Y.Doc, board: Board, pictures: Pictures, later: () => void, say: (text: string) => void = () => {}, agreed = board.snapshot()): Binding {
  const wire = createWire(), map = doc.getMap('elements')
  /** `unread` is when others changed something that the board does not show yet. */
  let storing = false, unread = false, ended = false, wait: ReturnType<typeof setTimeout> | undefined, storeAgain: ReturnType<typeof setTimeout> | undefined
  const loading = new Set<string>(), refused = new Set<string>()
  /** Changes of elements made here since someone else last changed them, by their clock in the document, with what the board showed before. */
  const mine = new Map<string, { clock: number; was: El }[]>()
  const itemOf = (id: string) => (map as unknown as { _map: Map<string, Y.Item> })._map.get(id)

  function note(was: Snap, now: Snap) {
    const old = new Map(elementsIn(was).map((e) => [e.id, e]))
    for (const e of elementsIn(now)) {
      const o = old.get(e.id), item = o && o !== e ? itemOf(e.id) : undefined
      if (!item || item.id.client !== doc.clientID) continue
      const list = mine.get(e.id) ?? []
      if (list.at(-1)?.clock === item.id.clock) continue
      mine.set(e.id, [...list.slice(-100), { clock: item.id.clock, was: o! }])
    }
  }
  /** What elements looked like before the changes that got lost because someone else changed them at the same moment. */
  function lost(): Map<string, El> {
    const out = new Map<string, El>()
    for (const [id, list] of mine) {
      const item = itemOf(id)
      if (item?.id.client === doc.clientID) continue
      mine.delete(id)
      if (!item || item.deleted) continue
      let known = -1
      for (let o = item.origin; o; o = (Y.getItem(doc.store, o) as Y.Item).origin ?? null) if (o.client === doc.clientID) { known = o.clock; break }
      const first = list.find((m) => m.clock > known)
      if (first) out.set(id, first.was)
    }
    return out
  }

  async function store(missing: string[]) {
    storing = true
    for (const picture of missing) {
      try { await wire.store([picture], pictures.put) } catch (e) {
        if (!(e instanceof Refused)) { storeAgain = setTimeout(() => { storing = false; if (!ended) later() }, 3000); return }
        refused.add(picture)
        say(`A picture could not be saved, so only you see it: ${e.message}`)
      }
    }
    storing = false
    if (!ended) later()
  }
  function load(missing: string[]) {
    for (const ref of missing) {
      if (loading.has(ref)) continue
      loading.add(ref)
      wire.load([ref], pictures.get).then(() => { loading.delete(ref); unread = true; if (!ended) later() }, () => setTimeout(() => { loading.delete(ref); unread = true; if (!ended) later() }, 3000))
    }
  }

  /** What the document holds, and what the others saw when they changed it. The difference is what they did. */
  function news(): { from: Snap; to: Snap } {
    const { snap, missing } = wire.read(readBoard(doc), agreed), before = lost()
    if (missing.length) load(missing)
    if (!before.size) return { from: agreed, to: snap }
    const back = (c: PageContent): PageContent => ({ elements: c.elements.map((e) => before.get(e.id) ?? e), groups: c.groups, background: c.background })
    return { from: { ...agreed, ...back(agreed), others: Object.fromEntries(Object.entries(agreed.others).map(([id, c]) => [id, back(c)])) }, to: snap }
  }
  const known = (s: Snap) => { const out = wire.write(s); if ('missing' in out) throw new Error('A picture of the document is not known'); return out.board }

  doc.on('update', (_update: Uint8Array, origin: unknown) => { if (origin !== HERE) unread = true })
  // The file has its pictures in it, so those need not be fetched again.
  const first = wire.write(agreed)
  const self: Binding = {
    ready: 'missing' in first ? wire.store(first.missing, async () => {}) : Promise.resolve(),
    get pending() { return !same(board.snapshot(), agreed) },
    push() {
      if (unread && !board.busy()) self.pull()
      const now = board.snapshot()
      if (storing || same(now, agreed)) return
      let next = lacking(now, refused), was = agreed, seen = agreed
      const out = wire.write(next)
      if ('missing' in out) return void store(out.missing)
      const mineToo = next
      if (unread) {
        // During a drag the board does not show what others changed. It must not be written over either.
        const { from, to } = news(), d = difference(from, to)
        was = to
        seen = from
        if (d) next = withDelta(next, d)
      }
      writeBoard(doc, known(next), HERE, known(was))
      note(seen, next)
      agreed = mineToo
      // Reading gives every variable a name of its own, which can depend on one that was just added or removed.
      if (was.colors !== next.colors || was.sizes !== next.sizes || was.fonts !== next.fonts || was.pages !== next.pages) { unread = true; self.pull() }
    },
    pull() {
      if (!unread) return
      // What someone holds stays in their hand until they let go.
      if (board.busy()) { clearTimeout(wait); wait = setTimeout(later, 100); return }
      unread = false
      const { from, to } = news()
      agreed = board.applyRemote(from, to)
    },
    end() { ended = true; clearTimeout(wait); clearTimeout(storeAgain) }
  }
  return self
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
/** What others show of themselves comes from their browsers, so anything can be in it. */
function otherOf(client: number, state: unknown, doc: Y.Doc): Other | null {
  const user = isObj(state) && isObj(state.user) ? state.user : null
  if (!isObj(state) || typeof user?.id !== 'string' || typeof user.name !== 'string') return null
  const { pointer: p, selection, caret, page } = state
  const place = (v: unknown) => { try { return Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(v), doc)?.index ?? null } catch { return null } }
  const anchor = isObj(caret) ? place(caret.anchor) : null, head = isObj(caret) ? place(caret.head) : null
  return {
    client, user: { id: user.id, name: user.name.slice(0, 100), image: typeof user.image === 'string' ? user.image : null },
    ...(typeof page === 'string' ? { page } : {}), ...(isObj(p) && isNum(p.x) && isNum(p.y) ? { pointer: { x: p.x, y: p.y } } : {}),
    selection: Array.isArray(selection) ? selection.filter((id) => typeof id === 'string').slice(0, MOST_SELECTED) : [], ...(anchor !== null && head !== null ? { caret: { anchor, head } } : {})
  }
}
const MOST_SELECTED = 200

export function openRoom(at: LiveRoom, host: Host, opened: Snap | string, { tell, others }: Told): Room {
  const doc = new Y.Doc(), awareness = new Awareness(doc), { board } = host
  const pictures: Pictures = {
    async put(sha, bytes, mime) {
      const r = await fetch(`${at.blobs}/${sha}`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': mime }, body: bytes as BodyInit })
      if (r.ok) return
      const why = ((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? `error ${r.status}`
      throw [400, 403, 404, 413].includes(r.status) ? new Refused(why) : new Error(why)
    },
    async get(sha) {
      const r = await fetchPatiently(`${at.blobs}/${sha}`, { credentials: 'same-origin' })
      if (r.status === 404) return null
      if (!r.ok) throw new Error(`error ${r.status}`)
      return new Uint8Array(await r.arrayBuffer())
    }
  }

  /** `asked` is once the server has been given what it was missing, from when on changes are sent as they are made. */
  let ws: WebSocket | null = null, joined = false, synced = false, ready = false, asked = false, over = false, edit = at.canEdit, tries = 0, openedAt = 0, heardAt = 0
  let retry: ReturnType<typeof setTimeout> | undefined, pushing: ReturnType<typeof setTimeout> | undefined, pulling: ReturnType<typeof setTimeout> | undefined, asking: ReturnType<typeof setTimeout> | undefined, checking: ReturnType<typeof setTimeout> | undefined
  /** Changes made here, how many of them the server has said to have, and how many it had to have for each question still open. */
  let edits = 0, confirmed = 0
  let questions: number[] = [], askedAt = -Infinity

  const binding = board
    ? bindBoard(doc, board, pictures, () => { if (joined && !over) { pull(); push() } }, (text) => host.say(text, true), opened as Snap)
    : bindText(doc, host, opened as string)
  /** Whether the tab has edits from before the person could no longer edit. They go nowhere now, so they stay unsent. */
  let stranded = false
  function allow(on: boolean) {
    stranded = !on && (stranded || (edit && binding.pending))
    edit = on
  }
  const isPending = () => (edit || stranded) && binding.pending
  const report = () => tell({ unsent: confirmed < edits || isPending() })

  const send = (data: Uint8Array) => { if (ws?.readyState === WebSocket.OPEN) ws.send(data as Uint8Array<ArrayBuffer>) }
  const message = (type: number, write: (e: encoding.Encoder) => void) => { const e = encoding.createEncoder(); encoding.writeVarUint(e, type); write(e); send(encoding.toUint8Array(e)) }

  // ---- The document ----

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === THERE) return
    edits++
    // Without a connection it stays in the document, and goes when the server asks what it is missing.
    if (asked) message(MESSAGE.sync, (e) => writeUpdate(e, update))
    ask()
  })
  /** Asks the server what is missing here. It answers in order, so by then it has stored everything that was sent before. */
  function question() {
    questions.push(edits)
    message(MESSAGE.sync, (e) => writeSyncStep1(e, doc))
  }
  function ask() {
    // Soon after a single change, and once a second while they go on: the server stores what it holds each time.
    // What a viewer sends is not stored, so there is nothing to ask about until that changes.
    if (!synced || !edit || asking || questions.length || confirmed >= edits) return
    asking = setTimeout(() => { asking = undefined; if (synced && confirmed < edits) { askedAt = performance.now(); question() } }, Math.max(300, askedAt + 1000 - performance.now()))
  }

  let pushedAt = 0, pushCost = 0, pulledAt = 0, pullCost = 0
  function push() {
    clearTimeout(pushing)
    pushing = undefined
    if (!joined || !edit || over) return report()
    const start = performance.now()
    binding.push()
    pushedAt = performance.now()
    pushCost = pushedAt - start
    report()
  }
  function pull() {
    clearTimeout(pulling)
    pulling = undefined
    if (over) return
    const start = performance.now()
    applying = true
    try { binding.pull() } finally { applying = false }
    pulledAt = performance.now()
    pullCost = pulledAt - start
    // Places in a text move with it.
    showOthers()
    // What the pull left out waits for its own turn, and what was changed here on top of it goes back.
    if (binding.pending) changed()
  }
  let applying = false
  function changed() {
    if (applying || over || !edit) return
    if (!joined) return report()
    // Typing goes at once. A drag changes a board more often than anyone needs to see.
    if (!board) return push()
    if (pushing === undefined && binding.pending) pushing = setTimeout(push, Math.max(0, Math.min(1000, Math.max(FRAME, pushCost * 4)) - (performance.now() - pushedAt)))
    report()
  }

  // ---- The connection ----

  /** Gives up a connection that does not answer. */
  let dead: (() => void) | null = null
  function connect() {
    clearTimeout(retry)
    retry = undefined
    if (over || ws || paused) return
    const s = ws = new WebSocket(at.url)
    let opened = false
    s.binaryType = 'arraybuffer'
    const end = (code = 1006, reason = '') => { clearTimeout(slow); if (ws === s) closed(code, reason, opened) }, slow = setTimeout(() => dead?.(), 20_000)
    dead = () => { end(); s.close() }
    s.onopen = () => {
      opened = true
      openedAt = heardAt = Date.now()
      questions = []
      question()
      showSelf()
    }
    s.onmessage = ({ data }: MessageEvent<ArrayBuffer | string>) => {
      if (ws !== s) return
      heardAt = Date.now()
      // The answer to `check`.
      if (typeof data === 'string') return
      try { receive(new Uint8Array(data)) } catch (e) { console.error('A message of the room could not be used', e) }
      if (synced) clearTimeout(slow)
    }
    s.onclose = (e) => end(e.code, e.reason)
  }
  function closed(code: number, reason: string, opened: boolean) {
    ws = dead = null
    synced = asked = false
    questions = []
    clearTimeout(asking); clearTimeout(checking)
    asking = checking = undefined
    removeAwarenessStates(awareness, [...awareness.getStates().keys()].filter((c) => c !== doc.clientID), THERE)
    if (over) return
    if (code === CLOSE.gone) return host.gone()
    if (code === CLOSE.signedOut) return pause()
    if (code === CLOSE.forbidden) return stop('forbidden', 'You no longer have access to this document.')
    if (code === CLOSE.tooLarge) return tooLarge()
    if (code === 1003) return stop('broken', `This document cannot be edited here. ${reason}`)
    // One that breaks off again and again right after it began is not asked for as if it were the first time.
    if (opened && Date.now() - openedAt > 10_000) tries = 0
    tell({ state: 'offline' })
    report()
    retry = setTimeout(connect, waitFor(tries++))
    // Being turned away looks like being offline from here. Another request finds out.
    if (!opened) void refused()
  }
  async function refused() {
    const r = await fetchPatiently(at.blobs.replace(/blobs$/, 'content'), { method: 'HEAD', credentials: 'same-origin' }).catch(() => null)
    if (over || ws?.readyState === WebSocket.OPEN) return
    if (r?.status === 401) pause()
    else if (r?.status === 403) stop('forbidden', 'You no longer have access to this document.')
    else if (r?.status === 404) { clearTimeout(retry); ws?.close(); host.gone() }
  }
  let paused = false
  /** The session ended. What was not sent stays in the document, and goes once the person is back: see SignedOut in CloudMenu.tsx. */
  function pause() {
    if (paused || over) return
    push()
    clearTimeout(retry); clearTimeout(pushing)
    retry = pushing = undefined
    paused = true
    allow(false)
    tell({ state: 'signed-out', canEdit: false, people: [] })
    others([])
    host.say('You are signed out. Sign in again to go on with this document.', true)
  }
  function resume() {
    if (!paused || over) return
    paused = false
    allow(at.canEdit)
    tries = 0
    tell({ state: 'offline', canEdit: edit })
    connect()
  }
  /** For good. What was not sent stays in the tab, from where it can still be copied. */
  function stop(state: LiveDoc['state'], why: string) {
    clearTimeout(retry); clearTimeout(pushing)
    report()
    over = true
    allow(false)
    const old = ws
    ws = null
    old?.close()
    tell({ state, canEdit: false, people: [] })
    others([])
    host.say(why, true)
  }
  let large = false
  /** Goes on with the next edit, which may make it smaller. */
  function tooLarge() {
    large = true
    tell({ state: 'too-large' })
    report()
    host.say('This document is too large to be saved. Your latest changes are only in this tab until you make it smaller.', true)
  }

  function receive(data: Uint8Array) {
    const d = decoding.createDecoder(data), type = decoding.readVarUint(d)
    if (type === MESSAGE.awareness) return applyAwarenessUpdate(awareness, decoding.readVarUint8Array(d), THERE)
    if (type === MESSAGE.note) {
      const note = JSON.parse(new TextDecoder().decode(data.subarray(1))) as RoomNote
      if (note.type === 'saved') host.version(note.version)
      else if (note.type === 'access') { allow(note.canEdit); if (!edit) { clearTimeout(pushing); pushing = undefined } tell({ canEdit: edit }); if (edit) push(); else report() }
      return
    }
    if (type !== MESSAGE.sync) return
    const answer = encoding.createEncoder()
    encoding.writeVarUint(answer, MESSAGE.sync)
    let news = false
    const listen = () => { news = true }
    doc.on('update', listen)
    let step: number
    try { step = readSyncMessage(d, answer, doc, THERE) } finally { doc.off('update', listen) }
    if (step === messageYjsSyncStep1) { send(encoding.toUint8Array(answer)); asked = true; return ask() }
    if (step === messageYjsSyncStep2) {
      const had = questions.shift()
      // Nothing of someone who may only read is stored.
      if (had !== undefined && synced && edit) confirmed = Math.max(confirmed, had)
      if (!synced) {
        synced = true
        large = false
        tell({ state: 'live', canEdit: edit })
        begin()
      }
      ask()
    }
    if (news) schedulePull()
    report()
  }
  /** From now on the document has its content, and what was changed in the tab until now comes on top. */
  function begin() {
    if (!ready || !synced || joined || over) return
    joined = true
    pull()
    push()
  }
  function schedulePull() {
    if (!joined) return
    // Text is put in place at once, so what is typed next is typed into what the others see.
    if (!board) return pull()
    if (pulling === undefined) pulling = setTimeout(pull, Math.max(0, Math.min(1000, Math.max(FRAME / 2, pullCost * 4)) - (performance.now() - pulledAt)))
  }

  /** A connection can be dead without anyone noticing. The server answers this without waking up. */
  function check() {
    if (!ws) return tries ? connect() : undefined
    if (checking || ws.readyState !== WebSocket.OPEN) return
    const since = Date.now(), s = ws
    s.send('ping')
    checking = setTimeout(() => { checking = undefined; if (ws === s && heardAt < since) dead?.() }, 5000)
  }
  const beat = setInterval(() => { if (ws && Date.now() - heardAt > 25_000) check() }, 5000)
  const awake = () => { if (!ws && !large && !over) { tries = 0; connect() } else check() }
  const hide = () => { if (document.visibilityState === 'hidden') hurry(); else awake() }
  const listeners: [EventTarget, string, () => void][] = [[window, 'online', awake], [window, 'focus', awake], [window, 'offline', check], [window, 'pagehide', hurry], [window, 'openpleat:signed-in', resume], [document, 'visibilitychange', hide]]
  for (const [on, name, fn] of listeners) on.addEventListener(name, fn)
  function hurry() {
    if (pushing !== undefined) push()
    if (!asking) return
    clearTimeout(asking)
    asking = undefined
    if (synced && confirmed < edits) question()
  }

  // ---- Who else is here ----

  let state: Record<string, unknown> = { user: at.me }, showing: ReturnType<typeof setTimeout> | undefined, shownAt = 0
  const showSelf = () => message(MESSAGE.awareness, (e) => encoding.writeVarUint8Array(e, encodeAwarenessUpdate(awareness, [doc.clientID])))
  awareness.setLocalState(state)
  awareness.on('update', ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
    if (origin !== THERE && [...added, ...updated, ...removed].includes(doc.clientID)) showSelf()
  })
  awareness.on('change', () => showOthers())
  function show(p: Record<string, unknown>) {
    state = { ...state, ...p }
    if (showing !== undefined || over) return
    showing = setTimeout(() => { showing = undefined; shownAt = performance.now(); awareness.setLocalState(state) }, Math.max(0, FRAME - (performance.now() - shownAt)))
  }
  function showOthers() {
    const all = [...awareness.getStates()].flatMap(([client, s]) => (client === doc.clientID ? [] : (otherOf(client, s, doc) ?? [])))
    others(all)
    const people = new Map<string, Peer>()
    for (const { user } of all) if (user.id !== at.me.id && !people.has(user.id)) people.set(user.id, user)
    const list = [...people.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
    if (JSON.stringify(list) !== shownPeople) { shownPeople = JSON.stringify(list); tell({ people: list }) }
  }
  let shownPeople = '[]'
  const offBoard = board?.store.subscribe((s, was) => {
    if (s.page !== was.page || s.selection !== was.selection) show({ page: s.page, selection: s.selection.slice(0, MOST_SELECTED), ...(s.page !== was.page ? { pointer: undefined } : {}) })
  })
  if (board) show({ page: board.get().page, selection: [] })

  tell({ canEdit: edit })
  report()
  void binding.ready.then(() => { ready = true; begin() })
  connect()
  return {
    changed() {
      changed()
      if (large && !ws && !retry) retry = setTimeout(connect, 2000)
    },
    hurry,
    point: (pointer) => show({ pointer: pointer ? { x: Math.round(pointer.x * 10) / 10, y: Math.round(pointer.y * 10) / 10 } : undefined }),
    caret(c) {
      if (!joined || board) return
      const place = (i: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(doc.getText('text'), Math.min(i, doc.getText('text').length)))
      show({ caret: c ? { anchor: place(c.anchor), head: place(c.head) } : undefined })
    },
    leave() {
      hurry()
      over = true
      for (const t of [retry, pushing, pulling, asking, checking, showing]) clearTimeout(t)
      clearInterval(beat)
      for (const [on, name, fn] of listeners) on.removeEventListener(name, fn)
      offBoard?.()
      binding.end()
      // Says goodbye, so the others do not wait for it to time out.
      awareness.destroy()
      const old = ws
      ws = null
      old?.close(1000)
      doc.destroy()
    }
  }
}
