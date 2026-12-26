import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import type { AddedFont } from '../../src/shared/api'
import type { CloudFile, Share, SharedDocument } from '../../src/shared/cloud'
import { APP, ask, join, person, post, someAddress, type Person } from './people'
import { base, Client, closed, contentOf, isOpen, storedOf } from './room-client'

let ada: Person, eve: Person, vera: Person, w: string
const add = async (name: string, body: BodyInit | null, parent = '', who = ada): Promise<CloudFile> => {
  const res = await who.fetch(`/api/v1/w/${who.workspace.id}/files?${new URLSearchParams({ name, parent, folder: body === null ? '1' : '' })}`, { method: 'POST', body })
  if (!res.ok) throw new Error(await res.text())
  return res.json()
}
const share = (f: { workspace: string; id: string }, method = 'PUT', who = ada) => who.fetch(`${base(f)}/share`, { method })
const list = async () => (await ada.fetch(`${w}/shares`)).json<Share[]>()
const tokenOf = async (f: CloudFile) => (await (await share(f)).json<Share>()).url.slice(`${APP}/s/`.length)
const code = async (res: Response) => [res.status, (await res.json<{ error: { code: string } }>()).error.code]

/** Everything a visitor could tell about an answer. */
const seen = async (res: Response) => ({ status: res.status, headers: [...res.headers].sort(), body: await res.text() })
const address = someAddress()
const visit = (path: string, init: RequestInit = {}) => ada.fetch(path, { ...init, headers: { cookie: '', origin: 'null', 'cf-connecting-ip': address, ...init.headers } })
/** What the page of a shared document asks for. */
async function get(token: string, path = '', init: RequestInit = {}) {
  const res = await visit(`/api/v1/shared/${token}${path}`, init)
  expect([res.headers.get('x-robots-tag'), res.headers.get('cache-control'), res.headers.get('set-cookie')], path).toEqual(['noindex', 'no-store', null])
  return res
}
/** Asks as a sandboxed page does. Every answer has to be sandboxed. */
async function frame(path: string, init: RequestInit = {}) {
  const res = await visit(`/shared/${path}`, init), h = (name: string) => res.headers.get(name)
  expect(h('content-security-policy'), path).toBe('sandbox allow-scripts allow-popups allow-forms')
  expect([h('cache-control'), h('x-content-type-options'), h('referrer-policy'), h('x-robots-tag'), h('set-cookie')], path).toEqual(['no-store', 'nosniff', 'no-referrer', 'noindex', null])
  return res
}
const status = async (path: string) => (await frame(path)).status
const board = (elements: object[], more = {}) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#fff', elements, ...more })
const box = { x: 0, y: 0, w: 10, h: 10, rotation: 0, opacity: 1 }

beforeAll(async () => {
  ;[ada, eve, vera] = await Promise.all([person('Ada Private'), person('Eve'), person('Vera')])
  await join(ada, vera, 'viewer')
  w = `/api/v1/w/${ada.workspace.id}`
})

it('goes through the whole life of a link', async () => {
  const note = await add('Life.md', '# Hello')
  expect(await list()).toEqual([])
  const made = await share(note), first = await made.json<Share>()
  expect([made.status, made.headers.get('cache-control')]).toEqual([200, 'no-store'])
  expect(first).toEqual({ file: note.id, url: expect.stringMatching(/^https:\/\/app\.test\/s\/[\w-]{43}$/), created: expect.any(Number) })
  expect(await (await share(note)).json()).toEqual(first)
  expect(await list()).toEqual([first])
  const token = first.url.split('/').pop()!

  const about = await get(token), tag = about.headers.get('etag')!
  expect(await about.json<SharedDocument>()).toEqual({ name: 'Life.md', kind: 'markdown', version: note.version, updated: note.updated })
  expect((await get(token, '', { headers: { 'if-none-match': tag } })).status).toBe(304)
  const content = await get(token, '/content')
  expect(await content.text()).toBe('# Hello')
  for (const known of [`"${note.version}"`, `W/"${note.version}"`]) expect((await get(token, '/content', { headers: { 'if-none-match': known } })).status).toBe(304)

  // A new name and new content are both noticed.
  await ada.fetch(base(note), { method: 'PATCH', body: JSON.stringify({ name: 'Life 2.md' }) })
  expect(await (await get(token, '', { headers: { 'if-none-match': tag } })).json()).toMatchObject({ name: 'Life 2.md', version: note.version })
  expect((await ada.fetch(`${base(note)}/content`, { method: 'PUT', body: '# Later', headers: { 'if-match': `"${note.version}"` } })).status).toBe(200)
  const later = await get(token, '/content', { headers: { 'if-none-match': `"${note.version}"` } })
  expect([later.status, await later.text()]).toEqual([200, '# Later'])

  for (let i = 0; i < 2; i++) expect((await share(note, 'DELETE')).status).toBe(204)
  expect(await list()).toEqual([])
  expect(await code(await get(token))).toEqual([404, 'not-found'])
  const next = await tokenOf(note)
  expect(next).not.toBe(token)
  expect((await get(next)).status).toBe(200)
  expect((await get(token)).status).toBe(404)
})

