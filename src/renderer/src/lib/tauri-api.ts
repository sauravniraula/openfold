import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import type { Api, McpApprovalRequest, McpCall, RenderRequest } from '../../../shared/api'

/** `window.api` backed by the Rust core. This is the only file that knows about Tauri. */

const bytes = async (cmd: string, args: Record<string, unknown>) => new Uint8Array(await invoke<ArrayBuffer>(cmd, args))
const listening: Promise<unknown>[] = []
const on = <T>(event: string) => (cb: (payload: T) => void) => {
  let off: UnlistenFn | null = null, stopped = false
  const ready = listen<T>(event, (e) => cb(e.payload)).then((f) => { if (stopped) f(); else off = f })
  listening.push(ready)
  return Object.assign(() => { stopped = true; off?.() }, { ready })
}
/** Tools are registered only once calls can be heard, or the first call could get lost. */
let hearing: Promise<void> = Promise.resolve()
const html = (req: RenderRequest) => ({ html: req.html, width: req.width, height: req.height ?? null, paged: req.paged ?? false, scale: req.scale ?? 2, basePath: req.basePath ?? null })

/** Remembers where dropped files came from, so documents open in place instead of as copies. */
const origins = new WeakMap<File, string>()

export const tauriApi: Api = {
  openDialog: () => invoke('open_dialog'),
  openDropped: async (file) => (origins.has(file) ? invoke('open_dropped', { path: origins.get(file) }) : null),
  save: (args) => invoke('save', args),
  setPreview: (id, source, basePath) => invoke('set_preview', { id, html: source, basePath }),
  dropPreview: (id) => void invoke('drop_preview', { id }),
  svgToPng: (svg, scale = 2) => bytes('svg_to_png', { svg, scale }),
  svgToPdf: (svg) => bytes('svg_to_pdf', { svg }),
  svgToPdfPages: (svg, breaks) => bytes('svg_to_pdf_pages', { svg, breaks }),
  renderPng: (req) => bytes('render_png', html(req)),
  renderPdf: (req) => bytes('render_pdf', html(req)),
  saveExport: ({ name, format, data }) => invoke('save_export', typeof data === 'string' ? new TextEncoder().encode(data) : data, { headers: { 'x-name': encodeURIComponent(name), 'x-format': format } }),
  confirmClose: (name) => invoke('confirm_close', { name }),
  setDirty: (dirty) => void invoke('set_dirty', { dirty }),
  finishClose: (proceed) => void invoke('finish_close', { proceed }),
  closeWindow: () => void invoke('close_window'),
  openExternal: (url) => void invoke('open_external', { url }),
  setTheme: (theme) => void invoke('set_theme', { theme }),
  setAutoSave: (on) => void invoke('set_auto_save', { on }),
  // Events sent before the listeners are registered would be lost, so the app is only ready after that.
  ready: async () => { await Promise.all(listening); return invoke('ready') },
  onCommand: on('command'),
  onOpenFile: on('open-file'),
  onCloseRequest: on('close-request'),
  fontList: () => invoke('font_list'),
  fontFile: (file) => bytes('font_file', { file }),
  fontImport: () => invoke('font_import'),
  fontRemove: (family) => invoke('font_remove', { family }),
  fontCatalog: () => invoke('font_catalog'),
  fontGoogle: (family) => invoke('font_google', { family }),
  mcpSetLibrary: (path, moveFiles) => invoke('mcp_set_library', { path, take: moveFiles }),
  mcpAddFont: (path) => invoke('mcp_add_font', { path }),
  recentFiles: () => invoke('recent_files'),
  noteRecent: (path) => invoke('note_recent', { path }),
  openRecent: (path) => invoke('open_recent', { path }),
  showWindow: () => invoke('show_window'),
  library: () => invoke('library'),
  libraryChange: (toDefault) => invoke('library_change', { default: toDefault }),
  listDir: (path) => invoke('list_dir', { path }),
  createEntry: (parent, name, folder) => invoke('create_entry', { parent, name, folder }),
  createDocument: (parent, name, kind, content) => invoke('create_document', { parent, name, kind, content }),
  renameEntry: (path, name) => invoke('rename_entry', { path, name }),
  moveEntry: (path, newParent) => invoke('move_entry', { path, newParent }),
  trashEntry: (path) => invoke('trash_entry', { path }),
  confirmTrash: (name, unsaved) => invoke('confirm_trash', { name, unsaved }),
  openPath: (path) => invoke('open_entry', { path }),
  revealEntry: (path) => invoke('reveal_entry', { path }),
  dropEntry: (path, x, y) => replayDrop([path], 'read_entry', x, y),
  onWorkspaceChange: on('workspace-change'),
  mcpRegister: (tools) => hearing.then(() => invoke('mcp_register', { tools })),
  onMcpCall: (cb) => { const off = on<McpCall>('mcp-call')(cb); hearing = off.ready; return off },
  mcpReply: ({ id, result, error }) => invoke('mcp_reply', { id, result: result ?? null, error: error ?? null }),
  mcpStatus: () => invoke('mcp_status'),
  mcpSetEnabled: (on) => invoke('mcp_set_enabled', { on }),
  mcpSetAlwaysOn: (on) => invoke('mcp_set_always_on', { on }),
  mcpSetPort: (port) => invoke('mcp_set_port', { port }),
  mcpDisconnect: (id) => invoke('mcp_disconnect', { id }),
  onMcpStatus: on('mcp-status'),
  onMcpApproval: (cb) => {
    let stopped = false
    const off = on<McpApprovalRequest>('mcp-approval')(cb)
    void off.ready.then(() => invoke<McpApprovalRequest[]>('mcp_approvals')).then((open) => { if (!stopped) open.forEach(cb) })
    return () => { stopped = true; off() }
  },
  mcpApprovalReply: (reply) => invoke('mcp_approval_reply', reply),
  mcpOpenPath: (path) => invoke('mcp_open_path', { path }),
  mcpReadFile: (path) => bytes('mcp_read_file', { path }),
  mcpWritePath: (path, data, overwrite) => invoke('mcp_write_path', typeof data === 'string' ? new TextEncoder().encode(data) : data, { headers: { 'x-path': encodeURIComponent(path), 'x-overwrite': String(overwrite) } }),
  sync: {
    status: () => invoke('sync_status'),
    signIn: () => invoke('sync_sign_in'),
    cancelSignIn: () => invoke('sync_cancel'),
    signOut: () => invoke('sync_sign_out'),
    setWorkspace: (id, on) => invoke('sync_set_workspace', { id, on }),
    now: () => invoke('sync_now'),
    onStatus: on('sync-status')
  }
}

