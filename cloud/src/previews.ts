import { Hono, type Context } from 'hono'
import { MAX_DOCUMENT, type CloudFile } from '../../src/shared/cloud'
import { member, roleIn } from './access'
import type { App, Env } from './env'
import { readJson, stored } from './files'
import { fail } from './http'
import { nameKey } from './names'
import { COLUMNS, fileOf, fromRow, type FileRow } from './store'

/** Untrusted HTML and the files beside it: src-tauri/src/preview.rs, for the web. */

const LIFETIME = 12 * 60 * 60 * 1000
/** Largest piece of a file sent for a range request. */
const MAX_CHUNK = 8 * 1024 * 1024

/**
 * Of every answer below /preview, also of errors. Scripts run, but in an opaque origin: no session, no reading of other
 * files, and an SVG opened as a page has no more rights than the document. The address is a key, so it is not passed on.
 */
export const SANDBOXED = {
  'content-security-policy': 'sandbox allow-scripts allow-popups allow-forms', 'cache-control': 'no-store',
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer'
}

/** The same as in preview.rs, where it is explained. */
export const LINK_SCRIPT = "<script>addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href],area[href]');if(!a||e.defaultPrevented||typeof a.href!=='string')return;const own=a.protocol===location.protocol&&a.host===location.host;if(!own&&/^(https?|mailto):/i.test(a.href)){e.preventDefault();parent.postMessage({canvasOpen:a.href},'*')}else if(own&&a.href.split('#')[0]!==document.URL.split('#')[0])e.preventDefault()});addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented)parent.postMessage('canvas:escape','*')});document.currentScript.remove()</script>"

/**
 * The script goes first: at the end, an unclosed tag, comment or script would swallow it.
 * It has to follow the doctype, though, or the page would fall into quirks mode.
 */
export function withLinkScript(html: string): string {
  const at = afterDoctype(html)
  return html.slice(0, at) + LINK_SCRIPT + html.slice(at)
}

/** Offset just past the doctype, skipping what the HTML parser allows before it. 0 without one. */
function afterDoctype(html: string): number {
  for (let at = 0; ;) {
    while (at < html.length && '\ufeff \t\n\r\f'.includes(html[at])) at++
    if (html.startsWith('<!--', at)) {
      const from = at + 4
      // `<!-->` and `<!--->` are complete comments.
      if (html.startsWith('>', from)) at = from + 1
      else if (html.startsWith('->', from)) at = from + 2
      else {
        const end = /--!?>/g
        end.lastIndex = from
        if (!end.test(html)) return 0
        at = end.lastIndex
      }
    } else if (html.startsWith('<!', at) || html.startsWith('<?', at)) {
      const end = html.indexOf('>', at) + 1
      if (!end) return 0
      if (html.slice(at, at + 9).toLowerCase() === '<!doctype') return end
      at = end
    } else return 0
  }
}

const TYPES: Record<string, string> = {
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg'
}
const typeOf = (name: string): string | undefined => {
  const ending = /[^.]\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase()
  return ending && Object.hasOwn(TYPES, ending) ? TYPES[ending] : undefined
}

/** Inclusive byte positions for a single range. Null means the header is to be ignored, and 'none' that nothing in the file matches it (RFC 9110, section 14). */
export function parseRange(header: string, size: number): { start: number; end: number } | 'none' | null {
  const found = /^\s*bytes=\s*(\d*)\s*-\s*(\d*)\s*$/.exec(header)
  if (!found || !(found[1] || found[2])) return null
  const first = Number(found[1]), last = found[2] ? Number(found[2]) : Infinity
  if (!found[1]) return last === 0 || !size ? 'none' : { start: Math.max(0, size - last), end: size - 1 }
  if (!Number.isSafeInteger(first) || last < first) return null
  return first >= size ? 'none' : { start: first, end: Math.min(last, size - 1) }
}

/** What a link stands for: a document as one person sees it. Names are short because all of it is in the address. */
interface Link { w: string; u: string; i: string; f: string | null; e: number }

const key = async (env: Env) => {
  const secret = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.AUTH_SECRET), 'HKDF', false, ['deriveKey'])
  // The label keeps this key apart from everything else that is made from the secret.
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: new TextEncoder().encode('openpleat preview link 1') }, secret, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify'])
}
const encode = (data: Uint8Array | string) => Buffer.from(data as string).toString('base64url')

export async function seal(env: Env, link: Link): Promise<string> {
  const body = encode(JSON.stringify(link))
  return `${body}.${encode(new Uint8Array(await crypto.subtle.sign('HMAC', await key(env), new TextEncoder().encode(body))))}`
}
async function open(env: Env, token: string): Promise<Link | null> {
  const [, body, mark] = /^([\w-]+)\.([\w-]{43})$/.exec(token) ?? []
  // `verify` takes the same time wherever the first difference is.
  if (!body || !await crypto.subtle.verify('HMAC', await key(env), Buffer.from(mark, 'base64url'), new TextEncoder().encode(body))) return null
  const link = JSON.parse(Buffer.from(body, 'base64url').toString()) as Link
  return link.e > Date.now() ? link : null
}
const pageKey = (l: Pick<Link, 'w' | 'u' | 'i'>) => `previews/${l.w}/${l.u}/${l.i}`