it('gives two people who ask at once the same link', async () => {
  const f = await add('Both.md', 'x'), all = await Promise.all(Array.from({ length: 6 }, () => tokenOf(f)))
  expect(new Set(all).size).toBe(1)
})

it('lets only people who can edit make, see and remove links', async () => {
  const f = await add('Guarded.md', 'x'), hers = await add('Hers.md', 'x', '', eve), token = await tokenOf(f)
  for (const method of ['PUT', 'DELETE']) {
    expect(await code(await share(f, method, vera))).toEqual([403, 'forbidden'])
    expect(await code(await share(f, method, eve))).toEqual([404, 'not-found'])
    expect(await code(await visit(`${base(f)}/share`, { method, headers: { origin: APP } }))).toEqual([401, 'signed-out'])
    // From another site, with her cookie.
    expect((await ada.fetch(`${base(f)}/share`, { method, headers: { origin: 'https://evil.example' } })).status).toBe(403)
  }
  expect(await code(await vera.fetch(`${w}/shares`))).toEqual([403, 'forbidden'])
  expect(await code(await eve.fetch(`${w}/shares`))).toEqual([404, 'not-found'])
  expect((await visit(`${w}/shares`)).status).toBe(401)
  // A file of another workspace under one's own.
  expect(await code(await share({ workspace: eve.workspace.id, id: f.id }, 'PUT', eve))).toEqual([404, 'not-found'])
  expect((await share({ workspace: eve.workspace.id, id: f.id }, 'DELETE', eve)).status).toBe(204)
  expect(await code(await share({ workspace: ada.workspace.id, id: hers.id }))).toEqual([404, 'not-found'])
  expect((await get(token)).status).toBe(200)
})

it('shares documents only', async () => {
  for (const f of [await add('Folder', null), await add('Data.csv', 'a,b'), await add('Photo.png', 'x')]) expect(await code(await share(f)), f.name).toEqual([400, 'bad-request'])
  expect(await code(await share({ workspace: ada.workspace.id, id: 'nothing' }))).toEqual([404, 'not-found'])
})

it('stops at once, and answers the same whatever the reason', async () => {
  const folder = await add('Stopping', null), names = ['Off.html', 'Trashed.html', 'Within.html']
  const [off, trashed, within] = await Promise.all(names.map((n) => add(n, '<img src="near.png">', n === 'Within.html' ? folder.id : '')))
  const theirs = await person('Tom'), dropped = await add('Dropped.html', 'x', '', theirs)
  const tokens = [await tokenOf(off), await tokenOf(trashed), await tokenOf(within), (await (await share(dropped, 'PUT', theirs)).json<Share>()).url.split('/').pop()!]
  for (const t of tokens) expect([(await get(t)).status, await status(`${t}/`)]).toEqual([200, 200])
  await share(off, 'DELETE')
  await ada.fetch(base(trashed), { method: 'DELETE' })
  await ada.fetch(base(folder), { method: 'DELETE' })
  expect((await post(theirs, '/api/auth/organization/delete', { organizationId: theirs.workspace.id })).status).toBe(200)
  expect((await list()).some((s) => s.file === trashed.id)).toBe(false)
  expect(await code(await share(trashed))).toEqual([404, 'not-found'])
  const never = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
  for (const path of ['', '/content', '/fonts', '/fonts/x.ttf']) {
    const same = await seen(await get(never, path))
    expect(same.status).toBe(404)
    for (const t of [...tokens, 'x', 'x'.repeat(300), '%00', "'%20OR%201=1--", `${tokens[0]}=`]) expect(await seen(await get(t, path)), t + path).toEqual(same)
  }
  const same = await seen(await frame(`${never}/`))
  for (const t of [...tokens, 'x']) for (const path of ['/', '/near.png']) expect(await seen(await frame(t + path))).toEqual(same)
})

