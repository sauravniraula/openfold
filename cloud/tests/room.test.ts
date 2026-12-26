import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { CLOSE, type CloudFile } from '../../src/shared/cloud'
import { detach, fileOfDoc, readBoard, readText, writeBoard, writeText } from '../../src/shared/collab'
import type { Room } from '../src/room'
import { sha256 } from '../src/store'
import { ask, join, person, post } from './people'
import { awareness, base, Client, closed, contentOf, create, isOpen, keysOf, roomOf, storedOf, sync, until, upgrade } from './room-client'

type El = { id: string; [k: string]: unknown }
const box = (id: string, more: object = {}): El => ({ id, type: 'shape', shape: 'rect', x: 0, y: 0, w: 10, h: 10, rotation: 0, opacity: 1, ...more })
const board = (elements: El[], more: object = {}) => `{\n"type": "canvas-board",\n"version": 1,\n"background": "#ffffff",\n"elements": [\n${elements.map((e) => JSON.stringify(e)).join(',\n')}\n]\n}`.replace(/\n}$/, Object.entries(more).map(([k, v]) => `,\n${JSON.stringify(k)}: ${JSON.stringify(v)}`).join('') + '\n}')
const elementsOf = (d: Y.Doc) => readBoard(d).elements as El[]
const edit = (d: Y.Doc, fn: (els: El[]) => El[]) => { const was = readBoard(d); writeBoard(d, { ...was, elements: fn(was.elements as El[]) }, 'me', was) }
const picture = (n = 20_000, fill = 7) => { const bytes = new Uint8Array(n).fill(fill); return { bytes, url: `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}` } }
const put = (who: { fetch(path: string, init?: RequestInit): Promise<Response> }, f: CloudFile, content: string, version: string) => who.fetch(`${base(f)}/content`, { method: 'PUT', headers: { 'if-match': `"${version}"`, 'content-type': 'application/octet-stream' }, body: content })
/** Two people of one workspace. */
async function two(role: 'member' | 'viewer' = 'member') { const ada = await person('Ada'), bob = await person('Bob'); await join(ada, bob, role); return { ada, bob } }

