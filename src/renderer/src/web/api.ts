import { kindFromName, type AddedFont, type Api, type DocKind, type Entry, type GoogleFont, type McpStatus, type MenuCommand, type OpenedFile, type RecentFile } from '../../../shared/api'
import { canEdit, MAX_DOCUMENT, MAX_FILE, type CloudFile, type CloudUser, type CloudWorkspace } from '../../../shared/cloud'
import { askClose, askConflict, askOpen, askPlace, askReplace, askTrash, pickFiles, tell, type Listed, type Place } from './dialogs'
import { exporter } from './export'
import { call, callBytes, CloudFailure, json } from './http'
import { badName, cleanName, endings, entryOf, openTree, sameName, type Moved } from './tree'

/** `window.api` in the browser, on top of the HTTP API of the server. One belongs to one workspace. */

const mac = navigator.platform.startsWith('Mac')
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', md: 'text/markdown', markdown: 'text/markdown', html: 'text/html', htm: 'text/html' }
const DOCUMENTS = '.board,.md,.markdown,.html,.htm'
/** Fonts that computers and phones have, whatever their system. A page may not ask which others there are. */
const FONTS = ['Arial', 'Courier New', 'Georgia', 'Times New Roman', 'Trebuchet MS', 'Verdana']
const KEPT = 20, SHOWN = 8
/** What an AI app may read as a picture and write, as in the desktop app. */
const PICTURES = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i, WRITABLE = /\.(board|md|markdown|html?|pdf|png|svg)$/i

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
const size = (bytes: number) => `${bytes / 1024 / 1024} MB`
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/'))
const withEnding = (name: string, kind: DocKind) => (kindFromName(name) === kind ? name : `${name}.${endings(kind)[0]}`)
const hash = async (data: Uint8Array<ArrayBuffer>) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('')
function decode(data: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { throw new Error('This file is not UTF-8 text. Convert it to UTF-8 in another editor, then open it again.') }
}

/**
 * The commands that the desktop app has in its menu, for the keys that browsers leave to pages. Those of new windows and tabs
 * are not among them.
 */