it('tells nothing else', async () => {
  const folder = await add('Secret folder', null), png = await add('dot.png', 'x', folder.id), page = await add('Page.html', '<img src="dot.png">', folder.id), b = await add('Board.board', board([]), folder.id)
  const [t, u] = [await tokenOf(page), await tokenOf(b)], all: string[] = []
  for (const res of [await get(t), await get(t, '/content'), await get(t, '/fonts'), await get(t, '/nothing'), await get(u), await get(u, '/content'), await frame(`${t}/`), await frame(`${t}/dot.png`), await frame(`${t}/no.png`), await frame(`${u}/no`)]) all.push(JSON.stringify(await seen(res)))
  const row = await env.DB.prepare('SELECT * FROM file WHERE id = ?').bind(page.id).first()
  expect(row).not.toBeNull()
  for (const secret of [ada.user.id, ada.user.name, ada.user.email, ada.workspace.id, ada.workspace.name, folder.id, folder.name, page.id, b.id, png.id, t, u]) expect(all.join('\n')).not.toContain(secret)
})

it('gives a visitor what a member gets, and asks nobody who they are', async () => {
  const f = await add('Same.board', board([{ ...box, id: 'a', type: 'text', text: 'é' }])), token = await tokenOf(f)
  const mine = await ada.fetch(`${base(f)}/content`), theirs = await get(token, '/content')
  expect(await theirs.text()).toBe(await mine.text())
  for (const h of ['content-type', 'x-content-type-options', 'content-security-policy', 'cross-origin-resource-policy', 'etag']) expect(theirs.headers.get(h), h).toBe(mine.headers.get(h))
  expect(theirs.headers.get('content-disposition')).toBe('attachment')
  for (const path of ['', '/content', '/fonts', '/none']) {
    const stranger = await seen(await get(token, path))
    for (const cookie of [ada.cookie, eve.cookie, 'better-auth.session_token=broken']) expect(await seen(await get(token, path, { headers: { cookie } }))).toEqual(stranger)
  }
})

it('only reads, and leads nowhere else', async () => {
  const f = await add('Reading.html', 'x'), token = await tokenOf(f)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    for (const path of ['', '/content', '/fonts', '/previews']) expect(await code(await get(token, path, { method, headers: { cookie: ada.cookie, origin: APP } })), method + path).toEqual([404, 'not-found'])
    expect((await frame(`${token}/`, { method })).status, method).toBe(404)
  }
  expect((await get(token, '/content', { method: 'HEAD' })).status).toBe(200)
  expect((await frame(`${token}/`, { method: 'HEAD' })).status).toBe(200)
  // Not "signed-out": these never reach the routes that ask for a session.
  for (const path of ['/', '/content/', '/content/x', '/render', '/live', '/fonts/a/b', '/../../me']) expect((await visit(`/api/v1/shared/${token}${path}`)).status, path).toBe(path.includes('..') ? 401 : 404)
  for (const path of ['', '/']) expect(await code(await visit(`/api/v1/shared${path}`))).toEqual([404, 'not-found'])
  for (const path of ['', 'x', token, '/', `${token}//`]) expect(await status(path), path).toBe(404)
  expect(await (await storedOf(f))!.text).toBe('x')
})

it('never opens a room', async () => {
  const f = await add('Live.md', 'Start'), token = await tokenOf(f)
  for (const path of ['', '/content', '/fonts']) await get(token, path)
  await frame(`${token}/`)
  expect(await env.DB.prepare('SELECT count(*) AS n FROM open_room').first('n')).toBe(0)
  // While someone writes, a visitor sees what is in the bucket.
  const client = await new Client().connect(ada, f)
  expect(await isOpen(f)).toBe(true)
  expect(await (await get(token, '/content')).text()).toBe((await storedOf(f))!.text)
  client.close()
  await closed(f)
  await get(token, '/content')
  expect(await isOpen(f)).toBe(false)
  expect((await contentOf(ada, f)).text).toBe('Start')
})

