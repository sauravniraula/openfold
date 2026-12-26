import { createHash, randomUUID } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { MAX_DOCUMENT, MAX_FILE, type Changes, type CloudFile } from '../../src/shared/cloud'
import { kindFromName } from '../../src/shared/api'
import { member } from './access'
import type { App, Env } from './env'
import { fail } from './http'
import { checkName, nameKey, numbered, splitName } from './names'
import { blobKey, COLUMNS, commit, dropUnused, fileOf, fromRow, keyOf, raise, SEQ, sha256, type FileRow } from './store'

/** Files and folders of a workspace: src-tauri/src/workspace.rs, but with ids instead of paths. */

const MAX_DEPTH = 50, MAX_FILES = 100_000, PAGE = 1000
/** More than this is passed on to R2 while it arrives. A Worker has 128 MB for everything it is doing. */
const IN_MEMORY = 8 * 1024 * 1024
export const isDocument = (kind: CloudFile['kind']) => kind === 'canvas' || kind === 'markdown' || kind === 'html'

/**
 * Headers of everything people stored. Nothing here may ever run as a page of the app, where it would have the session of
 * whoever opens it: it is only ever a download, of no type that a browser shows, and without scripts if one still did.
 */
export const SAFE = {
  'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'x-content-type-options': 'nosniff',
  'content-security-policy': "sandbox; default-src 'none'", 'cross-origin-resource-policy': 'same-origin'
} as const

const gone = (name?: string) => fail('not-found', name ? `“${name}” no longer exists.` : 'This file no longer exists.')
const taken = (name: string) => fail('name-taken', `“${name}” already exists here.`)
const isTaken = (e: unknown) => /UNIQUE constraint failed/i.test(String(e))
const tooLarge = (max: number) => fail('too-large', `This is too large. The limit is ${Math.round(max / 1024 / 1024)} MB.`)

/** Reads a body, but no more than `max` bytes of it. */
export async function readBody(c: Context<App>, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const length = Number(c.req.header('content-length'))
  if (length > max) throw tooLarge(max)
  // With the size known, the content is in memory once and not twice.
  let all = new Uint8Array(length || 64 * 1024), size = 0
  // Leaving the loop early also ends the upload.
  for await (const chunk of c.req.raw.body ?? []) {
    if (size + chunk.byteLength > max) throw tooLarge(max)
    if (size + chunk.byteLength > all.byteLength) {
      const more = new Uint8Array(Math.min(max, 2 * (size + chunk.byteLength)))
      more.set(all.subarray(0, size))
      all = more
    }
    all.set(chunk, size)
    size += chunk.byteLength
  }
  return all.subarray(0, size)
}
export async function readJson(c: Context<App>, max: number): Promise<Record<string, unknown>> {
  const text = new TextDecoder().decode(await readBody(c, max))
  let value: unknown
  try { value = JSON.parse(text) } catch { /* Said below. */ }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw fail('bad-request', 'This request could not be read.')
  return value as Record<string, unknown>
}

/** What was sent as the content of a file. `put` writes it to a key, `done` has to be called at the end. */
interface Content { version: string; size: number; put(key: string): Promise<unknown>; done(): Promise<unknown> }
async function receive(c: Context<App>, kind: CloudFile['kind']): Promise<Content> {
  const max = isDocument(kind) ? MAX_DOCUMENT : MAX_FILE, length = c.req.header('content-length'), body = c.req.raw.body
  if (Number(length) > max) throw tooLarge(max)
  if (isDocument(kind) || !body || !length || Number(length) <= IN_MEMORY) {
    // R2 has to know the size in advance, so a large file cannot come without one.
    const data = await readBody(c, Math.min(max, MAX_DOCUMENT))
    return { version: await sha256(data), size: data.byteLength, put: (key) => c.env.FILES.put(key, data), done: async () => {} }
  }
  // The key needs the hash, which is only known at the end, so the file first goes to a place of its own.
  const hash = createHash('sha256'), size = Number(length), key = `uploads/${randomUUID()}`, bucket = c.env.FILES
  const through = new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, out) { hash.update(chunk); out.enqueue(chunk) } })
  const done = () => bucket.delete(key).catch((e) => console.error('An upload could not be removed', e))
  try {
    await bucket.put(key, body.pipeThrough(through).pipeThrough(new FixedLengthStream(size)))
  } catch (e) {
    await done()
    console.error(e)
    throw fail('bad-request', 'The upload was interrupted. Try again.')
  }
  return {
    version: hash.digest('hex'), size, done,
    put: async (to) => {
      const from = await bucket.get(key)
      if (!from) throw new Error('The upload is gone')
      await bucket.put(to, from.body)
    }
  }
}

