import { Hono, type Context } from 'hono'
import MarkdownIt from 'markdown-it'
import type { AddedFont } from '../../src/shared/api'
import type { CloudFile, Share, SharedDocument } from '../../src/shared/cloud'
import { member } from './access'
import type { App, Env } from './env'
import { isDocument, SAFE, stored, theFile } from './files'
import { fail, onError } from './http'
import { nameKey } from './names'
import { beside, SANDBOXED, send, withLinkScript } from './previews'
import { COLUMNS, fromRow, type FileRow } from './store'

/** Links with which anyone can look at one document. Whoever has the link is nobody in particular: cookies are never looked at. */

/** A link is a key, and it can be turned off, so no cache may keep anything. */
const NO_STORE = { 'cache-control': 'no-store' }

// Making and removing links, for members.

export const shares = new Hono<App>()

interface ShareRow { file: string; token: string; created: number }
const toShare = (env: Env, r: ShareRow): Share => ({ file: r.file, url: `${env.APP_URL}/s/${r.token}`, created: r.created })

shares.get('/w/:ws/shares', async (c) => {
  const { workspace } = await member(c, 'edit')
  const { results } = await c.env.DB.prepare('SELECT s.file, s.token, s.created FROM share s JOIN file f ON f.id = s.file WHERE s.workspace = ? AND f.deleted IS NULL ORDER BY s.created DESC').bind(workspace).all<ShareRow>()
  return c.json<Share[]>(results.map((r) => toShare(c.env, r)), 200, NO_STORE)
})

shares.put('/w/:ws/files/:id/share', async (c) => {
  const file = await theFile(c, 'edit'), { env } = c
  if (!isDocument(file.kind)) throw fail('bad-request', 'Only boards, Markdown and HTML documents can be shared with a link.')
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
  // Of two people who ask at once, the second finds the link of the first.
  const [, found] = await env.DB.batch<ShareRow>([
    env.DB.prepare(`INSERT INTO share (file, workspace, token, created, created_by) SELECT id, workspace, ?3, ?4, ?5 FROM file
      WHERE id = ?1 AND workspace = ?2 AND deleted IS NULL ON CONFLICT (file) DO NOTHING`).bind(file.id, file.workspace, token, Date.now(), c.var.session.user.id),
    env.DB.prepare('SELECT s.file, s.token, s.created FROM share s JOIN file f ON f.id = s.file WHERE s.file = ? AND f.deleted IS NULL').bind(file.id)
  ])
  if (!found.results[0]) throw fail('not-found', 'This file no longer exists.')
  return c.json<Share>(toShare(env, found.results[0]), 200, NO_STORE)
})

shares.delete('/w/:ws/files/:id/share', async (c) => {
  const { workspace } = await member(c, 'edit')
  await c.env.DB.prepare('DELETE FROM share WHERE file = ? AND workspace = ?').bind(c.req.param('id'), workspace).run()
  return c.body(null, 204)
})

// What visitors get.

const reads = (c: Context<App>) => c.req.method === 'GET' || c.req.method === 'HEAD'

/** Asked on every request, so a link stops working at the moment it is turned off or the file goes to the trash. */
async function sharedFile(env: Env, token: string | undefined): Promise<CloudFile | null> {
  if (!token || !/^[\w-]{43}$/.test(token)) return null
  const row = await env.DB.prepare(`SELECT ${COLUMNS} FROM file WHERE id = (SELECT file FROM share WHERE token = ?) AND deleted IS NULL
    AND kind IN ('canvas', 'markdown', 'html') AND workspace IN (SELECT id FROM organization)`).bind(token).first<FileRow>()
  return row && fromRow(row)
}

/** Whether one address asks too often. A page with many pictures stays far below the limit, which is in wrangler.jsonc. */
async function tooMany(c: Context<App>): Promise<boolean> {
  const who = c.req.header('cf-connecting-ip')
  return !!who && !(await c.env.VISITS.limit({ key: who })).success
}

/** /api/v1/shared: what a visitor without an account may read. */
export const shared = new Hono<App>()
// One handler for everything below, so that nothing falls through to the routes that ask for a session.
shared.all('*', async (c) => {
  let res: Response
  try { res = await read(c) } catch (e) { res = onError(e as Error, c) }
  res = new Response(res.body, res)
  res.headers.set('x-robots-tag', 'noindex')
  res.headers.set('referrer-policy', 'no-referrer')
  return res
})