describe('two people at once', () => {
  it('write in one text and both have everything', async () => {
    const { ada, bob } = await two(), f = await create(ada, 'Note.md', 'one\r\ntwo\r\n')
    const a = await new Client().connect(ada, f), b = await new Client().connect(bob, f)
    expect(readText(a.doc)).toBe('one\ntwo\n')
    expect(await isOpen(f)).toBe(true)
    for (let i = 0; i < 20; i++) { writeText(a.doc, `A${readText(a.doc)}`, 'me'); writeText(b.doc, `${readText(b.doc)}B`, 'me') }
    await until(() => readText(a.doc) === readText(b.doc) && readText(a.doc).length === 48)
    const version = await a.saved(), text = `${'A'.repeat(20)}one\r\ntwo\r\n${'B'.repeat(20)}`
    expect(await storedOf(f)).toEqual({ text, version })
    expect(await contentOf(bob, f)).toEqual({ text, version })
    const row = await env.DB.prepare('SELECT size, updated_by FROM file WHERE id = ?').bind(f.id).first()
    expect(row!.size).toBe(text.length)
    expect([ada.user.id, bob.user.id]).toContain(row!.updated_by)
    a.close()
    b.close()
    await closed(f)
    // Only the content and its history are left, and nothing in the object.
    expect(await keysOf(f)).toEqual([version, `y/${version}`].sort())
    await runInDurableObject(roomOf(f), async (_r, state) => {
      expect(state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name IN ('log', 'place')").toArray()).toEqual([])
      expect(await state.storage.getAlarm()).toBeNull()
    })
  })

  it('edit one board and both have everything', async () => {
    const { ada, bob } = await two(), f = await create(ada, 'Plan.board', board([box('a'), box('b')]))
    const a = await new Client().connect(ada, f), b = await new Client().connect(bob, f)
    edit(a.doc, (els) => [...els.map((e) => (e.id === 'a' ? { ...e, x: 5 } : e)), box('c')])
    edit(b.doc, (els) => [...els.filter((e) => e.id !== 'b'), box('d')])
    await Promise.all([a.arrived(), b.arrived()])
    await until(() => fileOfDoc(a.doc, 'canvas') === fileOfDoc(b.doc, 'canvas'))
    expect(elementsOf(a.doc).map((e) => e.id).sort()).toEqual(['a', 'c', 'd'])
    await b.saved()
    const { text } = (await storedOf(f))!
    expect(text).toBe(fileOfDoc(a.doc, 'canvas'))
    expect((JSON.parse(text).elements as El[]).find((e) => e.id === 'a')!.x).toBe(5)
    a.close()
    b.close()
  })

  it('see each other, by their real names', async () => {
    const { ada, bob } = await two(), f = await create(ada, 'Note.md', 'x')
    const a = await new Client().connect(ada, f), b = await new Client().connect(bob, f)
    a.send(awareness([[a.doc.clientID, 1, { user: { id: bob.user.id, name: 'The boss' }, at: 3 }]]))
    await until(() => b.peers.size)
    expect(b.peers.get(a.doc.clientID)).toEqual({ clock: 1, state: { at: 3, user: { id: ada.user.id, name: 'Ada', image: null } } })
    // Bob takes neither the id of Ada nor a second one.
    b.send(awareness([[a.doc.clientID, 9, null], [b.doc.clientID, 1, { at: 1 }], [a.doc.clientID, 9, { at: 66 }], [12345, 1, { at: 1 }]]))
    await until(() => a.peers.size)
    expect([...a.peers.keys()]).toEqual([b.doc.clientID])
    // Someone who comes later sees both, also when the object slept in between.
    await evictDurableObject(roomOf(f))
    const c = await new Client().connect(ada, f)
    await until(() => c.peers.size === 2)
    expect(c.peers.get(a.doc.clientID)!.state.at).toBe(3)
    a.close()
    await until(() => !b.peers.has(a.doc.clientID) && !c.peers.has(a.doc.clientID))
    expect(b.code).toBeNull()
    b.close()
    c.close()
    await closed(f)
  })
})

describe('who may do what', () => {
  it('viewers see edits, and theirs are passed over', async () => {
    const { ada, bob } = await two('viewer'), f = await create(ada, 'Note.md', 'text')
    const a = await new Client().connect(ada, f), b = await new Client().connect(bob, f)
    writeText(b.doc, 'mine', 'me')
    await b.arrived()
    writeText(a.doc, 'text!', 'me')
    await until(() => readText(b.doc).includes('!'))
    await a.saved()
    expect((await storedOf(f))!.text).toBe('text!')
    expect(readText(a.doc)).toBe('text!')
    b.send(awareness([[b.doc.clientID, 1, {}]]))
    await until(() => a.peers.size)
    // With another role, what was passed over is asked for.
    const members = await (await ada.fetch(`/api/auth/organization/list-members?organizationId=${ada.workspace.id}`)).json() as { members: { id: string; userId: string }[] }
    const memberId = members.members.find((m) => m.userId === bob.user.id)!.id
    expect((await post(ada, '/api/auth/organization/update-member-role', { organizationId: ada.workspace.id, memberId, role: 'member' })).status).toBe(200)
    await until(() => b.notes.some((n) => n.type === 'access' && n.canEdit))
    await until(() => readText(a.doc) === readText(b.doc))
    expect(readText(a.doc)).toContain('mine')
    // Removed, and out at once.
    expect((await post(ada, '/api/auth/organization/remove-member', { organizationId: ada.workspace.id, memberIdOrEmail: memberId })).status).toBe(200)
    await until(() => b.code !== null)
    expect(b.code).toBe(CLOSE.forbidden)
    expect(a.code).toBeNull()
    await until(() => !a.peers.size)
    a.close()
    await closed(f)
  })

  it('strangers, other pages and people without a session get nothing', async () => {
    const ada = await person('Ada'), eve = await person('Eve'), f = await create(ada, 'Note.md', 'text')
    expect((await upgrade(eve, f)).status).toBe(404)
    expect((await upgrade(eve, { ...f, workspace: eve.workspace.id })).status).toBe(404)
    expect((await upgrade(ada, f, { origin: 'https://evil.test' })).status).toBe(403)
    expect((await upgrade(ada, f, { origin: '' })).status).toBe(403)
    expect((await ask(`${base(f)}/live`, undefined, { upgrade: 'websocket' })).status).toBe(401)
    expect((await ada.fetch(`${base(f)}/live`)).status).toBe(400)
    // What only the Worker may say does not count from a client.
    const facts = encodeURIComponent(JSON.stringify({ file: f, peer: { id: ada.user.id, name: 'Ada', image: null }, session: 'x' }))
    expect((await upgrade(eve, f, { 'x-openpleat-room': facts })).status).toBe(404)
    const other = await create(ada, 'photo.png', 'x')
    expect((await upgrade(ada, other)).status).toBe(400)
    expect(await isOpen(f)).toBe(false)
  })

  it('a session that ended ends the connection', async () => {
    const { ada, bob } = await two(), f = await create(ada, 'Note.md', 'text')
    const a = await new Client().connect(ada, f), b = await new Client().connect(bob, f)
    await env.DB.prepare('DELETE FROM session WHERE userId = ?').bind(bob.user.id).run()
    const later = (minutes: number) => runInDurableObject(roomOf(f), (_r, state) => { for (const ws of state.getWebSockets()) ws.serializeAttachment({ ...ws.deserializeAttachment(), checked: Date.now() - minutes * 60_000 }) })
    await later(4)
    writeText(b.doc, 'still', 'me')
    await until(() => readText(a.doc) === 'still')
    await later(6)
    writeText(b.doc, 'no more', 'me')
    await until(() => b.code !== null)
    expect(b.code).toBe(CLOSE.signedOut)
    expect(readText(a.doc)).toBe('still')
    a.close()
    await closed(f)
  })

  it('nonsense ends only the connection it came from', async () => {
    const { ada, bob } = await two(), f = await create(ada, 'Note.md', 'text'), a = await new Client().connect(ada, f)
    const log = console.error
    console.error = () => {}
    try {
      for (const bad of [[], [9], [0], [0, 7, 0], [0, 2, 200], [0, 2, 3, 1, 2, 3], [0, 0, 2, 255, 255], [1, 3, 1, 1, 1], [1, 6, 1, 5, 1, 2, 123, 33]].map((x) => Uint8Array.from(x))) {
        const b = await new Client().connect(bob, f)
        b.send(bad)
        await until(() => b.code !== null)
        expect(b.code).toBe(1007)
      }
      const many = await new Client().connect(bob, f)
      for (let i = 0; i < 6000; i++) many.send(awareness([[1, i + 1, {}]]))
      await until(() => many.code !== null)
      expect(many.code).toBe(1008)
    } finally { console.error = log }
    writeText(a.doc, 'fine', 'me')
    await a.saved()
    expect((await storedOf(f))!.text).toBe('fine')
    a.close()
    await closed(f)
  })

  it('there is an end to how many can be in it', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Note.md', 'text')
    const all = await Promise.all(Array.from({ length: 50 }, () => new Client().connect(ada, f)))
    expect((await upgrade(ada, f)).status).toBe(429)
    all[0].close()
    await until(async () => { const res = await upgrade(ada, f); res.webSocket?.accept(); res.webSocket?.close(1000); return res.status === 101 })
    all.forEach((c) => c.close())
    await closed(f)
  })
})

