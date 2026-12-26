import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { AddedFont } from '../../src/shared/api'
import { inspect, readCatalog, readCss, wanted } from '../src/fonts'
import { join, person, type Person } from './people'

interface Font { names?: [platform: number, encoding: number, language: number, id: number, text: string][]; weight?: number; selection?: number; range?: [number, number]; otto?: boolean; salt?: string }
const windows = (id: number, text: string, language = 0x409): NonNullable<Font['names']>[number] => [3, 1, language, id, text]

/** The smallest file that says what a font says about itself. */
function font({ names = [windows(1, 'One')], weight = 400, selection = 0, range, otto, salt = '' }: Font): Uint8Array<ArrayBuffer> {
  const u16 = (...v: number[]) => v.flatMap((n) => [(n >> 8) & 255, n & 255]), u32 = (n: number) => u16(n >>> 16, n & 0xffff), chars = (s: string) => [...s].map((c) => c.charCodeAt(0)), zeros = (n: number) => Array<number>(n).fill(0)
  const texts: number[] = [], records = names.flatMap(([platform, encoding, language, id, text]) => {
    const data = platform === 1 ? chars(text) : u16(...Array.from({ length: text.length }, (_, i) => text.charCodeAt(i))), at = texts.length
    texts.push(...data)
    return u16(platform, encoding, language, id, data.length, at)
  })
  const tables: Record<string, number[]> = {
    'OS/2': [...u16(4, 0, weight), ...zeros(56), ...u16(selection), ...zeros(14)], head: [...zeros(12), ...u32(0x5f0f3cf5), ...zeros(38)], hhea: zeros(36), maxp: zeros(6), name: [...u16(0, names.length, 6 + records.length), ...records, ...texts], salt: chars(salt),
    ...(range ? { fvar: [...u16(1, 0, 16, 2, 2, 20, 0, 0), ...chars('wdth'), ...zeros(16), ...chars('wght'), ...u32(range[0] * 65536), ...u32(400 * 65536), ...u32(range[1] * 65536), ...zeros(4)] } : {})
  }
  const all = Object.entries(tables), body: number[] = []
  const directory = all.flatMap(([tag, data]) => { const at = 12 + all.length * 16 + body.length; body.push(...data); return [...chars(tag), ...u32(0), ...u32(at), ...u32(data.length)] })
  return new Uint8Array([...(otto ? chars('OTTO') : u32(0x10000)), ...u16(all.length, 0, 0, 0), ...directory, ...body])
}

let ada: Person, w: string
beforeAll(async () => { ada = await person('Ada'); w = `/api/v1/w/${ada.workspace.id}/fonts` })
afterEach(() => { vi.restoreAllMocks() })
const add = (body: Uint8Array<ArrayBuffer>, who = ada) => who.fetch(w, { method: 'POST', body })
const list = async () => (await ada.fetch(w)).json<AddedFont[]>()
const stored = async () => (await env.FILES.list({ prefix: `w/${ada.workspace.id}/fonts/` })).objects.length
const message = async (res: Response) => (await res.json<{ error: { message: string } }>()).error.message

it('reads name, weights and slant', () => {
  expect(inspect(font({}))).toEqual({ family: 'One', from: 400, to: 400, italic: false })
  expect(inspect(font({ weight: 700, selection: 1 }))).toEqual({ family: 'One', from: 700, to: 700, italic: true })
  expect(inspect(font({ range: [100, 900] }))).toMatchObject({ from: 100, to: 900 })
  expect(inspect(font({ range: [-5, 30000] }))).toMatchObject({ from: 1, to: 1000 })
  // The family of all weights rather than that of one, and in English.
  expect(inspect(font({ names: [windows(1, 'One Light'), windows(16, 'Eins', 0x407), windows(16, 'One'), windows(4, 'Full')] })).family).toBe('One')
  expect(inspect(font({ names: [[1, 0, 0, 1, 'Old Mac']] })).family).toBe('Old Mac')
  expect(inspect(font({ names: [windows(1, ' O"n\\e{};<b>\n ')] })).family).toBe('Oneb')
})

it('survives files that are damaged anywhere', () => {
  const good = font({ range: [100, 900] })
  let read = 0
  const attempt = (bytes: Uint8Array) => { try { inspect(bytes); read++ } catch (e) { expect(e).toHaveProperty('status', 400) } }
  for (let n = 0; n < good.length; n++) attempt(good.slice(0, n))
  expect(read).toBe(0)
  for (let i = 0; i < good.length; i++) for (const v of [0, 0x7f, 0xff]) { const bad = good.slice(); bad[i] = v; attempt(bad) }
  expect(read).toBeGreaterThan(0)
})