async function read(c: Context<App>): Promise<Response> {
  if (await tooMany(c)) throw fail('too-many', 'That was too much at once. Wait a minute, then try again.')
  const [token, ...path] = new URL(c.req.url).pathname.replace(/^\/api\/v1\/shared\/?/, '').split('/'), { env } = c
  const file = reads(c) ? await sharedFile(env, token) : null
  const found = file && await answer(env, file, path, c.req.header('if-none-match') ?? '')
  // The same for a link that never was, one that was turned off and one of a deleted file.
  if (!found) throw fail('not-found', 'This link does not work. It was turned off, or the document was deleted.')
  return found
}

async function answer(env: Env, file: CloudFile, [what, name, ...more]: string[], known: string): Promise<Response | null> {
  if (more.length) return null
  // Compressing an answer on the way turns its tag into a weak one, W/"…". What is between the quotes stays.
  const same = (tag: string) => known.includes(`"${tag}"`)
  if (what === undefined) {
    // A new name is a change as well.
    const tag = `${file.version}-${file.updated}`, headers = { ...NO_STORE, etag: `"${tag}"` }
    if (same(tag)) return new Response(null, { status: 304, headers })
    return Response.json({ name: file.name, kind: file.kind as SharedDocument['kind'], version: file.version!, updated: file.updated } satisfies SharedDocument, { headers })
  }
  if (what === 'content' && name === undefined) {
    const headers = (version: string) => ({ ...SAFE, ...NO_STORE, etag: `"${version}"` })
    if (same(file.version!)) return new Response(null, { status: 304, headers: headers(file.version!) })
    // Always from the bucket. Asking the room would let a stranger wake it.
    const found = await stored(env, file)
    return found && new Response(found.object.body, { headers: { ...headers(found.file.version!), 'content-length': String(found.object.size) } })
  }
  if (what !== 'fonts') return null
  const faces = await fontsOf(env, file)
  if (name === undefined) {
    const all = new Map<string, AddedFont>()
    for (const f of faces) {
      const font = all.get(f.family) ?? { family: f.family, source: f.source, faces: [] }
      font.faces.push({ file: f.file, from: f.weight_from, to: f.weight_to, italic: f.italic === 1 })
      all.set(f.family, font)
    }
    return Response.json([...all.values()], { headers: NO_STORE })
  }
  const face = faces.find((f) => f.file === name), object = face && await env.FILES.get(`w/${file.workspace}/fonts/${face.file}`)
  return object ? new Response(object.body, { headers: { ...SAFE, ...NO_STORE, 'content-type': face.file.endsWith('.otf') ? 'font/otf' : 'font/ttf', 'content-length': String(object.size) } }) : null
}

interface Face { family: string; family_key: string; source: AddedFont['source']; file: string; weight_from: number; weight_to: number; italic: number }
/** The added fonts that the texts of a board are set in. Markdown and HTML can't use added fonts. */
async function fontsOf(env: Env, file: CloudFile): Promise<Face[]> {
  if (file.kind !== 'canvas') return []
  const { results } = await env.DB.prepare('SELECT family, family_key, source, file, weight_from, weight_to, italic FROM font WHERE workspace = ? ORDER BY family_key, italic, weight_from').bind(file.workspace).all<Face>()
  const used = results.length ? (await boardOf(env, file))?.fonts : null
  return used ? results.filter((f) => used.has(f.family_key)) : []
}

/**
 * What was found in a file, by its version, which stands for the content. Looking through a large one takes a while, and a
 * page asks for many files at once. Whether someone may see it is still asked every time.
 */
function memory<T>(most: number) {
  const all = new Map<string, T>()
  return {
    get: (key: string) => all.get(key),
    keep(key: string, value: T): T {
      if (all.size >= most) all.delete(all.keys().next().value!)
      all.set(key, value)
      return value
    }
  }
}

interface BoardFacts { fonts: Set<string>; pages: Map<string, string> }
const boards = memory<BoardFacts>(10)
/** Characters of HTML in one board that are worth keeping. */
const KEEP = 1_000_000

/** The font families of a board, and the HTML of its elements by their ids. */
async function boardOf(env: Env, file: CloudFile): Promise<BoardFacts | null> {
  const known = boards.get(file.version!)
  if (known) return known
  const found = await stored(env, file)
  if (!found) return null
  type Raw = { elements?: unknown; pages?: unknown } | null
  let data: Raw = null, size = 0
  try { data = JSON.parse(await found.object.text()) } catch { /* Then there is nothing in it. */ }
  const facts: BoardFacts = { fonts: new Set(), pages: new Map() }, list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  for (const page of [data, ...list(data?.pages) as Raw[]]) for (const e of list(page?.elements) as Record<string, unknown>[]) {
    if (typeof e?.font === 'string') facts.fonts.add(e.font.trim().toLowerCase())
    if (e?.type !== 'doc' || e.kind !== 'html' || typeof e.id !== 'string' || typeof e.content !== 'string' || facts.pages.has(e.id)) continue
    facts.pages.set(e.id, e.content)
    size += e.content.length
  }
  return size > KEEP ? facts : boards.keep(found.file.version!, facts)
}