describe('nothing is lost', () => {
  it('when a change goes on from one that never arrived', async () => {
    const { ada, bob } = await two(), f = await create(ada, 'Note.md', 'text'), a = await new Client().connect(ada, f), b = await new Client().connect(bob, f)
    // Made without anyone hearing of it, and the next one builds on it.
    a.doc.transact(() => a.doc.getText('text').insert(4, ' lost'), a)
    writeText(a.doc, 'text lost and found', 'me')
    await until(() => readText(b.doc) === 'text lost and found')
    // Someone sends what can never be used. The others are asked once at most.
    const strange = new Y.Doc()
    strange.getText('text').insert(0, 'a')
    const from = Y.encodeStateVector(strange)
    strange.getText('text').insert(1, 'b')
    b.send(sync(2, Y.encodeStateAsUpdate(strange, from)))
    await b.arrived()
    writeText(a.doc, 'text lost and found again', 'me')
    await a.saved()
    expect((await storedOf(f))!.text).toBe('text lost and found again')
    a.close()
    b.close()
    await closed(f)
  })

  it('when the object stops before it wrote the file', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Note.md', 'text'), a = await new Client().connect(ada, f)
    writeText(a.doc, `text ${'long '.repeat(500_000)}`, 'me')
    writeText(a.doc, `${readText(a.doc)}end`, 'me')
    await a.arrived()
    expect((await storedOf(f))!.text).toBe('text')
    await evictDurableObject(roomOf(f), { webSockets: 'close' })
    a.close()
    const b = await new Client().connect(ada, f)
    expect(readText(b.doc)).toBe(readText(a.doc))
    b.close()
    await until(async () => (await storedOf(f))!.text === readText(a.doc))
    await closed(f)
  })

  it('when the object stops before it stored anything', async () => {
    const { ada, bob } = await two(), f = await create(ada, 'Note.md', 'text'), a = await new Client().connect(ada, f), b = await new Client().connect(bob, f)
    writeText(a.doc, 'text of Ada', 'me')
    await until(() => readText(b.doc) === 'text of Ada')
    // Closing the connections in good order would store it, so the memory is emptied first, as when the object breaks off.
    expect(await runInDurableObject(roomOf(f), (r: Room, state) => {
      const own = r as unknown as { held: unknown[]; storing?: ReturnType<typeof setTimeout>; forget(): void }, held = own.held.length
      clearTimeout(own.storing)
      own.storing = undefined
      own.held = []
      own.forget()
      return [held, state.storage.sql.exec('SELECT 1 FROM log').toArray().length]
    })).toEqual([1, 0])
    await evictDurableObject(roomOf(f), { webSockets: 'close' })
    // Ada is gone for good. Bob has seen it, and brings it back.
    a.close()
    await until(() => b.code !== null)
    expect((await storedOf(f))!.text).toBe('text')
    await b.connect(bob, f)
    await until(async () => (await storedOf(f))!.text === 'text of Ada')
    b.close()
    await closed(f)
  })

  it('and many quick changes are stored as few rows, before anyone is told so', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Note.md', ''), a = await new Client().connect(ada, f)
    const rows = () => runInDurableObject(roomOf(f), (_, state) => state.storage.sql.exec('SELECT 1 FROM log').toArray().length)
    let text = ''
    for (let i = 0; i < 60; i++) writeText(a.doc, text += `${i} `, 'me')
    await a.arrived()
    expect(await rows()).toBe(1)
    await evictDurableObject(roomOf(f), { webSockets: 'close' })
    // Someone who knows nothing gets it all from the log.
    const b = await new Client().connect(ada, f)
    expect(readText(b.doc)).toBe(text)
    a.close()
    b.close()
    await until(async () => (await storedOf(f))!.text === text)
    await closed(f)
  })

  it('and connections go on after it slept', async () => {
    const { ada, bob } = await two(), f = await create(ada, 'Plan.board', board([box('a')]))
    const a = await new Client().connect(ada, f), b = await new Client().connect(bob, f)
    for (let i = 0; i < 4; i++) {
      edit(i % 2 ? a.doc : b.doc, (els) => [...els, box(`n${i}`)])
      await until(() => elementsOf(a.doc).length === i + 2 && elementsOf(b.doc).length === i + 2)
      await evictDurableObject(roomOf(f))
    }
    expect(a.code).toBeNull()
    await until(async () => (await storedOf(f))!.text === fileOfDoc(a.doc, 'canvas'))
    a.close()
    b.close()
    await closed(f)
  })

  it('when R2 or D1 fail for a while', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Note.md', 'text'), a = await new Client().connect(ada, f), log = console.error
    console.error = () => {}
    try {
      await runInDurableObject(roomOf(f), (r: Room) => {
        const own = r as unknown as { env: typeof env }, real = own.env
        let left = 2
        own.env = new Proxy(real, { get: (t, k) => (k === 'FILES' && left > 0 ? { put: async () => { left--; throw new Error('Out of order') } } : Reflect.get(t, k)) })
      })
      writeText(a.doc, 'edited', 'me')
      await a.saved()
      expect((await storedOf(f))!.text).toBe('edited')
    } finally { console.error = log }
    a.close()
    await closed(f)
  })

  it('when the answer of the database got lost', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Note.md', 'text'), a = await new Client().connect(ada, f)
    // The same content is there already when the room comes to write it.
    const version = await sha256(new TextEncoder().encode('edited'))
    await env.FILES.put(`w/${f.workspace}/f/${f.id}/${version}`, 'edited')
    await env.DB.prepare('UPDATE file SET version = ?, size = 6 WHERE id = ?').bind(version, f.id).run()
    writeText(a.doc, 'edited', 'me')
    expect(await a.saved()).toBe(version)
    a.close()
    await closed(f)
    expect(await contentOf(ada, f)).toEqual({ text: 'edited', version })
  })
})

