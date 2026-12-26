import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Api } from '../../src/shared/api'
import type { CloudFile, Role } from '../../src/shared/cloud'

const dialogs = vi.hoisted(() => ({ askClose: vi.fn(), askConflict: vi.fn(), askOpen: vi.fn(), askPlace: vi.fn(), askReplace: vi.fn(), askTrash: vi.fn(), pickFiles: vi.fn(), tell: vi.fn() }))
const docs = vi.hoisted(() => ({ open: [] as string[], moves: [] as [string, string][] }))
const live = vi.hoisted(() => ({ unsent: vi.fn(() => false) }))
vi.mock('../../src/renderer/src/web/dialogs', () => dialogs)
vi.mock('../../src/renderer/src/lib/live', () => live)
vi.mock('../../src/renderer/src/lib/docs', () => ({ useDocs: { getState: () => ({ docs: docs.open.map((path) => ({ path })) }) }, relocate: (from: string, to: string) => docs.moves.push([from, to]) }))

import { CloudFailure, call } from '../../src/renderer/src/web/http'
import { commandFor, createWebApi, showInAddress } from '../../src/renderer/src/web/api'

const sha = async (data: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data.slice()))].map((b) => b.toString(16).padStart(2, '0')).join('')

/** A small server that keeps to docs/cloud/PLAN.md, as far as this needs it. */
class Server {
  files = new Map<string, CloudFile>()
  content = new Map<string, Uint8Array>()
  log: string[] = []
  seq = 0
  previews = 0
  private json = (body: unknown, status = 200) => Response.json(body, { status })
  private fail = (code: string, message: string, status: number, file?: CloudFile) => this.json({ error: { code, message }, file }, status)
  async add(name: string, parent: string | null = null, data = '') {
    const bytes = new TextEncoder().encode(data), id = `f${this.files.size + 1}`, ext = name.split('.').pop()!
    const kind = !name.includes('.') ? 'folder' : ({ md: 'markdown', html: 'html', board: 'canvas' } as const)[ext] ?? 'other'
    const f: CloudFile = { id, workspace: 'w1', parent, name, kind, size: bytes.length, version: kind === 'folder' ? null : await sha(bytes), seq: ++this.seq, updated: this.seq, updatedBy: 'u', deleted: false }
    this.files.set(id, f)
    this.content.set(id, bytes)
    return f
  }
  change(id: string, more: Partial<CloudFile>) { const f = { ...this.files.get(id)!, ...more, seq: ++this.seq }; this.files.set(id, f); return f }
  async write(id: string, data: Uint8Array) { this.content.set(id, data); return this.change(id, { version: await sha(data) }) }
  private free(name: string, parent: string | null, own?: string) { return ![...this.files.values()].some((f) => !f.deleted && f.id !== own && f.parent === parent && f.name.toLowerCase() === name.toLowerCase()) }

  fetch = async (address: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(address, 'https://x.test'), method = init.method ?? 'GET', path = url.pathname.replace('/api/v1/w/w1', ''), q = url.searchParams
    if (!path.startsWith('/changes')) this.log.push(`${method} ${path}`)
    const bytes = async () => new Uint8Array(await new Response(init.body).arrayBuffer())
    if (path === '/changes') { const since = Number(q.get('since')); return this.json({ files: [...this.files.values()].filter((f) => f.seq > since && (since || !f.deleted)), seq: this.seq, more: false }) }
    if (path === '/previews') return this.json({ url: `/preview/t${++this.previews}/` })
    if (path === '/files') {
      const parent = q.get('parent')
      let name = q.get('name')!
      if (!q.has('unique') && !this.free(name, parent)) return this.fail('name-taken', `“${name}” already exists here.`, 409)
      for (let n = 2; !this.free(name, parent); n++) name = q.get('name')!.replace(/(\.[^.]+)$/, ` ${n}$1`)
      return this.json(await this.add(name, parent, new TextDecoder().decode(await bytes())))
    }
    const [, , id, part] = path.split('/'), f = this.files.get(id)
    if (!f || f.deleted) return this.fail('not-found', 'This no longer exists.', 404)
    if (part && method === 'GET') return new Response(this.content.get(id)!.slice(), { headers: { etag: `W/"${f.version}"` } })
    if (part) return new Headers(init.headers).get('if-match') === `"${f.version}"` ? this.json(await this.write(id, await bytes())) : this.fail('conflict', 'It was changed.', 412, f)
    if (method === 'DELETE') return this.json(this.change(id, { deleted: true }))
    return this.json(this.change(id, JSON.parse(init.body as string)))
  }
}

