import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import type { CloudFile } from '../../src/shared/cloud'
import { purge } from '../src/purge'
import { blobKey, keyOf } from '../src/store'
import { person } from './people'

const DAY = 24 * 60 * 60 * 1000

it('removes files 30 days after they were deleted', async () => {
  const ada = await person(), w = `/api/v1/w/${ada.workspace.id}/files`
  const add = async (query: string, body: string | null = null) => (await ada.fetch(`${w}?${query}`, { method: 'POST', body })).json<CloudFile>()
  const trash = (f: CloudFile) => ada.fetch(`${w}/${f.id}`, { method: 'DELETE' })
  const age = (days: number, ...files: CloudFile[]) => env.DB.batch(files.map((f) => env.DB.prepare('UPDATE file SET deleted = ? WHERE id = ?').bind(Date.now() - days * DAY, f.id)))
  const there = async (f: CloudFile) => [await env.DB.prepare('SELECT 1 FROM file WHERE id = ?').bind(f.id).first() !== null, (await env.FILES.list({ prefix: keyOf(f, '') })).objects.length]

  const dir = await add('name=Old&folder=1'), sub = await add(`name=Sub&folder=1&parent=${dir.id}`), deep = await add(`name=deep.board&parent=${sub.id}`, '{}')
  const kept = await add('name=kept.txt', 'kept'), recent = await add('name=recent.txt', 'recent')
  await env.FILES.put(blobKey(deep, 'a'.repeat(64)), 'picture')
  await trash(dir)
  await trash(recent)
  await age(31, dir, sub, deep)
  await age(29, recent)
  await purge(env)
  expect(await Promise.all([dir, sub, deep, kept, recent].map(there))).toEqual([[false, 0], [false, 0], [false, 0], [true, 1], [true, 1]])
  await purge(env)
  expect(await there(kept)).toEqual([true, 1])
})

it('ends deletions that were cut off, but not of content that is used again', async () => {
  const ada = await person(), file = await (await ada.fetch(`/api/v1/w/${ada.workspace.id}/files?name=a.txt`, { method: 'POST', body: 'a' })).json<CloudFile>()
  const drop = (version: string, at: number) => env.DB.prepare('INSERT INTO dropping (workspace, file, version, token, at) VALUES (?, ?, ?, ?, ?)').bind(file.workspace, file.id, version, version.slice(0, 5), at).run()
  await env.FILES.put(keyOf(file, 'older'), 'x')
  await env.FILES.put(keyOf(file, 'newer'), 'x')
  await Promise.all([drop('older', Date.now() - DAY), drop(file.version!, Date.now() - DAY), drop('newer', Date.now())])
  await purge(env)
  expect((await env.FILES.list({ prefix: keyOf(file, '') })).objects.map((o) => o.key).sort()).toEqual([keyOf(file, file.version!), keyOf(file, 'newer')].sort())
  expect((await env.DB.prepare('SELECT version FROM dropping').all()).results).toEqual([{ version: 'newer' }])
})

it('removes previews and unfinished uploads of yesterday', async () => {
  await Promise.all(['previews/w/u/a', 'uploads/a', 'google/fonts.json'].map((key) => env.FILES.put(key, 'x')))
  // Objects cannot be made older, so the clock of the list is.
  const older: Env['FILES'] = new Proxy(env.FILES, { get: (bucket, name) => (name !== 'list' ? (bucket[name as keyof R2Bucket] as Function).bind(bucket) : async (o: R2ListOptions) => {
    const page = await bucket.list(o)
    return { ...page, objects: page.objects.map((x) => ({ key: x.key, uploaded: new Date(x.uploaded.getTime() - (x.key.endsWith('new') ? 0 : 2 * DAY)) })) }
  }) })
  await env.FILES.put('previews/w/u/new', 'x')
  await purge(env)
  expect(await env.FILES.head('previews/w/u/a')).not.toBeNull()
  await purge({ ...env, FILES: older })
  expect(await Promise.all(['previews/w/u/a', 'uploads/a', 'previews/w/u/new', 'google/fonts.json'].map(async (key) => await env.FILES.head(key) !== null))).toEqual([false, false, true, true])
})

it('removes what is left of a deleted workspace, and nothing of the others', async () => {
  const ada = await person(), id = 'gone-workspace', kept = await (await ada.fetch(`/api/v1/w/${ada.workspace.id}/files?name=a.txt`, { method: 'POST', body: 'a' })).json<CloudFile>()
  await env.DB.prepare('INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?1, ?1, ?2)').bind(id, new Date().toISOString()).run()
  await env.FILES.put(`w/${id}/f/x/1`, 'x')
  // As if the Worker had stopped right after the row went.
  await env.DB.prepare('DELETE FROM organization WHERE id = ?').bind(id).run()
  await purge(env)
  expect(await env.FILES.head(`w/${id}/f/x/1`), 'the request itself has an hour').not.toBeNull()
  await env.DB.prepare('UPDATE dropped_workspace SET at = at - ? WHERE id = ?').bind(2 * DAY / 24, id).run()
  await purge(env)
  expect(await env.FILES.head(`w/${id}/f/x/1`)).toBeNull()
  expect(await env.FILES.head(keyOf(kept, kept.version!))).not.toBeNull()
  expect(await env.DB.prepare('SELECT 1 FROM dropped_workspace WHERE id = ?').bind(id).first()).toBeNull()
})
type Env = import('../src/env').Env