describe('someone who comes back after the room was gone', () => {
  it('has the text once', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Note.md', 'one\n'), a = await new Client().connect(ada, f)
    writeText(a.doc, 'one\ntwo\n', 'me')
    await a.saved()
    a.close()
    await closed(f)
    writeText(a.doc, 'one\ntwo\nthree\n', 'me')
    await a.connect(ada, f)
    await a.arrived()
    const b = await new Client().connect(ada, f)
    await until(() => readText(b.doc) === 'one\ntwo\nthree\n')
    expect(readText(a.doc)).toBe('one\ntwo\nthree\n')
    a.close()
    b.close()
    await closed(f)
    expect((await storedOf(f))!.text).toBe('one\ntwo\nthree\n')
  })

  it('has it once when nobody had edited it', async () => {
    const ada = await person('Ada')
    for (const [name, text] of [['Note.md', 'one\n'], ['Plan.board', board([box('a')])]]) {
      const f = await create(ada, name, text), a = await new Client().connect(ada, f)
      a.close()
      await closed(f)
      await a.connect(ada, f)
      await a.arrived()
      const b = await new Client().connect(ada, f)
      expect(Y.encodeStateVector(b.doc)).toEqual(Y.encodeStateVector(a.doc))
      expect(fileOfDoc(b.doc, name === 'Note.md' ? 'markdown' : 'canvas')).toBe(text)
      a.close()
      b.close()
      await closed(f)
    }
  })

  it('has it once when the file was replaced meanwhile, with what was written offline', async () => {
    const { ada, bob } = await two('viewer'), f = await create(ada, 'Note.md', 'one\n')
    const a = await new Client().connect(ada, f), v = await new Client().connect(bob, f), quiet = await new Client().connect(ada, f)
    for (const c of [a, v, quiet]) c.close()
    await closed(f)
    // Nobody has it open, so there is no history of this version.
    expect((await put(ada, f, 'new text\n', f.version!)).status).toBe(200)
    expect((await keysOf(f)).filter((k) => k.startsWith('y/'))).toEqual([])
    const now = (await storedOf(f))!.version
    await quiet.connect(ada, f)
    await quiet.arrived()
    await v.connect(bob, f)
    expect(readText(v.doc)).toBe('new text\n')
    expect(readText(quiet.doc)).toBe('new text\n')
    // That alone is no edit.
    await until(() => quiet.notes.some((n) => n.type === 'saved'))
    expect((await storedOf(f))!.version).toBe(now)
    writeText(a.doc, 'one\nOFFLINE\n', 'me')
    await a.connect(ada, f)
    await until(() => readText(a.doc).length === readText(quiet.doc).length && readText(quiet.doc).includes('OFFLINE'))
    expect([...readText(a.doc).replace('OFFLINE\n', '')].join('')).toBe('new text\n')
    expect(readText(quiet.doc)).toBe(readText(a.doc))
    // And everyone can go on from there, at any place.
    for (const c of [a, quiet]) { writeText(c.doc, `<${readText(c.doc)}>`, 'me'); await c.arrived() }
    await until(() => readText(a.doc) === readText(v.doc) && readText(a.doc) === readText(quiet.doc) && readText(a.doc).split('>').length === 3)
    await a.saved()
    expect((await storedOf(f))!.text).toBe(readText(v.doc))
    for (const c of [a, v, quiet]) c.close()
    await closed(f)
  })

  it('finds the board that replaced theirs, with what was done offline', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Plan.board', board([box('a'), box('b'), box('c')])), a = await new Client().connect(ada, f), b = await new Client().connect(ada, f)
    a.close()
    b.close()
    await closed(f)
    edit(a.doc, (els) => [...els.map((e) => (e.id === 'b' ? { ...e, y: 77 } : e)), box('offline')])
    expect((await put(ada, f, board([box('a', { x: 1 }), box('b', { x: 1 }), box('d')]), f.version!)).status).toBe(200)
    // First the one who did nothing, so the room knows the earlier history when the other one comes.
    for (const c of [b, a]) { await c.connect(ada, f); await c.arrived() }
    await until(() => elementsOf(b.doc).length === 4 && fileOfDoc(a.doc, 'canvas') === fileOfDoc(b.doc, 'canvas'))
    expect(elementsOf(b.doc).map((e) => [e.id, e.x, e.y])).toEqual(expect.arrayContaining([['a', 1, 0], ['b', 0, 77], ['d', 0, 0], ['offline', 0, 0]]))
    a.close()
    b.close()
    await closed(f)
    expect((await storedOf(f))!.text).toBe(fileOfDoc(a.doc, 'canvas'))
  })

  it('has it once when the history was started over, with what was done offline', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Plan.board', board(Array.from({ length: 100 }, (_, i) => box(`e${i}`)))), a = await new Client().connect(ada, f)
    const text = await create(ada, 'Note.md', 'start\n'), t = await new Client().connect(ada, text)
    const other = new Client(), otherText = new Client()
    await other.connect(ada, f)
    await otherText.connect(ada, text)
    for (let n = 0; n < 120; n++) {
      edit(a.doc, (els) => els.map((e, i) => ((i + n) % 3 ? { ...e, x: n * 1000 + i } : e)))
      const s = readText(t.doc), at = (n * 7919) % s.length
      t.doc.transact(() => { for (let k = 0; k < 80; k++) t.doc.getText('text').insert((at + k * 31) % (s.length + k), 'ab') }, 'me')
      writeText(t.doc, `${readText(t.doc).slice(0, 5)}${n}\n`, 'me')
    }
    for (const c of [a, t, other, otherText]) { await c.arrived(); c.close() }
    await closed(f)
    await closed(text)
    for (const [file, c] of [[f, a], [text, t]] as const) {
      const state = await env.FILES.get(`w/${file.workspace}/f/${file.id}/y/${(await storedOf(file))!.version}`)
      expect(state!.size).toBeLessThan(Y.encodeStateAsUpdate(c.doc).length / 2)
    }
    edit(other.doc, (els) => [...els.map((e) => (e.id === 'e3' ? { ...e, y: 77 } : e)), box('offline')])
    writeText(otherText.doc, `${readText(otherText.doc)}offline\n`, 'me')
    const was = readText(t.doc)
    for (let round = 0; round < 2; round++) {
      await a.connect(ada, f)
      await other.connect(ada, f)
      await until(() => elementsOf(a.doc).length === 101 && elementsOf(other.doc).length === 101)
      await until(() => fileOfDoc(a.doc, 'canvas') === fileOfDoc(other.doc, 'canvas'))
      expect(elementsOf(a.doc).find((e) => e.id === 'e3')!.y).toBe(77)
      await t.connect(ada, text)
      await otherText.connect(ada, text)
      await until(() => readText(t.doc) === readText(otherText.doc) && readText(t.doc).includes('offline'))
      expect(readText(t.doc).replace('offline\n', '')).toBe(was)
      for (const c of [a, other, t, otherText]) { await c.arrived(); c.close() }
      await closed(f)
      await closed(text)
    }
  }, 120_000)
})

