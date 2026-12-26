import { expect, test as base, type BrowserContext, type Page, type WebSocketRoute } from '@playwright/test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { messageYjsUpdate, readSyncMessage, writeSyncStep1, writeUpdate } from 'y-protocols/sync'
import * as Y from 'yjs'
import { kindFromName } from '../../src/shared/api'
import { MESSAGE, type CloudFile, type FromTab, type McpApp, type McpToolInfo, type Role } from '../../src/shared/cloud'
import { fileOfDoc, fillDoc, type LiveKind } from '../../src/shared/collab'

/**
 * The tools of AI apps in the web version as it is built, called as the server calls them. Files, rooms and the hub are small
 * stand-ins that keep to docs/cloud/PLAN.md and MCP.md; the real ones have their own tests.
 */

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const TOOLS = JSON.parse(readFileSync(join(__dirname, '../../cloud/src/tools.json'), 'utf8')) as McpToolInfo[]
const user = { id: 'u1', name: 'Mira Chen', email: 'mira@example.com', image: null }
const app = (more: Partial<McpApp> = {}): McpApp => ({ id: 'a1', name: 'Claude Code', host: '127.0.0.1', workspace: 'w1', access: 'edit', created: 1, used: null, ...more })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
interface Tab { ws: WebSocketRoute; hello: Extract<FromTab, { type: 'hello' }>; fronts: number; open: boolean }

class Cloud {
  role: Role = 'owner'
  apps: McpApp[] = [app()]
  readonly files = new Map<string, CloudFile>()
  private readonly content = new Map<string, Buffer>()
  private readonly rooms = new Map<string, Y.Doc>()
  private readonly joined = new Set<WebSocketRoute>()
  /** Everything that changes something, as method and path. */
  readonly changes: string[] = []
  readonly tabs: Tab[] = []
  asked = 0
  private seq = 0
  private calls = 0
  private readonly waiting = new Map<string, (r: Extract<FromTab, { type: 'reply' }>) => void>()
  constructor(readonly context: BrowserContext, readonly url: string) {}

  put(name: string, data: string | Buffer | null, parent: string | null = null, id = `f${this.files.size + 1}`): CloudFile {
    const bytes = data === null ? null : Buffer.from(data as string)
    const f: CloudFile = { id, workspace: 'w1', parent, name, kind: bytes ? kindFromName(name) ?? 'other' : 'folder', size: bytes?.length ?? 0, version: bytes && createHash('sha256').update(bytes).digest('hex'), seq: ++this.seq, updated: Date.now(), updatedBy: 'u1', deleted: false }
    this.files.set(id, f)
    if (bytes) this.content.set(id, bytes)
    return f
  }
  /** What a file holds, with what is in its room. */
  read(f: CloudFile): Buffer {
    const doc = this.rooms.get(f.id)
    if (doc) this.put(f.name, fileOfDoc(doc, f.kind as LiveKind), f.parent, f.id)
    return this.content.get(f.id)!
  }
  at(path: string): CloudFile | undefined {
    let found: CloudFile | undefined
    for (const name of path.split('/').slice(2)) found = [...this.files.values()].find((f) => !f.deleted && f.parent === (found?.id ?? null) && f.name === name)
    return found
  }
  text = (path: string) => this.read(this.at(path)!).toString()