export const previews = new Hono<App>()
previews.post('/w/:ws/previews', async (c) => {
  // Viewers as well: looking at a document needs a preview.
  const { workspace } = await member(c), { id, html, file = null } = await readJson(c, MAX_DOCUMENT * 1.25)
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(id) || typeof html !== 'string' || (typeof file !== 'string' && file !== null)) throw fail('bad-request', 'This request could not be read.')
  if (html.length > MAX_DOCUMENT) throw fail('too-large', 'This document is too large for a preview.')
  if (file !== null && !await fileOf(c.env, workspace, file)) throw fail('not-found', 'This file no longer exists.')
  const link = { w: workspace, u: c.var.session.user.id, i: id, f: file, e: Date.now() + LIFETIME }
  await c.env.FILES.put(pageKey(link), html)
  c.header('cache-control', 'no-store')
  return c.json({ url: `/preview/${await seal(c.env, link)}/` })
})

export const preview = new Hono<App>()
const nothing = (status = 404, headers = {}) => new Response(status === 404 ? 'Not found' : null, { status, headers: { ...SANDBOXED, 'content-type': 'text/plain', ...headers } })
preview.all('*', async (c) => {
  try {
    return (c.req.method === 'GET' || c.req.method === 'HEAD') && await serve(c) || nothing()
  } catch (e) {
    console.error(e)
    return nothing(503)
  }
})

async function serve(c: Context<App>): Promise<Response | null> {
  // Not the parameters of the router, which are decoded: `..%2F` has to stay apart from `../`.
  const [, token, rest] = /^\/preview\/([^/]+)\/(.*)$/s.exec(new URL(c.req.url).pathname) ?? [], { env } = c
  const link = token ? await open(env, token) : null
  // Asked every time, so the links of someone who was removed stop working.
  if (!link || !await roleIn(env, link.u, link.w)) return null
  if (!rest) {
    const page = await env.FILES.get(pageKey(link))
    return page && new Response(withLinkScript(await page.text()), { headers: { ...SANDBOXED, 'content-type': 'text/html; charset=utf-8' } })
  }
  const file = link.f && await beside(env, link.w, link.f, rest)
  return file ? send(env, file, c.req.header('range'), c.req.header('origin')) : null
}

/** Finds an asset: only known types, and only in the folder of the document or below. */
export async function beside(env: Env, workspace: string, id: string, path: string): Promise<CloudFile | null> {
  let names: string[]
  try { names = path.split('/').map(decodeURIComponent) } catch { return null }
  // Names cannot contain slashes, so a path that hides one does not lead anywhere good.
  if (names.length > 60 || names.some((n) => !n || n === '.' || n === '..' || /[/\\\0]/.test(n)) || !typeOf(names.at(-1)!)) return null
  const row = await env.DB.prepare(`WITH RECURSIVE walk (id, n) AS (
      SELECT parent, 0 FROM file WHERE id = ?2 AND workspace = ?1 AND deleted IS NULL
      UNION ALL SELECT f.id, n + 1 FROM walk JOIN file f ON f.workspace = ?1 AND ifnull(f.parent, '') = ifnull(walk.id, '') AND f.deleted IS NULL AND f.name_key = json_extract(?3, '$[' || walk.n || ']'))
    SELECT ${COLUMNS} FROM file WHERE id = (SELECT id FROM walk WHERE n = ?4) AND kind <> 'folder'`).bind(workspace, id, JSON.stringify(names.map(nameKey)), names.length).first<FileRow>()
  return row && fromRow(row)
}

export async function send(env: Env, file: CloudFile, range: string | undefined, origin: string | undefined): Promise<Response | null> {
  const type = typeOf(file.name)
  if (!type) return null
  const headers: Record<string, string> = { ...SANDBOXED, 'content-type': type, 'accept-ranges': 'bytes' }
  if (type === 'text/css' || type === 'text/javascript' || type.startsWith('font/')) {
    // Fonts and module scripts always load with CORS, also from the opaque origin.
    headers['access-control-allow-origin'] = '*'
  } else if (type.startsWith('image/')) {
    // Only the app may read pixels; a document must not read the images beside it.
    headers.vary = 'Origin'
    if (origin === env.APP_URL) headers['access-control-allow-origin'] = origin
  }
  const part = range === undefined ? null : parseRange(range, file.size)
  if (part === 'none') return nothing(416, { ...headers, 'content-range': `bytes */${file.size}` })
  // A shorter piece than asked for is allowed; the player requests the rest.
  const length = part ? Math.min(part.end - part.start + 1, MAX_CHUNK) : file.size
  const found = await stored(env, file, part ? { offset: part.start, length } : undefined)
  if (!found) return null
  // Saved again just now, with another size: the browser asks once more.
  if (part && found.file.size !== file.size) return nothing(503, { 'retry-after': '1' })
  if (part) headers['content-range'] = `bytes ${part.start}-${part.start + length - 1}/${file.size}`
  headers['content-length'] = String(part ? length : found.object.size)
  return new Response(found.object.body, { status: part ? 206 : 200, headers })
}