export function commandFor(e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>, isMac: boolean): MenuCommand | null {
  if (isMac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return null
  // By place, because Option types another character on a Mac.
  if (e.altKey) return e.shiftKey ? null : e.code === 'KeyL' ? 'toggle-layers' : e.code === 'KeyP' ? 'toggle-properties' : null
  // By letter, wherever it is, and by place on a keyboard without Latin letters.
  const key = /^[\x20-\x7e]$/.test(e.key) ? e.key.toLowerCase() : e.code.replace(/^Key/, '').toLowerCase()
  if (e.code === 'Backslash' || key === '\\') return e.shiftKey ? null : 'toggle-sidebar'
  if (e.shiftKey) return ({ s: 'save-as', e: 'export-pdf', z: 'redo' } as const)[key] ?? null
  return ({ s: 'save', o: 'open', z: 'undo' } as const)[key] ?? null
}
const TYPING = 'input:not([type=range], [type=checkbox], [type=color]), textarea, [contenteditable]:not([contenteditable=false])'

let address: (path: string | null) => void = () => {}
/** Keeps the address of the page that of the document in front, so that it can be shared and survives a reload. */
export function showInAddress(path: string | null): void { address(path) }

let find: (path: string) => CloudFile | null = () => null
/** What the server knows a path as, for what is not part of `window.api`. Null when there is nothing. */
export const fileAt = (path: string): CloudFile | null => find(path)

let fresh = async () => {}
/** Resolves once the list of files is current. It is not kept so while nobody sees the page, which is when AI apps use it. */
export const upToDate = (): Promise<void> => fresh()

export function createWebApi(me: { user: CloudUser; workspace: CloudWorkspace }): Api {
  const { user, workspace } = me, w = `/w/${workspace.id}`, tree = openTree(workspace), { files } = tree
  const writable = canEdit(workspace.role)
  /** Read now: the page changes its address as soon as it shows a tab. */
  const asked = /^\/w\/([^/]+)\/f\/([^/]+)\/?$/.exec(location.pathname)
  void tree.load().catch(() => { /* Whoever needs the files asks again and says why. */ })

  // Finding things.

  const missing = (path: string) => new Error(path.startsWith(`${files.root}/`) ? `“${nameOf(path)}” no longer exists.` : `“${path}” is not in this workspace, where every path starts with “${files.root}”.`)
  /** A folder by its path. Null is the workspace itself. */
  function folder(path: string): string | null {
    const f = files.at(path)
    if (f === undefined) throw missing(path)
    if (f && f.kind !== 'folder') throw new Error(`“${f.name}” is not a folder.`)
    return f && f.id
  }
  function item(path: string): CloudFile {
    const f = files.at(path)
    if (f === null) throw new Error('The library itself can’t be changed.')
    if (!f) throw missing(path)
    return f
  }
  /** A file that an AI app names. Somebody may have made it a moment ago. */
  async function named(path: string): Promise<CloudFile> {
    await tree.load()
    if (files.at(path) === undefined) await tree.sync()
    const f = files.at(path)
    if (f === undefined && path.startsWith(`${files.root}/`)) throw new Error(`There is no file “${path}”. list_folder shows what there is.`)
    if (f === null || f?.kind === 'folder') throw new Error(`“${path}” is a folder.`)
    return item(path)
  }
  /** A folder as a person would write it. */
  const label = (path: string) => [workspace.name, ...path.slice(files.root.length + 1).split('/')].filter(Boolean).join(' / ')
  const entry = (f: CloudFile): Entry => entryOf(f, tree.took(f))

  // Reading and writing.

  async function open(path: string): Promise<OpenedFile> {
    const f = item(path)
    if (f.kind === 'folder') throw new Error('This is a folder.')
    if (f.kind === 'other') throw new Error('Only Markdown, HTML and .board files can be opened.')
    const { data, version } = await callBytes(`${w}/files/${f.id}/content`), content = decode(data)
    // It may have been renamed while it was on its way.
    const now = files.get(f.id) ?? f
    return { path: files.pathOf(f.id) ?? path, name: now.name, kind: f.kind, content, version: version ?? now.version ?? undefined }
  }
  const post = (parent: string | null, name: string, more: Record<string, string>, body?: Uint8Array<ArrayBuffer>) =>
    call<CloudFile>(`${w}/files?${new URLSearchParams({ name, ...(parent ? { parent } : {}), ...more })}`, { method: 'POST', body })
  const put = (f: CloudFile, data: Uint8Array<ArrayBuffer>, version: string | null | undefined) =>
    call<CloudFile>(`${w}/files/${f.id}/content`, { method: 'PUT', headers: { 'if-match': `"${version}"` }, body: data })
  /** Never replaces anything: a name that is taken gets a number. */
  const make = (parent: string | null, name: string, kind: DocKind, data: Uint8Array<ArrayBuffer>) =>
    post(parent, withEnding(badName(name) ? 'Untitled' : name, kind), { unique: '1' }, data)

  /** Copies a file of this computer into the workspace. */
  async function upload(file: File): Promise<OpenedFile> {
    const name = cleanName(file.name), kind = kindFromName(name)
    if (!kind) throw new Error('Only Markdown, HTML and .board files can be opened.')
    if (file.size > MAX_DOCUMENT) throw new Error(`It is larger than ${size(MAX_DOCUMENT)}, the most a document can have here.`)
    const wrong = badName(name)
    if (wrong) throw new Error(wrong)
    const data = new Uint8Array(await file.arrayBuffer().catch(() => { throw new Error('It could not be read. Folders can’t be opened.') })), content = decode(data)
    await tree.load()
    const f = await make(null, name, kind, data)
    return { path: tree.took(f), name: f.name, kind, content, version: f.version ?? undefined }
  }

  const save: Api['save'] = async ({ path, name, kind, content, version, taken = [], choose, quiet }) => {
    const data = new TextEncoder().encode(content)
    if (data.length > MAX_DOCUMENT) throw new Error(`“${name}” is larger than ${size(MAX_DOCUMENT)}, the most a document can have here.`)
    const done = (f: CloudFile) => ({ path: tree.took(f), name: f.name, version: f.version ?? undefined })
    if (quiet && !path) throw new Error('Save it yourself to choose a place.')
    await tree.load()
    if (!path && !choose) return done(await make(null, name, kind, data))

    let file = path && !choose ? files.at(path) : null, base = version
    while (file && !choose) {
      try { return done(await put(file, data, base ?? file.version)) } catch (e) {
        if (!(e instanceof CloudFailure) || (e.code !== 'conflict' && e.code !== 'not-found')) throw e
        if (!e.file) await tree.sync()
        const now: CloudFile | undefined = e.code === 'conflict' ? (e.file ?? files.get(file.id)) : undefined
        file = now
        if (!now) break
        // Finding exactly what is about to be written is no conflict.
        if (now.version === await hash(data)) return done(now)
        if (quiet) throw new Error(`“${now.name}” was changed by someone else. Save it yourself to choose which version to keep.`)
        const answer = await askConflict(now.name)
        if (answer === 'cancel') return null
        if (answer === 'save-as') choose = true
        else base = now.version ?? undefined
      }
    }
    if (path && !choose) {
      if (quiet) throw new Error(`“${nameOf(path)}” was moved or deleted. Save it yourself to write it again.`)
      // A deleted file is simply written again, unless its folder is gone too or the name is taken by now.
      const parent = files.at(folderOf(path))
      if (parent === null || parent?.kind === 'folder') {
        try { return done(await post(parent && parent.id, nameOf(path), {}, data)) } catch (e) { if (!(e instanceof CloudFailure) || e.code !== 'name-taken') throw e }
      }
    }

    const start = path && files.at(folderOf(path)) ? folderOf(path) : files.root
    let place: Place | null = { folder: start, name: withEnding(name, kind) }
    const there = (p: Place) => files.in(files.at(p.folder)?.id ?? null).find((f) => sameName(f.name, withEnding(p.name, kind)))
    for (;;) {
      const folders = [{ path: files.root, label: workspace.name }, ...files.all().filter(({ file }) => file.kind === 'folder').map(({ path }) => ({ path, label: label(path) })).sort((a, b) => a.label.localeCompare(b.label))]
      place = await askPlace(place, folders, (p) => badName(p.name) ?? (there(p)?.kind === 'folder' ? `“${there(p)!.name}” is a folder.` : null))
      if (!place) return null
      const old = there(place)
      if (old && taken.includes(files.pathOf(old.id)!)) throw new Error(`“${old.name}” is open in another tab. Choose another name, or close that tab first.`)
      if (old && !(await askReplace(old.name))) continue
      try { return done(await (old ? put(old, data, old.version) : post(folder(place.folder), withEnding(place.name, kind), {}, data))) } catch (e) {
        // Someone was faster. With what is there now, the question is another one.
        if (!(e instanceof CloudFailure) || !['conflict', 'not-found', 'name-taken'].includes(e.code)) throw e
        await tree.sync()
      }
    }
  }

  /** Opens several files and says in one message which could not be. */
  async function openAll<T>(from: T[], read: (one: T) => Promise<OpenedFile>, name: (one: T) => string): Promise<OpenedFile[]> {
    const out: OpenedFile[] = [], errors: [string, string][] = []
    for (const one of from) try { out.push(await read(one)) } catch (e) { errors.push([name(one), reason(e)]) }
    if (errors.length === 1) void tell(`“${errors[0][0]}” could not be opened`, errors[0][1])
    else if (errors.length) void tell(`${errors.length} files could not be opened`, errors.map((e) => e.join(': ')).join('\n'))
    return out
  }

  /** Writes a file that an AI app names, without a question. */
  async function writeAt(path: string, content: Uint8Array | string, overwrite: boolean) {
    const name = nameOf(path), data = typeof content === 'string' ? new TextEncoder().encode(content) : content.slice(), max = kindFromName(name) ? MAX_DOCUMENT : MAX_FILE
    if (!WRITABLE.test(name)) throw new Error('The types that can be written are .board, .md, .markdown, .html, .htm, .pdf, .png and .svg files.')
    if (data.length > max) throw new Error(`“${name}” is larger than ${size(max)}, the most a file of this type can have here.`)
    await tree.load()
    if (files.at(folderOf(path)) === undefined) await tree.sync()
    for (let tries = 0, now: CloudFile | undefined; ; tries++) {
      const parent = folder(folderOf(path)), there = files.in(parent).find((f) => sameName(f.name, name)), wrong = badName(name)
      if (wrong) throw new Error(wrong)
      if (there?.kind === 'folder') throw new Error(`“${path}” is a folder.`)
      if (there && !overwrite) throw new Error(`“${path}” already exists. Ask to overwrite it or choose another name.`)
      try {
        const f = await (there ? put(there, data, now?.id === there.id ? now.version : there.version) : post(parent, name, {}, data))
        return { path: tree.took(f), name: f.name, version: f.version ?? undefined }
      } catch (e) {
        // Someone wrote, made or deleted it just now, and the next try knows of that.
        if (tries === 3 || !(e instanceof CloudFailure) || !['conflict', 'not-found', 'name-taken'].includes(e.code)) throw e
        now = e.file
        await tree.sync()
      }
    }
  }

  // Files that others changed.

  /** Open tabs follow a file that someone else renamed or moved. */
  async function follow(moved: Moved['files']) {
    if (!moved.length) return
    const { relocate, useDocs } = await import('../lib/docs'), open = new Set(useDocs.getState().docs.map((d) => d.path)), mine = moved.filter((f) => open.has(f.from))
    // Two that changed places must not meet at one path on the way.
    const clash = mine.some((f) => mine.some((o) => o.from === f.to)), via = (to: string) => (clash ? `${to}\0` : to)
    mine.forEach((f) => relocate(f.from, via(f.to)))
    if (clash) mine.forEach((f) => relocate(via(f.to), f.to))
  }
  tree.onChange((moved) => void follow(moved.files))

  // Recent files, by id, so they stay right when a file is renamed.

  const RECENT = `recent.${workspace.id}`
  const remembered = (): { id: string; opened: number }[] => { try { const list = JSON.parse(localStorage.getItem(RECENT) ?? '[]'); return Array.isArray(list) ? list : [] } catch { return [] } }
  const recentFiles = async () => {
    await tree.load()
    return remembered().flatMap(({ id, opened }): RecentFile[] => {
      const f = files.get(id), path = f && files.pathOf(id)
      return path && f.kind !== 'folder' && f.kind !== 'other' ? [{ path, name: f.name, kind: f.kind, folder: label(folderOf(path)), opened }] : []
    }).slice(0, SHOWN)
  }

  // Previews.

  /** The server lets a link work for 12 hours. */
  const FRESH = 6 * 60 * 60 * 1000
  const previews = new Map<string, { html: string; file: string | null; at: number; url: Promise<string> }>()
  function setPreview(id: string, html: string, basePath: string | null): Promise<string> {
    const file = (basePath && files.at(basePath)?.id) || null, known = previews.get(id)
    if (known?.html === html && known.file === file && Date.now() - known.at < FRESH) return known.url
    // One after the other, because the server keeps one page for each id: the last to arrive.
    const url = Promise.resolve(known?.url).catch(() => {}).then(() => call<{ url: string }>(`${w}/previews`, json('POST', { id, html, file }))).then((r) => new URL(r.url, location.origin).href)
    const made = { html, file, at: Date.now(), url }
    previews.set(id, made)
    // The next try asks again.
    url.catch(() => { if (previews.get(id) === made) previews.delete(id) })
    return url
  }

  const fonts = new Map<string, Promise<Uint8Array>>()
  const pictures = exporter(async (job) => (await callBytes(`${w}/render`, json('POST', job))).data, (path) => setPreview(`base-${files.at(path)?.id ?? 'none'}`, '', path))

  // Leaving the page and commands.

  let dirty = false, unsent = () => false
  void import('../lib/live').then((live) => { unsent = live.unsent }, () => {})
  window.addEventListener('beforeunload', (e) => { if (dirty || unsent()) e.preventDefault() })

  const commands = new Set<(cmd: MenuCommand) => void>()
  const run = (cmd: MenuCommand) => commands.forEach((cb) => cb(cmd))
  /** Commands wait until the question on screen is answered. */
  const busy = () => !!document.querySelector('dialog[open]')
  const pressed = (e: KeyboardEvent) => (e.isComposing || (!mac && e.getModifierState('AltGraph')) ? null : commandFor(e, mac))
  // Before the page sees the key, as with the menu of the desktop app.
  window.addEventListener('keydown', (e) => {
    const cmd = pressed(e)
    if (!cmd || cmd === 'undo' || cmd === 'redo') return
    // Also when nothing happens, or the browser would save the page or open a file.
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat && !busy()) run(cmd)
  }, true)
  // The board, the code editor and fields undo by themselves. Only a key that all of them left alone is for the document in front.
  window.addEventListener('keydown', (e) => {
    const cmd = pressed(e)
    if (cmd !== 'undo' && cmd !== 'redo') return
    setTimeout(() => { if (!e.defaultPrevented && !busy() && !(e.target instanceof Element && e.target.closest(TYPING))) run(cmd) })
  })

  find = (path) => files.at(path) ?? null
  fresh = tree.fresh
  address = (path) => {
    const f = path ? files.at(path) : null, to = `${w}${f ? `/f/${f.id}` : ''}`
    // Browsers only take so many changes in a while.
    if (location.pathname !== to) history.replaceState(history.state, '', to)
  }

  // Dropping a file of the sidebar.

  /** Where dropped files came from, so documents open in place instead of as copies. */
  const origins = new WeakMap<File, string>()

  const never = () => () => {}
  /** The app itself has no MCP server here. The one of the web is that of the cloud service. */
  const mcp: McpStatus = { enabled: false, alwaysOn: false, url: '', clients: [] }
  const desktopOnly = (what: string) => async (): Promise<never> => { throw new Error(`${what} only works in the desktop app.`) }
  const noMcp = desktopOnly('The MCP server')

  return {
    async openDialog() {
      try {
        await tree.load()
        const documents = files.all().filter(({ file }) => file.kind !== 'folder' && file.kind !== 'other').sort((a, b) => b.file.updated - a.file.updated)
        const picked = await askOpen(documents.map(({ file, path }): Listed => ({ path, name: file.name, kind: file.kind as DocKind, folder: label(folderOf(path)) })), writable ? () => pickFiles(DOCUMENTS) : null)
        if (!picked) return []
        return 'path' in picked ? openAll([picked.path], open, nameOf) : openAll(picked.upload, upload, (f) => f.name)
      } catch (e) { void tell('The documents can’t be shown', reason(e)); return [] }
    },
    openDropped: (file) => { const from = origins.get(file); return from ? open(from) : upload(file) },
    save, setPreview,
    dropPreview: (id) => { previews.delete(id) },
    ...pictures,
    openExternal(url) {
      if (!/^(https?|mailto):/i.test(url)) return
      Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noopener noreferrer' }).click()
    },
    setTheme() {}, setAutoSave() {},
    async saveExport({ name, format, data }) {
      const file = `${name.replace(/[\\/:\p{Cc}]+/gu, '-')}.${format}`, type = { pdf: 'application/pdf', png: 'image/png', svg: 'image/svg+xml', html: 'text/html' }[format]
      const url = URL.createObjectURL(new Blob([data as BlobPart], { type })), link = Object.assign(document.createElement('a'), { href: url, download: file, hidden: true })
      document.body.append(link)
      link.click()
      link.remove()
      // The download reads it after this.
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      return file
    },
    confirmClose: askClose,
    setDirty: (now) => { dirty = now },
    finishClose() {}, closeWindow() {},
    async ready() {
      if (!asked || asked[1] !== workspace.id) return []
      try {
        await tree.load()
        const path = files.pathOf(asked[2])
        if (!path) throw new Error('It was deleted, or the link is not complete.')
        return [await open(path)]
      } catch (e) { void tell('This document can’t be opened', reason(e)); return [] }
    },
    onCommand: (cb) => { commands.add(cb); return () => { commands.delete(cb) } },
    onOpenFile: never, onCloseRequest: never,

    fontList: async () => ({ system: FONTS, added: await call<AddedFont[]>(`${w}/fonts`) }),
    fontFile(file) {
      // A file never changes under its name.
      const known = fonts.get(file) ?? callBytes(`${w}/fonts/${encodeURIComponent(file)}`).then((r) => r.data)
      fonts.set(file, known)
      known.catch(() => fonts.delete(file))
      return known
    },
    async fontImport() {
      const added = new Set<string>(), errors: string[] = []
      for (const file of await pickFiles('.ttf,.otf')) try {
        if (file.size > MAX_FILE) throw new Error('It is too large for a font.')
        for (const family of await call<string[]>(`${w}/fonts`, { method: 'POST', body: file })) added.add(family)
      } catch (e) { errors.push(`“${file.name}” could not be added. ${reason(e)}`) }
      // What did work is there. Only a complete failure is an error.
      if (!added.size && errors.length) throw new Error(errors.join('\n'))
      return [...added]
    },
    fontRemove: (family) => call(`${w}/fonts/${encodeURIComponent(family)}`, { method: 'DELETE' }),
    fontCatalog: () => call<GoogleFont[]>('/fonts/catalog'),
    fontGoogle: (family) => call<string>(`${w}/fonts/google`, json('POST', { family })),

    recentFiles,
    async noteRecent(path) {
      const f = files.at(path)
      if (f) try { localStorage.setItem(RECENT, JSON.stringify([{ id: f.id, opened: Date.now() }, ...remembered().filter((r) => r.id !== f.id)].slice(0, KEPT))) } catch { /* Without room for it there is no list. */ }
      return recentFiles()
    },
    openRecent: async (path) => (await openAll([path], open, nameOf))[0] ?? null,
    async showWindow() { window.focus() },

    // As if it were the app's own folder, because there is no other to choose.
    library: async () => { await tree.load(); return { path: files.root, name: workspace.name, isDefault: true } },
    libraryChange: async () => null,
    async listDir(path) { await tree.load(); return files.in(folder(path)).map((f) => entryOf(f, `${path}/${f.name}`)) },
    async createEntry(parent, name, isFolder) {
      const wrong = badName(name) ?? (isFolder || kindFromName(name) ? null : 'End the name in .board, .md or .html.')
      if (wrong) throw new Error(wrong)
      return entry(await post(folder(parent), name, isFolder ? { folder: '1' } : {}))
    },
    createDocument: async (parent, name, kind, content) => entry(await make(folder(parent), name, kind, new TextEncoder().encode(content))),
    async renameEntry(path, name) {
      const f = item(path), wrong = badName(name)
      if (wrong) throw new Error(wrong)
      // An open tab keeps its editor, so a document can't become another kind of document.
      if (f.kind !== 'folder' && f.kind !== 'other' && kindFromName(name) !== f.kind) throw new Error(`Keep the .${endings(f.kind).join(' or .')} ending.`)
      return name === f.name ? entryOf(f, path) : entry(await call<CloudFile>(`${w}/files/${f.id}`, json('PATCH', { name })))
    },
    async moveEntry(path, newParent) {
      const f = item(path), parent = folder(newParent)
      if (newParent === path || newParent.startsWith(`${path}/`)) throw new Error('A folder can’t be moved into itself.')
      return parent === f.parent ? entryOf(f, path) : entry(await call<CloudFile>(`${w}/files/${f.id}`, json('PATCH', { parent })))
    },
    async trashEntry(path) {
      tree.took(await call<CloudFile>(`${w}/files/${item(path).id}`, { method: 'DELETE' }))
    },
    confirmTrash: askTrash,
    openPath: async (path) => { await tree.load(); return open(path) },
    revealEntry: desktopOnly('Showing a file on this computer'),
    async dropEntry(path, x, y) {
      const f = item(path), { data } = await callBytes(`${w}/files/${f.id}/content`)
      const transfer = new DataTransfer()
      transfer.items.add(new File([data], f.name, { type: TYPES[f.name.split('.').pop()!.toLowerCase()] ?? '' }))
      const event = new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: transfer })
      // `files` hands out its own File objects.
      origins.set(event.dataTransfer!.files[0], path)
      ;(document.elementFromPoint(x, y) ?? document.body).dispatchEvent(event)
    },
    onWorkspaceChange: (cb) => tree.onChange(({ dirs }) => { if (dirs.length) cb(dirs) }),

    async mcpRegister() {}, onMcpCall: never, async mcpReply() {},
    mcpStatus: async () => mcp, onMcpStatus: never, onMcpApproval: never,
    mcpSetEnabled: noMcp, mcpSetAlwaysOn: noMcp, mcpSetPort: noMcp, mcpDisconnect: noMcp, mcpApprovalReply: noMcp,
    // The tools run here too: see mcp.ts. A path is one of the workspace.
    mcpSetLibrary: noMcp,
    mcpOpenPath: async (path) => { await named(path); return open(path) },
    async mcpReadFile(path) {
      if (!PICTURES.test(path)) throw new Error('The images that can be read are .png, .jpg, .jpeg, .gif, .webp, .svg, .avif and .bmp files.')
      return (await callBytes(`${w}/files/${(await named(path)).id}/content`)).data
    },
    async mcpAddFont(path) {
      if (!/\.(ttf|otf)$/i.test(path)) throw new Error('A font is a .ttf or .otf file.')
      const { data } = await callBytes(`${w}/files/${(await named(path)).id}/content`)
      return call<string[]>(`${w}/fonts`, { method: 'POST', body: data })
    },
    mcpWritePath: writeAt,

    web: {
      workspace, user,
      async live(path) {
        await tree.load()
        const f = files.at(path)
        if (!f || f.kind === 'folder' || f.kind === 'other') return null
        const at = new URL(`/api/v1${w}/files/${f.id}`, location.href)
        return { url: `${at.href.replace(/^http/, 'ws')}/live`, blobs: `${at.href}/blobs`, canEdit: writable, me: { id: user.id, name: user.name, image: user.image } }
      }
    }
  }
}