  private room(ws: WebSocketRoute, f: CloudFile) {
    let doc = this.rooms.get(f.id)
    if (!doc) { this.rooms.set(f.id, (doc = new Y.Doc())); fillDoc(doc, f.kind as LiveKind, this.content.get(f.id)!.toString()) }
    const message = (write: (e: encoding.Encoder) => void) => { const e = encoding.createEncoder(); encoding.writeVarUint(e, MESSAGE.sync); write(e); ws.send(Buffer.from(encoding.toUint8Array(e))) }
    const tell = (u: Uint8Array, from: unknown) => { if (from !== ws) message((e) => writeUpdate(e, u)) }
    doc.on('update', tell)
    ws.onClose(() => doc.off('update', tell))
    ws.onMessage((data) => {
      if (typeof data === 'string') return ws.send('pong')
      const d = decoding.createDecoder(new Uint8Array(data)), answer = encoding.createEncoder()
      if (decoding.readVarUint(d) !== MESSAGE.sync) return
      if (this.role === 'viewer' && data[1] === messageYjsUpdate) throw new Error('A viewer sent a change')
      encoding.writeVarUint(answer, MESSAGE.sync)
      readSyncMessage(d, answer, doc, ws)
      if (encoding.length(answer) > 1) ws.send(Buffer.from(encoding.toUint8Array(answer)))
    })
    this.joined.add(ws)
    this.access(ws)
    message((e) => writeSyncStep1(e, doc))
  }
  private access = (ws: WebSocketRoute) => ws.send(Buffer.concat([Buffer.from([MESSAGE.note]), Buffer.from(JSON.stringify({ type: 'access', canEdit: this.role !== 'viewer' }))]))
  /** Someone gets another role while documents are open. */
  become(role: Role) { this.role = role; this.joined.forEach(this.access) }

  async start() {
    await this.context.routeWebSocket(/\/files\/\w+\/live$/, (ws) => this.room(ws, this.files.get(/files\/(\w+)\/live$/.exec(ws.url())![1])!))
    await this.context.routeWebSocket(/\/w\/w1\/mcp$/, (ws) => {
      const tab: Tab = { ws, hello: null as never, fronts: 0, open: true }
      ws.onClose(() => { tab.open = false })
      ws.onMessage((data) => {
        if (data === 'ping') return ws.send('pong')
        const m = JSON.parse(String(data)) as FromTab
        if (m.type === 'hello') { tab.hello = m; this.tabs.push(tab) }
        else if (m.type === 'front') tab.fronts++
        else this.waiting.get(m.id)!(m)
      })
    })
    await this.context.route('**/api/**', async (route) => {
      const req = route.request(), url = new URL(req.url()), path = url.pathname.replace(/^\/api\/(v1|auth)/, ''), method = req.method(), q = url.searchParams
      const json = (value: unknown, status = 200) => route.fulfill({ status, json: value })
      const fail = (code: string, status: number, message = code, file?: CloudFile) => json({ error: { code, message }, file }, status)
      const body = () => req.postDataBuffer() ?? Buffer.alloc(0)
      if (path === '/config') return json({ google: true, password: true, email: true })
      if (path === '/me') return json({ user, workspaces: [{ id: 'w1', name: 'Studio', role: this.role }, { id: 'w2', name: 'Client work', role: 'viewer' }] })
      if (path === '/mcp/request') return json({ name: 'Claude Code', host: '127.0.0.1', local: true })
      if (path === '/mcp/decide') { const { workspace, access } = req.postDataJSON(); this.apps = [app({ workspace, access })]; return json({ to: 'http://127.0.0.1:5123/callback?code=abc' }) }
      if (path === '/mcp/apps') { this.asked++; return json(this.apps) }
      if (path.startsWith('/mcp/apps/')) { this.apps = this.apps.filter((a) => a.id !== path.split('/').at(-1)); return route.fulfill({ status: 204 }) }
      if (path.endsWith('/changes')) { const since = Number(q.get('since')); return json({ files: [...this.files.values()].filter((f) => f.seq > since && (since || !f.deleted)), seq: this.seq, more: false }) }
      if (path.endsWith('/fonts') && method === 'GET') return json([])
      if (path.endsWith('/previews')) return json({ url: '/preview/token/' })
      if (path.endsWith('/render')) return route.fulfill({ body: PNG, contentType: 'image/png' })
      if (method !== 'GET') { this.changes.push(`${method} ${path}`); if (this.role === 'viewer') return fail('forbidden', 403) }
      const taken = (name: string, parent: string | null) => [...this.files.values()].some((f) => !f.deleted && f.parent === parent && f.name.toLowerCase() === name.toLowerCase())
      if (path === '/w/w1/files') {
        const name = q.get('name')!, parent = q.get('parent')
        return taken(name, parent) ? fail('name-taken', 409, `“${name}” already exists here.`) : json(this.put(name, q.has('folder') ? null : body(), parent), 201)
      }
      const [, id, part, sha] = /^\/w\/w1\/files\/(\w+)(?:\/(\w+))?(?:\/(\w+))?$/.exec(path) ?? [], f = this.files.get(id)
      if (!f || f.deleted) return fail('not-found', 404, 'This no longer exists.')
      if (part === 'blobs') return sha ? route.fulfill({ status: 204 }) : fail('not-found', 404)
      if (part && method === 'GET') { const data = this.read(f); return route.fulfill({ body: data, headers: { etag: `"${this.files.get(id)!.version}"` } }) }
      if (part) return req.headers()['if-match'] === `"${f.version}"` ? json(this.put(f.name, body(), f.parent, id)) : fail('conflict', 412, 'conflict', f)
      const next = { ...f, ...(method === 'DELETE' ? { deleted: true } : req.postDataJSON()), seq: ++this.seq }
      this.files.set(id, next)
      return json(next)
    })
  }

