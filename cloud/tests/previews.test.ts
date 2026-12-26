import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import type { CloudFile } from '../../src/shared/cloud'
import { LINK_SCRIPT, parseRange, seal, withLinkScript } from '../src/previews'
import { APP, join, person, type Person } from './people'

let ada: Person, eve: Person, w: string, page: CloudFile, link: string
const add = async (name: string, body: BodyInit | null, parent = '', who = ada): Promise<CloudFile> => {
  const query = new URLSearchParams({ name, parent, folder: body === null ? '1' : '' }), res = await who.fetch(`/api/v1/w/${who.workspace.id}/files?${query}`, { method: 'POST', body })
  if (!res.ok) throw new Error(await res.text())
  return res.json()
}
const show = (body: unknown, who = ada, at = w) => who.fetch(`${at}/previews`, { method: 'POST', body: JSON.stringify(body) })
const url = async (body: unknown, who = ada) => (await (await show(body, who)).json() as { url: string }).url
/** Asks as a sandboxed page does, without a cookie. Every answer has to be sandboxed. */
async function get(path: string, headers: Record<string, string> = {}, method = 'GET') {
  const res = await ada.fetch(path, { method, headers: { cookie: '', origin: 'null', ...headers } })
  expect(res.headers.get('content-security-policy'), path).toBe('sandbox allow-scripts allow-popups allow-forms')
  expect([res.headers.get('cache-control'), res.headers.get('x-content-type-options')], path).toEqual(['no-store', 'nosniff'])
  return res
}
const text = async (path: string) => { const res = await get(path); return [res.status, await res.text()] }

beforeAll(async () => {
  ;[ada, eve] = await Promise.all([person('Ada'), person('Eve')])
  w = `/api/v1/w/${ada.workspace.id}`
  await add('secret.css', 'secret')
  const docs = await add('Docs', null), img = await add('img', null, docs.id)
  await add('folder.css', null, docs.id)
  page = await add('page.html', '<h1>Saved</h1>', docs.id)
  await Promise.all([add('my style.css', 'h1{}', docs.id), add('notes.txt', 'private', docs.id), add('ü%41.css', 'p{}', img.id), add('v.mp4', '0123456789', docs.id), add('empty.mp4', '', docs.id)])
  await Promise.all(['a.png', 'a.svg', 'a.css', 'a.mjs', 'a.woff2', 'a.json'].map((name) => add(name, 'x', docs.id)))
  link = await url({ id: 'tab-1', html: '<!doctype html><h1>Now</h1>', file: page.id })
})

it('shows a document with its link script, in a sandbox', async () => {
  expect(link).toMatch(/^\/preview\/[\w.-]+\/$/)
  const res = await get(`${link}?v=3`)
  expect([res.status, res.headers.get('content-type')]).toEqual([200, 'text/html; charset=utf-8'])
  expect(await res.text()).toBe(`<!doctype html>${LINK_SCRIPT}<h1>Now</h1>`)
  expect((await get(link, {}, 'HEAD')).status).toBe(200)
  // The same preview with other content.
  await url({ id: 'tab-1', html: 'Later é', file: page.id })
  expect(await text(link)).toEqual([200, `${LINK_SCRIPT}Later é`])
})

it('serves only what is beside the document', async () => {
  expect(await text(`${link}my%20style.css`)).toEqual([200, 'h1{}'])
  expect(await text(`${link}MY%20style.css?v=2`)).toEqual([200, 'h1{}'])
  expect(await text(`${link}img/%C3%BC%2541.css`)).toEqual([200, 'p{}'])
  for (const path of [
    '..%2Fsecret.css', 'img/..%2f..%2fsecret.css', 'img%2F..%2F..%2Fsecret.css', 'img%2F%C3%BC%2541.css', '%252e%252e%252fsecret.css', '..%5Csecret.css', '%c0%ae%c0%ae/secret.css', '%ff.css', '%', '/secret.css', '%2Fsecret.css',
    'secret.css', 'notes.txt', 'x%00.css', 'my%20style.css%00.png', 'folder.css', 'page.html', 'img', 'img/', '.css', 'constructor', 'a.constructor', `${'x/'.repeat(200)}a.css`
  ]) expect((await get(link + path)).status, path).toBe(404)
  // These are resolved before they are sent, and lead out of the preview.
  for (const path of ['../secret.css', '%2e%2e/secret.css']) expect((await get(link + path)).status, path).toBe(404)
  for (const path of ['/preview/', '/preview/x', '/preview/x/', `/preview/x/${link}`]) expect((await get(path)).status, path).toBe(404)
  expect((await get(link, {}, 'POST')).status).toBe(404)
  const alone = await url({ id: 'alone', html: 'x', file: null })
  expect((await get(alone)).status).toBe(200)
  expect((await get(`${alone}secret.css`)).status).toBe(404)
  const top = await url({ id: 'top', html: 'x', file: (await add('top.html', 'x')).id })
  expect(await text(`${top}secret.css`)).toEqual([200, 'secret'])
  expect(await text(`${top}docs/my%20style.css`)).toEqual([200, 'h1{}'])
})

