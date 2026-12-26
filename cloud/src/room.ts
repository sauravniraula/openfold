import { DurableObject } from 'cloudflare:workers'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import { canEdit, CLOSE, MAX_DOCUMENT, MESSAGE, type CloudFile, type Peer, type RoomNote } from '../../src/shared/cloud'
import { attach, blobsIn, boardFile, boardFrom, detach, fileOfDoc, fillDoc, FILL_VERSION, readBoard, writeBoard, type BoardJson, type LiveKind } from '../../src/shared/collab'
import { roleIn } from './access'
import type { Env } from './env'
import { fail } from './http'
import { blobKey, commitContent, fileOf, keyOf, sha256 } from './store'

/**
 * The room of one document: everyone who has it open is connected to it, and nothing else writes the document.
 *
 * Where things are:
 * - What people send is in the SQLite storage of the object (`log`) before anyone else sees it.
 * - Two seconds after the last edit, and at least every ten, the file goes to R2 with `commitContent`, and beside it, under
 *   `y/<version>`, the Yjs state it was made from. Then the log is cleared. An alarm does this, so it survives a restart.
 * - The version in D1 decides. A state is found by the version of its file, so whatever was interrupted, the state of the
 *   version in D1 with the log on top is all there is. Applying an update twice changes nothing.
 *
 * Someone can come back after a day with the Yjs doc of that time. Two docs that were filled apart from each other merge into the
 * text twice, so a room goes on with the history people know, in three ways, and clients need to do nothing for it:
 * - With a state in R2, that is the history.
 * - Without one, nobody ever edited this version in a room. The doc is filled by a client id that follows from the object in R2,
 *   so every room fills it the same.
 * - Histories do end: when a file nobody has open is replaced, and when a history has grown much larger than its document and is
 *   started over. Ids of fills are larger than those of people. One that a room does not know shows a doc of an earlier history,
 *   and what that fill had written is deleted in it. When starting over, all that was in the old history is entered as deleted,
 *   which Yjs keeps for whoever still has it. What such a person wrote offline is in neither, so it stays.
 * - Of two entries of a map that know nothing of each other, Yjs keeps the one with the larger id and deletes the other for
 *   everyone. So ids of fills go up with time: the later history counts. What a person did offline to a thing that is in both
 *   is done again by the room (`redo`).
 */

export type Written = { ok: true; file: CloudFile } | { ok: false; code: 'conflict' | 'not-found' | 'too-large' | 'bad-request'; file?: CloudFile }
/** What live.ts found out about a connection, in a header that only it sets. */
export interface Facts { file: CloudFile; peer: Peer; session: string }
export const FACTS = 'x-openpleat-room'

/** Kept with a connection while the object sleeps. `client` is its id in the awareness, `state` what it shows there. */
interface Info { peer: Peer; session: string; canEdit: boolean; checked: number; client?: number; clock?: number; state?: string; out?: true }

const SECOND = 1000, MINUTE = 60 * SECOND
const PAUSE = 2 * SECOND, LONGEST_WAIT = 10 * SECOND, RECHECK = 5 * MINUTE
/** How long a change can wait to be stored together with the next ones. A page asks about its changes sooner. */
const HOLD = 2 * SECOND
export const MAX_CONNECTIONS = 50
/** Messages of one connection: so many at once, and so many each second after that. */
const BURST = 1000, RATE = 200
const MAX_MESSAGE = MAX_DOCUMENT + 64 * 1024, MAX_AWARENESS = 64 * 1024
/** A row of SQLite holds 2 MB, and a connection keeps 16 KB while the object sleeps. */
const CHUNK = 1024 * 1024, MAX_KEPT = 4000
/** Below this, a history is not worth starting over. */
const SMALL_STATE = 64 * 1024
/** Someone can have stored a picture and lost the connection before the element with it was sent. */
const BLOB_GRACE = 24 * 60 * MINUTE
const FIRST_FILL = 2 ** 32
/** The origin of changes that are in R2 already. */
const STORED = Symbol('stored')

/** The origin of what the room does for a person, who has to be told as well. */
class Again { constructor(readonly ws: WebSocket) {} }

class Unreadable extends Error {}

const stateKey = (file: CloudFile, version: string) => keyOf(file, `y/${version}`)
const kindOf = (file: CloudFile): LiveKind | null => (file.kind === 'canvas' || file.kind === 'markdown' || file.kind === 'html' ? file.kind : null)
function textOf(data: ArrayBuffer | Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) } catch { throw new Unreadable('This file is not a text in UTF-8.') }
}
const newestOf = (doc: Y.Doc) => Y.decodeStateVector(Y.encodeStateVector(doc))