  /** The tab that calls go to: the one that was in front last is not told apart here, the newest is taken. */
  get tab(): Tab { return this.tabs.filter((t) => t.open).at(-1)! }
  /** Calls a tool as an app does. Fails with what the app is told. */
  async call(name: string, args: object = {}): Promise<Any> {
    expect(TOOLS.map((t) => t.name)).toContain(name)
    const id = `c${++this.calls}`, reply = await new Promise<Extract<FromTab, { type: 'reply' }>>((done) => { this.waiting.set(id, done); this.tab.ws.send(JSON.stringify({ type: 'call', id, name, args, app: 'Claude Code' })) })
    if (reply.error !== undefined) throw new Error(reply.error)
    return reply.result
  }
  async open(page: Page, path = '/w/w1') {
    const before = this.tabs.length
    await page.goto(this.url + path)
    await expect.poll(() => this.tabs.length).toBe(before + 1)
  }
}

const test = base.extend<{ cloud: Cloud }, { site: string }>({
  site: [async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'openpleat-mcp-'))
    for (;;) try {
      execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error', '--outDir', dir], { env: { ...process.env, VITE_TARGET: 'web' }, stdio: 'pipe' })
      break
    } catch (e) {
      // Vite builds a project once at a time, and another test file can be building it just now.
      if (!/another Vite build/.test(String((e as { stderr?: Buffer }).stderr))) throw e
      await new Promise((done) => setTimeout(done, 500))
    }
    const rule = /^\/\*\n((?: {2}.+\n)+)/m.exec(readFileSync(join(dir, '_headers'), 'utf8'))![1]
    const headers = Object.fromEntries(rule.trim().split('\n').map((l) => /^\s*([^:]+): (.+)$/.exec(l)!.slice(1)))
    const server = createServer((req, res) => {
      // As the server does: other people's HTML never runs as a page of the app.
      if (req.url!.startsWith('/preview/')) { res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': 'sandbox allow-scripts allow-popups allow-forms' }).end('<h1>Hi</h1>'); return }
      const path = new URL(req.url!, 'http://x').pathname, file = path !== '/' && existsSync(join(dir, path)) ? join(dir, path) : join(dir, 'index.html')
      res.writeHead(200, { ...headers, 'content-type': TYPES[extname(file)] ?? 'text/plain' }).end(readFileSync(file))
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    await use(`http://localhost:${(server.address() as AddressInfo).port}`)
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }, { scope: 'worker', timeout: 120_000 }],
  cloud: async ({ context, site }, use) => {
    const errors: string[] = []
    context.on('weberror', (e) => { if (!e.error().stack?.includes('expectHitTarget')) errors.push(`${e.error().message}\n${e.error().stack}`) })
    context.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) errors.push(m.text()) })
    const cloud = new Cloud(context, site)
    await cloud.start()
    await use(cloud)
    expect(errors, 'errors in the page').toEqual([])
  }
})