it('lets only the app read images', async () => {
  const allowed = async (name: string, origin: string) => {
    const res = await get(link + name, { origin })
    expect(res.headers.get('vary') === 'Origin', name).toBe(/\.(png|svg)$/.test(name))
    return res.headers.get('access-control-allow-origin')
  }
  for (const image of ['a.png', 'a.svg']) {
    expect(await allowed(image, APP)).toBe(APP)
    for (const other of ['null', 'https://example.com', `${APP}.example.com`, '*']) expect(await allowed(image, other)).toBeNull()
  }
  for (const code of ['a.css', 'a.mjs', 'a.woff2']) expect(await allowed(code, 'null')).toBe('*')
  for (const other of ['', 'a.json', 'v.mp4', 'missing.png2']) expect(await allowed(other, 'null')).toBeNull()
})

it('serves ranges', async () => {
  const part = async (range: string, name = 'v.mp4') => { const res = await get(link + name, { range }); return [res.status, res.headers.get('content-range'), await res.text()] }
  expect(await part('bytes=0-1')).toEqual([206, 'bytes 0-1/10', '01'])
  expect(await part('bytes=4-')).toEqual([206, 'bytes 4-9/10', '456789'])
  expect(await part('bytes=8-99')).toEqual([206, 'bytes 8-9/10', '89'])
  expect(await part('bytes=-3')).toEqual([206, 'bytes 7-9/10', '789'])
  for (const bad of ['bytes=10-', 'bytes=-0']) expect(await part(bad)).toEqual([416, 'bytes */10', ''])
  for (const ignored of ['bytes=5-2', 'bytes=a-b', 'bytes=0-1,4-5', 'items=0-1', 'bytes=99999999999999999999-', 'bytes=-']) expect(await part(ignored), ignored).toEqual([200, null, '0123456789'])
  expect((await part('bytes=0-1', 'empty.mp4'))[0]).toBe(416)
  expect(parseRange('bytes=-99', 10)).toEqual({ start: 0, end: 9 })
})

it('refuses links that are forged, too old or of someone who left', async () => {
  const good = { w: ada.workspace.id, u: ada.user.id, i: 'tab-1', f: page.id, e: Date.now() + 60_000 }
  expect((await get(`/preview/${await seal(env, good)}/`)).status).toBe(200)
  expect((await get(`/preview/${await seal(env, { ...good, e: Date.now() - 1 })}/`)).status).toBe(404)
  expect((await get(`/preview/${await seal({ ...env, AUTH_SECRET: 'another' }, good)}/`)).status).toBe(404)
  const [body, mark] = (await seal(env, good)).split('.'), other = Buffer.from(JSON.stringify({ ...good, u: eve.user.id })).toString('base64url')
  for (const token of [`${other}.${mark}`, `${body}.${mark.slice(0, -2)}AA`, body, `${body}.`, `.${mark}`, `${body}.${mark}.${mark}`]) expect((await get(`/preview/${token}/`)).status, token).toBe(404)
  // Rightly signed, but of a file elsewhere: names are only looked up in the workspace of the link.
  const hers = await add('hers.html', 'x', '', eve)
  await add('hers.css', 'x', '', eve)
  await env.FILES.put(`previews/${ada.workspace.id}/${ada.user.id}/odd`, 'x')
  expect((await get(`/preview/${await seal(env, { ...good, i: 'odd', f: hers.id })}/hers.css`)).status).toBe(404)
  expect((await show({ id: 'a', html: 'x', file: hers.id })).status).toBe(404)
  expect((await show({ id: 'a', html: 'x', file: null }, eve)).status).toBe(404)

  // Everyone has previews of their own, viewers too, until they are removed.
  const vera = await person('Vera')
  await join(ada, vera, 'viewer')
  const its = await url({ id: 'tab-1', html: 'Of Vera', file: page.id }, { ...vera, workspace: ada.workspace, fetch: vera.fetch })
  expect((await text(its))[1]).toContain('Of Vera')
  expect((await text(link))[1]).not.toContain('Of Vera')
  expect((await get(`${its}a.css`)).status).toBe(200)
  await env.DB.prepare('DELETE FROM member WHERE organizationId = ? AND userId = ?').bind(ada.workspace.id, vera.user.id).run()
  for (const path of [its, `${its}a.css`]) expect((await get(path)).status).toBe(404)
})

it('refuses bad ids', async () => {
  for (const id of ['', '../x', 'a/b', 'a b', 'ü', 'x'.repeat(81), 5, null]) expect((await show({ id, html: '', file: null })).status, String(id)).toBe(400)
  for (const body of [{ id: 'a' }, { id: 'a', html: 1 }, { id: 'a', html: '', file: 1 }]) expect((await show(body)).status).toBe(400)
})

it('puts the link script where the page cannot swallow it', () => {
  for (const [before, after] of [
    ['', ''], ['', '<h1>Hi'], ['', 'text <!doctype html>'], ['', '<!-- never closed <!doctype html>'], ['', '<!doctype'], ['', 'é'],
    ['<!doctype html>', '<html><script>let a = 1'], ['\ufeff\n <!DOCTYPE HTML PUBLIC "-//W3C//DTD">', '<p>'],
    ['<!-- a > b --><!doctype html>', '<!-- open'], ['<!--><!doctype html>', ''], ['<!---><!doctype html>', ''], ['<!-- x --!><!doctype html>', ''],
    ['<?xml version="1.0"?>\n<!DOCTYPE html>', '<html>']
  ]) expect(withLinkScript(before + after)).toBe(before + LINK_SCRIPT + after)
})