/** An update that only deletes: everything these clients wrote before the given clocks. */
function forgetting(clocks: Map<number, number>): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, 0)
  encoding.writeVarUint(e, clocks.size)
  for (const [client, clock] of clocks) for (const n of [client, 1, 0, clock]) encoding.writeVarUint(e, n)
  return encoding.toUint8Array(e)
}
/** Fills that a doc with these clocks has and ours has not. */
const foreign = (doc: Y.Doc, clocks: Map<number, number>) => new Map([...clocks].filter(([client, clock]) => client >= FIRST_FILL && clock > 0 && !Y.getState(doc.store, client)))

/** Later ones are larger, and none is that of a person. Yjs goes up to 2 ** 53, which is far ahead. */
const fillId = (time: number, version = 1023) => time * 1024 + version

/** The same document without its past. */
function startedOver(doc: Y.Doc, kind: LiveKind): Uint8Array {
  const next = new Y.Doc()
  next.clientID = Math.max(fillId(Date.now()), ...[...newestOf(doc).keys()].map((id) => (id >= FIRST_FILL ? id + 1 : 0)))
  if (kind === 'canvas') writeBoard(next, readBoard(doc)); else fillDoc(next, kind, fileOfDoc(doc, kind))
  Y.applyUpdate(next, forgetting(newestOf(doc)))
  if (doc.store.pendingDs) Y.applyUpdateV2(next, doc.store.pendingDs)
  return Y.encodeStateAsUpdate(next)
}

/** Does again what a person did to a board in an earlier history and what lost against the fill of this one. `structs` are what they sent, `gone` what is known to be over. */
function redo(doc: Y.Doc, structs: (Y.Item | Y.GC | Y.Skip)[], gone: Uint8Array | null): void {
  const over = gone ? Y.decodeUpdateV2(gone).ds.clients : new Map<number, { clock: number; len: number }[]>()
  for (const s of structs) {
    if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentAny) || s.id.client >= FIRST_FILL || Y.getState(doc.store, s.id.client) <= s.id.clock) continue
    if (over.get(s.id.client)?.some((r) => r.clock <= s.id.clock && s.id.clock < r.clock + r.len)) continue
    // What it belongs to is only known where it was put into the doc, and its content is only left in what was sent.
    const there = Y.getItem(doc.store, s.id)
    if (!(there instanceof Y.Item) || !there.deleted || there.parentSub === null) continue
    const map = there.parent as Y.Map<unknown>
    if (map._map.get(there.parentSub)!.id.client >= FIRST_FILL) map.set(there.parentSub, s.content.arr.at(-1))
  }
}

const message = (type: number, write: (e: encoding.Encoder) => void) => { const e = encoding.createEncoder(); encoding.writeVarUint(e, type); write(e); return encoding.toUint8Array(e) }
/** Of y-protocols: 0 asks for what is missing, 1 answers that, 2 is a change. */
const syncMessage = (step: 0 | 1 | 2, data: Uint8Array) => message(MESSAGE.sync, (e) => { encoding.writeVarUint(e, step); encoding.writeVarUint8Array(e, data) })
const noteMessage = (note: RoomNote) => { const text = new TextEncoder().encode(JSON.stringify(note)), all = new Uint8Array(text.length + 1); all[0] = MESSAGE.note; all.set(text, 1); return all }
const awarenessMessage = (states: { client: number; clock: number; state: string }[]) => message(MESSAGE.awareness, (e) => {
  const inner = encoding.createEncoder()
  encoding.writeVarUint(inner, states.length)
  for (const s of states) { encoding.writeVarUint(inner, s.client); encoding.writeVarUint(inner, s.clock); encoding.writeVarString(inner, s.state) }
  encoding.writeVarUint8Array(e, encoding.toUint8Array(inner))
})

export class Room extends DurableObject<Env> {
  private doc: Y.Doc | null = null
  /** As last seen in D1. Its version is the one `doc` with the log goes on from. */
  private file: CloudFile | null = null
  /** About how large the file is with its pictures, and how large those are. */
  private size = 0
  private pictures = new Map<string, number>()
  /** Reads, writes and everything else that must not overlap run one after the other, and so do the messages. */
  private work: Promise<unknown> = Promise.resolve()
  private messages: Promise<unknown> = Promise.resolve()
  private alarmAt = 0
  private firstEdit = 0
  private lastEdit = 0
  private failures = 0
  private notBefore = 0
  private rates = new WeakMap<WebSocket, { left: number; at: number }>()
  private lastRow = 0
  /** Changes that are in the doc and not in the log yet, see `store`. They stay here until they are. */
  private held: { update: Uint8Array; by: string }[] = []
  private storing: ReturnType<typeof setTimeout> | undefined
  /** Changed by tests. */
  blobGrace = BLOB_GRACE

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // Lets a client find out whether the connection still works, without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  // ---- What the Worker calls ----