test('writes, changes and reads a document that saves itself', async ({ cloud, page }) => {
  await cloud.open(page)
  expect(cloud.tab.hello).toEqual({ type: 'hello', id: expect.any(String), front: expect.any(Boolean) })
  expect(await cloud.call('get_status')).toMatchObject({ documents: [], library: { path: '/Studio', name: 'Studio' }, read_only: false })

  const made = await cloud.call('create_document', { kind: 'markdown', path: '/Studio/Plan.md', text: '# Plan\n\none two\n' })
  expect(made).toMatchObject({ name: 'Plan.md', path: '/Studio/Plan.md', unsaved: false, active: true })
  await expect(page.getByRole('tab', { name: 'Plan.md' })).toBeVisible()
  expect(await cloud.call('edit_text', { edits: [{ old: 'one', new: '1' }] })).toMatchObject({ changed: true })
  await expect(page.locator('.cm-content')).toContainText('1 two')
  // Nobody pressed save: this only waits for the room.
  expect(await cloud.call('save_document')).toMatchObject({ id: made.id, unsaved: false })
  expect(cloud.text('/Studio/Plan.md')).toBe('# Plan\n\n1 two\n')
  expect(cloud.changes).toEqual(['POST /w/w1/files'])
  expect(await cloud.call('read_text')).toMatchObject({ text: '# Plan\n\n1 two\n' })
  await cloud.call('undo_redo', { action: 'undo' })
  await cloud.call('save_document')
  expect(cloud.text('/Studio/Plan.md')).toBe('# Plan\n\none two\n')
  expect((await cloud.call('take_picture', { max_size: 400 })).image).toMatch(/^iVBOR/)

  // Saving under another name goes on with the copy.
  await expect(cloud.call('create_document', { kind: 'markdown', path: '/Studio/Plan.md' })).rejects.toThrow('open in another tab')
  expect(await cloud.call('save_document', { path: '/Studio/Copy.md' })).toMatchObject({ id: made.id, path: '/Studio/Copy.md', unsaved: false })
  await cloud.call('edit_text', { text: 'copy' })
  // Closing right after an edit loses nothing and asks nothing.
  await cloud.call('close_document')
  expect([cloud.text('/Studio/Copy.md'), cloud.text('/Studio/Plan.md')]).toEqual(['copy', '# Plan\n\none two\n'])
  await expect(cloud.call('create_document', { kind: 'markdown', path: '/Studio/Plan.md' })).rejects.toThrow('“/Studio/Plan.md” already exists.')
  await expect(cloud.call('open_document', { path: '/Users/mira/Plan.md' })).rejects.toThrow('every path starts with “/Studio”')

  // Without a path it is only in the tab, until it gets one.
  const loose = await cloud.call('create_document', { kind: 'html', text: '<h1>Hi</h1>' })
  expect(loose).toMatchObject({ path: null, unsaved: true })
  await expect(cloud.call('save_document')).rejects.toThrow('path is required')
  await expect(cloud.call('close_document')).rejects.toThrow('has unsaved changes')
  expect(await cloud.call('save_document', { path: '/Studio/Hi.html' })).toMatchObject({ id: loose.id, unsaved: false })
  expect(cloud.text('/Studio/Hi.html')).toBe('<h1>Hi</h1>')
  expect((await cloud.call('take_picture')).image).toMatch(/^iVBOR/)
})

