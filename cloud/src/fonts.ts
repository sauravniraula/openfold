import { Hono } from 'hono'
import type { AddedFont, GoogleFont } from '../../src/shared/api'
import { member } from './access'
import type { App, Env } from './env'
import { readBody, readJson, SAFE } from './files'
import { fail } from './http'

/** The fonts people added to a workspace, and families from Google Fonts: src-tauri/src/typefaces.rs, for the web. */

const CATALOG = 'https://fonts.google.com/metadata/fonts', CATALOG_AGE = 24 * 60 * 60 * 1000
/** Less than in the app: a Worker has 128 MB for everything it is doing. */
const MAX_FONT = 40 * 1024 * 1024
const fontKey = (workspace: string, file: string) => `w/${workspace}/fonts/${file}`

/** What a font file says about itself. `from` and `to` are the weights it covers. */
export interface FaceInfo { family: string; from: number; to: number; italic: boolean }

/** Reads the name, weights and slant of a single font. The file can be anything: reading past its end throws a RangeError. */
export function inspect(bytes: Uint8Array): FaceInfo {
  const start = String.fromCharCode(...bytes.subarray(0, 4))
  if (start === 'wOFF' || start === 'wOF2') throw fail('bad-request', 'Web fonts cannot be used. Add the .ttf or .otf file of the font instead.')
  if (start === 'ttcf') throw fail('bad-request', 'It holds several fonts. Add them as separate .ttf or .otf files.')
  const broken = () => fail('bad-request', 'It is not a font that can be read. Use a .ttf or .otf file.')
  if (!['\0\x01\0\0', 'OTTO', 'true'].includes(start)) throw broken()
  try {
    const file = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), tables = new Map<string, DataView>()
    for (let i = 0, n = file.getUint16(4); i < n; i++) {
      const at = 12 + i * 16
      // A view of its own for each table, so nothing is read across its end.
      tables.set(tag(file, at), new DataView(bytes.buffer, bytes.byteOffset + inside(file.getUint32(at + 8), file.getUint32(at + 12), bytes.byteLength), file.getUint32(at + 12)))
    }
    const head = tables.get('head'), names = tables.get('name'), os2 = tables.get('OS/2'), fvar = tables.get('fvar'), post = tables.get('post')
    if (!head || !names || !tables.has('hhea') || !tables.has('maxp') || head.getUint32(12) !== 0x5f0f3cf5) throw broken()
    // The same characters the page leaves out, so both know the font by one name.
    const family = familyOf(names).replace(/[\p{Cc}\p{Cs}"'\\,;{}<>]/gu, '').trim()
    if (!family || family.length > 200) throw broken()
    const style = head.getUint16(44), weight = (os2 ? os2.getUint16(4) : style & 1 ? 700 : 400) || 400
    const [from, to] = (fvar && weightsOf(fvar)) ?? [weight, weight], fit = (w: number) => Math.min(1000, Math.max(1, Math.trunc(w)))
    // Bits 0 and 9 are italic and oblique. Some fonts only give the angle.
    const italic = (os2 ? (os2.getUint16(62) & 0x201) !== 0 : (style & 2) !== 0) || (post !== undefined && post.getInt32(4) !== 0)
    return { family, from: fit(from), to: fit(Math.max(from, to)), italic }
  } catch (e) {
    throw e instanceof RangeError ? broken() : e
  }
}
const tag = (v: DataView, at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => v.getUint8(at + i)))
function inside(offset: number, length: number, size: number): number {
  if (offset + length > size) throw new RangeError()
  return offset
}

/** The typographic family, or else the plain one, in English if there is such a name. */
function familyOf(names: DataView): string {
  const texts = names.getUint16(4)
  let best = '', rank = 0
  for (let i = 0, n = names.getUint16(2); i < n; i++) {
    const at = 6 + i * 12, platform = names.getUint16(at), encoding = names.getUint16(at + 2), language = names.getUint16(at + 4), id = names.getUint16(at + 6)
    if (id !== 1 && id !== 16) continue
    const windows = platform === 3 && [0, 1, 10].includes(encoding), mac = platform === 1 && encoding === 0
    if (!windows && !mac && platform !== 0) continue
    const score = (id === 16 ? 10 : 0) + (mac ? 1 : windows && language === 0x409 ? 4 : windows && (language & 0x3ff) === 9 ? 3 : 2)
    if (score <= rank) continue
    const length = Math.min(1000, names.getUint16(at + 8)), from = inside(texts + names.getUint16(at + 10), length, names.byteLength), step = mac ? 1 : 2
    let text = ''
    for (let k = 0; k + step <= length; k += step) text += String.fromCharCode(mac ? names.getUint8(from + k) : names.getUint16(from + k))
    if (text.trim()) { best = text; rank = score }
  }
  return best
}

/** The range of a variable font, or null when its weight is fixed. */
function weightsOf(fvar: DataView): [number, number] | null {
  const start = fvar.getUint16(4), size = fvar.getUint16(10)
  for (let i = 0, n = fvar.getUint16(8); i < n; i++) {
    const at = start + i * size
    if (tag(fvar, at) === 'wght') return [fvar.getInt32(at + 4) / 65536, fvar.getInt32(at + 12) / 65536]
  }
  return null
}