let server: Server, api: Api, storage: Map<string, string>, replaced: string[]
const user = { id: 'u1', name: 'Ada', email: 'a@x.test', image: null }
const at = (pathname: string) => vi.stubGlobal('location', { pathname, origin: 'https://x.test', href: `https://x.test${pathname}` })
const start = (role: Role = 'member') => (api = createWebApi({ user, workspace: { id: 'w1', name: 'Acme/Labs', role } }))
const args = { name: 'a.md', kind: 'markdown', content: 'mine', choose: false } as const
const text = (f: CloudFile) => new TextDecoder().decode(server.content.get(f.id))

beforeEach(() => {
  server = new Server()
  storage = new Map()
  replaced = []
  Object.values(dialogs).forEach((f) => f.mockReset())
  docs.open = []
  docs.moves = []
  vi.stubGlobal('window', Object.assign(new EventTarget(), { focus() {} }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden', querySelector: () => null }))
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) })
  vi.stubGlobal('history', { state: null, replaceState: (_: unknown, _t: string, to: string) => { replaced.push(to); at(to) } })
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => server.fetch(url, init))
  at('/w/w1')
})

describe('requests', () => {
  it('turns every failure into words', async () => {
    const out = vi.fn()
    window.addEventListener('openpleat:signed-out', out)
    const answers = [Response.json({ error: { code: 'name-taken', message: 'Taken.' } }, { status: 409 }), new Response('<html>', { status: 502 }), new Response('', { status: 401 }), new Response('<html>', { status: 200 }), new Response(null, { status: 204 })]
    vi.stubGlobal('fetch', async () => answers.shift())
    await expect(call('/x')).rejects.toMatchObject({ code: 'name-taken', message: 'Taken.' })
    await expect(call('/x')).rejects.toMatchObject({ code: 'unavailable' })
    expect(out).not.toHaveBeenCalled()
    await expect(call('/x')).rejects.toMatchObject({ code: 'signed-out' })
    expect(out).toHaveBeenCalledOnce()
    await expect(call('/x')).rejects.toMatchObject({ code: 'unavailable' })
    expect(await call('/x')).toBeUndefined()
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch') })
    const e = await call('/x').catch((e: unknown) => e)
    expect(e).toBeInstanceOf(CloudFailure)
    expect(e).toMatchObject({ code: 'unavailable', message: expect.stringContaining('internet connection') })
  })
  it('asks again for what it reads when no answer comes, and never does a change twice', async () => {
    vi.useFakeTimers()
    try {
      let asked = 0
      vi.stubGlobal('fetch', (_: string, init?: RequestInit) => (asked++ ? Promise.resolve(Response.json(asked)) : new Promise((_done, failed) => init?.signal?.addEventListener('abort', () => failed(init.signal!.reason)))))
      const read = call('/x')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await read).toBe(2)
      asked = 0
      void call('/x', { method: 'POST' })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(asked).toBe(1)
    } finally { vi.useRealTimers() }
  })
})