test('draws on a board, takes a picture of it and works with files', async ({ cloud, page }) => {
  await cloud.open(page)
  await cloud.call('create_document', { kind: 'board', path: '/Studio/Map.board' })
  const { created } = await cloud.call('create_elements', { elements: [{ type: 'rectangle', ref: 'a', x: 0, y: 0, width: 200, height: 100, fill: '#dbe7ff', text: 'Start' }, { type: 'sticky', ref: 'b', x: 400, y: 0, text: 'Next' }, { type: 'arrow', from: { element: 'a' }, to: { element: 'b' } }] })
  await expect(page.locator(`[data-element="${created[0].id}"]`)).toContainText('Start')
  expect((await cloud.call('read_elements')).total).toBe(3)
  const picture = Buffer.from((await cloud.call('take_picture', { max_size: 600 })).image, 'base64')
  expect([picture.readUInt32BE(16), picture.length > 1000]).toEqual([600, true])
  await cloud.call('save_document')
  expect(JSON.parse(cloud.text('/Studio/Map.board')).elements.map((e: { id: string }) => e.id)).toEqual(created.map((e: { id: string }) => e.id))

  expect(await cloud.call('change_files', { action: 'create_folder', path: '/Studio', name: 'Exports' })).toMatchObject({ entry: { path: '/Studio/Exports', kind: 'folder' } })
  expect(await cloud.call('export_document', { path: '/Studio/Exports/map.png' })).toEqual({ path: '/Studio/Exports/map.png', format: 'png' })
  await cloud.call('export_document', { path: '/Studio/Exports/map.svg' })
  expect(cloud.text('/Studio/Exports/map.svg')).toContain('<svg')
  await expect(cloud.call('export_document', { path: '/Studio/Exports/map.svg' })).rejects.toThrow('already exists')
  await cloud.call('export_document', { path: '/Studio/Exports/map.svg', overwrite: true })
  // A picture of the workspace, and a document, onto the board.
  cloud.put('Note.md', '# Note')
  const more = await cloud.call('create_elements', { elements: [{ type: 'image', path: '/Studio/Exports/map.png', width: 100 }, { type: 'markdown', path: '/Studio/Note.md' }] })
  expect(more.created).toMatchObject([{ type: 'image', width: 100 }, { type: 'markdown' }])
  await expect(cloud.call('create_elements', { elements: [{ type: 'image', path: '/Studio/none.png' }] })).rejects.toThrow('There is no file “/Studio/none.png”')

  expect((await cloud.call('list_folder', { path: '/Studio/Exports' })).entries.map((e: { name: string }) => e.name)).toEqual(['map.png', 'map.svg'])
  await cloud.call('change_files', { action: 'rename', path: '/Studio/Map.board', name: 'Launch.board' })
  await cloud.call('change_files', { action: 'move', path: '/Studio/Launch.board', to: '/Studio/Exports' })
  expect((await cloud.call('get_status')).documents).toMatchObject([{ name: 'Launch.board', path: '/Studio/Exports/Launch.board' }])
  await cloud.call('change_files', { action: 'trash', path: '/Studio/Exports' })
  expect(await cloud.call('list_folder')).toMatchObject({ total: 1, entries: [{ name: 'Note.md' }] })
  expect((await cloud.call('get_status')).documents).toEqual([])
})

test('a viewer’s tab shows and reads, and refuses everything else', async ({ cloud, page }) => {
  cloud.role = 'viewer'
  cloud.put('Plan.md', '# Plan')
  cloud.put('Map.board', JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements: [{ id: 'n1', type: 'sticky', x: 0, y: 0, w: 180, h: 180, rotation: 0, opacity: 1, text: 'Ask Lee', fontSize: 16, color: '#1f2430', align: 'left', fill: '#ffe58a' }] }))
  await cloud.open(page)
  const no = 'The person can only view "Studio"'
  await cloud.call('open_document', { path: '/Studio/Plan.md' })
  expect(await cloud.call('get_status')).toMatchObject({ read_only: true, documents: [{ name: 'Plan.md', unsaved: false }] })
  expect(await cloud.call('read_text')).toMatchObject({ text: '# Plan' })
  await expect(cloud.call('edit_text', { text: 'mine' })).rejects.toThrow(no)
  await cloud.call('open_document', { path: '/Studio/Map.board' })
  expect((await cloud.call('select_elements', { ids: ['n1'] })).selection.ids).toEqual(['n1'])
  expect((await cloud.call('take_picture')).image).toMatch(/^iVBOR/)
  expect(await cloud.call('set_panels', { layers: false })).toMatchObject({ layers: false })
  for (const [name, args] of [['create_elements', { elements: [{ type: 'sticky' }] }], ['delete_elements', { ids: ['n1'] }], ['create_document', { kind: 'markdown' }], ['create_document', { kind: 'markdown', path: '/Studio/New.md' }], ['save_document', { path: '/Studio/Copy.board' }], ['export_document', { path: '/Studio/map.png' }], ['change_files', { action: 'trash', path: '/Studio/Plan.md' }], ['undo_redo', { action: 'undo' }], ['set_board', { background: '#000000' }]] as const) await expect(cloud.call(name, args), name).rejects.toThrow(no)
  expect((await cloud.call('get_status')).documents).toMatchObject([{ unsaved: false }, { unsaved: false, elements: 1 }])
  expect([cloud.changes, cloud.text('/Studio/Plan.md')]).toEqual([[], '# Plan'])
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)
})