describe('files of the desktop app', () => {
  it('come back to the byte', async () => {
    const ada = await person('Ada'), a = new Client()
    const cases: [string, string, string[]][] = [['Note.md', '# Hi\r\nmixed\nlines\r', ['\ufeffone\r\ntwo\n', '', 'x']], ['Plan.board', board([box('a')]), [JSON.stringify(JSON.parse(board([box('a', { later: 1 }), box('b')], { unknown: [1] })), null, 3), '', board([box('B b')])]]]
    for (const [name, first, nexts] of cases) for (const open of [false, true]) {
      const f = await create(ada, `${open}${name}`, first), c = open ? await new Client().connect(ada, f) : a
      let version = f.version!
      for (const next of nexts) {
        const res = await put(ada, f, next, version)
        expect(res.status).toBe(200)
        version = ((await res.json()) as CloudFile).version!
        expect(version).toBe(await sha256(new TextEncoder().encode(next)))
        expect(await contentOf(ada, f)).toEqual({ text: next, version })
        if (open) expect(fileOfDoc(c.doc, name === 'Note.md' ? 'markdown' : 'canvas').length).toBeGreaterThanOrEqual(0)
      }
      expect(await isOpen(f)).toBe(open)
      if (open) { c.close(); await closed(f) }
      expect(await contentOf(ada, f)).toEqual({ text: nexts.at(-1), version })
    }
  })

  it('merge with what people do, or are refused as a conflict', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Note.md', 'one\ntwo\nthree\n'), a = await new Client().connect(ada, f)
    const res = await put(ada, f, 'one\n2\nthree\n', f.version!), v2 = ((await res.json()) as CloudFile).version!
    await until(() => readText(a.doc) === 'one\n2\nthree\n')
    writeText(a.doc, 'one\n2\nthree\nfour\n', 'me')
    await a.arrived()
    // Not in R2 yet, but it counts.
    const late = await put(ada, f, 'mine', v2), body = (await late.json()) as { error: { code: string }; file: CloudFile }
    expect(late.status).toBe(412)
    expect(body.file.version).toBe((await storedOf(f))!.version)
    expect(await contentOf(ada, f)).toEqual({ text: 'one\n2\nthree\nfour\n', version: body.file.version })
    // At the same moment as an edit: either it is refused, or both are there.
    let version = body.file.version!
    for (let i = 0; i < 12; i++) {
      const mark = `<${i}>`, now = readText(a.doc)
      const saving = put(ada, f, `${now}file${i}\n`, version)
      if (i % 3) await new Promise((r) => setTimeout(r, i))
      writeText(a.doc, `${mark}${readText(a.doc)}`, 'me')
      const ok = (await saving).status === 200
      await a.arrived()
      expect(readText(a.doc)).toContain(mark)
      expect(readText(a.doc).split(`file${i}\n`)).toHaveLength(ok ? 2 : 1)
      const there = await contentOf(ada, f)
      expect(there.text).toBe(readText(a.doc))
      version = there.version
    }
    a.close()
    await closed(f)
  })

  it('on a board keep the edits of others', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Plan.board', board([box('a'), box('b')])), a = await new Client().connect(ada, f)
    a.got = []
    expect((await put(ada, f, board([box('a', { x: 4 }), box('b'), box('c')]), f.version!)).status).toBe(200)
    await until(() => elementsOf(a.doc).length === 3)
    expect(a.got).toHaveLength(1)
    // Only what differs, so `b` still is the one it was.
    expect(new TextDecoder('latin1').decode(a.got[0]).match(/"?type/g)!.length).toBe(2)
    a.close()
    await closed(f)
    // Without anyone, but with a history.
    const v = (await storedOf(f))!.version
    expect((await put(ada, f, board([box('b')]), v)).status).toBe(200)
    expect(await isOpen(f)).toBe(false)
    await a.connect(ada, f)
    expect(elementsOf(a.doc).map((e) => e.id)).toEqual(['b'])
    a.close()
    await closed(f)
  })

  it('that are no documents are refused', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Plan.board', board([])), n = await create(ada, 'Note.md', 'x')
    for (const bad of ['hello', '{}', '{"type":"canvas-board","version":9,"elements":[]}']) expect((await put(ada, f, bad, f.version!)).status).toBe(400)
    expect(await roomOf(n).write(n, Uint8Array.from([0xff, 0xfe, 0]), n.version!, ada.user.id)).toEqual({ ok: false, code: 'bad-request' })
    expect(await roomOf(n).write(n, new Uint8Array(25 * 1024 * 1024 + 1), n.version!, ada.user.id)).toEqual({ ok: false, code: 'too-large' })
    expect((await put(ada, n, 'y', f.version!)).status).toBe(412)
    expect((await storedOf(n))!.text).toBe('x')
  })

  it('that cannot be read end a connection with the reason', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Plan.board', 'not a board'), res = await upgrade(ada, f)
    expect(res.status).toBe(101)
    const end = new Promise<CloseEvent>((r) => res.webSocket!.addEventListener('close', r))
    res.webSocket!.accept()
    expect(await end).toMatchObject({ code: 1003 })
    expect(await isOpen(f)).toBe(false)
    expect((await put(ada, f, board([box('a')]), f.version!)).status).toBe(200)
  })
})

