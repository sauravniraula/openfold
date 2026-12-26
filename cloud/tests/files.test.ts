import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import type { Changes, CloudError, CloudFile, ErrorCode } from '../../src/shared/cloud'
import { checkName, nameKey, numbered } from '../src/names'
import { accessChanged, blobKey, commitContent, dropWorkspace, fileOf, keyOf, sha256 } from '../src/store'
import { join, person, type Person } from './people'

let ada: Person, vera: Person, eve: Person, w: string
beforeAll(async () => {
  ;[ada, vera, eve] = await Promise.all([person('Ada'), person('Vera'), person('Eve')])
  await join(ada, vera, 'viewer')
  w = `/api/v1/w/${ada.workspace.id}`
})

const bytes = (text: string) => new TextEncoder().encode(text)
const add = (query: Record<string, string>, body: BodyInit | null = '', who = ada) => who.fetch(`${w}/files?${new URLSearchParams(query)}`, { method: 'POST', body: query.folder ? null : body })
async function made(query: Record<string, string>, body?: BodyInit): Promise<CloudFile> {
  const res = await add(query, body)
  if (res.status !== 201) throw new Error(await res.text())
  return res.json()
}
const folder = (name: string, parent = '') => made({ name, folder: '1', ...(parent ? { parent } : {}) })
const patch = (id: string, body: unknown, who = ada) => who.fetch(`${w}/files/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
const save = (f: CloudFile, body: BodyInit, version = f.version, who = ada) => who.fetch(`${w}/files/${f.id}/content`, { method: 'PUT', body, headers: { 'if-match': `"${version}"` } })
const read = (id: string, headers: HeadersInit = {}, who = ada) => who.fetch(`${w}/files/${id}/content`, { headers })
const changes = async (since: number, who = ada): Promise<Changes> => (await who.fetch(`${w}/changes?since=${since}`)).json()
async function refused(res: Response | Promise<Response>, code: ErrorCode, says = ''): Promise<CloudError> {
  const got = await (await res).json() as CloudError
  expect(got.error?.code).toBe(code)
  expect(got.error.message).toContain(says)
  return got
}
const objects = async (f: { id: string }) => (await env.FILES.list({ prefix: `w/${ada.workspace.id}/f/${f.id}/` })).objects.map((o) => o.key.split('/').pop())
const throws = (name: string) => { try { checkName(name); return false } catch { return true } }

it('accepts names that work on every platform', () => {
  for (const name of ['', ' ', '.', '..', '../x.md', 'a/b.md', 'a\\b.md', 'c:d.md', '.hidden.md', 'x.md.', 'x.md ', ' x.md', 'CON', 'con.md', 'nul.board', 'Com1.md', 'LPT9.html', 'COM¹.md', 'a\0.md', 'a\n.md', 'node_modules', 'a<b.md', 'a>b', 'a"b', 'a|b', 'what?.md', '*.md', 'half \ud83d.md', 'Thumbs.db', 'x'.repeat(201), 'ü'.repeat(101)]) expect(throws(name), name).toBe(true)
  for (const name of ['Console.md', 'com10.md', 'naïve café.md', '日本語.md', 'v1.2 notes.md', 'com.md', '😀.board', 'x'.repeat(200)]) expect(throws(name), name).toBe(false)
  expect(nameKey('CAFE\u0301.md')).toBe(nameKey('Café.md'))
  expect([numbered('Note.md', 2, false), numbered('v1.2', 2, true), numbered('README', 3, false)]).toEqual(['Note 2.md', 'v1.2 2', 'README 3'])
  expect(new TextEncoder().encode(numbered(`${'ü'.repeat(98)}.md`, 12, false)).length).toBeLessThanOrEqual(200)
})

it('keeps files, and never shows their content as a page', async () => {
  const docs = await folder('Docs')
  const page = await made({ name: 'page.html', parent: docs.id }, '<script>alert(1)</script>'), svg = await made({ name: 'x.svg', parent: docs.id }, '<svg onload="alert(1)"/>')
  expect(page).toMatchObject({ workspace: ada.workspace.id, parent: docs.id, name: 'page.html', kind: 'html', size: 25, updatedBy: ada.user.id, deleted: false, version: await sha256(bytes('<script>alert(1)</script>')) })
  expect([docs.kind, docs.version, svg.kind]).toEqual(['folder', null, 'other'])
  for (const f of [page, svg]) {
    const res = await read(f.id)
    expect(res.status).toBe(200)
    expect(Object.fromEntries(['etag', 'cache-control', 'content-type', 'x-content-type-options'].map((h) => [h, res.headers.get(h)]))).toEqual({ etag: `"${f.version}"`, 'cache-control': 'private, no-cache', 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff' })
    expect(res.headers.get('content-disposition')).toMatch(/^attachment/)
    expect(res.headers.get('content-security-policy')).toMatch(/^sandbox;/)
    expect((await res.arrayBuffer()).byteLength).toBe(f.size)
    for (const tag of [`"${f.version}"`, `W/"${f.version}"`, `"x", "${f.version}"`]) expect((await read(f.id, { 'if-none-match': tag })).status).toBe(304)
    expect((await read(f.id, { 'if-none-match': '"x"' })).status).toBe(200)
  }
  await refused(read(docs.id), 'bad-request')
  await refused(add({ name: 'a.md', parent: page.id }), 'not-found', 'folder')
  await refused(add({ name: 'a.md', parent: 'nowhere' }), 'not-found', 'folder')
  await refused(add({ name: 'a?.md' }), 'bad-name')
})

it('shows nothing to people from elsewhere, and lets viewers only read', async () => {
  const file = await made({ name: 'private.txt' }, 'secret'), sha = await sha256(bytes('p')), its = (who: Person, id: string) => `/api/v1/w/${who.workspace.id}/files/${id}`
  await ada.fetch(`${w}/files/${file.id}/blobs/${sha}`, { method: 'PUT', body: 'p', headers: { 'content-type': 'image/png' } })
  const routes: [string, string, BodyInit?, HeadersInit?][] = [
    ['GET', '/changes'], ['POST', '/files?name=x.md', ''], ['GET', `/files/${file.id}/content`], ['PUT', `/files/${file.id}/content`, 'x', { 'if-match': `"${file.version}"` }],
    ['PATCH', `/files/${file.id}`, '{"name":"y.txt"}'], ['DELETE', `/files/${file.id}`], ['GET', `/files/${file.id}/blobs/${sha}`], ['PUT', `/files/${file.id}/blobs/${sha}`, 'p', { 'content-type': 'image/png' }]
  ]
  for (const [method, path, body, headers] of routes) {
    await refused(eve.fetch(w + path, { method, body, headers }), 'not-found')
    // Through a workspace of one's own the file is not there either.
    if (path.includes(file.id)) await refused(eve.fetch(`/api/v1/w/${eve.workspace.id}${path}`, { method, body, headers }), 'not-found')
    const seen = await vera.fetch(w + path, { method, body, headers })
    if (method === 'GET') expect(seen.status, path).toBe(200)
    else await refused(seen, 'forbidden')
  }
  const own = await (await eve.fetch(`/api/v1/w/${eve.workspace.id}/files?name=Own&folder=1`, { method: 'POST' })).json() as CloudFile
  await refused(add({ name: 'x.md', parent: own.id }), 'not-found')
  await refused(patch(file.id, { parent: own.id }), 'not-found')
  await refused(eve.fetch(its(eve, own.id), { method: 'PATCH', body: JSON.stringify({ parent: file.id }) }), 'not-found')
  expect(await (await read(file.id)).text()).toBe('secret')
})

it('never has a name twice in a folder, in any case', async () => {
  const dir = await folder('Names'), parent = dir.id, one = await made({ name: 'Note.md', parent })
  await refused(add({ name: 'nOTE.md', parent }), 'name-taken', 'already exists here')
  await made({ name: 'Café.txt', parent })
  await refused(add({ name: 'CAFE\u0301.txt', parent }), 'name-taken')
  expect((await made({ name: 'note.md', parent, unique: '1' })).name).toBe('note 2.md')
  expect((await made({ name: 'Note.md', parent, unique: '1' })).name).toBe('Note 3.md')
  expect((await made({ name: 'names', folder: '1', unique: '1' })).name).toBe('names 2')
  const smile = `${'x'.repeat(19)}😀 and more.md`
  expect([(await made({ name: smile, parent, unique: '1' })).name, (await made({ name: smile, parent, unique: '1' })).name]).toEqual([smile, smile.replace('.md', ' 2.md')])
  // Many at once get a name each.
  const all = await Promise.all(Array.from({ length: 12 }, () => made({ name: 'Many.md', parent, unique: '1' })))
  expect(new Set(all.map((f) => f.name))).toEqual(new Set(['Many.md', ...Array.from({ length: 11 }, (_, i) => `Many ${i + 2}.md`)]))
  const two = await made({ name: 'two.md', parent })
  await refused(patch(two.id, { name: 'NOTE.md' }), 'name-taken')
  expect(await (await patch(one.id, { name: 'NOTE.md' })).json()).toMatchObject({ name: 'NOTE.md', kind: 'markdown' })
  // A failed attempt leaves nothing in the bucket.
  const before = (await env.FILES.list({ prefix: `w/${ada.workspace.id}/` })).objects.length
  await refused(add({ name: 'two.md', parent }, 'other'), 'name-taken')
  expect((await env.FILES.list({ prefix: `w/${ada.workspace.id}/` })).objects.length).toBe(before)
})

it('renames and moves', async () => {
  const [a, b] = await Promise.all([folder('A'), folder('B')]), file = await made({ name: 'plan.md', parent: a.id })
  await refused(patch(file.id, { name: 'plan.html' }), 'bad-name', '.md or .markdown')
  await refused(patch(file.id, { name: 'plan' }), 'bad-name')
  await refused(patch(file.id, { name: '' }), 'bad-name')
  expect(await (await patch(file.id, { name: 'Plan.markdown', parent: b.id })).json()).toMatchObject({ name: 'Plan.markdown', parent: b.id, version: file.version })
  await made({ name: 'plan.MARKDOWN', parent: a.id })
  await refused(patch(file.id, { parent: a.id }), 'name-taken')
  expect(await (await patch(file.id, { parent: null })).json()).toMatchObject({ parent: null })
  expect(await (await patch(a.id, { name: 'A.md' })).json()).toMatchObject({ kind: 'folder' })
  const other = await made({ name: 'data.txt' }, '# Hi')
  expect(await (await patch(other.id, { name: 'data.md' })).json()).toMatchObject({ kind: 'markdown' })
  for (const body of ['[]', '{', '{"name":1}', '{"parent":false}']) await refused(ada.fetch(`${w}/files/${file.id}`, { method: 'PATCH', body }), 'bad-request')
})

it('never makes a circle of folders, also with two moves at once', async () => {
  const a = await folder('Outer'), b = await folder('Inner', a.id), c = await folder('Core', b.id)
  for (const parent of [a.id, b.id, c.id]) await refused(patch(a.id, { parent }), 'bad-request', 'into itself')
  for (let round = 0; round < 5; round++) {
    const [x, y] = await Promise.all([folder(`X${round}`), folder(`Y${round}`)])
    const done = await Promise.all([patch(x.id, { parent: y.id }), patch(y.id, { parent: x.id })])
    expect(done.map((r) => r.status).sort()).toEqual([200, 400])
  }
})

it('limits how deep folders are', async () => {
  let at = await folder('Deep 1')
  const top = at
  for (let i = 2; i <= 49; i++) at = await folder(`Deep ${i}`, at.id)
  const pair = await folder('Pair')
  await folder('Inside', pair.id)
  await refused(patch(pair.id, { parent: at.id }), 'bad-request', 'this deep')
  at = await folder('Deep 50', at.id)
  await refused(add({ name: 'Deep 51', folder: '1', parent: at.id }), 'bad-request', 'this deep')
  await made({ name: 'bottom.md', parent: at.id })
  expect((await ada.fetch(`${w}/files/${top.id}`, { method: 'DELETE' })).status).toBe(200)
})

it('saves over the version that was read, and tells what is there otherwise', async () => {
  const file = await made({ name: 'data.csv' }, 'one')
  await refused(ada.fetch(`${w}/files/${file.id}/content`, { method: 'PUT', body: 'x' }), 'bad-request', 'If-Match')
  const next = await (await save(file, 'two')).json() as CloudFile
  expect(next).toMatchObject({ id: file.id, size: 3, version: await sha256(bytes('two')) })
  expect(next.seq).toBeGreaterThan(file.seq)
  expect(await objects(file)).toEqual([next.version])
  const res = await save(file, 'three')
  expect(res.status).toBe(412)
  expect((await refused(res, 'conflict')).file).toEqual(next)
  expect(await objects(file)).toEqual([next.version])
  // The same content again is no change, and must not delete the object.
  expect(await (await save(next, 'two')).json()).toEqual(next)
  expect(await (await read(file.id)).text()).toBe('two')
})

it('writes and reads documents through their room', async () => {
  const file = await made({ name: 'room.md' }, '# One'), next = await (await save(file, '# Two')).json() as CloudFile
  expect(next).toMatchObject({ id: file.id, version: await sha256(bytes('# Two')), updatedBy: ada.user.id })
  expect((await refused(save(file, '# Three'), 'conflict')).file).toEqual(next)
  expect(await (await save(next, '# Two')).json()).toEqual(next)
  await refused(save(next, new Uint8Array([0xff, 0xfe, 0xfd])), 'bad-request')
  await env.DB.prepare('INSERT INTO open_room (file, workspace) VALUES (?, ?)').bind(file.id, file.workspace).run()
  const res = await read(file.id)
  expect([await res.text(), res.headers.get('etag'), res.headers.get('content-type')]).toEqual(['# Two', `"${next.version}"`, 'application/octet-stream'])
  expect((await read(file.id, { 'if-none-match': `"${next.version}"` })).status).toBe(304)
  expect((await ada.fetch(`${w}/files/${file.id}`, { method: 'DELETE' })).status).toBe(200)
  await refused(read(file.id), 'not-found')
  await refused(save(next, '# Late'), 'not-found')
  await env.DB.prepare('DELETE FROM open_room WHERE file = ?').bind(file.id).run()
})

it('never points at content that is not there, whoever writes at once', async () => {
  const file = await made({ name: 'race.bin' }, 'start')
  let at = file
  for (let round = 0; round < 8; round++) {
    // Some write the same, and some what was there before, whose object is being deleted at that moment.
    const texts = ['a', 'a', 'b', round % 2 ? 'start' : 'b', `${round}`]
    const done = await Promise.all(texts.map((t) => commitContent(env, at, bytes(t), null)))
    const won = done.filter((f) => f && f.version !== at.version)
    expect(won.length).toBeLessThanOrEqual(1)
    at = (await fileOf(env, file.workspace, file.id))!
    expect(await env.FILES.head(keyOf(at, at.version!)), `round ${round}`).not.toBeNull()
    expect(await objects(file)).toEqual([at.version])
  }
  // Going back and forth between two versions, each before the last deletion has ended.
  const flip = async (text: string) => { for (let i = 0; i < 15; i++) { const now = (await fileOf(env, file.workspace, file.id))!; await commitContent(env, now, bytes(text), null) } }
  await Promise.all([flip('x'), flip('y'), flip('x')])
  at = (await fileOf(env, file.workspace, file.id))!
  expect(await objects(file)).toEqual([at.version])
  expect(await env.DB.prepare('SELECT count(*) AS n FROM dropping').first('n')).toBe(0)
})

it('waits for a deletion of the same content, and puts back what went meanwhile', async () => {
  const file = await made({ name: 'back.bin' }, 'first'), key = keyOf(file, file.version!)
  const bucket = (more: Partial<R2Bucket>) => ({ ...env, FILES: new Proxy(env.FILES, { get: (b, name) => more[name as keyof R2Bucket] ?? (b[name as keyof R2Bucket] as Function).bind(b) }) })
  let release = () => {}, deleting = () => {}
  const gate = new Promise<void>((r) => { release = r }), begun = new Promise<void>((r) => { deleting = r })
  const away = commitContent(bucket({ delete: async (k) => { deleting(); await gate; await env.FILES.delete(k) } }), file, bytes('second'), null)
  await begun
  // The list is at the second version now, and the first is about to be deleted when someone goes back to it.
  const back = commitContent(env, (await fileOf(env, file.workspace, file.id))!, bytes('first'), null)
  await new Promise((r) => setTimeout(r, 150))
  release()
  expect([(await away)!.version, (await back)!.version]).toEqual([await sha256(bytes('second')), file.version])
  expect(await objects(file)).toEqual([file.version])

  // Here the deletion ends between writing the content and pointing at it.
  const now = (await commitContent(env, (await fileOf(env, file.workspace, file.id))!, bytes('third'), null))!
  let puts = 0
  const put = async (k: string, v: ArrayBuffer) => { const done = await env.FILES.put(k, v); if (!puts++) await env.FILES.delete(k); return done }
  expect((await commitContent(bucket({ put: put as R2Bucket['put'] }), now, bytes('first'), null))!.version).toBe(file.version)
  expect([puts, await objects(file), await env.FILES.head(key) !== null]).toEqual([2, [file.version], true])
})

it('takes large files without holding them, and refuses larger ones', async () => {
  const big = new Uint8Array(9 * 1024 * 1024).fill(7), file = await made({ name: 'big.bin' }, big)
  expect(file).toMatchObject({ size: big.length, version: await sha256(big) })
  expect(await sha256(await (await read(file.id)).arrayBuffer())).toBe(file.version)
  big[0] = 99
  expect((await save(file, big)).status).toBe(200)
  expect((await env.FILES.list({ prefix: 'uploads/' })).objects).toEqual([])
  const huge = (size: number) => new ReadableStream({ start(s) { for (let i = 0; i < size; i++) s.enqueue(new Uint8Array(1024 * 1024)); s.close() } })
  await refused(ada.fetch(`${w}/files?name=huge.md`, { method: 'POST', body: huge(26) }), 'too-large', '25 MB')
  await refused(ada.fetch(`${w}/files?name=huge.md`, { method: 'POST', body: 'x', headers: { 'content-length': String(26 * 1024 * 1024) } }), 'too-large')
  await refused(ada.fetch(`${w}/files?name=huge.bin`, { method: 'POST', body: 'x', headers: { 'content-length': String(96 * 1024 * 1024) } }), 'too-large', '95 MB')
})

it('tells every change once asked on, whoever writes meanwhile', async () => {
  const seen = new Map<string, CloudFile>(), log: number[] = []
  let at = (await changes(0)).seq, writing = true
  const ask = async () => { const page = await changes(at); for (const f of page.files) { expect(f.seq).toBeGreaterThan(at); seen.set(f.id, f); log.push(f.seq) } expect(page.seq).toBeGreaterThanOrEqual(at); at = page.seq; return page }
  const reader = (async () => { while (writing) await ask() })()
  const dir = await folder('Busy')
  await Promise.all(Array.from({ length: 8 }, async (_, i) => {
    for (let n = 0; n < 5; n++) {
      const f = await made({ name: `f${i}-${n}.txt`, parent: dir.id }, `${n}`)
      if (n % 3 === 0) await save(f, `changed ${i}`)
      if (n % 3 === 1) await patch(f.id, { name: `g${i}-${n}.txt` })
      if (n % 3 === 2) await ada.fetch(`${w}/files/${f.id}`, { method: 'DELETE' })
    }
  }))
  writing = false
  await reader
  while ((await ask()).more);
  const { results } = await env.DB.prepare('SELECT id, name, seq, version, deleted IS NOT NULL AS deleted FROM file WHERE parent = ?').bind(dir.id).all<{ id: string; name: string; seq: number; version: string; deleted: number }>()
  expect(results.length).toBe(40)
  for (const r of results) expect(seen.get(r.id)).toMatchObject({ name: r.name, seq: r.seq, version: r.version, deleted: r.deleted === 1 })
  // No change is told twice, and each has a seq of its own.
  expect(new Set(log).size).toBe(log.length)
  await refused(ada.fetch(`${w}/changes?since=-1`), 'bad-request')
})

it('hands out changes in pages, never cutting a folder that was deleted in two', async () => {
  const who = await person('Page'), ws = who.workspace.id, url = `/api/v1/w/${ws}`
  const get = async (since: number): Promise<Changes> => (await who.fetch(`${url}/changes?since=${since}`)).json()
  const top = await (await who.fetch(`${url}/files?name=Top&folder=1`, { method: 'POST' })).json() as CloudFile
  await env.DB.prepare(`INSERT INTO file (id, workspace, parent, name, name_key, kind, seq, updated)
    WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500) SELECT ?1 || i, ?1, ?2, 'f' || i, 'f' || i, 'folder', 1 + i, 0 FROM n`).bind(ws, top.id).run()
  await env.DB.prepare('UPDATE workspace_seq SET seq = 1501 WHERE workspace = ?').bind(ws).run()
  const first = await get(0), second = await get(first.seq)
  expect([first.files.length, first.more, second.files.length, second.more, second.seq]).toEqual([1000, true, 501, false, 1501])
  const kept = await (await who.fetch(`${url}/files?name=kept.txt`, { method: 'POST', body: 'x' })).json() as CloudFile
  expect(await (await who.fetch(`${url}/files/${top.id}`, { method: 'DELETE' })).json()).toMatchObject({ id: top.id, deleted: true })
  const last = await get(second.seq)
  expect([last.files.length, new Set(last.files.map((f) => f.seq)).size, last.files.filter((f) => f.deleted).length, last.more]).toEqual([1502, 2, 1501, false])
  expect((await get(0)).files.map((f) => f.id)).toEqual([kept.id])
  // A full workspace takes nothing more.
  await env.DB.prepare(`INSERT INTO file (id, workspace, name, name_key, kind, seq, updated)
    WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 99999) SELECT ?1 || 'x' || i, ?1, 'x' || i, 'x' || i, 'folder', 2000, 0 FROM n`).bind(ws).run()
  await refused(who.fetch(`${url}/files?name=more.txt`, { method: 'POST', body: 'x' }), 'too-many')
})

it('puts a folder in the trash with everything in it', async () => {
  const dir = await folder('Old'), sub = await folder('Sub', dir.id), file = await made({ name: 'a.txt', parent: sub.id }, 'a'), since = (await changes(0)).seq
  expect((await ada.fetch(`${w}/files/${dir.id}`, { method: 'DELETE' })).status).toBe(200)
  const { files } = await changes(since)
  expect(files.map((f) => [f.id, f.deleted, f.seq]).sort()).toEqual([dir, sub, file].map((f) => [f.id, true, since + 1]).sort())
  for (const res of [read(file.id), patch(sub.id, { name: 'x' }), ada.fetch(`${w}/files/${dir.id}`, { method: 'DELETE' }), add({ name: 'b.txt', parent: sub.id })]) await refused(res, 'not-found')
  expect(await commitContent(env, file, bytes('b'), null)).toBeNull()
  // It can be brought back for 30 days, so its content stays, and its name is free.
  expect(await objects(file)).toEqual([file.version])
  await folder('Old')
})

it('keeps the pictures of open boards, but only pictures', async () => {
  const board = await made({ name: 'p.board' }, '{}'), png = bytes('not really a png'), sha = await sha256(png), url = `${w}/files/${board.id}/blobs/${sha}`
  const send = (at: string, type: string, body: BodyInit = png) => ada.fetch(at, { method: 'PUT', body, headers: { 'content-type': type } })
  for (const type of ['text/html', 'application/octet-stream', 'image/x-icon', '']) await refused(send(url, type), 'bad-request')
  await refused(send(url, 'image/png', 'other bytes'), 'bad-request', 'damaged')
  await refused(send(`${w}/files/${board.id}/blobs/${sha.toUpperCase()}`, 'image/png'), 'not-found')
  await refused(ada.fetch(url), 'not-found')
  expect((await send(url, 'image/svg+xml')).status).toBe(204)
  const res = await vera.fetch(url)
  expect(['content-type', 'content-disposition', 'x-content-type-options', 'cache-control'].map((h) => res.headers.get(h))).toEqual(['image/svg+xml', 'attachment', 'nosniff', 'private, max-age=31536000, immutable'])
  expect(await sha256(await res.arrayBuffer())).toBe(sha)
  expect(await env.FILES.head(blobKey(board, sha))).not.toBeNull()
})

it('leaves nothing of a workspace that is deleted', async () => {
  const who = await person('Gone'), ws = who.workspace.id
  await who.fetch(`/api/v1/w/${ws}/files?name=a.txt`, { method: 'POST', body: 'a' })
  await who.fetch(`/api/v1/w/${ws}/previews`, { method: 'POST', body: JSON.stringify({ id: 'a', html: 'x', file: null }) })
  await Promise.all(Array.from({ length: 1100 }, (_, i) => env.FILES.put(`w/${ws}/f/${i}/v`, 'x')))
  const left = async () => (await Promise.all([`w/${ws}/`, `previews/${ws}/`].map((prefix) => env.FILES.list({ prefix })))).map((l) => l.objects.length)
  expect(await left()).toEqual([1000, 1])
  await accessChanged(env, ws, who.user.id)
  await dropWorkspace(env, ws)
  expect(await left()).toEqual([0, 0])
  await dropWorkspace(env, ws)
  await expect(dropWorkspace(env, '')).rejects.toThrow()
})

it('does not delete what was changed since the desktop app looked', async () => {
  const ada = await person(), w = `/api/v1/w/${ada.workspace.id}/files`
  const add = async (name: string, body: string) => (await ada.fetch(`${w}?name=${name}`, { method: 'POST', body })).json<CloudFile>()
  for (const name of ['a.txt', 'a.md']) {
    const file = await add(name, 'one'), tag = (v: string | null) => ({ 'if-match': `"${v}"` })
    const now = await (await ada.fetch(`${w}/${file.id}/content`, { method: 'PUT', headers: tag(file.version), body: 'two' })).json<CloudFile>()
    const late = await ada.fetch(`${w}/${file.id}`, { method: 'DELETE', headers: tag(file.version) })
    expect([late.status, (await late.json<{ file: CloudFile }>()).file.version]).toEqual([412, now.version])
    expect(await (await ada.fetch(`${w}/${file.id}/content`)).text()).toBe('two')
    expect((await ada.fetch(`${w}/${file.id}`, { method: 'DELETE', headers: tag(now.version) })).status).toBe(200)
    expect((await ada.fetch(`${w}/${file.id}/content`)).status).toBe(404)
  }
})