/** The folders from one (its id is parameter `p`) up to the top. Counting them gives its depth. */
const up = (p: string) => `WITH RECURSIVE up (id, n) AS (SELECT ${p}, 1 WHERE ${p} IS NOT NULL
  UNION ALL SELECT f.parent, n + 1 FROM up JOIN file f ON f.id = up.id WHERE f.parent IS NOT NULL AND n < 200)`
/** Everything in a file or folder that is not in the trash, with itself, and how deep it is in there. */
const down = (p: string) => `WITH RECURSIVE down (id, kind, n) AS (SELECT id, kind, 1 FROM file WHERE id = ${p}
  UNION ALL SELECT f.id, f.kind, n + 1 FROM down JOIN file f ON f.parent = down.id WHERE f.deleted IS NULL AND n < 200)`
const isFolder = (p: string) => `(${p} IS NULL OR EXISTS (SELECT 1 FROM file WHERE id = ${p} AND workspace = ?1 AND kind = 'folder' AND deleted IS NULL))`

/** Checked before a large body is read. The statement that makes the change checks again, because only that is safe. */
async function checkParent(env: Env, workspace: string, parent: string | null): Promise<void> {
  if (parent !== null && (await fileOf(env, workspace, parent))?.kind !== 'folder') throw fail('not-found', 'That folder no longer exists.')
}