it('keeps fonts, replaces faces and removes their files', async () => {
  expect(await (await add(font({}))).json()).toEqual(['One'])
  await add(font({ weight: 700, otto: true }))
  const [first] = await list()
  expect(first).toMatchObject({ family: 'One', source: 'file', faces: [{ from: 400, to: 400, italic: false }, { from: 700, to: 700, italic: false }] })
  expect(first.faces.map((f) => f.file.split('.')[1])).toEqual(['ttf', 'otf'])
  // The same family in other letters.
  const next = font({ names: [windows(1, 'ONE')], salt: 'new' })
  await add(next)
  const [one, ...others] = await list()
  expect([one.family, one.faces.length, others, await stored()]).toEqual(['One', 2, [], 2])
  expect(one.faces[0].file).not.toBe(first.faces[0].file)

  const res = await ada.fetch(`${w}/${one.faces[0].file}`)
  expect([res.headers.get('content-type'), res.headers.get('x-content-type-options'), res.headers.get('content-disposition')]).toEqual(['font/ttf', 'nosniff', 'attachment'])
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(next)
  for (const gone of [first.faces[0].file, 'x.ttf', '..%2Ff%2Fx']) expect((await ada.fetch(`${w}/${gone}`)).status).toBe(404)

  const [eve, vera] = await Promise.all([person('Eve'), person('Vera')])
  await join(ada, vera, 'viewer')
  for (const [who, reads, writes] of [[eve, 404, 404], [vera, 200, 403]] as const) {
    expect([(await who.fetch(w)).status, (await who.fetch(`${w}/${one.faces[0].file}`)).status]).toEqual([reads, reads])
    expect([(await add(font({}), who)).status, (await who.fetch(`${w}/One`, { method: 'DELETE' })).status, (await who.fetch(`${w}/google`, { method: 'POST', body: '{"family":"One"}' })).status]).toEqual([writes, writes, writes])
  }
  expect((await eve.fetch(`/api/v1/w/${eve.workspace.id}/fonts/${one.faces[0].file}`)).status).toBe(404)

  expect((await ada.fetch(`${w}/One`, { method: 'DELETE' })).status).toBe(204)
  expect([await list(), await stored()]).toEqual([[], 0])
})

it('explains files that are not fonts', async () => {
  for (const [bytes, says] of [['hello there', 'not a font'], ['wOF2aaaaaaaa', '.ttf or .otf'], ['wOFFaaaaaaaa', '.ttf or .otf'], ['ttcfaaaaaaaa', 'several fonts'], ['', 'not a font']]) {
    const res = await add(new TextEncoder().encode(bytes))
    expect([res.status, await message(res)]).toEqual([400, expect.stringContaining(says)])
  }
  expect(await stored()).toBe(0)
})

const CATALOG = `)]}'
{"familyMetadataList":[
  {"family":"Rare","category":"Serif","popularity":9,"fonts":{"700":{},"400":{},"400i":{}}},
  {"family":"Slanted","category":"Display","popularity":2,"fonts":{"400i":{}}},
  {"family":"Common","category":"Sans Serif","popularity":1,"fonts":{"300":{}}}]}`

it('reads what Google answers', () => {
  expect(readCatalog(CATALOG).map((f) => [f.family, f.weights])).toEqual([['Common', [300]], ['Rare', [400, 700]]])
  for (const bad of ['<html>', '{}', '{"familyMetadataList":[null]}', '']) expect(() => readCatalog(bad)).toThrow()
  expect([[100, 400, 500, 600, 700], [300, 400, 700, 900], [400], [300], [700]].map(wanted)).toEqual([[400, 600], [400, 700], [400], [300], [700]])
  const rule = (weight: number, url: string) => `@font-face { font-weight: ${weight}; src: url(${url}) format('truetype'); }\n`
  expect(readCss(rule(400, 'https://fonts.gstatic.com/a.ttf') + rule(700, 'https://example.com/b.ttf') + rule(700, 'https://fonts.gstatic.com.example.com/b.ttf') + rule(700, 'http://fonts.gstatic.com/b.ttf') + rule(700, 'https://fonts.gstatic.com@example.com/b.ttf'))).toEqual([{ weight: 400, url: 'https://fonts.gstatic.com/a.ttf' }])
})

it('adds a family from Google, asking for the list once a day', async () => {
  const asked: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    asked.push(url.href)
    if (url.host === 'fonts.google.com') return new Response(CATALOG)
    if (url.host === 'fonts.googleapis.com') return new Response([400, 700].map((n) => `@font-face { font-family: 'Rare'; font-weight: ${n}; src: url(https://fonts.gstatic.com/${n}.ttf) format('truetype'); }`).join('\n'))
    return new Response(font({ names: [windows(1, 'Rare Something')] }))
  })
  expect(await (await ada.fetch('/api/v1/fonts/catalog')).json()).toEqual([{ family: 'Common', category: 'Sans Serif' }, { family: 'Rare', category: 'Serif' }])
  expect(await (await ada.fetch(`${w}/google`, { method: 'POST', body: '{"family":" rare "}' })).json()).toBe('Rare')
  expect(asked).toEqual(['https://fonts.google.com/metadata/fonts', 'https://fonts.googleapis.com/css2?family=Rare%3Awght%40400%3B700', 'https://fonts.gstatic.com/400.ttf', 'https://fonts.gstatic.com/700.ttf'])
  expect(await list()).toMatchObject([{ family: 'Rare', source: 'google', faces: [{ from: 400, to: 400 }, { from: 700, to: 700 }] }])
  expect((await ada.fetch(`${w}/google`, { method: 'POST', body: '{"family":"Nobody"}' })).status).toBe(404)
  expect((await ada.fetch('/api/v1/fonts/catalog', { headers: { cookie: '' } })).status).toBe(401)
})
