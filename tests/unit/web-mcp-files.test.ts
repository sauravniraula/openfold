import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Api } from '../../src/shared/api'
import type { CloudFile, Role } from '../../src/shared/cloud'

vi.mock('../../src/renderer/src/web/dialogs', () => ({ askClose: null, askTrash: null }))
vi.mock('../../src/renderer/src/lib/live', () => ({ unsent: () => false }))
vi.mock('../../src/renderer/src/lib/docs', () => ({ useDocs: { getState: () => ({ docs: [] }) }, relocate() {} }))

import { createWebApi, upToDate } from '../../src/renderer/src/web/api'

/** The files that AI apps name by their path, on a small stand-in for the server. */

const files = new Map<string, CloudFile>(), content = new Map<string, Uint8Array>()
let seq = 0, log: string[] = [], fonts: number[] = [], before: (method: string, path: string) => void = () => {}, api: Api
const text = (id: string) => new TextDecoder().decode(content.get(id))
const live = () => [...files.values()].filter((f) => !f.deleted).map((f) => f.name)
function put(name: string, data: string | Uint8Array | null, parent: string | null = null, id = `f${files.size + 1}`): CloudFile {
  const ext = name.split('.').pop()!, kind = data === null ? 'folder' : ({ md: 'markdown', html: 'html', board: 'canvas' } as const)[ext] ?? 'other'
  const f: CloudFile = { id, workspace: 'w1', parent, name, kind, size: 1, version: data === null ? null : `v${++seq}`, seq: ++seq, updated: 0, updatedBy: null, deleted: false }
  files.set(id, f)
  if (data !== null) content.set(id, typeof data === 'string' ? new TextEncoder().encode(data) : data)
  return f
}
async function answer(address: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(address, 'https://x.test'), method = init.method ?? 'GET', path = url.pathname.replace('/api/v1/w/w1', '')
  const fail = (code: string, status: number, file?: CloudFile) => Response.json({ error: { code, message: code }, file }, { status })
  log.push(`${method} ${path}`)
  before(method, path)
  if (path === '/changes') { const since = Number(url.searchParams.get('since')); return Response.json({ files: [...files.values()].filter((f) => f.seq > since), seq, more: false }) }
  if (path === '/fonts') { fonts.push((await new Response(init.body).arrayBuffer()).byteLength); return Response.json(['Inter']) }
  const body = async () => new Uint8Array(await new Response(init.body).arrayBuffer())
  if (path === '/files') {
    const name = url.searchParams.get('name')!, parent = url.searchParams.get('parent')
    return [...files.values()].some((f) => !f.deleted && f.parent === parent && f.name.toLowerCase() === name.toLowerCase()) ? fail('name-taken', 409) : Response.json(put(name, await body(), parent))
  }
  const f = files.get(path.split('/')[2])
  if (!f || f.deleted) return fail('not-found', 404)
  if (method === 'GET') return new Response(content.get(f.id)!.slice(), { headers: { etag: `"${f.version}"` } })
  return new Headers(init.headers).get('if-match') === `"${f.version}"` ? Response.json(put(f.name, await body(), f.parent, f.id)) : fail('conflict', 412, f)
}
const start = (role: Role = 'member') => { api = createWebApi({ user: { id: 'u1', name: 'Ada', email: 'a@x.test', image: null }, workspace: { id: 'w1', name: 'Studio', role } }) }

beforeEach(() => {
  files.clear()
  content.clear()
  ;[seq, log, fonts, before] = [0, [], [], () => {}]
  vi.stubGlobal('window', Object.assign(new EventTarget(), { focus() {} }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden' }))
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} })
  vi.stubGlobal('location', { pathname: '/w/w1', origin: 'https://x.test', href: 'https://x.test/w/w1' })
  vi.stubGlobal('fetch', answer)
  start()
})

