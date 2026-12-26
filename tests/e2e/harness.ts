import { expect, test as base, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { build } from 'vite'
import type { AddedFont, DocKind, Entry, ExportFormat, McpStatus, McpTool, MenuCommand, OpenedFile } from '../../src/shared/api'
import { kindFromName } from '../../src/shared/api'
import type { SyncStatus } from '../../src/shared/cloud'

const versionOf = (path: string) => createHash('sha1').update(readFileSync(path)).digest('hex')

/**
 * Drives the real interface in WebKit. `window.api` is a stand-in for the Rust core that uses real
 * files and serves previews with the same sandbox header. The Rust side has its own tests.
 */
export class Harness {
  /** Moves the focus to the next control. In WebKit on macOS plain Tab only stops at text fields by default. */
  readonly nextControl = process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  readonly dir = mkdtempSync(join(tmpdir(), 'canvas-e2e-'))
  readonly opened: string[] = []
  /** Every export the app asked to save, newest last. */
  readonly exports: { name: string; format: ExportFormat; data: Buffer }[] = []
  /** SVG passed to the native PDF and PNG converters, newest last. */
  readonly converted: { to: 'pdf' | 'png'; svg: string }[] = []
  /** HTML passed to the native PDF and PNG renderers, newest last. */
  readonly rendered: { to: 'pdf' | 'png'; html: string }[] = []
  prompts = 0
  /** Where the next save dialog lands; null cancels it. */
  savePath: string | null = null
  closeAnswer: 'save' | 'discard' | 'cancel' = 'cancel'
  /** Runs before every native PDF or PNG is made. Tests make it wait or throw. */
  beforeRender: () => unknown = () => {}
  mcp: McpStatus = { enabled: false, alwaysOn: false, url: 'http://127.0.0.1:23847/mcp', clients: [] }
  /** The next change of an MCP setting or answer to an approval fails with this message. */
  mcpFailure: string | null = null
  readonly mcpAnswers: { id: number; allow: boolean }[] = []
  /** Sync with the cloud, for tests that call `startSync`. In the others the page has none. */
  sync: SyncStatus = { state: 'signed-out', user: null, lastSynced: null, workspaces: [], conflicts: [] }
  /** What the page asked of it, newest last. */
  readonly syncCalls: string[] = []
  /** The next change of sync fails with this message. */
  syncFailure: string | null = null
  /** The library. Without one the sidebar starts hidden and new documents stay in their tab, so most tests need no files. */
  library: string | null = null
  /** The next answer to changing the library: the folder picked, and whether to move the files. Null cancels. */
  nextLibrary: { path: string; move: boolean } | null = null
  /** The app's own folder, when the library was changed to another one. */
  defaultLibrary: string | null = null
  /** Every folder listing the page asked for, newest last. */
  readonly listed: string[] = []
  /** Milliseconds each listing takes, to see the loading states. */
  listDelay = 0
  readonly revealed: string[] = []
  readonly trashPrompts: { name: string; unsaved: boolean }[] = []
  trashAnswer = true
  readonly trashDir = mkdtempSync(join(tmpdir(), 'canvas-e2e-trash-'))
  /** Tools the page offered to the MCP server. */
  tools: McpTool[] = []
  /** How often the page asked for the window to come forward. */
  shown = 0
  /** Installed font families, and those added to the app. Every added file holds the interface font. */
  systemFonts: string[] = ['Courier New', 'Georgia', 'Times New Roman']
  addedFonts: AddedFont[] = []
  /** Families in the files that the next font dialog picks. */
  pickedFonts: string[] = []
  /** Google Fonts cannot be reached while this is set. */
  fontFailure: string | null = null
  private recent: string[] = []
  private previews = new Map<string, { html: string; dir: string | null }>()
  private dropped = new Map<string, string>()
  private files = 0
  /** Every save the page asked for. */
  saves: { path: string | null; quiet: boolean }[] = []
  /** Why a save that may not ask anything fails. */
  quietError: string | null = null

  constructor(readonly page: Page) {}

  async start() {
    const { page } = this
    const entry = (path: string): Entry => ({ path, name: basename(path), kind: statSync(path).isDirectory() ? 'folder' : (kindFromName(path) ?? 'other') })
    const relocate = (from: string, to: string) => {
      if (existsSync(to) && to.toLowerCase() !== from.toLowerCase()) throw new Error(`“${basename(to)}” already exists here.`)
      renameSync(from, to)
      return entry(to)
    }
    const add = (parent: string, name: string, kind: DocKind, content: string) => {
      const ext = { canvas: '.board', markdown: '.md', html: '.html' }[kind]
      if (kindFromName(name) === kind) name = name.replace(/\.[^.]+$/, '')
      let path = join(parent, name + ext)
      for (let n = 2; existsSync(path); n++) path = join(parent, `${name} ${n}${ext}`)
      writeFileSync(path, content)
      return path
    }
    const addFont = (family: string, source: 'file' | 'google') => {
      const faces = [400, 700].map((w) => ({ file: `${family}-${w}.ttf`, from: w, to: w, italic: false }))
      this.addedFonts = [...this.addedFonts.filter((f) => f.family !== family), { family, source, faces }]
      return family
    }
    const info = () => ({ path: this.library!, name: basename(this.library!), isDefault: !this.defaultLibrary })
    const change = (path: string | null, move: boolean) => {
      const from = this.library!, to = path ?? this.defaultLibrary!
      mkdirSync(to, { recursive: true })
      const names = move ? readdirSync(from) : [], taken = names.find((n) => existsSync(join(to, n)))
      if (taken) throw new Error(`The new folder already has something named “${taken}”, so nothing was moved.`)
      names.forEach((n) => renameSync(join(from, n), join(to, n)))
      this.defaultLibrary = path ? (this.defaultLibrary ?? from) : null
      this.library = to
      return { moved: move ? from : null, library: info() }
    }
    const calls: Record<string, (...a: never[]) => unknown> = {
      fontList: () => ({ system: this.systemFonts, added: this.addedFonts }),
      fontFile: () => readFileSync('src/renderer/src/fonts/schibsted-grotesk-latin-wght-normal.woff2').toString('base64'),
      fontImport: () => this.pickedFonts.map((f) => addFont(f, 'file')),
      fontRemove: (family: string) => { this.addedFonts = this.addedFonts.filter((f) => f.family !== family) },
      fontCatalog: () => {
        if (this.fontFailure) throw new Error(this.fontFailure)
        return [{ family: 'Roboto', category: 'Sans Serif' }, { family: 'Lobster', category: 'Display' }, { family: 'Lobster Two', category: 'Display' }, ...Array.from({ length: 1500 }, (_, i) => ({ family: `Family ${i}`, category: 'Serif' }))]
      },
      fontGoogle: (family: string) => {
        if (this.fontFailure) throw new Error(this.fontFailure)
        return addFont(family, 'google')
      },
      mcpAddFont: (path: string) => [addFont(basename(path).replace(/\.[^.]+$/, ''), 'file')],
      save: ({ path, name, kind, content, choose, quiet }: { path: string | null; name: string; kind: DocKind; content: string; choose: boolean; quiet?: boolean }) => {
        this.saves.push({ path, quiet: !!quiet })
        if (quiet && this.quietError) throw new Error(this.quietError)
        const target = path ?? (this.library && !choose ? add(this.library, name, kind, '') : this.savePath)
        if (!target) return null
        writeFileSync(target, content)
        return { path: target, name: basename(target), version: versionOf(target) }
      },
      setPreview: (id: string, html: string, file: string | null) => {
        this.previews.set(id, { html, dir: file ? dirname(file) : null })
        return `http://preview.localhost/${id}/`
      },
      dropPreview: (id: string) => { this.previews.delete(id) },
      library: () => {
        if (!this.library) throw new Error('This test has no library.')
        mkdirSync(this.library, { recursive: true })
        return info()
      },
      libraryChange: (toDefault: boolean) => {
        const next = this.nextLibrary
        return next && change(toDefault ? null : next.path, next.move)
      },
      mcpSetLibrary: (path: string | null, move: boolean) => change(path, move),
      createDocument: (parent: string, name: string, kind: DocKind, content: string) => entry(add(parent, name, kind, content)),
      listDir: async (path: string) => {
        this.listed.push(path)
        await new Promise((done) => setTimeout(done, this.listDelay))
        return readdirSync(path).filter((n) => !n.startsWith('.')).map((n) => entry(join(path, n)))
      },
      createEntry: (parent: string, name: string, folder: boolean) => {
        const path = join(parent, name)
        if (existsSync(path)) throw new Error(`“${name}” already exists here.`)
        if (folder) mkdirSync(path)
        else writeFileSync(path, '')
        return entry(path)
      },
      renameEntry: (path: string, name: string) => relocate(path, join(dirname(path), name)),
      moveEntry: (path: string, parent: string) => relocate(path, join(parent, basename(path))),
      trashEntry: (path: string) => renameSync(path, join(this.trashDir, basename(path))),
      confirmTrash: (name: string, unsaved: boolean) => { this.trashPrompts.push({ name, unsaved }); return this.trashAnswer },
      openPath: (path: string) => ({ path, name: basename(path), kind: kindFromName(path), content: readFileSync(path, 'utf8'), version: versionOf(path) }),
      revealEntry: (path: string) => { this.revealed.push(path) },
      readEntry: (path: string) => readFileSync(path).toString('base64'),
      mcpRegister: (tools: McpTool[]) => { this.tools = tools },
      mcpOpenPath: (path: string) => {
        if (!existsSync(path)) throw new Error(`${path} does not exist.`)
        return { path, name: basename(path), kind: kindFromName(path)!, content: readFileSync(path, 'utf8') } satisfies OpenedFile
      },
      mcpReadFile: (path: string) => readFileSync(path).toString('base64'),
      mcpWritePath: (path: string, data: string, overwrite: boolean) => {
        if (!overwrite && existsSync(path)) throw new Error(`${path} already exists.`)
        writeFileSync(path, Buffer.from(data, 'base64'))
        return { path, name: basename(path) }
      },
      showWindow: () => { this.shown++ },
      recentFiles: () => this.recent.filter((p) => existsSync(p)).map((path) => ({ path, name: basename(path), kind: kindFromName(path)!, folder: dirname(path), opened: Date.now() })),
      noteRecent: (path: string) => { this.recent = [path, ...this.recent.filter((p) => p !== path)]; return calls.recentFiles() },
      openRecent: (path: string) => (existsSync(path) ? this.read(path) : null),
      mcp: (change: Partial<McpStatus> & { port?: number; disconnect?: string }) => {
        const failure = this.mcpFailure
        this.mcpFailure = null
        if (failure) throw new Error(failure)
        const { disconnect, port, ...rest } = change
        if (port) this.mcp = { ...this.mcp, enabled: true, error: undefined, url: `http://127.0.0.1:${port}/mcp` }
        return (this.mcp = { ...this.mcp, ...rest, clients: this.mcp.clients.filter((c) => c.id !== disconnect) })
      },
      mcpApprovalReply: (reply: { id: number; allow: boolean }) => {
        const failure = this.mcpFailure
        this.mcpFailure = null
        if (failure) throw new Error(failure)
        this.mcpAnswers.push(reply)
      },
      sync: (what: string, id?: string, on?: boolean) => {
        const failure = this.syncFailure
        if (what === 'status') return this.sync
        this.syncCalls.push([what, id, on].filter((x) => x !== undefined).join(' '))
        this.syncFailure = null
        if (failure) throw new Error(failure)
        const change: Partial<SyncStatus> = {
          signIn: { state: 'signing-in' as const, code: 'BCDF2345', link: 'https://app.example.com/device?user_code=BCDF2345' },
          cancelSignIn: { state: 'signed-out' as const, code: undefined, link: undefined },
          signOut: { state: 'signed-out' as const, user: null, workspaces: [], conflicts: [], lastSynced: null },
          now: { state: 'idle' as const, error: undefined, lastSynced: Date.now() },
          setWorkspace: { workspaces: this.sync.workspaces.map((w) => (w.id === id ? { ...w, synced: !!on, folder: w.folder ?? `/Users/mira/Documents/Openpleat/${w.name}` } : w)) }
        }[what]!
        return (this.sync = { ...this.sync, ...change })
      },
      openDropped: (name: string) => { const path = this.dropped.get(name); return path && kindFromName(name) ? this.read(path) : null },
      render: async (to: 'pdf' | 'png', html: string) => { await this.beforeRender(); this.rendered.push({ to, html }) },
      convert: async (to: 'pdf' | 'png', svg: string) => { await this.beforeRender(); this.converted.push({ to, svg }) },
      saveExport: (name: string, format: ExportFormat, data: string) => {
        this.exports.push({ name, format, data: Buffer.from(data, 'base64') })
        if (this.savePath) writeFileSync(this.savePath, Buffer.from(data, 'base64'))
        return this.savePath
      },
      confirmClose: () => { this.prompts++; return this.closeAnswer },
      openExternal: (url: string) => { this.opened.push(url) }
    }
    await page.exposeFunction('__native', (name: string, args: never[]) => calls[name](...args))
    await page.addInitScript(() => {
      // Previews are separate documents and must not get the app's API.
      if (window.top !== window) return
      if (!localStorage.getItem('auto-save')) localStorage.setItem('auto-save', 'off')
      if (!localStorage.getItem('canvas.workspace')) localStorage.setItem('canvas.workspace', '{"collapsed":true}')
      // Like Tauri's `invoke`, a failing command rejects with its message as a string, not with an Error.
      const native = (name: string, ...args: unknown[]) =>
        (window as unknown as { __native: (n: string, a: unknown[]) => Promise<never> }).__native(name, args).catch((e: Error) => { throw e.message })
      const hub = new EventTarget(), heard = new Set<string>()
      const on = (name: string) => (cb: (v: never) => void) => {
        const f = (e: Event) => cb((e as CustomEvent).detail as never)
        hub.addEventListener(name, f)
        heard.add(name)
        return () => hub.removeEventListener(name, f)
      }
      const pixel = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
      const b64 = (data: Uint8Array | string) => {
        const b = typeof data === 'string' ? new TextEncoder().encode(data) : data
        let s = ''
        for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
        return btoa(s)
      }
      // Answers the page gives to MCP calls.
      const waiting = new Map<number, (reply: unknown) => void>()
      let calls = 0
      Object.assign(window, {
        __hears: (name: string) => heard.has(name),
        __emit: (name: string, detail: unknown) => hub.dispatchEvent(new CustomEvent(name, { detail })),
        __call: (name: string, args: unknown) => new Promise((done) => {
          const id = ++calls
          waiting.set(id, done)
          hub.dispatchEvent(new CustomEvent('mcp-call', { detail: { id, name, args } }))
        }),
        api: {
          openDialog: async () => [], ready: async () => [],
          openDropped: (f: File) => native('openDropped', f.name),
          save: (a: unknown) => native('save', a),
          setPreview: (...a: unknown[]) => native('setPreview', ...a),
          dropPreview: (id: string) => void native('dropPreview', id),
          svgToPng: async (svg: string) => { await native('convert', 'png', svg); return pixel },
          svgToPdf: async (svg: string) => { await native('convert', 'pdf', svg); return new TextEncoder().encode('%PDF-1.7') },
          svgToPdfPages: async (svg: string) => { await native('convert', 'pdf', svg); return new TextEncoder().encode('%PDF-1.7') },
          renderPng: async (o: { html: string }) => { await native('render', 'png', o.html); return pixel },
          renderPdf: async (o: { html: string }) => { await native('render', 'pdf', o.html); return new TextEncoder().encode('%PDF-1.7') },
          saveExport: (a: { name: string; format: string; data: Uint8Array | string }) => native('saveExport', a.name, a.format, b64(a.data)),
          confirmClose: (n: string) => native('confirmClose', n),
          openExternal: (u: string) => void native('openExternal', u),
          setDirty: () => {}, setTheme: () => {}, setAutoSave: () => {}, finishClose: () => {}, closeWindow: () => {},
          onCommand: on('command'), onOpenFile: on('open-file'), onCloseRequest: on('close-request'),
          ...Object.fromEntries(['fontList', 'fontImport', 'fontRemove', 'fontCatalog', 'fontGoogle', 'mcpAddFont', 'library', 'libraryChange', 'mcpSetLibrary', 'listDir', 'createEntry', 'createDocument', 'renameEntry', 'moveEntry', 'trashEntry', 'confirmTrash', 'openPath', 'revealEntry', 'mcpRegister', 'mcpOpenPath', 'showWindow', 'recentFiles', 'noteRecent', 'openRecent']
            .map((name) => [name, (...a: unknown[]) => native(name, ...a)])),
          dropEntry: async (path: string, clientX: number, clientY: number) => {
            const name = path.split('/').pop()!, bytes = Uint8Array.from(atob(await native('readEntry', path)), (c) => c.charCodeAt(0))
            const dataTransfer = new DataTransfer()
            dataTransfer.items.add(new File([bytes], name, { type: name.endsWith('.png') ? 'image/png' : '' }))
            document.elementFromPoint(clientX, clientY)!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX, clientY, dataTransfer }))
          },
          onWorkspaceChange: on('workspace-change'),
          fontFile: async (file: string) => Uint8Array.from(atob(await native('fontFile', file)), (c) => c.charCodeAt(0)),
          mcpReadFile: async (path: string) => Uint8Array.from(atob(await native('mcpReadFile', path)), (c) => c.charCodeAt(0)),
          mcpWritePath: (path: string, data: Uint8Array | string, overwrite: boolean) => native('mcpWritePath', path, b64(data), overwrite),
          onMcpCall: on('mcp-call'),
          mcpReply: async (reply: { id: number }) => { waiting.get(reply.id)!(JSON.parse(JSON.stringify(reply))); waiting.delete(reply.id) },
          mcpStatus: () => native('mcp', {}), mcpSetEnabled: (enabled: boolean) => native('mcp', { enabled }), mcpSetAlwaysOn: (alwaysOn: boolean) => native('mcp', { alwaysOn }),
          mcpSetPort: (port: number) => native('mcp', { port }), mcpDisconnect: (disconnect: string) => native('mcp', { disconnect }),
          onMcpStatus: on('mcp-status'), onMcpApproval: on('mcp-approval'), mcpApprovalReply: (r: unknown) => native('mcpApprovalReply', r),
          ...(localStorage.getItem('e2e-sync') && { sync: {
            ...Object.fromEntries(['status', 'signIn', 'cancelSignIn', 'signOut', 'setWorkspace', 'now'].map((name) => [name, (...a: unknown[]) => native('sync', name, ...a)])),
            onStatus: on('sync-status')
          } })
        }
      })
    })
    await page.route('http://preview.localhost/**', (route) => {
      const [, id, ...rest] = new URL(route.request().url()).pathname.split('/')
      const entry = this.previews.get(id), asset = decodeURIComponent(rest.join('/'))
      if (!entry) return route.fulfill({ status: 404, body: '' })
      if (!asset) return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': 'sandbox allow-scripts allow-popups allow-forms' }, body: entry.html })
      const file = entry.dir && join(entry.dir, asset)
      return file && existsSync(file) ? route.fulfill({ path: file, headers: { 'access-control-allow-origin': '*' } }) : route.fulfill({ status: 404, body: '' })
    })
    await page.goto('/')
    // The first page of a run waits for Vite to bundle the dependencies.
    await expect(page.getByText('What are you making?')).toBeVisible({ timeout: 45_000 })
    await expect.poll(() => this.tools.length).toBeGreaterThan(0)
    // The commands can be there before the window listens, and what is sent before that is lost.
    await this.page.waitForFunction(() => (window as unknown as { __hears: (n: string) => boolean }).__hears('open-file'))
  }

  /** Starts the page again with a folder as its library and the sidebar showing. */
  async openLibrary(path: string) {
    this.library = path
    await this.page.reload()
    await this.page.getByRole('button', { name: 'Show sidebar' }).click()
    await expect(this.page.locator('.workspace-tree')).toBeVisible()
  }

  /** Starts the page again as in an app that can sync with the cloud. */
  async startSync(status: Partial<SyncStatus> = {}) {
    Object.assign(this.sync, status)
    await this.page.evaluate(() => localStorage.setItem('e2e-sync', 'on'))
    await this.page.reload()
    await expect(this.page.getByRole('button', { name: /^Sync:/ })).toBeVisible()
  }
  /** Tells the page how sync stands now, as the core does. */
  async setSync(status: Partial<SyncStatus>) {
    this.sync = { ...this.sync, ...status }
    await this.emit('sync-status', this.sync)
  }

  emit = (name: string, detail?: unknown) =>
    this.page.evaluate(([n, d]) => (window as unknown as { __emit: (n: unknown, d: unknown) => void }).__emit(n, d), [name, detail])
  /** Runs an MCP command in the page as the server would. Rejects with the error the client would see. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async call(name: string, args: unknown = {}): Promise<any> {
    const reply = await this.page.evaluate(([n, a]) => (window as unknown as { __call: (n: unknown, a: unknown) => Promise<{ result?: unknown; error?: string }> }).__call(n, a), [name, args])
    if (reply.error !== undefined) throw new Error(reply.error)
    return reply.result
  }

  /** Makes the page behave as in a window that was never shown: no frames, no layout reports, no focus. */
  hide = () => this.page.evaluate(() => {
    window.requestAnimationFrame = () => 0
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    document.hasFocus = () => false
    Object.defineProperty(document, 'hidden', { get: () => true })
    Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' })
    HTMLImageElement.prototype.decode = () => new Promise(() => {})
  })

  menu = (cmd: MenuCommand) => this.emit('command', cmd)
  private read = (path: string): OpenedFile => ({ path, name: basename(path), kind: kindFromName(path)!, content: readFileSync(path, 'utf8') })
  openFile = (path: string) => this.emit('open-file', this.read(path))
  /** The tab on screen. */
  tab = () => this.page.getByRole('tab', { selected: true })
  /** Opens a board made of these elements from a new file. */
  async openBoard(elements: object[], groups: object[] = [], more: object = {}) {
    const path = join(this.dir, `in-${++this.files}.board`)
    writeFileSync(path, JSON.stringify({ type: 'canvas-board', version: 1, background: '#f6f7f9', groups, elements, ...more }))
    await this.openFile(path)
    await expect(this.tab()).toContainText(basename(path), { timeout: 30_000 })
    // A board first shows at a fixed place and then fits its content, so points on it only hold from then on.
    if (elements.length) await expect(this.page.locator('section:not([hidden]) .world')).not.toHaveCSS('transform', 'matrix(1, 0, 0, 1, 400, 300)')
    return path
  }
  /** Saves the open board under a new name, so a stale file is never read, and returns the file's content. */
  async saveAs() {
    const name = `out-${++this.files}.board`
    this.savePath = join(this.dir, name)
    await this.menu('save-as')
    await expect(this.tab()).toContainText(name)
    return JSON.parse(readFileSync(this.savePath, 'utf8'))
  }

  async resize(width: number, height: number) {
    await this.page.setViewportSize({ width, height })
    await expect.poll(() => this.page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height])
  }

  /**
   * What Copy, Cut and Paste do in WebKit, without touching the system clipboard. WebKit first asks with a `before…`
   * event. Without selected text, or outside a text field when pasting, the command only runs if the page claims it.
   * Returns what the page put on the clipboard, or null when it left the command alone.
   */
  private clipboard = (type: 'copy' | 'cut' | 'paste', data: { text?: string; file?: { name: string; type: string; content: string } } = {}) =>
    this.page.evaluate(({ type, data }) => {
      const focus = document.activeElement, field = !!focus?.closest('input, textarea, [contenteditable]:not([contenteditable=false])'), selection = getSelection()
      const node = selection?.focusNode, target = (field ? focus : node instanceof Element ? node : node?.parentElement) ?? document.body
      const claimed = !target.dispatchEvent(new Event(`before${type}`, { bubbles: true, cancelable: true }))
      if (!claimed && !field && (type === 'paste' || selection?.isCollapsed !== false)) return null
      const clipboardData = new DataTransfer()
      if (data.text) clipboardData.setData('text/plain', data.text)
      if (data.file) clipboardData.items.add(new File([data.file.content], data.file.name, { type: data.file.type }))
      return target.dispatchEvent(new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData })) ? null : clipboardData.getData('text/plain')
    }, { type, data })
  copy = () => this.clipboard('copy')
  cut = () => this.clipboard('cut')
  paste = (data: { text?: string; file?: { name: string; type: string; content: string } }) => this.clipboard('paste', data)

  /** Drops real files on whatever is at a point, or in the middle of an element, as the Tauri bridge does. */
  async drop(at: Locator | { x: number; y: number }, ...files: { name: string; content: string; type?: string }[]) {
    const dir = join(this.dir, 'dropped')
    mkdirSync(dir, { recursive: true })
    for (const f of files) {
      this.dropped.set(f.name, join(dir, f.name))
      writeFileSync(join(dir, f.name), f.content)
    }
    let point = at as { x: number; y: number }
    if ('boundingBox' in at) { const b = (await at.boundingBox())!; point = { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
    await this.page.evaluate(({ files, x, y }) => {
      const dataTransfer = new DataTransfer()
      for (const f of files) dataTransfer.items.add(new File([f.content], f.name, { type: f.type }))
      document.elementFromPoint(x, y)!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer }))
    }, { files, ...point })
  }

  /** Screen position of a point on the visible board, and the zoom, both read from the live transform. */
  at = (x: number, y: number) => this.page.evaluate(([x, y]) => {
    const canvas = document.querySelector('section:not([hidden]) [data-testid=canvas]')!, r = canvas.getBoundingClientRect()
    const m = new DOMMatrix(getComputedStyle(canvas.querySelector('.world')!).transform), p = m.transformPoint(new DOMPoint(x, y))
    return { x: r.x + p.x, y: r.y + p.y, zoom: m.a }
  }, [x, y])

  async save(name: string): Promise<string> {
    this.savePath = join(this.dir, name)
    await this.menu('save')
    await expect.poll(() => existsSync(this.savePath!)).toBe(true)
    await expect(this.page.getByLabel('Unsaved changes')).toHaveCount(0)
    return this.savePath
  }
  /** Saves the open board and returns its elements. */
  board = async (name = 'b.board') => JSON.parse(readFileSync(await this.save(name), 'utf8')).elements

  /** A point inside the canvas, clear of the panels, that `drag` coordinates are relative to. */
  async origin() {
    const b = (await this.page.getByTestId('canvas').boundingBox())!
    return { x: b.x + 60, y: b.y + 70 }
  }
  async drag(x1: number, y1: number, x2: number, y2: number, release = true) {
    const o = await this.origin(), { mouse } = this.page
    await mouse.move(o.x + x1, o.y + y1)
    await mouse.down()
    await mouse.move(o.x + (x1 + x2) / 2, o.y + (y1 + y2) / 2, { steps: 4 })
    await mouse.move(o.x + x2, o.y + y2, { steps: 4 })
    if (release) await mouse.up()
  }
  /** Picks a tool, opening the menu it is in unless it was the last one used from there. */
  async tool(name: string) {
    const bar = this.page.getByRole('toolbar'), button = bar.getByRole('button', { name, exact: true })
    if (!(await button.count())) await bar.getByRole('button', { name: /^(Line|Arrow|Curve|Elbow)$/.test(name) ? 'More lines' : 'More shapes' }).click()
    await button.click()
  }
  newCanvas = () => this.page.getByRole('button', { name: /^Canvas/ }).click()

  /** Bundles a module of the interface and puts its exports on `window[name]`, for tests that call it directly. */
  async load(module: string, name: string) {
    const lib = await build({ configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' }, build: { write: false, lib: { entry: join(__dirname, '../../src/renderer/src', module), formats: ['iife'], name } } })
    const { output } = (Array.isArray(lib) ? lib[0] : lib) as { output: { code: string }[] }
    await this.page.evaluate(`${output[0].code};globalThis.${name} = ${name}`)
  }

  async exportAs(format: ExportFormat) {
    const n = this.exports.length
    this.savePath = join(this.dir, `export.${format}`)
    await this.menu(`export-${format}`)
    await expect.poll(() => this.exports.length, { timeout: 20_000 }).toBe(n + 1)
    return this.exports[n].data
  }
}

export const test = base.extend<{ app: Harness }>({
  app: async ({ page }, use) => {
    const errors: Error[] = []
    page.on('pageerror', (e) => {
      // On a busy machine WebKit now and then delivers a click without coordinates, and Playwright's own check of the
      // click target throws. Only that check runs under this name; errors of the app still count.
      if (!e.stack?.includes('expectHitTarget')) errors.push(e)
    })
    const app = new Harness(page)
    await app.start()
    await use(app)
    rmSync(app.dir, { recursive: true, force: true })
    // With the stack, so an error that only happens now and then can still be traced.
    expect(errors.map((e) => `${e.message}\n${e.stack}`), 'uncaught errors in the page').toEqual([])
  }
})
export { expect }