describe('files of the workspace', () => {
  it('lists, opens, creates, renames, moves and deletes by path', async () => {
    const dir = await server.add('Docs')
    await server.add('note.md', dir.id, '\ufeff# Hi')
    start()
    expect(await api.library()).toEqual({ path: '/Acme-Labs', name: 'Acme/Labs', isDefault: true })
    expect(await api.listDir('/Acme-Labs/Docs')).toEqual([{ path: '/Acme-Labs/Docs/note.md', name: 'note.md', kind: 'markdown' }])
    const doc = await api.openPath('/Acme-Labs/Docs/note.md')
    expect(doc).toMatchObject({ path: '/Acme-Labs/Docs/note.md', name: 'note.md', kind: 'markdown', content: '# Hi', version: server.files.get('f2')!.version })
    expect(await api.createDocument('/Acme-Labs/Docs', 'note', 'markdown', 'x')).toEqual({ path: '/Acme-Labs/Docs/note 2.md', name: 'note 2.md', kind: 'markdown' })
    expect(await api.createEntry('/Acme-Labs', 'Deep', true)).toMatchObject({ kind: 'folder' })
    expect(await api.renameEntry('/Acme-Labs/Docs/note.md', 'n.markdown')).toMatchObject({ path: '/Acme-Labs/Docs/n.markdown' })
    expect(await api.moveEntry('/Acme-Labs/Docs', '/Acme-Labs/Deep')).toMatchObject({ path: '/Acme-Labs/Deep/Docs' })
    await api.trashEntry('/Acme-Labs/Deep')
    expect(await api.listDir('/Acme-Labs')).toEqual([])
    await expect(api.listDir('/Acme-Labs/Deep/Docs')).rejects.toThrow('“Docs” no longer exists.')
  })

  it('refuses what the desktop app refuses, in the same words', async () => {
    await server.add('Docs')
    await server.add('a.md')
    start()
    await api.library()
    await expect(api.createEntry('/Acme-Labs', 'run.sh', false)).rejects.toThrow('End the name in .board, .md or .html.')
    await expect(api.createEntry('/Acme-Labs', 'a/b', true)).rejects.toThrow('slashes')
    await expect(api.createEntry('/Acme-Labs', 'A.md', false)).rejects.toThrow('already exists here')
    await expect(api.renameEntry('/Acme-Labs/a.md', 'a.html')).rejects.toThrow('Keep the .md or .markdown ending.')
    await expect(api.moveEntry('/Acme-Labs/Docs', '/Acme-Labs/Docs')).rejects.toThrow('into itself')
    await expect(api.trashEntry('/Acme-Labs')).rejects.toThrow('The library itself')
    await expect(api.listDir('/Acme-Labs/a.md')).rejects.toThrow('“a.md” is not a folder.')
    await expect(api.openPath('/Acme-Labs/gone.md')).rejects.toThrow('no longer exists')
    expect(server.log).toEqual(['POST /files'])
  })

  it('says that a file is not text', async () => {
    const f = await server.add('a.md')
    server.content.set(f.id, new Uint8Array([0xff, 0xfe, 0]))
    start()
    await expect(api.openPath('/Acme-Labs/a.md')).rejects.toThrow('not UTF-8 text')
  })

  it('lets open tabs follow what others rename, also when two change places', async () => {
    const [a, b] = [await server.add('a.md'), await server.add('b.md')]
    await server.add('c.md')
    start()
    const dirs = vi.fn()
    api.onWorkspaceChange(dirs)
    await api.library()
    docs.open = ['/Acme-Labs/a.md']
    server.change(a.id, { name: 'z.md' })
    server.change('f3', { name: 'y.md' })
    await api.createDocument('/Acme-Labs', 'x', 'markdown', '')
    await vi.waitFor(() => expect(docs.moves).toEqual([['/Acme-Labs/a.md', '/Acme-Labs/z.md']]))
    expect(dirs).toHaveBeenLastCalledWith(['/Acme-Labs'])
    docs.moves = []
    docs.open = ['/Acme-Labs/z.md', '/Acme-Labs/b.md']
    server.change(a.id, { name: 'b.md' })
    server.change(b.id, { name: 'z.md' })
    await api.createDocument('/Acme-Labs', 'x', 'markdown', '')
    await vi.waitFor(() => expect(docs.moves.length).toBe(4))
    const place = new Map(docs.open.map((p) => [p, p]))
    for (const [from, to] of docs.moves) for (const [k, v] of place) if (v === from) place.set(k, to)
    expect([...place.values()]).toEqual(['/Acme-Labs/b.md', '/Acme-Labs/z.md'])
  })
})