/** Keeps fonts under one family. A face of the same weights and slant is replaced. */
async function keep(env: Env, workspace: string, family: string, source: AddedFont['source'], fonts: { bytes: Uint8Array; info: Omit<FaceInfo, 'family'> }[]): Promise<void> {
  const id = family.toLowerCase()
  // A name that is never used again, so replacing a face cannot remove the file of another.
  const faces = fonts.map((f) => ({ ...f, file: `${crypto.randomUUID().replaceAll('-', '')}.${f.bytes[0] === 0x4f ? 'otf' : 'ttf'}` }))
  let unused = faces.map((f) => f.file)
  try {
    for (const f of faces) await env.FILES.put(fontKey(workspace, f.file), f.bytes)
    const before = await env.DB.batch<{ file: string }>([
      ...faces.map((f) => env.DB.prepare('DELETE FROM font WHERE workspace = ? AND family_key = ? AND weight_from = ? AND weight_to = ? AND italic = ? RETURNING file').bind(workspace, id, f.info.from, f.info.to, f.info.italic ? 1 : 0)),
      ...faces.map((f) => env.DB.prepare(`INSERT INTO font (workspace, family, family_key, source, file, weight_from, weight_to, italic)
        VALUES (?1, ifnull((SELECT family FROM font WHERE workspace = ?1 AND family_key = ?3), ?2), ?3, ?4, ?5, ?6, ?7, ?8)`).bind(workspace, family, id, source, f.file, f.info.from, f.info.to, f.info.italic ? 1 : 0)),
      env.DB.prepare('UPDATE font SET source = ? WHERE workspace = ? AND family_key = ?').bind(source, workspace, id)
    ])
    unused = before.slice(0, faces.length).flatMap((r) => r.results.map((x) => x.file))
  } finally {
    await tidy(env, workspace, unused)
  }
}

/** Deletes font files that are not in the list. */
async function tidy(env: Env, workspace: string, files: string[]): Promise<void> {
  if (!files.length) return
  try {
    const { results } = await env.DB.prepare('SELECT file FROM font WHERE workspace = ? AND file IN (SELECT value FROM json_each(?))').bind(workspace, JSON.stringify(files)).all<{ file: string }>()
    const used = new Set(results.map((r) => r.file))
    await env.FILES.delete(files.filter((f) => !used.has(f)).map((f) => fontKey(workspace, f)))
  } catch (e) {
    console.error('Font files could not be deleted', e)
  }
}

async function download(url: string, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const offline = () => fail('unavailable', 'Google Fonts could not be reached. Try again in a moment.')
  // Without a known browser Google answers with .ttf files. No redirects: they could lead anywhere.
  const res = await fetch(url, { redirect: 'manual', headers: { 'user-agent': 'Openpleat' }, signal: AbortSignal.timeout(60_000) }).catch(() => { throw offline() })
  if (!res.ok) throw fail('unavailable', `Google Fonts answered with an error (${res.status}).`)
  if (Number(res.headers.get('content-length')) > limit) throw fail('too-large', 'The download is too large.')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for await (const chunk of res.body ?? []) if ((size += chunk.byteLength) > limit) break; else chunks.push(chunk)
  } catch { throw offline() }
  if (size > limit) throw fail('too-large', 'The download is too large.')
  return new Uint8Array(await new Blob(chunks as Uint8Array<ArrayBuffer>[]).arrayBuffer())
}

type Listed = GoogleFont & { weights: number[] }

/** The families of Google's list, most used first. Those without an upright style are left out. */
export function readCatalog(text: string): Listed[] {
  const unreadable = () => fail('unavailable', 'Google Fonts sent a list that could not be read.')
  let list: { family?: unknown; category?: unknown; popularity?: unknown; fonts?: unknown }[]
  try { list = JSON.parse(text.slice(Math.max(0, text.indexOf('{')))).familyMetadataList } catch { throw unreadable() }
  if (!Array.isArray(list)) throw unreadable()
  const all = list.flatMap((f) => {
    const weights = Object.keys(f?.fonts ?? {}).filter((k) => /^\d+$/.test(k)).map(Number).sort((a, b) => a - b)
    if (typeof f?.family !== 'string' || !weights.length) return []
    return [{ rank: typeof f.popularity === 'number' ? f.popularity : Infinity, font: { family: f.family, category: typeof f.category === 'string' ? f.category : '', weights } }]
  })
  if (!all.length) throw unreadable()
  return all.sort((a, b) => (a.rank === b.rank ? 0 : a.rank - b.rank)).map((f) => f.font)
}