  /** The content with what was edited last. */
  async read(file: CloudFile): Promise<{ data: Uint8Array; version: string } | null> {
    return this.alone(async () => {
      if (this.isOpen) await this.flush()
      const now = await fileOf(this.env, file.workspace, file.id)
      if (!now?.version) return null
      const object = await this.env.FILES.get(keyOf(now, now.version))
      if (!object) throw new Error(`The content of ${file.id} is missing`)
      return { data: new Uint8Array(await object.arrayBuffer()), version: now.version }
    })
  }

  /** Replaces the content, if it still is what the sender knows. People who have it open see the change and go on. */
  async write(file: CloudFile, data: Uint8Array, ifMatch: string, by: string): Promise<Written> {
    if (data.byteLength > MAX_DOCUMENT) return { ok: false, code: 'too-large' }
    const kind = kindOf(file)
    let text: string, board: BoardJson | null = null
    try {
      if (!kind) throw new Unreadable('This is not a document.')
      text = textOf(data)
      if (kind === 'canvas') board = boardFrom(text)
    } catch { return { ok: false, code: 'bad-request' } }

    const conflict = async (): Promise<Written> => { const now = await fileOf(this.env, file.workspace, file.id); return now ? { ok: false, code: 'conflict', file: now } : { ok: false, code: 'not-found' } }
    return this.alone(async () => {
      let now = await fileOf(this.env, file.workspace, file.id)
      if (!now?.version) return { ok: false, code: 'not-found' }
      if (!this.isOpen && !await this.env.FILES.head(stateKey(now, now.version))) {
        // Nobody has it open or ever edited it here, so there is nothing to merge with.
        if (now.version !== ifMatch) return conflict()
        const done = await commitContent(this.env, now, data, by)
        return done ? { ok: true, file: done } : conflict()
      }
      try {
        if (board) board = await this.withoutPictures(now, board)
        // What arrives while the last edits are written makes another version, which then is not the one the sender knows.
        for (;;) {
          if (this.isOpen) await this.flush()
          if (!await this.load(now)) return { ok: false, code: 'not-found' }
          now = this.file!
          if (now.version !== ifMatch) return conflict()
          if (!this.dirty) break
        }
        const version = await sha256(data)
        if (version === now.version) return { ok: true, file: now }

        // Made beside the doc, so nobody sees it before it is stored. Whatever people do meanwhile merges with it.
        const next = new Y.Doc(), changes: Uint8Array[] = []
        Y.applyUpdate(next, Y.encodeStateAsUpdate(this.doc!))
        next.on('update', (u: Uint8Array) => changes.push(u))
        if (board) writeBoard(next, board); else fillDoc(next, kind!, text)
        await this.env.FILES.put(stateKey(now, version), Y.encodeStateAsUpdate(next))
        const done = await commitContent(this.env, now, data, by)
        if (!done) return conflict()
        this.size = data.byteLength
        // The file has everything in it.
        this.waiting = 0
        if (this.doc) for (const u of changes) Y.applyUpdate(this.doc, u, STORED)
        await this.moved(now, done)
        if (this.isOpen && !this.dirty) this.tell(noteMessage({ type: 'saved', version }))
        return { ok: true, file: done }
      } finally {
        if (!this.isOpen) this.forget()
      }
    })
  }

  /** A person was removed or has another role. */
  async accessChanged(user: string): Promise<void> {
    await this.alone(async () => {
      const place = this.place
      if (!place) return
      const role = await roleIn(this.env, user, place.workspace)
      for (const ws of this.sockets()) if (this.info(ws).peer.id === user) this.allow(ws, role && canEdit(role))
    })
    await this.settle()
  }

  /** The file is gone. */
  async close(): Promise<void> {
    await this.alone(() => this.end())
  }

  // ---- Connections ----