describe('saving', () => {
  it('writes only over the version it knows', async () => {
    const f = await server.add('a.md', null, 'one')
    start()
    const r = await api.save({ ...args, path: '/Acme-Labs/a.md', version: f.version! })
    expect(r).toEqual({ path: '/Acme-Labs/a.md', name: 'a.md', version: server.files.get(f.id)!.version })
    expect(text(f)).toBe('mine')
  })

  it('asks when someone else was faster', async () => {
    const f = await server.add('a.md', null, 'one'), theirs = new TextEncoder().encode('theirs')
    start()
    await api.library()
    await server.write(f.id, theirs)
    const save = { ...args, path: '/Acme-Labs/a.md', version: f.version! }
    await expect(api.save({ ...save, quiet: true })).rejects.toThrow('“a.md” was changed by someone else. Save it yourself')
    expect(dialogs.askConflict).not.toHaveBeenCalled()
    dialogs.askConflict.mockResolvedValueOnce('cancel')
    expect(await api.save(save)).toBeNull()
    expect(text(f)).toBe('theirs')
    // The same text is no conflict.
    expect(await api.save({ ...save, content: 'theirs', quiet: true })).toMatchObject({ version: server.files.get(f.id)!.version })
    dialogs.askConflict.mockResolvedValueOnce('save-as')
    dialogs.askPlace.mockResolvedValueOnce({ folder: '/Acme-Labs', name: 'other' })
    expect(await api.save(save)).toMatchObject({ path: '/Acme-Labs/other.md' })
    expect(text(f)).toBe('theirs')
    dialogs.askConflict.mockResolvedValueOnce('overwrite')
    expect(await api.save(save)).toMatchObject({ path: '/Acme-Labs/a.md' })
    expect(text(f)).toBe('mine')
  })

  it('writes a deleted file again, but not by itself', async () => {
    const f = await server.add('a.md', null, 'one')
    start()
    await api.library()
    server.change(f.id, { deleted: true })
    const save = { ...args, path: '/Acme-Labs/a.md', version: f.version! }
    await expect(api.save({ ...save, quiet: true })).rejects.toThrow('“a.md” was moved or deleted. Save it yourself to write it again.')
    expect(await api.save(save)).toMatchObject({ path: '/Acme-Labs/a.md' })
    expect([...server.files.values()].filter((x) => !x.deleted).map(text)).toEqual(['mine'])
  })

  it('puts a new document into the workspace without replacing one', async () => {
    await server.add('Untitled note.md')
    start()
    expect(await api.save({ ...args, name: 'Untitled note', path: null })).toMatchObject({ path: '/Acme-Labs/Untitled note 2.md' })
    expect(await api.save({ ...args, name: 'a/b', path: null })).toMatchObject({ name: 'Untitled.md' })
    await expect(api.save({ ...args, path: null, quiet: true })).rejects.toThrow('choose a place')
  })

  it('asks for a place, and before it replaces what is there', async () => {
    const dir = await server.add('Docs'), old = await server.add('Plan.md', dir.id, 'old')
    await server.add('Sub.md', dir.id)
    server.change('f3', { kind: 'folder' })
    start()
    const save = { ...args, path: null, choose: true }
    dialogs.askPlace.mockResolvedValueOnce(null)
    expect(await api.save(save)).toBeNull()
    const [place, folders, problem] = dialogs.askPlace.mock.calls[0]
    expect(place).toEqual({ folder: '/Acme-Labs', name: 'a.md' })
    expect(folders).toEqual([{ path: '/Acme-Labs', label: 'Acme/Labs' }, { path: '/Acme-Labs/Docs', label: 'Acme/Labs / Docs' }, { path: '/Acme-Labs/Docs/Sub.md', label: 'Acme/Labs / Docs / Sub.md' }])
    expect([problem({ folder: '/Acme-Labs', name: '' }), problem({ folder: '/Acme-Labs/Docs', name: 'sub' }), problem({ folder: '/Acme-Labs', name: 'x' })]).toEqual(['Enter a name.', '“Sub.md” is a folder.', null])
    // No to replacing asks for the place again.
    dialogs.askPlace.mockResolvedValue({ folder: '/Acme-Labs/Docs', name: 'plan' })
    dialogs.askReplace.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await expect(api.save({ ...save, taken: ['/Acme-Labs/Docs/Plan.md'] })).rejects.toThrow('“Plan.md” is open in another tab.')
    expect(text(old)).toBe('old')
    expect(await api.save(save)).toMatchObject({ path: '/Acme-Labs/Docs/Plan.md' })
    expect(dialogs.askReplace).toHaveBeenCalledTimes(2)
    expect(text(old)).toBe('mine')
  })
})