test('a document that can no longer be edited refuses changes with the reason', async ({ cloud, page }) => {
  cloud.put('Plan.md', '# Plan')
  await cloud.open(page, '/w/w1/f/f1')
  await cloud.call('edit_text', { text: 'before' })
  await cloud.call('save_document')
  // The room says that the person only views from now on, while the page still knows the old role.
  cloud.become('viewer')
  await expect(page.getByText('View only')).toBeVisible()
  await expect(cloud.call('edit_text', { text: 'after' })).rejects.toThrow('"Plan.md" cannot be changed now, because the person can only view it.')
  expect(await cloud.call('get_status')).toMatchObject({ documents: [{ unsaved: false }] })
  expect(cloud.text('/Studio/Plan.md')).toBe('before')
})

test('a tab is only connected while an app is', async ({ cloud, page, context }) => {
  cloud.apps = [app({ workspace: 'w2' })]
  const loaded: string[] = []
  page.on('request', (r) => loaded.push(r.url()))
  await page.goto(`${cloud.url}/w/w1`)
  await expect(page.getByText('What are you making?')).toBeVisible()
  await expect.poll(() => cloud.asked).toBe(1)
  await page.waitForLoadState('networkidle')
  expect(cloud.tabs).toEqual([])
  const chunks = loaded.filter((u) => u.endsWith('.js')).length

  // Another tab of the browser connects one, or disconnects it.
  const other = await context.newPage()
  await other.goto(`${cloud.url}/sign-in?error=x`)
  const tell = () => other.evaluate(() => { const c = new BroadcastChannel('openpleat-mcp'); c.postMessage('changed'); c.close() })
  cloud.apps = [app()]
  await tell()
  await expect.poll(() => cloud.tabs.length).toBe(1)
  // Only now it has loaded the tools.
  expect(loaded.filter((u) => u.endsWith('.js')).length).toBeGreaterThan(chunks)
  expect((await cloud.call('get_status')).documents).toEqual([])
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => cloud.tabs[0].fronts).toBeGreaterThan(0)

  // The server restarts, and the tab comes back under the same name.
  await cloud.tab.ws.close({ code: 1012 })
  await expect.poll(() => cloud.tabs.length).toBe(2)
  expect(cloud.tabs[1].hello.id).toBe(cloud.tabs[0].hello.id)
  cloud.apps = []
  await tell()
  await expect.poll(() => cloud.tabs[1].open).toBe(false)
  await page.waitForTimeout(1500)
  expect(cloud.tabs).toHaveLength(2)
})

test('allowing an app in one tab connects the other, and disconnecting it there ends that', async ({ cloud, page, context }) => {
  cloud.apps = []
  await page.goto(`${cloud.url}/w/w1`)
  await expect.poll(() => cloud.asked).toBe(1)
  const asks = await context.newPage()
  await context.route('http://127.0.0.1:5123/**', (route) => route.fulfill({ body: 'You can close this page.' }))
  await asks.goto(`${cloud.url}/connect?client_id=c&redirect_uri=${encodeURIComponent('http://127.0.0.1:5123/callback')}`)
  await asks.getByRole('button', { name: 'Allow' }).click()
  await expect(asks.getByText('You can close this page.')).toBeVisible()
  await expect.poll(() => cloud.tabs.length).toBe(1)
  await cloud.call('create_document', { kind: 'markdown', path: '/Studio/Plan.md' })
  await expect(page.getByRole('tab', { name: 'Plan.md' })).toBeVisible()

  await page.getByRole('button', { name: 'Workspace: Studio' }).click()
  await page.getByRole('menuitem', { name: 'Account…' }).click()
  const apps = page.getByRole('region', { name: 'AI apps' })
  await apps.getByRole('button', { name: 'Disconnect Claude Code' }).click()
  await apps.getByRole('button', { name: 'Disconnect now' }).click()
  await expect.poll(() => cloud.tabs[0].open).toBe(false)
})