/** Versions as sent by browsers. Compressing an answer on the way turns its ETag into a weak one. */
const tags = (header: string | undefined) => (header ?? '').split(',').map((t) => t.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1')).filter(Boolean)

async function put(env: Env, file: CloudFile, content: Content, by: string) {
  return commit(env, file, { version: content.version, size: content.size, put: () => content.put(keyOf(file, content.version)) }, by)
}

/** Enters a new file. `write` is false for a folder. */
async function enter(env: Env, workspace: string, row: { id: string; parent: string | null; name: string; kind: CloudFile['kind']; size: number; version: string | null }, unique: boolean, by: string): Promise<CloudFile> {
  const folder = row.kind === 'folder'
  let { name } = row
  for (let tries = 0; ; tries++) {
    try {
      const [, made] = await env.DB.batch<FileRow>([
        raise(env, workspace),
        env.DB.prepare(`INSERT INTO file (workspace, id, parent, name, name_key, kind, size, version, updated, updated_by, seq)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ${SEQ}
          WHERE ${isFolder('?3')} AND (?6 <> 'folder' OR (${up('?3')} SELECT count(*) FROM up) < ${MAX_DEPTH})
            AND (SELECT count(*) FROM file WHERE workspace = ?1 AND deleted IS NULL) < ${MAX_FILES}
          RETURNING ${COLUMNS}`).bind(workspace, row.id, row.parent, name, nameKey(name), row.kind, row.size, row.version, Date.now(), by)
      ])
      if (made.results[0]) return fromRow(made.results[0])
      await checkParent(env, workspace, row.parent)
      const count = await env.DB.prepare('SELECT count(*) AS n FROM file WHERE workspace = ? AND deleted IS NULL').bind(workspace).first<number>('n')
      throw count! >= MAX_FILES ? fail('too-many', 'This workspace is full. Delete files that are no longer needed.') : fail('bad-request', 'Folders can’t be nested this deep.')
    } catch (e) {
      if (!isTaken(e)) throw e
      // Many people can add a file of the same name at once, and each time only one of them gets it.
      if (!unique || tries === 100) throw taken(name)
    }
    const start = [...nameKey(splitName(row.name, folder)[0])].slice(0, 20).join('')
    const { results } = await env.DB.prepare("SELECT name_key FROM file WHERE workspace = ? AND ifnull(parent, '') = ? AND deleted IS NULL AND instr(name_key, ?) = 1").bind(workspace, row.parent ?? '', start).all<{ name_key: string }>()
    const keys = new Set(results.map((r) => r.name_key))
    let n = 2
    while (keys.has(nameKey(numbered(row.name, n, folder)))) n++
    name = numbered(row.name, n, folder)
  }
}

export const files = new Hono<App>()

files.get('/w/:ws/changes', async (c) => {
  const { workspace } = await member(c), since = Number(c.req.query('since') ?? 0)
  if (!Number.isSafeInteger(since) || since < 0) throw fail('bad-request', 'This request could not be read.')
  // A folder and all in it go to the trash with one seq. A page never ends within one, or asking on would leave out the rest.
  // Both are read in one transaction, so nothing up to `seq` can be missing.
  const live = since ? '' : 'AND deleted IS NULL'
  const [found, last] = await c.env.DB.batch<FileRow>([
    c.env.DB.prepare(`SELECT ${COLUMNS} FROM file WHERE workspace = ?1 AND seq > ?2 ${live}
      AND seq <= ifnull((SELECT seq FROM file WHERE workspace = ?1 AND seq > ?2 ${live} ORDER BY seq LIMIT 1 OFFSET ${PAGE - 1}), 9e15) ORDER BY seq`).bind(workspace, since),
    c.env.DB.prepare('SELECT seq FROM workspace_seq WHERE workspace = ?').bind(workspace)
  ])
  const list = found.results.map(fromRow), end = Math.max(since, last.results[0]?.seq ?? 0), more = list.length >= PAGE && list.at(-1)!.seq < end
  c.header('cache-control', 'no-store')
  return c.json<Changes>({ files: list, seq: more ? list.at(-1)!.seq : end, more })
})

files.post('/w/:ws/files', async (c) => {
  const { workspace } = await member(c, 'edit'), q = (name: string) => c.req.query(name) || null
  const name = q('name') ?? '', parent = q('parent'), folder = q('folder') === '1', unique = q('unique') === '1', by = c.var.session.user.id
  checkName(name)
  const kind = folder ? 'folder' : kindFromName(name) ?? 'other', id = randomUUID()
  await checkParent(c.env, workspace, parent)
  if (folder) return c.json(await enter(c.env, workspace, { id, parent, name, kind, size: 0, version: null }, unique, by), 201)
  const content = await receive(c, kind)
  try {
    await content.put(keyOf({ workspace, id }, content.version))
    return c.json(await enter(c.env, workspace, { id, parent, name, kind, size: content.size, version: content.version }, unique, by), 201)
  } catch (e) {
    // Looks at the list first: the file may have been entered although the answer got lost.
    await dropUnused(c.env, { workspace, id }, content.version).catch((again) => console.error(again))
    throw e
  } finally {
    await content.done()
  }
})

/** The file `:id` of the workspace `:ws`, for whoever may. */
export async function theFile(c: Context<App>, needs: 'read' | 'edit' = 'read'): Promise<CloudFile> {
  const { workspace } = await member(c, needs), file = await fileOf(c.env, workspace, c.req.param('id')!)
  if (!file) throw gone()
  return file
}

/** The stored content of a file, which is that of a later version when someone just saved one. Null when the file is gone. */
export async function stored(env: Env, file: CloudFile, range?: R2Range): Promise<{ file: CloudFile; object: R2ObjectBody } | null> {
  for (let at: CloudFile | null = file, tries = 0; at?.version; tries++) {
    const object = await env.FILES.get(keyOf(at, at.version), { range })
    if (object) return { file: at, object }
    // Its version was replaced, and deleted, after the list was read.
    if (tries === 5) throw new Error(`The content of ${file.id} is missing`)
    if (tries) await new Promise((r) => setTimeout(r, 100 * tries))
    at = await fileOf(env, file.workspace, file.id)
  }
  return null
}

files.get('/w/:ws/files/:id/content', async (c) => {
  const file = await theFile(c), { env } = c
  if (file.kind === 'folder') throw fail('bad-request', 'A folder has no content.')
  const headers = (version: string) => ({
    ...SAFE, etag: `"${version}"`, 'cache-control': 'private, no-cache',
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}`
  })
  const known = tags(c.req.header('if-none-match')), same = (version: string) => known.includes(version) || known.includes('*')
  const open = isDocument(file.kind) && await env.DB.prepare('SELECT 1 FROM open_room WHERE file = ?').bind(file.id).first()
  if (open) {
    const now = await env.ROOM.get(env.ROOM.idFromName(file.id)).read(file)
    if (!now) throw gone(file.name)
    return same(now.version) ? c.body(null, 304, headers(now.version)) : c.body(now.data as Uint8Array<ArrayBuffer>, 200, headers(now.version))
  }
  if (same(file.version!)) return c.body(null, 304, headers(file.version!))
  const found = await stored(env, file)
  if (!found) throw gone(file.name)
  return c.body(found.object.body, 200, { ...headers(found.file.version!), 'content-length': String(found.object.size) })
})

files.put('/w/:ws/files/:id/content', async (c) => {
  const file = await theFile(c, 'edit'), { env } = c, by = c.var.session.user.id
  if (file.kind === 'folder') throw fail('bad-request', 'A folder has no content.')
  const [expected, ...others] = tags(c.req.header('if-match'))
  if (!expected || expected === '*' || others.length) throw fail('bad-request', 'Say which version this replaces, in If-Match.')
  const conflict = (now?: CloudFile | null) => (now ? fail('conflict', `“${file.name}” was changed by someone else.`, now) : gone(file.name))
  if (isDocument(file.kind)) {
    // Only the room writes documents, so that people who have one open see the change, and theirs are not lost.
    const done = await env.ROOM.get(env.ROOM.idFromName(file.id)).write(file, await readBody(c, MAX_DOCUMENT), expected, by)
    if (done.ok) return c.json(done.file)
    if (done.code === 'conflict') throw conflict(done.file ?? await fileOf(env, file.workspace, file.id))
    if (done.code === 'not-found') throw gone(file.name)
    if (done.code === 'too-large') throw tooLarge(MAX_DOCUMENT)
    throw fail('bad-request', `“${file.name}” could not be read as a document of its kind.`)
  }
  if (file.version !== expected) throw conflict(file)
  const content = await receive(c, file.kind)
  try {
    const next = await put(env, file, content, by)
    if (!next) throw conflict(await fileOf(env, file.workspace, file.id))
    return c.json(next)
  } finally {
    await content.done()
  }
})

const ENDINGS = { markdown: '.md or .markdown', html: '.html or .htm', canvas: '.board' }

files.patch('/w/:ws/files/:id', async (c) => {
  const file = await theFile(c, 'edit'), { env } = c, { workspace } = file, body = await readJson(c, 64 * 1024)
  const { name = file.name, parent = file.parent } = body
  if (typeof name !== 'string' || (typeof parent !== 'string' && parent !== null)) throw fail('bad-request', 'This request could not be read.')
  if (name === file.name && parent === file.parent) return c.json(file)
  if ('name' in body) checkName(name)
  let { kind } = file
  if (kind !== 'folder') {
    kind = kindFromName(name) ?? 'other'
    // An open tab keeps its editor, so a document can't become another kind of document.
    if (isDocument(file.kind) && kind !== file.kind) throw fail('bad-name', `Keep the ${ENDINGS[file.kind as keyof typeof ENDINGS]} ending.`)
    if (isDocument(kind) && file.size > MAX_DOCUMENT) throw tooLarge(MAX_DOCUMENT)
  }
  await checkParent(env, workspace, parent)
  // All conditions are part of the statement that moves. Batches run one after the other, so of two moves that would
  // make a circle together, the second already sees the first.
  const change = env.DB.prepare(`UPDATE file SET name = iif(?3, ?4, name), name_key = iif(?3, ?5, name_key), kind = ?6, parent = iif(?7, ?8, parent), updated = ?9, updated_by = ?10, seq = ${SEQ}
    WHERE id = ?2 AND workspace = ?1 AND deleted IS NULL AND kind = ?11
      AND (NOT ?7 OR (${isFolder('?8')} AND ?2 NOT IN (${up('?8')} SELECT id FROM up)
        AND (kind <> 'folder' OR (${up('?8')} SELECT count(*) FROM up) + (${down('?2')} SELECT max(n) FROM down WHERE kind = 'folder') <= ${MAX_DEPTH})))
    RETURNING ${COLUMNS}`).bind(workspace, file.id, 'name' in body ? 1 : 0, name, nameKey(name), kind, 'parent' in body ? 1 : 0, parent, Date.now(), c.var.session.user.id, file.kind)
  const [, changed] = await env.DB.batch<FileRow>([raise(env, workspace), change]).catch((e) => { throw isTaken(e) ? taken(name) : e })
  if (changed.results[0]) return c.json(fromRow(changed.results[0]))
  if (!await fileOf(env, workspace, file.id)) throw gone(file.name)
  await checkParent(env, workspace, parent)
  const inside = await env.DB.prepare(`${up('?1')} SELECT 1 FROM up WHERE id = ?2`).bind(parent, file.id).first()
  throw fail('bad-request', inside ? 'A folder can’t be moved into itself.' : 'Folders can’t be nested this deep.')
})

files.delete('/w/:ws/files/:id', async (c) => {
  const file = await theFile(c, 'edit'), { env } = c, { workspace } = file, now = Date.now()
  // The sync of the desktop app says what it saw last, so that an edit made just before is not deleted along with it.
  const expected = (file.kind !== 'folder' && tags(c.req.header('if-match'))[0]) || null
  // What is typed in an open room is written first, and then counts as a new version.
  if (expected && isDocument(file.kind) && await env.DB.prepare('SELECT 1 FROM open_room WHERE file = ?').bind(file.id).first()) await env.ROOM.get(env.ROOM.idFromName(file.id)).read(file)
  const [, , trashed, open] = await env.DB.batch<FileRow & { file: string }>([
    raise(env, workspace),
    env.DB.prepare(`UPDATE file SET deleted = ?3, updated = ?3, updated_by = ?4, seq = ${SEQ}
      WHERE workspace = ?1 AND deleted IS NULL AND (?5 IS NULL OR EXISTS (SELECT 1 FROM file WHERE id = ?2 AND version = ?5))
        AND id IN (${down('?2')} SELECT id FROM down)`).bind(workspace, file.id, now, c.var.session.user.id, expected),
    env.DB.prepare(`SELECT ${COLUMNS} FROM file WHERE id = ?`).bind(file.id),
    env.DB.prepare('SELECT o.file FROM open_room o JOIN file f ON f.id = o.file WHERE o.workspace = ? AND f.deleted IS NOT NULL').bind(workspace)
  ])
  if (trashed.results[0]?.deleted === null) throw fail('conflict', `“${file.name}” was changed by someone else.`, fromRow(trashed.results[0]))
  // The files are gone in any case, and a room that is left finds nothing to write to.
  for (const r of await Promise.allSettled(open.results.map((o) => env.ROOM.get(env.ROOM.idFromName(o.file)).close()))) if (r.status === 'rejected') console.error('A room could not be closed', r.reason)
  return c.json(fromRow(trashed.results[0]))
})

const IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/avif'], MAX_IMAGE = 25 * 1024 * 1024
const theBlob = (c: Context<App>) => {
  const sha = c.req.param('sha')!
  if (!/^[0-9a-f]{64}$/.test(sha)) throw fail('not-found', 'There is no such picture.')
  return sha
}

files.get('/w/:ws/files/:id/blobs/:sha', async (c) => {
  const file = await theFile(c), sha = theBlob(c), object = await c.env.FILES.get(blobKey(file, sha))
  if (!object) throw fail('not-found', 'There is no such picture.')
  const type = object.httpMetadata?.contentType ?? ''
  // It never changes: its address is its hash. The type lets an <img> show it, and as a page it is still a download.
  return c.body(object.body, 200, { ...SAFE, 'content-type': IMAGES.includes(type) ? type : SAFE['content-type'], 'cache-control': 'private, max-age=31536000, immutable', etag: `"${sha}"`, 'content-length': String(object.size) })
})

files.put('/w/:ws/files/:id/blobs/:sha', async (c) => {
  const file = await theFile(c, 'edit'), sha = theBlob(c), type = c.req.header('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
  if (file.kind === 'folder') throw fail('bad-request', 'A folder has no content.')
  if (!IMAGES.includes(type)) throw fail('bad-request', 'Pictures can be PNG, JPEG, GIF, WebP, AVIF or SVG.')
  const data = await readBody(c, MAX_IMAGE)
  if (await sha256(data) !== sha) throw fail('bad-request', 'The picture was damaged on the way. Try again.')
  await c.env.FILES.put(blobKey(file, sha), data, { httpMetadata: { contentType: type } })
  return c.body(null, 204)
})