it('shows HTML in a sandbox', async () => {
  const page = await add('Shown.html', '<!doctype html><h1>é</h1>'), token = await tokenOf(page), res = await frame(`${token}/?at=0,40&v=1`), html = await res.text()
  expect([res.status, res.headers.get('content-type')]).toEqual([200, 'text/html; charset=utf-8'])
  expect(html).toMatch(/^<!doctype html><script>.*canvasOpen.*<\/script><h1>é<\/h1><script>.*canvasScroll.*<\/script>$/)

  const b = await add('Pages.board', board([{ ...box, id: 'one two/é', type: 'doc', kind: 'html', title: 'A', content: '<p>First' }, { ...box, id: 'md', type: 'doc', kind: 'markdown', title: 'B', content: 'x' }, null as never],
    { version: 2, pages: [{ id: 'p2', name: 'Two', elements: [{ ...box, id: 'far', type: 'doc', kind: 'html', title: 'C', content: '<p>Second' }] }] })), at = await tokenOf(b)
  expect(await (await frame(`${at}/${encodeURIComponent('one two/é')}`)).text()).toContain('</script><p>First<script>')
  expect(await (await frame(`${at}/far`)).text()).toContain('<p>Second')
  for (const path of ['', 'md', 'none', '%', 'constructor', 'far/']) expect(await status(`${at}/${path}`), path).toBe(404)
  // The page of a Markdown document is the app's own.
  expect(await status(`${await tokenOf(await add('Plain.md', '<script>1</script>'))}/`)).toBe(404)
  // A damaged board has no elements.
  expect(await status(`${await tokenOf(await add('Broken.board', '{"elements":'))}/far`)).toBe(404)
})

it('gives only files that an HTML document names', async () => {
  const site = await add('Site', null), img = await add('img', null, site.id), css = await add('css', null, site.id), js = await add('js', null, site.id)
  await Promise.all([
    ...['named.png', 'hidden.png', 'big.png', 'small.png', 'poster.png', 'lazy.png', 'click.png', 'inline.png', 'style.png', 'linked.png', 'comment.png', 'prose.png', 'été & co.png', 'mask.svg', 'both.png', 'far.woff2'].map((n) => add(n, n, img.id)),
    add('main.css', '@import "more.css"; body { background: url( ../img/style.png ) } @font-face { src: url("../img/far.woff2") }', css.id),
    add('more.css', 'p { background: url(../img/hidden.png) }', css.id), add('unnamed.css', 'x', css.id),
    add('app.js', "// don't stop\nimport './part.js'\nload('img/both.png')", js.id), add('part.js', 'x', js.id), add('notes.txt', 'x', site.id), add('salaries.json', '{}', site.id),
    add('outside.png', 'x')
  ])
  const page = await add('index.html', `<!doctype html><link rel=stylesheet href="css/main.css?v=2"><script type=module src=js/app.js></script>
    <img src="./img/named.png"><img srcset="img/small.png 1x, img/big.png 2x"><video poster='img/poster.png'></video><i data-src="img/lazy.png"></i>
    <b onclick="this.src='img/click.png'"></b><p style="background:url(&quot;img/inline.png&quot;)"></p><img src="img/%C3%A9t%C3%A9%20&amp;%20co.png"><svg><image xlink:href="img/mask.svg#a"/></svg>
    <a href="img/linked.png">x</a><!-- <img src="img/comment.png"> -->img/prose.png<img src="../outside.png"><img src="notes.txt"><img src="gone.png">`, site.id), t = `${await tokenOf(page)}/`
  for (const path of ['img/named.png', 'IMG/Named.png?x=1', 'img/small.png', 'img/big.png', 'img/poster.png', 'img/lazy.png', 'img/click.png', 'img/inline.png', 'img/%C3%A9t%C3%A9%20%26%20co.png', 'img/mask.svg', 'css/main.css', 'js/app.js', 'css/more.css', 'js/part.js', 'img/style.png', 'img/far.woff2', 'img/both.png', 'img/x/../named.png'])
    expect(await status(t + path), path).toBe(200)
  const none = await seen(await frame(`${t}nothing.png`))
  for (const path of ['img/hidden.png', 'img/linked.png', 'img/comment.png', 'img/prose.png', 'css/unnamed.css', 'salaries.json', 'notes.txt', 'outside.png', 'gone.png', 'index.html', 'img', 'img/', 'img%2Fnamed.png', 'css/..%2Fimg%2Fnamed.png', 'css/..%2fimg/named.png', '..%2Foutside.png', '%2e%2e%2foutside.png', '..%5Coutside.png', 'img//named.png', 'img%5Cnamed.png', 'img/named.png%00', '%', '%ff.png', '%252e%252e%252foutside.png'])
    expect(await seen(await frame(t + path)), path).toEqual(none)
  // These are resolved before they are sent, and lead out of the document.
  for (const path of ['../outside.png', '%2e%2e/outside.png']) expect(await status(t + path), path).toBe(404)
  const part = await frame(`${t}img/named.png`, { headers: { range: 'bytes=0-2' } })
  expect([part.status, await part.text()]).toEqual([206, 'nam'])

  // The document no longer names it.
  await ada.fetch(`${base(page)}/content`, { method: 'PUT', body: '<base href="img/"><img src="big.png">', headers: { 'if-match': `"${page.version}"` } })
  expect([await status(`${t}img/named.png`), await status(`${t}img/big.png`), await status(`${t}big.png`)]).toEqual([404, 200, 404])
})