// Untrusted HTML and the files beside it.

/**
 * Puts the reader back to where they were when a page is loaded again, and tells the app where they go: `keepScroll` of
 * DocumentEditor.tsx. Visitors can't store anything, so the place comes with the address.
 */
const SCROLL_SCRIPT = "<script>(()=>{document.currentScript.remove();const [x,y]=(new URLSearchParams(location.search).get('at')||'0,0').split(',').map(Number);let a,b;const go=()=>{scrollTo(x||0,y||0);a=scrollX;b=scrollY};go();addEventListener('load',()=>{if(scrollX===a&&scrollY===b)go()},{once:true});addEventListener('scroll',()=>{if(scrollX!==a||scrollY!==b)parent.postMessage({canvasScroll:[scrollX,scrollY]},'*')},{passive:true})})()</script>"

/** /shared: untrusted HTML of shared documents, sandboxed as below /preview. */
export const sharedPages = new Hono<App>()
const nothing = (status = 404) => new Response(status === 404 ? 'Not found' : null, { status, headers: { ...SANDBOXED, 'content-type': 'text/plain' } })
sharedPages.all('*', async (c) => {
  let res: Response
  try { res = await tooMany(c) ? nothing(429) : reads(c) && await serve(c) || nothing() } catch (e) {
    console.error(e)
    res = nothing(503)
  }
  res.headers.set('x-robots-tag', 'noindex')
  return res
})

async function serve(c: Context<App>): Promise<Response | null> {
  // Not the parameters of the router, which are decoded: `..%2F` has to stay apart from `../`.
  const [, token, rest] = /^\/shared\/([^/]+)\/(.*)$/s.exec(new URL(c.req.url).pathname) ?? [], { env } = c, file = await sharedFile(env, token)
  if (!file) return null
  if (rest && file.kind !== 'canvas') {
    const asset = await named(env, file, rest)
    return asset && send(env, asset, c.req.header('range'), c.req.header('origin'))
  }
  const html = file.kind === 'html' ? await (await stored(env, file))?.object.text() : file.kind === 'canvas' && rest ? await elementOf(env, file, rest) : undefined
  return html === undefined ? null : new Response(withLinkScript(html) + SCROLL_SCRIPT, { headers: { ...SANDBOXED, 'content-type': 'text/html; charset=utf-8' } })
}

/** The HTML of one element of a board. `path` is its id as part of an address. */
async function elementOf(env: Env, file: CloudFile, path: string): Promise<string | undefined> {
  let id: string
  try { id = decodeURIComponent(path) } catch { return undefined }
  return (await boardOf(env, file))?.pages.get(id)
}

/** How much of a document, and of each stylesheet or script, is looked through for names; how many of those; and how many names are kept. */
const LOOK = 4 * 1024 * 1024, LOOK_ASSET = 1024 * 1024, MAX_ASSETS = 20, MAX_NAMES = 5000

/** Stands for the address of a document. Only what is below it is beside the document. */
const HERE = 'http://document.invalid/shared/x/'

/** The names of a path as they are compared, or null for one that leads nowhere good. */
function pathKey(path: string): string | null {
  try {
    const parts = path.split('/').map((n) => nameKey(decodeURIComponent(n)))
    return parts.some((n) => !n || n === '.' || n === '..' || /[/\\\0]/.test(n)) ? null : parts.join('/')
  } catch { return null }
}
const encoded = (key: string) => key.split('/').map(encodeURIComponent).join('/')

/** Where a browser would look for these, as far as that is a file beside the document. */
function gather(urls: Iterable<string>, bases: string[]): Set<string> {
  const keys = new Set<string>()
  for (const url of urls) for (const base of bases) {
    const at = url ? URL.parse(url, base) : null
    const key = at?.href.startsWith(HERE) ? pathKey(at.pathname.slice('/shared/x/'.length)) : null
    if (key && /\.[a-z0-9]{2,5}$/.test(key) && keys.size < MAX_NAMES) keys.add(key)
  }
  return keys
}

