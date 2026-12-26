import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { env } from 'cloudflare:workers'
import { expect } from 'vitest'
import * as Y from 'yjs'
import { MESSAGE, type CloudFile, type RoomNote } from '../../src/shared/cloud'
import type { Room } from '../src/room'
import type { Person } from './people'

export const base = (f: { workspace: string; id: string }) => `/api/v1/w/${f.workspace}/files/${f.id}`
export const roomOf = (f: { id: string }) => env.ROOM.get(env.ROOM.idFromName(f.id)) as DurableObjectStub<Room>

export async function until(what: () => unknown, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 20))) {
    if (await what()) return
    if (Date.now() > end) throw new Error(`Waited in vain for ${what}`)
  }
}

export async function create(who: Person, name: string, content: string | Uint8Array, workspace = who.workspace.id): Promise<CloudFile> {
  const res = await who.fetch(`/api/v1/w/${workspace}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: content })
  expect(res.status).toBe(201)
  return res.json()
}
export async function contentOf(who: Person, f: CloudFile): Promise<{ text: string; version: string }> {
  const res = await who.fetch(`${base(f)}/content`)
  expect(res.status).toBe(200)
  return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer()), version: res.headers.get('etag')!.replaceAll('"', '') }
}
/** What is in the bucket, without asking the room. */
export async function storedOf(f: CloudFile): Promise<{ text: string; version: string } | null> {
  const row = await env.DB.prepare('SELECT version FROM file WHERE id = ?').bind(f.id).first<{ version: string }>()
  const object = await env.FILES.get(`w/${f.workspace}/f/${f.id}/${row!.version}`)
  return object && { text: await object.text(), version: row!.version }
}
export const keysOf = async (f: CloudFile) => (await env.FILES.list({ prefix: `w/${f.workspace}/f/${f.id}/` })).objects.map((o) => o.key.slice(`w/${f.workspace}/f/${f.id}/`.length)).sort()
export const isOpen = async (f: CloudFile) => !!await env.DB.prepare('SELECT 1 FROM open_room WHERE file = ?').bind(f.id).first()
export const closed = (f: CloudFile) => until(async () => !await isOpen(f))

export const sync = (step: number, data: Uint8Array) => { const e = encoding.createEncoder(); for (const n of [MESSAGE.sync, step]) encoding.writeVarUint(e, n); encoding.writeVarUint8Array(e, data); return encoding.toUint8Array(e) }
export function awareness(states: [client: number, clock: number, state: unknown][]): Uint8Array {
  const e = encoding.createEncoder(), inner = encoding.createEncoder()
  encoding.writeVarUint(inner, states.length)
  for (const [client, clock, state] of states) { encoding.writeVarUint(inner, client); encoding.writeVarUint(inner, clock); encoding.writeVarString(inner, JSON.stringify(state)) }
  encoding.writeVarUint(e, MESSAGE.awareness)
  encoding.writeVarUint8Array(e, encoding.toUint8Array(inner))
  return encoding.toUint8Array(e)
}

export const upgrade = (who: Person, f: { workspace: string; id: string }, headers: Record<string, string> = {}) => who.fetch(`${base(f)}/live`, { headers: { upgrade: 'websocket', ...headers } })

/** The plainest client there can be. */
export class Client {
  notes: RoomNote[] = []
  peers = new Map<number, { clock: number; state: Record<string, unknown> }>()
  /** Everything that others changed, one update for each message. */
  got: Uint8Array[] = []
  code: number | null = null
  synced = false
  private ws: WebSocket | null = null
  private listener = (u: Uint8Array, origin: unknown) => { if (origin !== this) this.send(sync(2, u)) }
  constructor(readonly doc = new Y.Doc()) {}

  async connect(who: Person, f: CloudFile): Promise<this> {
    const res = await upgrade(who, f)
    if (!res.webSocket) throw new Error(`No connection: ${res.status} ${await res.text()}`)
    const ws = (this.ws = res.webSocket)
    this.code = null
    this.synced = false
    ws.binaryType = 'arraybuffer'
    ws.accept()
    ws.addEventListener('message', ({ data }) => { if (this.ws === ws) this.receive(new Uint8Array(data as ArrayBuffer)) })
    ws.addEventListener('close', (e) => { if (this.ws === ws) { this.code = e.code; this.doc.off('update', this.listener) } })
    this.doc.on('update', this.listener)
    this.send(sync(0, Y.encodeStateVector(this.doc)))
    await until(() => this.synced || this.code !== null)
    return this
  }
  send(data: Uint8Array): void { try { this.ws?.send(data) } catch { /* It is closed. */ } }
  private receive(data: Uint8Array): void {
    const type = data[0]
    if (type === MESSAGE.note) { this.notes.push(JSON.parse(new TextDecoder().decode(data.subarray(1)))); return }
    const d = decoding.createDecoder(data)
    decoding.readVarUint(d)
    if (type === MESSAGE.awareness) {
      const inner = decoding.createDecoder(decoding.readVarUint8Array(d))
      for (let n = decoding.readVarUint(inner); n > 0; n--) {
        const client = decoding.readVarUint(inner), clock = decoding.readVarUint(inner), state = JSON.parse(decoding.readVarString(inner))
        if (state) this.peers.set(client, { clock, state }); else this.peers.delete(client)
      }
      return
    }
    const step = decoding.readVarUint(d), content = decoding.readVarUint8Array(d)
    if (step === 0) return this.send(sync(1, Y.encodeStateAsUpdate(this.doc, content)))
    if (step === 2) this.got.push(content)
    Y.applyUpdate(this.doc, content, this)
    if (step === 1) this.synced = true
  }
  close(): void { const ws = this.ws; this.ws = null; this.doc.off('update', this.listener); ws?.close(1000) }
  /** Everything sent so far has arrived: the answer to a question comes after it. */
  async arrived(): Promise<void> { this.synced = false; this.send(sync(0, Y.encodeStateVector(this.doc))); await until(() => this.synced || this.code !== null) }
  async saved(): Promise<string> {
    await this.arrived()
    const n = this.notes.length
    await until(() => this.notes.slice(n).some((x) => x.type === 'saved'))
    return (this.notes.findLast((x) => x.type === 'saved') as { version: string }).version
  }
}