it('gives only pictures that a Markdown document shows', async () => {
  const folder = await add('Notes', null)
  await Promise.all(['a b.png', 'ref.png', 'raw.png', 'foot.png', 'code.png', 'link.png', 'other.png', 'x.css'].map((n) => add(n, 'x', folder.id)))
  const note = await add('Note.md', '![A](a%20b.png)\n\n![B][r]\n\n[r]: ref.png\n\n<img src="raw.png">\n\n`![](code.png)` other.png [x](link.png)[^1]\n\n<link href="x.css">\n\n[^1]: ![F](foot.png)\n', folder.id), t = `${await tokenOf(note)}/`
  for (const path of ['a%20b.png', 'ref.png', 'raw.png', 'foot.png']) expect(await status(t + path), path).toBe(200)
  for (const path of ['code.png', 'link.png', 'other.png', 'x.css', 'Note.md']) expect(await status(t + path), path).toBe(404)
  // The page may read them to draw them, other sites may not.
  expect((await frame(`${t}raw.png`, { headers: { origin: APP } })).headers.get('access-control-allow-origin')).toBe(APP)
  expect((await frame(`${t}raw.png`)).headers.get('access-control-allow-origin')).toBeNull()
})

it('is not slowed down by a document that was made for it', async () => {
  const n = 1_000_000
  for (const content of ["url(".repeat(n), "'".repeat(n), `<img srcset="${'a'.repeat(n)} b">`, `<style>${'@import '.repeat(n / 8)}</style>`, `<script>${'"a'.repeat(n / 2)}</script>`, '&#'.repeat(n / 2)]) {
    const t = await tokenOf(await add(`Hostile ${crypto.randomUUID()}.html`, content)), start = Date.now()
    expect(await status(`${t}/a.png`)).toBe(404)
    expect(Date.now() - start).toBeLessThan(5000)
  }
})

it('gives only the fonts that a board uses', async () => {
  const face = (family: string, file: string, bold = false) => env.DB.prepare('INSERT INTO font VALUES (?, ?, ?, ?, ?, ?, ?, 0)').bind(ada.workspace.id, family, family.toLowerCase(), 'file', file, bold ? 700 : 400, bold ? 700 : 400)
  await env.DB.batch([face('Used One', 'a.ttf'), face('Used One', 'b.otf', true), face('Far', 'c.ttf'), face('Client Secret', 'd.ttf')])
  for (const f of ['a.ttf', 'b.otf', 'c.ttf', 'd.ttf']) await env.FILES.put(`w/${ada.workspace.id}/fonts/${f}`, f)
  const text = (font: string) => ({ ...box, id: font, type: 'text', text: 'x', font })
  const t = await tokenOf(await add('Fonts.board', board([text('used one'), text('Missing')], { fonts: [{ id: 'v', name: 'Client Secret' }], pages: [{ id: 'p', name: 'P', elements: [text('Far')] }] })))
  expect(await (await get(t, '/fonts')).json<AddedFont[]>()).toEqual([
    { family: 'Far', source: 'file', faces: [{ file: 'c.ttf', from: 400, to: 400, italic: false }] },
    { family: 'Used One', source: 'file', faces: [{ file: 'a.ttf', from: 400, to: 400, italic: false }, { file: 'b.otf', from: 700, to: 700, italic: false }] }
  ])
  const res = await get(t, '/fonts/b.otf')
  expect([res.status, res.headers.get('content-type'), await res.text()]).toEqual([200, 'font/otf', 'b.otf'])
  for (const file of ['d.ttf', 'none.ttf', '..%2Ffonts%2Fa.ttf', '']) expect((await get(t, `/fonts/${file}`)).status, file).toBe(404)
  const html = await tokenOf(await add('Fonts.html', '<p style="font-family:Far">'))
  expect(await (await get(html, '/fonts')).json()).toEqual([])
  expect((await get(html, '/fonts/c.ttf')).status).toBe(404)
})

it('slows down one address, not the others', async () => {
  const one = { 'cf-connecting-ip': someAddress() }
  let last = 0
  // The minute can end in between, once.
  for (let i = 0; i < 1300 && last !== 429; i++) last = (await ask('/api/v1/shared/x', undefined, one)).status
  expect(last).toBe(429)
  expect((await visit('/shared/x/', { headers: one })).status).toBe(429)
  expect((await get('x')).status).toBe(404)
})