/** One list for all workspaces, kept for a day. */
async function catalog(env: Env): Promise<Listed[]> {
  const known = await env.FILES.get('google/fonts.json')
  if (known && Date.now() - known.uploaded.getTime() < CATALOG_AGE) return known.json()
  try {
    const list = readCatalog(new TextDecoder().decode(await download(CATALOG, 30 * 1024 * 1024)))
    await env.FILES.put('google/fonts.json', JSON.stringify(list))
    return list
  } catch (e) {
    // An old list is better than none.
    if (known) return known.json()
    throw e
  }
}

/** The weights for ordinary and bold text, out of those a family has. */
export function wanted(weights: number[]): number[] {
  const plain = weights.reduce((best, w) => (Math.abs(w - 400) < Math.abs(best - 400) ? w : best)), bold = weights.find((w) => w >= 600)
  return bold === undefined || bold === plain ? [plain] : [plain, bold]
}

/** Weight and address of each file in the style sheet Google answers with. */
export function readCss(css: string): { weight: number; url: string }[] {
  return css.split('@font-face').slice(1).flatMap((rule) => {
    const weight = /font-weight:\s*(\d{1,4})\s*;/.exec(rule)?.[1], url = /url\(\s*["']?([^"')\s]+)/.exec(rule)?.[1]
    return weight && url && URL.parse(url)?.origin === 'https://fonts.gstatic.com' ? [{ weight: Number(weight), url }] : []
  })
}

export const fonts = new Hono<App>()

fonts.get('/fonts/catalog', async (c) => {
  c.header('cache-control', 'private, max-age=3600')
  return c.json<GoogleFont[]>((await catalog(c.env)).map(({ family, category }) => ({ family, category })))
})

fonts.get('/w/:ws/fonts', async (c) => {
  const { workspace } = await member(c)
  const { results } = await c.env.DB.prepare('SELECT family, source, file, weight_from, weight_to, italic FROM font WHERE workspace = ? ORDER BY family_key, italic, weight_from').bind(workspace)
    .all<{ family: string; source: AddedFont['source']; file: string; weight_from: number; weight_to: number; italic: number }>()
  const all = new Map<string, AddedFont>()
  for (const r of results) {
    const font = all.get(r.family) ?? { family: r.family, source: r.source, faces: [] }
    font.faces.push({ file: r.file, from: r.weight_from, to: r.weight_to, italic: r.italic === 1 })
    all.set(r.family, font)
  }
  c.header('cache-control', 'no-store')
  return c.json([...all.values()])
})

fonts.get('/w/:ws/fonts/:file', async (c) => {
  const { workspace } = await member(c), file = c.req.param('file')
  const listed = await c.env.DB.prepare('SELECT 1 FROM font WHERE workspace = ? AND file = ?').bind(workspace, file).first()
  const object = listed && await c.env.FILES.get(fontKey(workspace, file))
  if (!object) throw fail('not-found', 'There is no such font.')
  // A file never changes under its name.
  return c.body(object.body, 200, { ...SAFE, 'content-type': file.endsWith('.otf') ? 'font/otf' : 'font/ttf', 'cache-control': 'private, max-age=31536000, immutable', 'content-length': String(object.size) })
})

fonts.post('/w/:ws/fonts', async (c) => {
  const { workspace } = await member(c, 'edit'), bytes = await readBody(c, MAX_FONT), { family, ...info } = inspect(bytes)
  await keep(c.env, workspace, family, 'file', [{ bytes, info }])
  return c.json([family], 201)
})

/** Downloads a family from Google Fonts and returns its exact name. */
fonts.post('/w/:ws/fonts/google', async (c) => {
  const { workspace } = await member(c, 'edit'), { family } = await readJson(c, 4096)
  if (typeof family !== 'string') throw fail('bad-request', 'This request could not be read.')
  const font = (await catalog(c.env)).find((f) => f.family.toLowerCase() === family.trim().toLowerCase())
  if (!font) throw fail('not-found', `Google Fonts has no family named “${family}”.`)
  const css = await download(`https://fonts.googleapis.com/css2?${new URLSearchParams({ family: `${font.family}:wght@${wanted(font.weights).join(';')}` })}`, 4 * 1024 * 1024)
  const got: Parameters<typeof keep>[4] = []
  for (const { weight, url } of readCss(new TextDecoder().decode(css)).slice(0, 4)) {
    if (got.some((f) => f.info.from === weight)) continue
    const bytes = await download(url, MAX_FONT / 2)
    // The file has to be a font, but its weight is what Google says.
    inspect(bytes)
    got.push({ bytes, info: { from: weight, to: weight, italic: false } })
  }
  if (!got.length) throw fail('unavailable', `“${font.family}” could not be downloaded from Google Fonts.`)
  await keep(c.env, workspace, font.family, 'google', got)
  return c.json(font.family, 201)
})

fonts.delete('/w/:ws/fonts/:family', async (c) => {
  const { workspace } = await member(c, 'edit')
  const { results } = await c.env.DB.prepare('DELETE FROM font WHERE workspace = ? AND family_key = ? RETURNING file').bind(workspace, c.req.param('family').toLowerCase()).all<{ file: string }>()
  await tidy(c.env, workspace, results.map((r) => r.file))
  return c.body(null, 204)
})