describe('files of this computer', () => {
  it('copies them into the workspace and opens the copy', async () => {
    await server.add('a.md')
    start()
    expect(await api.openDropped(new File(['# New'], 'a.md'))).toMatchObject({ path: '/Acme-Labs/a 2.md', kind: 'markdown', content: '# New' })
    await expect(api.openDropped(new File([new Uint8Array([0xff, 0xfe])], 'b.md'))).rejects.toThrow('not UTF-8')
    expect(await api.openDropped(new File(['x'], 'What?.md'))).toMatchObject({ name: 'What-.md' })
    await expect(api.openDropped(new File(['x'], 'b.exe'))).rejects.toThrow('Only Markdown')
    const big = new File(['x'], 'b.md')
    Object.defineProperty(big, 'size', { value: 26 * 1024 * 1024 })
    await expect(api.openDropped(big)).rejects.toThrow('larger than 25 MB')
    expect(server.log).toEqual(['POST /files', 'POST /files'])
  })

  it('offers the documents of the workspace, newest first, and tells what could not be opened', async () => {
    const dir = await server.add('Docs')
    await server.add('old.md', dir.id, 'old')
    await server.add('photo.png')
    await server.add('new.board')
    start()
    dialogs.askOpen.mockResolvedValueOnce({ path: '/Acme-Labs/Docs/old.md' })
    expect(await api.openDialog()).toMatchObject([{ content: 'old' }])
    const [list, pick] = dialogs.askOpen.mock.calls[0]
    expect(list).toEqual([{ path: '/Acme-Labs/new.board', name: 'new.board', kind: 'canvas', folder: 'Acme/Labs' }, { path: '/Acme-Labs/Docs/old.md', name: 'old.md', kind: 'markdown', folder: 'Acme/Labs / Docs' }])
    expect(pick).toBeTypeOf('function')
    dialogs.askOpen.mockResolvedValueOnce({ upload: [new File(['ok'], 'c.md'), new File(['x'], 'x.exe')] })
    expect(await api.openDialog()).toMatchObject([{ name: 'c.md' }])
    expect(dialogs.tell).toHaveBeenCalledWith('“x.exe” could not be opened', expect.stringContaining('Only Markdown'))
    // Whoever may only read has nowhere to put a file.
    start('viewer')
    await api.openDialog()
    expect(dialogs.askOpen.mock.calls.at(-1)![1]).toBeNull()
  })
})