// Anybody can write a document, so each of these takes a limited number of steps for a character.
const inCss = (css: string) => Array.from(css.matchAll(/(?:url\(\s{0,9}|@import\s{1,9}(?=["']))(?:"([^"\n]{1,1000})"|'([^'\n]{1,1000})'|([^\s"'();]{1,1000}))/gi), (m) => m[1] ?? m[2] ?? m[3])
/** Every text in quotes. A quote can both end one and begin the next, so an apostrophe in a comment does not get in the way. */
const inScript = (js: string) => Array.from(js.matchAll(/(?<=(["'`]))[^"'`\n\\]{1,500}(?=\1)/g), (m) => m[0])
const inSrcset = (v: string) => v.split(',').map((part) => part.trim().split(/\s/)[0])
/** The value of an attribute, which arrives as it is written. */
const plain = (v: string) => v.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|quot|apos|lt|gt));/gi, (_, dec?: string, hex?: string, name?: string) => {
  if (name) return { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }[name.toLowerCase()]!
  const code = dec ? Number(dec) : parseInt(hex!, 16)
  return code <= 0x10ffff ? String.fromCodePoint(code) : ''
})

/** `base` is what the addresses in a document are relative to. */
interface Names { keys: Set<string>; base: string }
const names = memory<Names>(200)

/**
 * What a page loads. With `pictures` only its images, because the Markdown preview shows nothing else. Links to files are left
 * out: they can't be followed in there.
 */
async function inHtml(html: string, pictures: boolean): Promise<Names> {
  const urls: string[] = []
  let base: string | null = null, css = '', js = ''
  const element = (e: Element) => {
    const tag = e.tagName
    if (pictures) {
      if (tag === 'img' || tag === 'source') urls.push(plain(e.getAttribute('src') ?? ''), ...inSrcset(plain(e.getAttribute('srcset') ?? '')))
      return
    }
    if (tag === 'base') { base ??= e.getAttribute('href'); return }
    for (const [name, raw] of e.attributes) {
      const v = plain(raw)
      if (/^(src|poster|data|background|data-.+)$/.test(name) || (/^(xlink:)?href$/.test(name) && tag !== 'a' && tag !== 'area')) urls.push(v)
      if (/srcset$/.test(name)) urls.push(...inSrcset(v))
      if (name === 'style') urls.push(...inCss(v))
      if (/^on/.test(name)) urls.push(...inScript(v))
    }
  }
  await new HTMLRewriter().on('*', { element }).on('style', { text: (t) => { css += t.text } }).on('script', { text: (t) => { js += t.text } }).transform(new Response(html)).arrayBuffer()
  const from = (base !== null && URL.parse(plain(base), HERE)?.href) || HERE
  return { keys: gather(pictures ? urls : [...urls, ...inCss(css), ...inScript(js)], [from]), base: from }
}

/** The start of a file. */
async function textOf(env: Env, file: CloudFile, most: number): Promise<{ text: string; version: string } | null> {
  const found = await stored(env, file, file.size > most ? { offset: 0, length: most } : undefined)
  return found && { text: await found.object.text(), version: found.file.version! }
}

const markdown = new MarkdownIt({ html: true })

async function inDocument(env: Env, file: CloudFile): Promise<Names | null> {
  const known = names.get(`${file.kind} ${file.version}`)
  if (known) return known
  const found = await textOf(env, file, LOOK)
  if (!found) return null
  // Without its mark a footnote is an ordinary paragraph, and its pictures are found.
  const html = file.kind === 'html' ? found.text : markdown.render(found.text.replace(/^ {0,3}\[\^[^\][\s]{1,100}\]:/gm, ''))
  return names.keep(`${file.kind} ${found.version}`, await inHtml(html, file.kind === 'markdown'))
}

/** What a stylesheet or script names. `key` is its place. Addresses in a script are relative to the document, those of modules to itself. */
async function inAsset(env: Env, asset: CloudFile, key: string, base: string): Promise<Set<string> | null> {
  const id = (version: string | null) => `${version} ${key} ${base}`, known = names.get(id(asset.version))
  if (known) return known.keys
  const found = await textOf(env, asset, LOOK_ASSET)
  if (!found) return null
  const own = new URL(encoded(key), HERE).href
  return names.keep(id(found.version), { keys: key.endsWith('.css') ? gather(inCss(found.text), [own]) : gather(inScript(found.text), [own, base]), base }).keys
}

/**
 * The folder of a shared document is not shared. A file in it is only given out when the document names it, or when a
 * stylesheet or script that the document names does. Whether it exists is looked up last, so not even the time tells.
 */
async function named(env: Env, file: CloudFile, path: string): Promise<CloudFile | null> {
  const key = pathKey(path), own = key && await inDocument(env, file)
  if (!own) return null
  const there = (k: string) => beside(env, file.workspace, file.id, encoded(k))
  if (own.keys.has(key)) return there(key)
  if (file.kind !== 'html') return null
  const assets = [...own.keys].filter((k) => /\.(css|m?js)$/.test(k)).slice(0, MAX_ASSETS)
  const more = await Promise.all(assets.map(async (k) => { const asset = await there(k); return asset && inAsset(env, asset, k, own.base) }))
  return more.some((keys) => keys?.has(key)) ? there(key) : null
}