/** The interface to the core, without sync in a build that knows no cloud. */
export const connectCore = async (): Promise<Api> => (await invoke<boolean>('sync_offered') ? tauriApi : { ...tauriApi, sync: undefined })

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', md: 'text/markdown', markdown: 'text/markdown', html: 'text/html', htm: 'text/html' }

/** Files reach the UI as an ordinary drop event, wherever they come from, so it needs no special case. */
async function replayDrop(paths: string[], command: 'read_dropped' | 'read_entry', x: number, y: number) {
  const data = new DataTransfer(), read: string[] = []
  for (const path of paths) {
    const name = path.split(/[\\/]/).pop()!, type = TYPES[name.split('.').pop()!.toLowerCase()] ?? ''
    try {
      data.items.add(new File([await invoke<ArrayBuffer>(command, { path })], name, { type }))
      read.push(path)
    } catch (e) {
      // Folders and unreadable files are skipped among several, but one picked in the app should say why.
      if (command === 'read_entry') throw e
    }
  }
  if (!read.length) return
  const event = new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: data })
  // `files` hands out its own File objects, in the order they were added.
  ;[...event.dataTransfer!.files].forEach((f, i) => origins.set(f, read[i]))
  ;(document.elementFromPoint(x, y) ?? document.body).dispatchEvent(event)
}

/** Tauri reports drops from the system as paths. */
export function bridgeFileDrops() {
  void getCurrentWebview().onDragDropEvent(({ payload }) => {
    if (payload.type !== 'drop' || !payload.paths.length) return
    // Tauri calls the position physical, but only Windows reports it in device pixels.
    const scale = navigator.userAgent.includes('Windows') ? devicePixelRatio : 1
    void replayDrop(payload.paths, 'read_dropped', payload.position.x / scale, payload.position.y / scale)
  })
}