describe('what the page remembers', () => {
  it('lists recent files under the name they have now', async () => {
    const dir = await server.add('Docs'), f = await server.add('a.md', dir.id)
    await server.add('b.md')
    start()
    await api.library()
    await api.noteRecent('/Acme-Labs/Docs/a.md')
    await api.noteRecent('/Acme-Labs/b.md')
    expect((await api.noteRecent('/Acme-Labs/Docs/a.md')).map((r) => r.name)).toEqual(['a.md', 'b.md'])
    await api.renameEntry('/Acme-Labs/Docs/a.md', 'c.md')
    expect((await api.recentFiles())[0]).toMatchObject({ path: '/Acme-Labs/Docs/c.md', name: 'c.md', folder: 'Acme/Labs / Docs' })
    await api.trashEntry('/Acme-Labs/Docs/c.md')
    expect((await api.recentFiles()).map((r) => r.name)).toEqual(['b.md'])
    expect(storage.has('recent.w1') && storage.get('recent.w1')!.includes(f.id)).toBe(true)
    storage.set('recent.w1', 'not json')
    expect(await api.recentFiles()).toEqual([])
    expect(await api.openRecent('/Acme-Labs/gone.md')).toBeNull()
    expect(dialogs.tell).toHaveBeenCalled()
  })

  it('opens the document of the address, and keeps the address right', async () => {
    const f = await server.add('a.md', null, 'x')
    at(`/w/w1/f/${f.id}`)
    start()
    // The interface may do this before it is ready.
    showInAddress(null)
    expect(replaced).toEqual(['/w/w1'])
    expect(await api.ready()).toMatchObject([{ path: '/Acme-Labs/a.md' }])
    showInAddress('/Acme-Labs/a.md')
    showInAddress('/Acme-Labs/a.md')
    expect(replaced).toEqual(['/w/w1', `/w/w1/f/${f.id}`])
    at('/w/w1/f/gone')
    start()
    expect(await api.ready()).toEqual([])
    expect(dialogs.tell).toHaveBeenCalledOnce()
  })

  it('uploads a preview once', async () => {
    await server.add('a.md')
    start()
    await api.library()
    const url = await api.setPreview('d', '', '/Acme-Labs/a.md')
    expect(url).toBe('https://x.test/preview/t1/')
    expect(await Promise.all([api.setPreview('d', '', '/Acme-Labs/a.md'), api.setPreview('d', '', '/Acme-Labs/a.md')])).toEqual([url, url])
    expect(server.previews).toBe(1)
    // The server keeps the last one to arrive, so they go one after the other.
    let on = 0, most = 0
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => { most = Math.max(most, ++on); await new Promise((r) => setTimeout(r, 5)); on--; return server.fetch(url, init) })
    await Promise.all([api.setPreview('d', '<b>', '/Acme-Labs/a.md'), api.setPreview('d', '<p>', '/Acme-Labs/a.md')])
    expect([most, server.previews]).toEqual([1, 3])
    api.dropPreview('d')
    await api.setPreview('d', '<p>', '/Acme-Labs/a.md')
    expect(server.previews).toBe(4)
  })

  it('asks before the page closes while something is not saved', async () => {
    start()
    const leave = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented }
    expect(leave()).toBe(false)
    api.setDirty(true)
    expect(leave()).toBe(true)
    api.setDirty(false)
    expect(leave()).toBe(false)
    live.unsent.mockReturnValue(true)
    await vi.waitFor(() => expect(leave()).toBe(true))
    live.unsent.mockReturnValue(false)
  })
})