describe('what is stored', () => {
  it('stays as it is when a document is only looked at', async () => {
    const ada = await person('Ada'), messy = JSON.stringify(JSON.parse(board([box('a', { src: picture().url })])), null, 2)
    for (const [name, text] of [['Note.md', 'a\r\nb\nc'], ['Plan.board', messy]]) {
      const f = await create(ada, name, text), a = await new Client().connect(ada, f)
      await a.arrived()
      await runDurableObjectAlarm(roomOf(f))
      a.close()
      await closed(f)
      expect(await storedOf(f)).toEqual({ text, version: f.version })
      expect((await keysOf(f)).filter((k) => !k.startsWith('b/'))).toEqual([f.version])
      expect(await env.DB.prepare('SELECT seq FROM file WHERE id = ?').bind(f.id).first('seq')).toBe(f.seq)
    }
  })

  it('has its pictures in it, and what nobody uses goes', async () => {
    const ada = await person('Ada'), one = picture(), two = picture(30_000, 9), f = await create(ada, 'Plan.board', board([box('a', { type: 'image', src: one.url })]))
    const a = await new Client().connect(ada, f), src = elementsOf(a.doc)[0].src as string
    expect(src).toMatch(/^blob:image\/png;[0-9a-f]{64}$/)
    const got = await ada.fetch(`${base(f)}/blobs/${src.slice(-64)}`)
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(one.bytes)
    // As a client does it: the bytes first, then the element.
    const later: { sha: string; bytes: Uint8Array }[] = []
    const upload = async (sha: string, bytes: Uint8Array) => { expect((await ada.fetch(`${base(f)}/blobs/${sha}`, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: bytes })).status).toBe(204) }
    const { b } = (await detach({ b: box('b', { type: 'image', src: two.url }) }, upload)) as { b: El }
    edit(a.doc, (els) => [...els, b, box('t', { text: b.src })])
    await a.saved()
    const stored = JSON.parse((await storedOf(f))!.text) as { elements: El[] }
    expect(stored.elements.map((e) => e.src)).toEqual([one.url, two.url, undefined])
    // One that is still on its way is put in when it is there.
    const { c } = (await detach({ c: box('c', { type: 'image', src: picture(20_000, 3).url }) }, async (sha, bytes) => { later.push({ sha, bytes }) })) as { c: El }
    const saved = a.notes.length
    edit(a.doc, (els) => [...els.filter((e) => e.id !== 'a'), c])
    await until(async () => (await storedOf(f))!.text.includes(c.src as string))
    expect(a.notes).toHaveLength(saved)
    // The object does not have to stay awake for it.
    await evictDurableObject(roomOf(f))
    await upload(later[0].sha, later[0].bytes)
    await until(async () => (await storedOf(f))!.text.includes(picture(20_000, 3).url), 25_000)
    await until(() => a.notes.length > saved)
    a.close()
    await closed(f)
    expect((await keysOf(f)).filter((k) => k.startsWith('b/'))).toHaveLength(3)
    await a.connect(ada, f)
    await runInDurableObject(roomOf(f), (r: Room) => { r.blobGrace = 0 })
    a.close()
    await closed(f)
    expect((await keysOf(f)).filter((k) => k.startsWith('b/')).sort()).toEqual([`b/${(b.src as string).slice(-64)}`, `b/${later[0].sha}`].sort())
  }, 60_000)

  it('does not grow without end', async () => {
    const ada = await person('Ada'), f = await create(ada, 'Plan.board', board([])), a = await new Client().connect(ada, f), big = new Uint8Array(12 * 1024 * 1024).fill(1), sha = await sha256(big)
    expect((await ada.fetch(`${base(f)}/blobs/${sha}`, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: big })).status).toBe(204)
    const image = (id: string) => box(id, { type: 'image', src: `blob:image/png;${sha}` })
    edit(a.doc, () => [image('a')])
    await a.arrived()
    expect(a.code).toBeNull()
    edit(a.doc, (els) => [...els, image('b')])
    await until(() => a.code !== null)
    expect(a.code).toBe(CLOSE.tooLarge)
    await closed(f)
    expect((JSON.parse((await storedOf(f))!.text) as { elements: El[] }).elements).toHaveLength(1)
  })
})

it('a file that goes to the trash ends its room', async () => {
  const ada = await person('Ada'), f = await create(ada, 'Note.md', 'text'), a = await new Client().connect(ada, f)
  writeText(a.doc, 'unsaved', 'me')
  await a.arrived()
  expect((await ada.fetch(base(f), { method: 'DELETE' })).status).toBe(200)
  await until(() => a.code !== null)
  expect(a.code).toBe(CLOSE.gone)
  expect(await isOpen(f)).toBe(false)
  expect((await upgrade(ada, f)).status).toBe(404)
  await expect(roomOf(f).read(f)).resolves.toBeNull()
  expect(await roomOf(f).write(f, new Uint8Array(), f.version!, ada.user.id)).toEqual({ ok: false, code: 'not-found' })
})