describe('opening and reading', () => {
  it('finds what someone else made while nobody saw the page', async () => {
    await api.library()
    put('note.md', '# Hi')
    expect(await api.mcpOpenPath('/Studio/note.md')).toMatchObject({ path: '/Studio/note.md', kind: 'markdown', content: '# Hi' })
  })
  it('says what is wrong with a path', async () => {
    put('Docs', null)
    put('a.zip', 'x')
    await expect(api.mcpOpenPath('/Studio/gone.md')).rejects.toThrow('There is no file “/Studio/gone.md”. list_folder shows what there is.')
    await expect(api.mcpOpenPath('/Users/ada/a.md')).rejects.toThrow('“/Users/ada/a.md” is not in this workspace, where every path starts with “/Studio”.')
    await expect(api.listDir('/Users/ada')).rejects.toThrow('is not in this workspace')
    for (const path of ['/Studio', '/Studio/Docs']) await expect(api.mcpOpenPath(path)).rejects.toThrow('is a folder')
    await expect(api.mcpOpenPath('/Studio/a.zip')).rejects.toThrow('Only Markdown, HTML and .board files')
  })
  it('reads pictures and nothing else, and takes fonts', async () => {
    put('dot.png', new Uint8Array([1, 2, 3]))
    put('Inter.ttf', new Uint8Array(7))
    put('a.md', '')
    expect([...await api.mcpReadFile('/Studio/dot.png')]).toEqual([1, 2, 3])
    await expect(api.mcpReadFile('/Studio/a.md')).rejects.toThrow('The images that can be read')
    expect(await api.mcpAddFont('/Studio/Inter.ttf')).toEqual(['Inter'])
    expect(fonts).toEqual([7])
    await expect(api.mcpAddFont('/Studio/a.md')).rejects.toThrow('.ttf or .otf')
  })
  it('asks for the files again only after a while', async () => {
    await api.library()
    log = []
    await upToDate()
    expect(log).toEqual([])
    vi.useFakeTimers({ now: Date.now() + 16_000 })
    try { await Promise.all([upToDate(), upToDate()]) } finally { vi.useRealTimers() }
    expect(log).toEqual(['GET /changes'])
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline') })
    vi.useFakeTimers({ now: Date.now() + 40_000 })
    try { await upToDate() } finally { vi.useRealTimers() }
  })
})

describe('writing', () => {
  it('makes files, and replaces one only when asked', async () => {
    const dir = put('Docs', null)
    expect(await api.mcpWritePath('/Studio/Docs/a.md', 'one', false)).toEqual({ path: '/Studio/Docs/a.md', name: 'a.md', version: expect.any(String) })
    const id = [...files.values()].find((f) => f.name === 'a.md')!.id
    expect(files.get(id)!.parent).toBe(dir.id)
    await expect(api.mcpWritePath('/Studio/Docs/a.md', 'two', false)).rejects.toThrow('“/Studio/Docs/a.md” already exists. Ask to overwrite it or choose another name.')
    await expect(api.mcpWritePath('/Studio/Docs/A.md', 'two', false)).rejects.toThrow('already exists')
    expect(text(id)).toBe('one')
    // Case makes no difference, so this is the same file.
    expect(await api.mcpWritePath('/Studio/Docs/A.md', 'two', true)).toMatchObject({ path: '/Studio/Docs/a.md' })
    expect(text(id)).toBe('two')
    await api.mcpWritePath('/Studio/p.png', new Uint8Array([9]), false)
    expect(live()).toEqual(['Docs', 'a.md', 'p.png'])
  })
  it('refuses what cannot be there', async () => {
    put('Docs.md', null)
    await expect(api.mcpWritePath('/Studio/run.sh', '', false)).rejects.toThrow('The types that can be written')
    await expect(api.mcpWritePath('/tmp/a.md', '', false)).rejects.toThrow('“/tmp” is not in this workspace')
    await expect(api.mcpWritePath('/Studio/Nope/a.md', '', false)).rejects.toThrow('“Nope” no longer exists.')
    await expect(api.mcpWritePath('/Studio/a?.md', '', false)).rejects.toThrow('A name can’t contain')
    await expect(api.mcpWritePath('/Studio/Docs.md', '', true)).rejects.toThrow('is a folder')
    await expect(api.mcpWritePath('/Studio/a.md', 'x'.repeat(26 * 1024 * 1024), false)).rejects.toThrow('larger than 25 MB')
    expect(live()).toEqual(['Docs.md'])
  })
  it('goes on when someone else was faster, but never over them unasked', async () => {
    const f = put('a.md', 'one')
    await api.library()
    let once = true
    before = (method) => { if (method === 'PUT' && once) { once = false; put('a.md', 'theirs', null, f.id) } }
    expect(await api.mcpWritePath('/Studio/a.md', 'mine', true)).toMatchObject({ path: '/Studio/a.md' })
    expect(text(f.id)).toBe('mine')
    before = (method) => { if (method === 'POST' && !live().includes('b.md')) put('b.md', 'theirs') }
    await expect(api.mcpWritePath('/Studio/b.md', 'mine', false)).rejects.toThrow('already exists')
    // A server that never agrees is not asked for ever.
    before = (method) => { if (method === 'PUT') put('a.md', 'theirs', null, f.id) }
    log = []
    await expect(api.mcpWritePath('/Studio/a.md', 'mine', true)).rejects.toThrow('conflict')
    expect(log.filter((l) => l.startsWith('PUT'))).toHaveLength(4)
  })
})