  async fetch(request: Request): Promise<Response> {
    const facts = JSON.parse(decodeURIComponent(request.headers.get(FACTS) ?? 'null')) as Facts | null
    if (!facts || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return fail('bad-request', 'This is only for live editing.').getResponse()
    const { 0: client, 1: server } = new WebSocketPair()
    try {
      const refused = await this.alone(async () => {
        const { file, peer, session } = facts
        if (this.sockets().length >= MAX_CONNECTIONS) return fail('too-many', 'Too many people have this document open.')
        if (!this.sockets().length) {
          // With the alarm first, a room that stops right here still takes its row away again.
          if (!this.isOpen) this.open(file)
          this.arm(Date.now() + MINUTE)
          await this.env.DB.prepare('INSERT OR REPLACE INTO open_room (file, workspace) VALUES (?, ?)').bind(file.id, file.workspace).run()
        }
        if (!await this.load()) return fail('not-found', 'This file no longer exists.')
        // Asked after the row is there: a change of access from now on reaches this room.
        const role = await roleIn(this.env, peer.id, file.workspace)
        if (!role) return fail('not-found', 'This file no longer exists.')
        this.ctx.acceptWebSocket(server)
        server.serializeAttachment({ peer, session, canEdit: canEdit(role), checked: Date.now() } satisfies Info)
        // Before anything else: whoever lost the right to edit while away must not take their edits for saved.
        this.send(server, noteMessage({ type: 'access', canEdit: canEdit(role) }))
        this.send(server, syncMessage(0, Y.encodeStateVector(this.doc!)))
        const others = this.sockets().flatMap((ws) => { const { client, clock, state } = this.info(ws); return client !== undefined && state ? [{ client, clock: clock!, state }] : [] })
        if (others.length) this.send(server, awarenessMessage(others))
        return null
      })
      if (refused) { await this.settle(); return refused.getResponse() }
    } catch (e) {
      await this.settle()
      if (!(e instanceof Unreadable)) throw e
      // An answer to the request itself would not reach the page.
      server.accept()
      server.close(1003, e.message)
    }
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    await this.inOrder(async () => {
      if (this.info(ws).out) return
      try {
        if (typeof data === 'string') throw new Error('Not a message of this protocol')
        if (!this.mayGoOn(ws)) return this.drop(ws, 1008, 'Too many messages')
        if (data.byteLength > MAX_MESSAGE) return this.drop(ws, CLOSE.tooLarge, 'Too large')
        if (Date.now() - this.info(ws).checked > RECHECK) { await this.check(ws); if (this.info(ws).out) return }
        await this.receive(ws, new Uint8Array(data))
      } catch (e) {
        // Of this connection only. Its content stays out of the log.
        console.error('A message could not be used:', e instanceof Error ? e.message : 'unknown')
        this.drop(ws, 1007, 'This message could not be read')
      }
    })
    if (this.info(ws).out) await this.settle()
  }
  async webSocketClose(ws: WebSocket): Promise<void> {
    // Messages that came before are used first.
    await this.inOrder(async () => { this.leave(ws); try { ws.close(1000) } catch { /* Closed already. */ } })
    await this.settle()
  }
  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws)
  }

  private async receive(ws: WebSocket, data: Uint8Array): Promise<void> {
    const d = decoding.createDecoder(data), type = decoding.readVarUint(d)
    if (type === MESSAGE.awareness) return this.present(ws, decoding.readVarUint8Array(d))
    if (type !== MESSAGE.sync) throw new Error('Unknown type')
    const step = decoding.readVarUint(d), content = decoding.readVarUint8Array(d)
    if (step > 2) throw new Error('Unknown step')
    if (!this.doc && !await this.alone(() => this.load())) return
    if (step === 0) {
      // The answer tells the page that everything it sent before is kept.
      this.store()
      const theirs = Y.decodeStateVector(content), missing = Y.encodeStateAsUpdate(this.doc!, content), old = foreign(this.doc!, theirs)
      this.send(ws, syncMessage(1, old.size ? Y.mergeUpdates([missing, forgetting(old)]) : missing))
    } else if (this.info(ws).canEdit) await this.edit(ws, content, step === 2)
  }

  private async edit(ws: WebSocket, update: Uint8Array, live: boolean): Promise<void> {
    const { structs, ds } = Y.decodeUpdate(update), doc = this.doc!, kind = kindOf(this.file!)!
    if (structs.length) {
      const grows = update.byteLength + await this.weigh(kind, new TextDecoder('latin1').decode(update))
      if (this.size + grows > MAX_DOCUMENT) this.size = await this.measure(kind)
      if (this.size + grows > MAX_DOCUMENT) return this.drop(ws, CLOSE.tooLarge, 'This document is too large')
      this.size += grows
    }
    // The weighing waited, and the doc is another one if it could not be used.
    if (this.doc !== doc) return this.inDoc(() => this.edit(ws, update, live))
    if (structs.length || ds.clients.size) {
      const clocks = new Map<number, number>()
      for (const s of structs) clocks.set(s.id.client, Math.max(clocks.get(s.id.client) ?? 0, s.id.clock + s.length))
      const old = foreign(doc, clocks), was = old.size ? fileOfDoc(doc, kind) : ''
      if (old.size) this.store()
      const rows = this.lastRow
      try {
        const gone = doc.store.pendingDs
        Y.applyUpdate(doc, old.size ? Y.mergeUpdates([update, forgetting(old)]) : update, ws)
        doc.transact(() => redo(doc, structs, gone), new Again(ws))
      } catch (e) {
        // Some of it may be in the doc, but not in the storage.
        this.forget()
        throw e
      }
      // Of another history, and now deleted in it. This has to be kept, because what the person writes next can refer to it.
      if (old.size) this.store()
      if (old.size && was === fileOfDoc(doc, kind)) this.ctx.storage.sql.exec('UPDATE log SET edit = 0 WHERE id > ?', rows)
      // It goes on from something that never got here. An answer to this question is no reason to ask again.
      if (live && doc.store.pendingStructs) this.send(ws, syncMessage(0, Y.encodeStateVector(doc)))
    }
    // Nothing new, so everything this person has is stored.
    if (!this.dirty && !this.waiting) this.send(ws, noteMessage({ type: 'saved', version: this.file!.version! }))
  }
  private async inDoc(then: () => Promise<void>): Promise<void> { if (this.doc || await this.alone(() => this.load())) await then() }

  /** Everything that changes the doc comes through here. */
  private changed(update: Uint8Array, origin: unknown): void {
    if (origin !== STORED) {
      this.held.push({ update, by: this.info(origin instanceof Again ? origin.ws : origin as WebSocket).peer.id })
      this.storeSoon()
      this.lastEdit = Date.now()
      this.firstEdit ||= this.lastEdit
      this.arm(Math.min(this.lastEdit + PAUSE, this.firstEdit + LONGEST_WAIT))
    }
    this.tell(syncMessage(2, update), origin)
  }

  /**
   * Puts the held changes into the log, as one row. Each row written counts towards a daily limit, and a drag makes twenty changes a second.
   * If the object stops before, the pages still have them: they send what the room is missing when they connect again.
   */
  private store(): void {
    clearTimeout(this.storing)
    this.storing = undefined
    if (!this.held.length) return
    const update = this.held.length > 1 ? Y.mergeUpdates(this.held.map((h) => h.update)) : this.held[0].update, { by } = this.held.at(-1)!, id = this.lastRow + 1
    try {
      this.ctx.storage.transactionSync(() => {
        for (let part = 0; part * CHUNK < update.length; part++) this.ctx.storage.sql.exec('INSERT INTO log (id, part, by, edit, data) VALUES (?, ?, ?, 1, ?)', id, part, by, update.slice(part * CHUNK, (part + 1) * CHUNK).buffer)
      })
    } catch (e) { this.storeSoon(); throw e }
    this.lastRow = id
    this.held = []
  }
  /** The timer also keeps the object from going to sleep with something held. */
  private storeSoon(): void {
    this.storing ??= setTimeout(() => { this.storing = undefined; try { this.store() } catch (e) { console.error('Changes could not be stored. This is tried again.', e) } }, HOLD)
  }

  /** What others see of a person. It is only passed on for the one client id a connection has, and always with the person's own name. */
  private present(ws: WebSocket, update: Uint8Array): void {
    if (update.byteLength > MAX_AWARENESS) return
    const d = decoding.createDecoder(update), info = this.info(ws)
    for (let n = decoding.readVarUint(d); n > 0; n--) {
      const client = decoding.readVarUint(d), clock = decoding.readVarUint(d), state: unknown = JSON.parse(decoding.readVarString(d))
      if (state !== null && (typeof state !== 'object' || Array.isArray(state))) throw new Error('Not a state')
      if (info.client === undefined) {
        const owner = this.sockets().find((o) => o !== ws && this.info(o).client === client)
        // After an interruption, a person can be back before the old connection is found to be dead.
        if (owner && this.info(owner).session !== info.session) continue
        if (owner) this.keep(owner, { client: undefined, state: undefined })
        info.client = client
      }
      if (client !== info.client || (info.clock !== undefined && (clock < info.clock || (clock === info.clock && state !== null)))) continue
      const text = state === null ? 'null' : JSON.stringify({ ...state, user: info.peer })
      // Without the rest, someone who joins later still sees who is here. It comes again within 15 seconds.
      Object.assign(info, { clock, state: state === null ? undefined : text.length <= MAX_KEPT ? text : JSON.stringify({ user: info.peer }) })
      this.keep(ws, info)
      this.tell(awarenessMessage([{ client, clock, state: text }]), ws)
    }
  }

  private info(ws: WebSocket): Info { return ws.deserializeAttachment() as Info }
  private keep(ws: WebSocket, more: Partial<Info>): void { ws.serializeAttachment({ ...this.info(ws), ...more }) }
  private sockets(): WebSocket[] { return this.ctx.getWebSockets().filter((ws) => ws.readyState === 1 && !this.info(ws)?.out) }
  private send(ws: WebSocket, data: Uint8Array): void {
    try { ws.send(data) } catch { /* It is closing, and its end is told on its own. */ }
  }
  private tell(data: Uint8Array, except?: unknown): void { for (const ws of this.sockets()) if (ws !== except) this.send(ws, data) }

  private mayGoOn(ws: WebSocket): boolean {
    const now = Date.now(), r = this.rates.get(ws) ?? { left: BURST, at: now }
    r.left = Math.min(BURST, r.left + ((now - r.at) / SECOND) * RATE) - 1
    r.at = now
    this.rates.set(ws, r)
    return r.left >= 0
  }

  /** Whether the person still is signed in and may be here. */
  private async check(ws: WebSocket): Promise<void> {
    const info = this.info(ws), place = this.place
    if (!place) return
    try {
      const [role, expires] = await Promise.all([roleIn(this.env, info.peer.id, place.workspace), this.env.DB.prepare('SELECT expiresAt FROM session WHERE id = ?').bind(info.session).first<string>('expiresAt')])
      if (!expires || new Date(expires).getTime() < Date.now()) return this.drop(ws, CLOSE.signedOut, 'Signed out')
      this.keep(ws, { checked: Date.now() })
      this.allow(ws, role && canEdit(role))
    } catch (e) {
      // The database cannot be asked. Nobody is thrown out for that, and it is asked again in a minute.
      console.error('Access could not be checked', e)
      this.keep(ws, { checked: Date.now() - RECHECK + MINUTE })
    }
  }
  private allow(ws: WebSocket, edit: boolean | null): void {
    if (edit === null) return this.drop(ws, CLOSE.forbidden, 'No access')
    if (edit === this.info(ws).canEdit) return
    this.keep(ws, { canEdit: edit })
    this.send(ws, noteMessage({ type: 'access', canEdit: edit }))
    // What the person did as a viewer was passed over, and is asked for now.
    if (edit && this.doc) this.send(ws, syncMessage(0, Y.encodeStateVector(this.doc)))
  }
  private drop(ws: WebSocket, code: number, reason: string): void {
    this.leave(ws)
    try { ws.close(code, reason) } catch { /* Closed already. */ }
  }
  private leave(ws: WebSocket): void {
    const { client, clock, state, out } = this.info(ws)
    if (out) return
    this.keep(ws, { out: true, client: undefined, state: undefined })
    if (client !== undefined && state) this.tell(awarenessMessage([{ client, clock: clock!, state: 'null' }]))
  }

  // ---- The document ----

  private alone<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.work.then(fn)
    this.work = run.catch(() => {})
    return run
  }
  private inOrder(fn: () => Promise<void>): Promise<void> {
    const run = this.messages.then(fn)
    this.messages = run.catch(() => {})
    return run
  }

  /** An object without tables is one that has nothing to do. */
  private get isOpen(): boolean { return this.ctx.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'place'").toArray().length > 0 }
  private get place(): { workspace: string; id: string } | null { return this.isOpen ? this.ctx.storage.sql.exec<{ workspace: string; id: string }>('SELECT workspace, id FROM place').one() : null }
  /** How often the file was written without a picture that still is on its way. 0 when none is missing. */
  private get waiting(): number { return this.isOpen ? this.ctx.storage.sql.exec<{ waiting: number }>('SELECT waiting FROM place').one().waiting : 0 }
  private set waiting(n: number) { if (this.isOpen) this.ctx.storage.sql.exec('UPDATE place SET waiting = ?', n) }
  private get dirty(): boolean { return this.held.length > 0 || (this.isOpen && this.ctx.storage.sql.exec('SELECT 1 FROM log LIMIT 1').toArray().length > 0) }
  private open(file: CloudFile): void {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec('CREATE TABLE place (workspace TEXT, id TEXT, waiting INTEGER)')
      // `edit` is 0 for changes of the history that leave the document as it is.
      this.ctx.storage.sql.exec('CREATE TABLE log (id INTEGER, part INTEGER, by TEXT, edit INTEGER, data BLOB, PRIMARY KEY (id, part)) WITHOUT ROWID')
      this.ctx.storage.sql.exec('INSERT INTO place VALUES (?, ?, 0)', file.workspace, file.id)
    })
  }
  private forget(): void {
    this.doc = null
    this.file = null
  }

  /** Makes the doc from R2 and the log, if it is not there. False when the file is gone. */
  private async load(place: { workspace: string; id: string } | null = this.place): Promise<boolean> {
    if (this.doc) return true
    const file = place && await fileOf(this.env, place.workspace, place.id), kind = file && kindOf(file)
    if (!file?.version || !kind) return false
    const doc = new Y.Doc(), state = await this.env.FILES.get(stateKey(file, file.version))
    if (state) Y.applyUpdate(doc, new Uint8Array(await state.arrayBuffer()))
    else {
      const object = await this.env.FILES.get(keyOf(file, file.version))
      if (!object) throw new Error(`The content of ${file.id} is missing`)
      const text = textOf(await object.arrayBuffer()), own = doc.clientID
      let board: BoardJson | null = null
      if (kind === 'canvas') {
        try { board = boardFrom(text) } catch (e) { throw new Unreadable((e as Error).message) }
        board = await this.withoutPictures(file, board)
      }
      doc.clientID = fillId(object.uploaded.getTime(), FILL_VERSION)
      if (board) writeBoard(doc, board); else fillDoc(doc, kind, text)
      doc.clientID = own
    }
    let size = file.size
    if (this.isOpen) {
      const parts: Uint8Array[] = []
      let last = -1
      const use = () => { if (parts.length) { const u = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { u.set(p, at); at += p.length } Y.applyUpdate(doc, u); size += u.length; parts.length = 0 } }
      for (const row of this.ctx.storage.sql.exec<{ id: number; data: ArrayBuffer }>('SELECT id, data FROM log ORDER BY id, part')) {
        if (row.id !== last) use()
        last = row.id
        parts.push(new Uint8Array(row.data))
      }
      use()
      this.lastRow = Math.max(this.lastRow, last)
      for (const { update } of this.held) { Y.applyUpdate(doc, update); size += update.length }
    }
    doc.on('update', (u: Uint8Array, origin: unknown) => { if (this.doc === doc) this.changed(u, origin) })
    Object.assign(this, { doc, file, size })
    return true
  }

  /** The board with its pictures in R2, where the page gets them one by one. */
  private withoutPictures(file: CloudFile, board: BoardJson): Promise<BoardJson> {
    return detach(board, async (sha, bytes, contentType) => {
      this.pictures.set(sha, bytes.byteLength)
      const key = blobKey(file, sha)
      if (!await this.env.FILES.head(key)) await this.env.FILES.put(key, bytes, { httpMetadata: { contentType } })
    })
  }
  /** What the pictures that a text refers to add to the file. */
  private async weigh(kind: LiveKind, text: string): Promise<number> {
    let sum = 0
    if (kind === 'canvas') for (const sha of blobsIn(text)) {
      if (!this.pictures.has(sha)) { const found = await this.env.FILES.head(blobKey(this.file!, sha)); if (found) this.pictures.set(sha, found.size) }
      sum += Math.ceil(((this.pictures.get(sha) ?? 0) * 4) / 3)
    }
    return sum
  }
  private async measure(kind: LiveKind): Promise<number> {
    const text = fileOfDoc(this.doc!, kind)
    return new TextEncoder().encode(text).byteLength + await this.weigh(kind, text)
  }

  /** The file as it is now, with its pictures in it. */
  private async content(doc: Y.Doc, kind: LiveKind, file: CloudFile): Promise<{ data: Uint8Array; missing: boolean }> {
    if (kind !== 'canvas') return { data: new TextEncoder().encode(fileOfDoc(doc, kind)), missing: false }
    let missing = false
    const board = await attach(readBoard(doc), async (sha) => {
      const object = await this.env.FILES.get(blobKey(file, sha))
      if (!object) { missing = true; return null }
      return new Uint8Array(await object.arrayBuffer())
    })
    return { data: new TextEncoder().encode(boardFile(board)), missing }
  }

  /** Writes to R2 what is in the log. Edits that arrive meanwhile stay in it. */
  private async flush(): Promise<void> {
    const { waiting } = this
    if (!this.dirty && !waiting) return
    if (!await this.load()) return this.end()
    this.store()
    const doc = this.doc!, file = this.file!, upTo = this.lastRow, state = Y.encodeStateAsUpdate(doc)
    const [last] = this.ctx.storage.sql.exec<{ by: string }>('SELECT by FROM log WHERE edit = 1 ORDER BY id DESC LIMIT 1').toArray()
    let now = file
    if (last || waiting) {
      const { data, missing } = await this.content(doc, kindOf(file)!, file), version = await sha256(data)
      await this.env.FILES.put(stateKey(file, version), state)
      if (version !== file.version) {
        let done = await commitContent(this.env, file, data, last?.by ?? file.updatedBy)
        if (!done) {
          done = await fileOf(this.env, file.workspace, file.id)
          if (!done) return this.end()
          // Either the answer to an earlier try got lost, or something else wrote the document, which is not meant to happen.
          if (done.version !== version) { this.file = done; throw new Error(`${file.id} was changed outside of its room`) }
        }
        now = done
      }
      this.size = data.byteLength
      this.waiting = missing && waiting < 30 && this.sockets().length ? (last ? 1 : waiting + 1) : 0
    } else await this.env.FILES.put(stateKey(file, file.version!), state)
    this.ctx.storage.sql.exec('DELETE FROM log WHERE id <= ?', upTo)
    if (this.file) this.file = now
    if (now !== file) await this.moved(file, now)
    this.firstEdit = this.dirty ? Date.now() : 0
    if (this.dirty) this.arm(this.firstEdit + PAUSE)
    // A picture can take longer than the element that shows it. The file is written again once it is there.
    else if (this.waiting) this.arm(Date.now() + LONGEST_WAIT)
    else this.tell(noteMessage({ type: 'saved', version: now.version! }))
  }
  private async moved(from: CloudFile, to: CloudFile): Promise<void> {
    if (this.file) this.file = to
    // One that is left is found when the room empties.
    if (from.version !== to.version) await this.env.FILES.delete(stateKey(from, from.version!)).catch((e) => console.error('An old state could not be deleted', e))
  }

  private arm(at: number): void {
    at = Math.max(at, this.notBefore)
    if (this.alarmAt && this.alarmAt <= at) return
    this.alarmAt = at
    void this.ctx.storage.setAlarm(at)
  }
  async alarm(): Promise<void> {
    this.alarmAt = 0
    if (!this.isOpen) return
    // Someone went on typing since it was set.
    const due = Math.min(this.lastEdit + PAUSE, this.firstEdit + LONGEST_WAIT)
    if (this.dirty && due > Date.now()) return this.arm(due)
    try {
      await this.alone(() => this.flush())
      this.failures = this.notBefore = 0
    } catch (e) { return this.failed(e) }
    // Whoever only looks on sends little, but sees the edits of others.
    for (const ws of this.sockets()) if (Date.now() - this.info(ws).checked > RECHECK) await this.check(ws)
    await this.settle()
  }
  private failed(e: unknown): void {
    console.error('A document could not be written. This is tried again.', e)
    this.notBefore = Date.now() + Math.min(MINUTE, SECOND * 2 ** ++this.failures)
    this.arm(this.notBefore)
  }

  /** Ends the room when nobody is in it any more. */
  private async settle(): Promise<void> {
    if (this.sockets().length || !this.isOpen) return
    try { await this.alone(() => this.finish()) } catch (e) { this.failed(e) }
  }
  private async finish(): Promise<void> {
    if (this.sockets().length || !this.isOpen) return
    // If this is interrupted, it is done again.
    this.arm(Date.now() + MINUTE)
    this.waiting = 0
    await this.flush()
    if (!this.isOpen) return
    if (this.dirty) throw new Error('There are edits left')
    try { await this.tidy() } catch (e) { console.error('What a room left could not be tidied up', e) }
    await this.end()
  }
  /** Removes states of other versions and pictures that are not on the board any more, and starts over a history that got too long. */
  private async tidy(): Promise<void> {
    if (!await this.load()) return
    const file = this.file!, doc = this.doc!, kind = kindOf(file)!, key = stateKey(file, file.version!), used = new Set(blobsIn(fileOfDoc(doc, kind)).map((sha) => blobKey(file, sha)))
    const left: string[] = []
    let cursor: string | undefined, size = 0
    do {
      const page = await this.env.FILES.list({ prefix: keyOf(file, ''), cursor })
      for (const o of page.objects) {
        if (o.key === key) size = o.size
        else if (o.key.startsWith(stateKey(file, '')) || (o.key.startsWith(blobKey(file, '')) && !used.has(o.key) && o.uploaded.getTime() <= Date.now() - this.blobGrace)) left.push(o.key)
      }
      cursor = page.truncated ? page.cursor : undefined
    } while (cursor)
    for (let i = 0; i < left.length; i += 1000) await this.env.FILES.delete(left.slice(i, i + 1000))
    if (size < SMALL_STATE || doc.store.pendingStructs) return
    const next = startedOver(doc, kind)
    if (size > 2 * next.byteLength) await this.env.FILES.put(key, next)
  }
  /** Closes whoever is left and forgets everything. */
  private async end(): Promise<void> {
    const place = this.place
    for (const ws of this.sockets()) this.drop(ws, CLOSE.gone, 'This file no longer exists')
    this.forget()
    if (!place) return
    await this.env.DB.prepare('DELETE FROM open_room WHERE file = ?').bind(place.id).run()
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    this.pictures.clear()
    clearTimeout(this.storing)
    this.storing = undefined
    this.held = []
    this.size = this.lastRow = this.alarmAt = this.firstEdit = this.lastEdit = this.failures = this.notBefore = 0
  }
}