describe('fonts', () => {
  const inter = { family: 'Inter', source: 'google', faces: [{ file: 'a.ttf', from: 400, to: 400, italic: false }] }
  it('lists them, reads each file once and says which could not be added', async () => {
    start()
    await api.library()
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      asked.push(`${init.method ?? 'GET'} ${url.replace('/api/v1/w/w1', '')}`)
      if (url.endsWith('/a.ttf')) return new Response('font')
      if (init.method === 'DELETE') return new Response(null, { status: 204 })
      if (init.method !== 'POST') return Response.json([inter])
      return await new Response(init.body).text() === 'good' ? Response.json(['Good'], { status: 201 }) : Response.json({ error: { code: 'bad-request', message: 'It is not a font.' } }, { status: 400 })
    })
    expect(await api.fontList()).toEqual({ system: expect.arrayContaining(['Arial', 'Georgia']), added: [inter] })
    await Promise.all([api.fontFile('a.ttf'), api.fontFile('a.ttf')])
    await api.fontFile('a.ttf')
    expect(asked.filter((a) => a.endsWith('a.ttf')).length).toBe(1)
    dialogs.pickFiles.mockResolvedValueOnce([new File(['good'], 'g.ttf'), new File(['bad'], 'b.ttf')])
    expect(await api.fontImport()).toEqual(['Good'])
    dialogs.pickFiles.mockResolvedValueOnce([new File(['bad'], 'b.ttf')])
    await expect(api.fontImport()).rejects.toThrow('“b.ttf” could not be added. It is not a font.')
    dialogs.pickFiles.mockResolvedValueOnce([])
    expect(await api.fontImport()).toEqual([])
    await api.fontRemove('My Font/2')
    expect(asked.at(-1)).toBe('DELETE /fonts/My%20Font%2F2')
  })
})

describe('what only the web has', () => {
  it('tells how to join the room of a document', async () => {
    const f = await server.add('a.board')
    await server.add('photo.png')
    await server.add('Docs')
    start('viewer')
    expect(await api.web!.live('/Acme-Labs/a.board')).toEqual({ url: `wss://x.test/api/v1/w/w1/files/${f.id}/live`, blobs: `https://x.test/api/v1/w/w1/files/${f.id}/blobs`, canEdit: false, me: { id: 'u1', name: 'Ada', image: null } })
    for (const name of ['photo.png', 'Docs', 'gone.md']) expect(await api.web!.live(`/Acme-Labs/${name}`)).toBeNull()
  })

  it('has an MCP server that is off', async () => {
    start()
    expect(await api.mcpStatus()).toMatchObject({ enabled: false, clients: [] })
    expect(api.onMcpCall(() => {})).toBeTypeOf('function')
    await expect(api.mcpSetEnabled(true)).rejects.toThrow('desktop app')
    expect(await api.libraryChange(true)).toBeNull()
  })

  it('knows the keys of the menu', () => {
    const press = (keys: string, isMac = true) => {
      const parts = keys.split('+'), key = parts.pop()!, code = key === '\\' ? 'Backslash' : `Key${key.toUpperCase()}`
      return commandFor({ key: parts.includes('Alt') && isMac ? '¬' : parts.includes('Shift') ? key.toUpperCase() : key, code, metaKey: parts.includes('Cmd'), ctrlKey: parts.includes('Ctrl'), shiftKey: parts.includes('Shift'), altKey: parts.includes('Alt') }, isMac)
    }
    const all = ['Cmd+s', 'Cmd+Shift+s', 'Cmd+o', 'Cmd+Shift+e', 'Cmd+\\', 'Cmd+Alt+l', 'Cmd+Alt+p', 'Cmd+z', 'Cmd+Shift+z']
    expect(all.map((k) => press(k))).toEqual(['save', 'save-as', 'open', 'export-pdf', 'toggle-sidebar', 'toggle-layers', 'toggle-properties', 'undo', 'redo'])
    expect(press('Ctrl+s', false)).toBe('save')
    for (const keys of ['s', 'Ctrl+s', 'Cmd+w', 'Cmd+n', 'Cmd+t', 'Cmd+Shift+n', 'Alt+l', 'Cmd+Shift+o']) expect(press(keys), keys).toBeNull()
    // A Russian keyboard types another letter there.
    expect(commandFor({ key: 'ы', code: 'KeyS', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true)).toBe('save')
  })
})
