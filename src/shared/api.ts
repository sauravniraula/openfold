import type { CloudUser, CloudWorkspace, LiveRoom, SyncStatus } from './cloud'

/** The product name. Everything the interface says about the app uses it. */
export const APP_NAME = 'Openpleat'

export type DocKind = 'markdown' | 'html' | 'canvas'
export type ExportFormat = 'pdf' | 'png' | 'svg' | 'html'

export interface OpenedFile {
  path: string
  name: string
  kind: DocKind
  content: string
  /** Fingerprint of the file on disk, sent back with `save` so nobody else's change is overwritten unasked. */
  version?: string
}

export interface RenderRequest {
  html: string
  /** CSS pixel size of the page. Height is measured from the content when omitted. */
  width: number
  height?: number
  /** `paged` prints on A4; otherwise the PDF is a single page of width x height. */
  paged?: boolean
  scale?: number
  transparent?: boolean
  /** File whose folder relative assets resolve against. */
  basePath?: string | null
}

export type MenuCommand =
  | 'new-canvas' | 'new-markdown' | 'new-html' | 'open' | 'save' | 'save-as' | 'auto-save' | 'close-tab'
  | 'export-pdf' | 'export-png' | 'export-svg' | 'export-html' | 'undo' | 'redo'
  | 'theme-system' | 'theme-light' | 'theme-dark'
  | 'toggle-sidebar' | 'toggle-layers' | 'toggle-properties' | 'change-library' | 'mcp-settings'

export interface RecentFile {
  path: string; name: string; kind: DocKind
  /** The folder as a person would write it, such as ~/Documents/Launch. */
  folder: string
  /** When it was last opened or saved, in milliseconds since 1970. */
  opened: number
}

export interface Workspace {
  path: string
  name: string
  /** Whether it is the app's own folder and not one the person chose. */
  isDefault: boolean
}
/** `moved` is where the library was, when its files moved along to the new place. */
export interface LibraryChange { moved: string | null; library: Workspace }
export interface Entry { path: string; name: string; kind: 'folder' | DocKind | 'other' }

export interface McpTool { name: string; description: string; inputSchema: object; readOnly?: boolean }
export interface McpCall { id: number; name: string; args: Record<string, unknown> }
export interface McpStatus {
  enabled: boolean
  alwaysOn: boolean
  url: string
  /** Why the server is not running although it is enabled. */
  error?: string
  clients: { id: string; name: string; lastUsed: number | null }[]
}
export interface McpApprovalRequest {
  id: number
  client: string
  redirect: string
  /** The site that vouches for the client; null when it only described itself. */
  site: string | null
  /** When the request stops being valid, in milliseconds since 1970. */
  expires: number
}

export interface AddedFont {
  family: string
  source: 'file' | 'google'
  /** One file for each weight and slant. A variable font covers a range of weights. */
  faces: { file: string; from: number; to: number; italic: boolean }[]
}
export interface GoogleFont { family: string; category: string }

export interface Api {
  openDialog(): Promise<OpenedFile[]>
  /** Reads a file the user dropped on the window. */
  openDropped(file: File): Promise<OpenedFile | null>
  /**
   * A document without a path goes into the library, unless `choose` asks for a place.
   * `version` is what the document was opened from, `taken` the files open in other tabs, which may not be saved over.
   * `quiet` never shows a dialog: it fails where a person would have to decide, such as when another program changed the file.
   */
  save(args: { path: string | null; name: string; kind: DocKind; content: string; version?: string; taken?: string[]; choose: boolean; quiet?: boolean }): Promise<{ path: string; name: string; version?: string } | null>
  /** Registers HTML for an isolated preview and returns its URL. */
  setPreview(id: string, html: string, basePath: string | null): Promise<string>
  dropPreview(id: string): void
  /** Converts the app's own SVG without a browser. */
  svgToPng(svg: string, scale?: number): Promise<Uint8Array>
  svgToPdf(svg: string): Promise<Uint8Array>
  /** A4 pages from one tall SVG. `breaks` are the y offsets where a page may end; each page takes as much as fits. */
  svgToPdfPages(svg: string, breaks: number[]): Promise<Uint8Array>
  /** Renders arbitrary HTML in a hidden, isolated web view. */
  renderPng(req: RenderRequest): Promise<Uint8Array>
  renderPdf(req: RenderRequest): Promise<Uint8Array>
  openExternal(url: string): void
  /** Matches the window frame, native dialogs and the View menu to the interface. */
  setTheme(theme: 'system' | 'light' | 'dark'): void
  /** Shows in the File menu whether auto save is on. */
  setAutoSave(on: boolean): void
  saveExport(args: { name: string; format: ExportFormat; data: Uint8Array | string }): Promise<string | null>
  confirmClose(name: string): Promise<'save' | 'discard' | 'cancel'>
  setDirty(dirty: boolean): void
  finishClose(proceed: boolean): void
  /** Closes the window as its red button does. */
  closeWindow(): void
  ready(): Promise<OpenedFile[]>
  onCommand(cb: (cmd: MenuCommand) => void): () => void
  onOpenFile(cb: (file: OpenedFile) => void): () => void
  onCloseRequest(cb: () => void): () => void
  /** Installed families by name, and the fonts added to the app. */
  fontList(): Promise<{ system: string[]; added: AddedFont[] }>
  /** The bytes of a face of an added font. */
  fontFile(file: string): Promise<Uint8Array>
  /** Asks for font files and returns the families that were added. */
  fontImport(): Promise<string[]>
  fontRemove(family: string): Promise<void>
  /** Families of Google Fonts, most used first. */
  fontCatalog(): Promise<GoogleFont[]>
  /** Downloads a family from Google Fonts and returns its exact name. */
  fontGoogle(family: string): Promise<string>
  /** Newest first, without files that no longer exist. */
  recentFiles(): Promise<RecentFile[]>
  /** Puts an open document at the top and returns the new list. */
  noteRecent(path: string): Promise<RecentFile[]>
  /** Opens a file of that list. Null when it could not be read, which the user has been told. */
  openRecent(path: string): Promise<OpenedFile | null>
  /** Shows the main window and brings it to the front. */
  showWindow(): Promise<void>

  /** Opens the one folder documents are kept in. The calls below only work inside it. */
  library(): Promise<Workspace>
  /** Asks for another folder, or goes back to the app's own, and asks whether to move the files. Null when cancelled. */
  libraryChange(toDefault: boolean): Promise<LibraryChange | null>
  /** Direct children only, in no particular order. */
  listDir(path: string): Promise<Entry[]>
  createEntry(parent: string, name: string, folder: boolean): Promise<Entry>
  /** Makes a document with content. A name that is taken gets a number. */
  createDocument(parent: string, name: string, kind: DocKind, content: string): Promise<Entry>
  renameEntry(path: string, name: string): Promise<Entry>
  moveEntry(path: string, newParent: string): Promise<Entry>
  /** Moves to the system trash without asking. */
  trashEntry(path: string): Promise<void>
  confirmTrash(name: string, unsaved: boolean): Promise<boolean>
  openPath(path: string): Promise<OpenedFile>
  revealEntry(path: string): Promise<void>
  /** Replays a file of the folder as an ordinary drop at a point in the window. */
  dropEntry(path: string, x: number, y: number): Promise<void>
  /** Folders whose contents changed, among those listed so far. */
  onWorkspaceChange(cb: (dirs: string[]) => void): () => void

  /** Tells the MCP server which tools the page offers. Subscribe with `onMcpCall` first. */
  mcpRegister(tools: McpTool[]): Promise<void>
  onMcpCall(cb: (call: McpCall) => void): () => void
  /** Answers a call. The result is JSON, or `{ image }` with a base64 PNG. */
  mcpReply(reply: { id: number; result?: unknown; error?: string }): Promise<void>
  mcpStatus(): Promise<McpStatus>
  mcpSetEnabled(on: boolean): Promise<McpStatus>
  mcpSetAlwaysOn(on: boolean): Promise<McpStatus>
  mcpSetPort(port: number): Promise<McpStatus>
  mcpDisconnect(id: string): Promise<McpStatus>
  onMcpStatus(cb: (status: McpStatus) => void): () => void
  /** Also reports requests that arrived before the page was ready, so the same one can come twice. */
  onMcpApproval(cb: (request: McpApprovalRequest) => void): () => void
  /** Rejects when the request has expired. */
  mcpApprovalReply(reply: { id: number; allow: boolean }): Promise<void>
  /** These take any full path and work only while an MCP call is running. On the web they take paths of the workspace. */
  mcpOpenPath(path: string): Promise<OpenedFile>
  /** Changes the folder of the library without asking. Null is the app's own folder. */
  mcpSetLibrary(path: string | null, moveFiles: boolean): Promise<LibraryChange>
  /** Adds a font file. */
  mcpAddFont(path: string): Promise<string[]>
  /** Images only. */
  mcpReadFile(path: string): Promise<Uint8Array>
  mcpWritePath(path: string, data: Uint8Array | string, overwrite: boolean): Promise<{ path: string; name: string; version?: string }>

  /** Absent in the desktop app. */
  web?: {
    workspace: CloudWorkspace
    user: CloudUser
    /** How to join the room of a document. Null when it has none, such as a file that is no longer there. */
    live(path: string): Promise<LiveRoom | null>
  }
  /** Sync with the cloud. Absent on the web, where everything already is there. */
  sync?: {
    status(): Promise<SyncStatus>
    /** Opens the browser. `onStatus` tells how it goes on. */
    signIn(): Promise<SyncStatus>
    cancelSignIn(): Promise<SyncStatus>
    /** Files stay on this computer. */
    signOut(): Promise<SyncStatus>
    /** Keeps a workspace in a folder of the library, or stops doing so and leaves the folder as it is. */
    setWorkspace(id: string, on: boolean): Promise<SyncStatus>
    now(): Promise<SyncStatus>
    onStatus(cb: (status: SyncStatus) => void): () => void
  }
}

export function kindFromName(name: string): DocKind | null {
  const ext = name.toLowerCase().split('.').pop()
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'board') return 'canvas'
  return null
}
