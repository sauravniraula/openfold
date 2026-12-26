import { Check, ChevronDown, Download, FolderOpen, Layers, Monitor, Moon, PanelLeft, Plus, SlidersHorizontal, Sun, X } from 'lucide-react'
import { Component, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { create } from 'zustand'
import { APP_NAME, kindFromName, type DocKind, type ExportFormat, type McpStatus, type MenuCommand } from '../../shared/api'
import { canEdit, type SyncStatus } from '../../shared/cloud'
import { CanvasView } from './canvas/CanvasView'
import { DocumentEditor, editorHistory } from './components/DocumentEditor'
import { Mark } from './components/Art'
import { KindIcon } from './components/icons'
import { McpApproval } from './components/McpApproval'
import { McpButton } from './components/McpButton'
import { McpSettings } from './components/McpSettings'
import { PanelEdge } from './components/PanelEdge'
import { Presence } from './components/Presence'
import { RecentFiles } from './components/RecentFiles'
import { StartTiles } from './components/StartTiles'
import { Sync } from './components/Sync'
import { SyncButton } from './components/SyncButton'
import { Tooltip } from './components/Tooltip'
import { Workspace } from './components/Workspace'
import { activate, activeDoc, closeAll, closeDoc, exportDoc, setAutoSave, openDialog, openDropped, openFile, openRecent, saveDoc, setText, toast as notify, useDocs, type Doc } from './lib/docs'
import { togglePanel, usePanels, visible } from './lib/panels'
import { loadRecent, useRecent } from './lib/recent'
import { setTheme, THEMES, useTheme, type Theme } from './lib/theme'
import { attempt, changeLibrary, createDoc, toggleSidebar, useWorkspace } from './lib/workspace'

const KINDS: [kind: DocKind, title: string, text: string, shortcut: string][] = [
  ['canvas', 'Canvas', 'Edgeless board for shapes, drawing and documents', 'N'],
  ['markdown', 'Markdown', 'Write with a live preview', 'Shift+M'],
  ['html', 'HTML', 'Edit and run a page side by side', 'Shift+H']
]

/** Whether the MCP settings are open, and what the server last said about itself. */
const useMcp = create<{ open: boolean; status: McpStatus | null }>(() => ({ open: false, status: null }))
/** The same for the sync with the cloud, which only the desktop app has. */
const useSync = create<{ open: boolean; status: SyncStatus | null }>(() => ({ open: false, status: null }))

/** Menu undo goes to the focused editor or input; otherwise to the active board. */
function history(cmd: 'undo' | 'redo') {
  const el = document.activeElement, d = activeDoc()
  if (editorHistory(cmd)) return
  if (el?.closest('input:not([type=color], [type=range], [type=checkbox]), textarea')) document.execCommand(cmd)
  else if (d?.kind === 'canvas') d.board[cmd]()
}

function run(cmd: MenuCommand) {
  const id = useDocs.getState().active
  switch (cmd) {
    case 'new-canvas': return void attempt(createDoc('canvas'))
    case 'new-markdown': return void attempt(createDoc('markdown'))
    case 'new-html': return void attempt(createDoc('html'))
    case 'open': return void openDialog()
    case 'save': return void (id && saveDoc(id))
    case 'save-as': return void (id && saveDoc(id, true))
    case 'auto-save': return setAutoSave(!useDocs.getState().autoSave)
    case 'close-tab': return void (id ? closeDoc(id) : window.api.closeWindow())
    case 'export-pdf': case 'export-png': case 'export-svg': case 'export-html': return void exportDoc(cmd.slice(7) as ExportFormat)
    case 'undo': case 'redo': return history(cmd)
    case 'toggle-sidebar': return toggleSidebar()
    case 'toggle-layers': case 'toggle-properties': dropFocus(); return togglePanel(cmd === 'toggle-layers' ? 'layers' : 'properties')
    case 'change-library': return void attempt(changeLibrary())
    case 'mcp-settings': return useMcp.setState({ open: true })
    case 'theme-system': case 'theme-light': case 'theme-dark': return setTheme(cmd.slice(6) as Theme)
  }
}

const mac = navigator.platform.startsWith('Mac')
/** `Shift+M` as the platform writes it: ⇧⌘M or Ctrl+Shift+M. */
const keys = (k: string) => (mac ? k.replace(/^(Shift\+)?(.)$/, (_, shift, key) => `${shift ? '⇧' : ''}⌘${key}`) : `Ctrl+${k}`)

/** Lets a field that applies its value on blur do so before the view changes. */
const dropFocus = () => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() }

/** Shows a tab and, for text documents, puts the caret back in its editor. */
function goTo(id: string | undefined) {
  if (!id) return
  dropFocus()
  activate(id)
  setTimeout(() => document.querySelector<HTMLElement>('main > section:not([hidden]) > .document .cm-content')?.focus({ preventScroll: true }))
}

function switchTab(e: globalThis.KeyboardEvent) {
  const { docs, active } = useDocs.getState()
  const i = docs.findIndex((d) => d.id === active)
  let next: number
  if (e.ctrlKey && e.key === 'Tab') next = (i + (e.shiftKey ? -1 : 1) + docs.length) % docs.length
  else if ((mac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) next = e.key === '9' ? docs.length - 1 : Number(e.key) - 1
  else return
  e.preventDefault()
  e.stopPropagation()
  if (next !== i) goTo(docs[next]?.id)
}

export type Item = [label: string, run: () => void, shortcut?: string, icon?: ReactNode, checked?: boolean, note?: string]

/**
 * A null item draws a line. `items` is read when the menu opens, because the board selection changes without rendering the
 * shell. `text` is shown instead of an icon.
 */
export function Menu({ label, icon: Icon, text, items, disabled, wide }: { label: string; icon?: typeof Plus; text?: string; items: () => (Item | null)[]; disabled?: boolean; wide?: boolean }) {
  const [open, setOpen] = useState<'first' | 'last' | 'pointer' | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const back = useRef<Element | null>(null)
  const [end, setEnd] = useState(false)
  const options = () => [...(list.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? [])]
  const show = (how: 'first' | 'last' | 'pointer') => {
    if (disabled) return
    back.current = document.activeElement
    // Opens leftwards where the window would cut it off.
    setEnd(ref.current!.getBoundingClientRect().left > window.innerWidth - 300)
    setOpen(how)
  }
  const close = () => {
    setOpen(null)
    if (back.current instanceof HTMLElement) back.current.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (open) (open === 'pointer' ? list.current : options().at(open === 'first' ? 0 : -1))?.focus()
  }, [open])
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(null) }
    // A click in an embedded page only reaches this window as a blur.
    const blur = () => setOpen(null)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('blur', blur) }
  }, [open])
  const onKeyDown = (e: KeyboardEvent) => {
    const down = e.key === 'ArrowDown', up = e.key === 'ArrowUp'
    if (!open) {
      if (down || up) { e.preventDefault(); show(down ? 'first' : 'last') }
      return
    }
    const all = options(), i = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape' || e.key === 'Tab') close()
    else if (down) all[(i + 1) % all.length].focus()
    else if (up) all.at(i < 0 ? -1 : i - 1)!.focus()
    else if (e.key === 'Home') all[0].focus()
    else if (e.key === 'End') all.at(-1)!.focus()
    else return
    e.preventDefault()
  }
  return (
    <div className="menu" ref={ref} onKeyDown={onKeyDown}>
      <button
        aria-label={label} title={label} aria-haspopup="menu" aria-expanded={!!open} aria-disabled={disabled}
        onMouseDown={(e) => e.preventDefault()} onClick={(e) => (open ? close() : show(e.detail ? 'pointer' : 'first'))}
        className={wide ? 'button' : text ? 'menu-text' : undefined}
      >{Icon && <Icon size={wide ? 15 : 16} />}{text ? <span>{text}</span> : wide && label}{(wide || text) && <ChevronDown className="caret" size={13} />}</button>
      {open && (
        <div role="menu" className={end ? 'end' : ''} aria-label={label} tabIndex={-1} ref={list}>
          {items().map((item, i) => {
            if (!item) return <hr key={i} />
            const [text, fn, shortcut, icon, checked, note] = item
            return (
              <button key={i} role={checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={checked} tabIndex={-1} onPointerMove={(e) => e.currentTarget.focus()} onClick={() => { close(); fn() }}>
                {icon}{note ? <span className="name">{text}</span> : text}{shortcut && <kbd aria-hidden="true">{keys(shortcut)}</kbd>}{note && <span className="note">{note}</span>}{checked && <Check className="check" size={15} />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Browsers keep the keys for new documents to themselves, so on the web nothing promises them. */
const newKey = (k: string) => (window.api.web ? undefined : k)
const newItems = (): (Item | null)[] => [
  ['New canvas', () => run('new-canvas'), newKey('N'), <KindIcon kind="canvas" size={15} />],
  ['New Markdown document', () => run('new-markdown'), newKey('Shift+M'), <KindIcon kind="markdown" size={15} />],
  ['New HTML document', () => run('new-html'), newKey('Shift+H'), <KindIcon kind="html" size={15} />],
  null,
  ['Open…', () => void openDialog(), 'O', <FolderOpen size={15} />]
]
function exportItems(): Item[] {
  const d = activeDoc()
  const what = d?.kind !== 'canvas' ? '' : d.board.get().selection.length ? 'selection ' : 'board '
  return (['pdf', 'png', 'svg', 'html'] as const).map((f) => [`Export ${what}as ${f.toUpperCase()}`, () => void exportDoc(f), f === 'pdf' ? 'Shift+E' : undefined])
}

const THEME_ICONS = { system: Monitor, light: Sun, dark: Moon }
const themeItems = (): Item[] => THEMES.map((t) => {
  const Icon = THEME_ICONS[t]
  return [t[0].toUpperCase() + t.slice(1), () => setTheme(t), undefined, <Icon size={15} />, useTheme.getState().theme === t]
})

function Tabs({ docs, active }: { docs: Doc[]; active: string | null }) {
  const list = useRef<HTMLDivElement>(null)
  const name = docs.find((d) => d.id === active)?.name
  const selected = () => list.current?.querySelector<HTMLElement>('[aria-selected=true]')
  /** Marks the edges that have more tabs behind them, so CSS can fade them. */
  const markEdges = () => {
    const el = list.current!
    el.toggleAttribute('data-more-start', el.scrollLeft > 1)
    el.toggleAttribute('data-more-end', el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
  }
  useLayoutEffect(() => {
    const reveal = () => { selected()?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); markEdges() }
    reveal()
    const ro = new ResizeObserver(reveal)
    ro.observe(list.current!)
    return () => ro.disconnect()
  }, [active, name, docs.length])
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return
    const go = (n: number) => {
      const next = (n + docs.length) % docs.length
      activate(docs[next].id)
      list.current!.querySelectorAll<HTMLElement>('[role=tab]')[next].focus()
    }
    if (e.key === 'ArrowRight') go(i + 1)
    else if (e.key === 'ArrowLeft') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Enter' || e.key === ' ') goTo(docs[i].id)
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      void closeDoc(docs[i].id).then(() => setTimeout(() => (selected() ?? document.querySelector<HTMLElement>('.home button'))?.focus()))
    } else return
    e.preventDefault()
  }
  return (
    <div role="tablist" aria-label="Open documents" ref={list} onScroll={markEdges} onWheel={(e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY }}>
      {docs.map((d, i) => (
          <div
            key={d.id} id={`tab-${d.id}`} role="tab" tabIndex={d.id === active ? 0 : -1} aria-selected={d.id === active} aria-controls={`panel-${d.id}`} aria-keyshortcuts="Delete" title={d.path ?? d.name}
            // A clicked tab does not keep focus, or Delete meant for the board would close the document.
            onMouseDown={(e: MouseEvent) => { e.preventDefault(); dropFocus() }}
            onClick={() => goTo(d.id)} onKeyDown={(e) => onKeyDown(e, i)} onAuxClick={(e) => { if (e.button === 1) void closeDoc(d.id) }}
          >
            <KindIcon kind={d.kind} /><span>{d.name}</span>
            {d.dirty && <b role="img" aria-label="Unsaved changes" />}
            <button tabIndex={-1} title="Close" aria-label={`Close ${d.name}`} onClick={(e) => { e.stopPropagation(); void closeDoc(d.id) }}><X size={13} /></button>
          </div>
      ))}
    </div>
  )
}

/** Contains a rendering failure. Documents live in the store, so nothing typed or drawn is lost with the view. */
class Boundary extends Component<{ what: string; onSave?: () => void; children: ReactNode }, { error: string | null }> {
  state = { error: null }
  static getDerivedStateFromError(e: unknown) { return { error: e instanceof Error ? e.message : String(e) } }
  render() {
    const { what, onSave, children } = this.props
    if (this.state.error === null) return children
    return (
      <div className="crash" role="alert">
        <h2>{what} could not be displayed</h2>
        <p>Your work is still in memory. {onSave ? 'Save a copy to be safe, then try again.' : 'Try again, or save from the File menu.'}</p>
        <code>{this.state.error}</code>
        <div>
          <button className="primary" onClick={() => this.setState({ error: null })}>Try again</button>
          {onSave && <button className="button" onClick={onSave}>Save a copy…</button>}
        </div>
      </div>
    )
  }
}

const filesOf = (e: DragEvent) => [...e.dataTransfer.files]

const SIDEBAR = { min: 160, max: 480, start: 220 }

/** Left column with the files. Takes no space while its content renders nothing. */
function Sidebar({ children }: { children?: ReactNode }) {
  const collapsed = useWorkspace((s) => s.collapsed)
  const [width, setWidth] = useState(() => Number(localStorage.getItem('sidebar-width')) || SIDEBAR.start)
  const ref = useRef<HTMLDivElement>(null)
  const resize = (next: number) => {
    setWidth(next)
    localStorage.setItem('sidebar-width', String(next))
  }
  return (
    // Keys pressed in the sidebar must not reach the board's single-key shortcuts.
    <div className="sidebar" hidden={collapsed} ref={ref} style={{ width }} onKeyDown={(e) => { if (!e.metaKey && !e.ctrlKey) e.stopPropagation() }}>
      <div className="sidebar-body">{children}</div>
      <PanelEdge className="sidebar-edge" label="Sidebar width" panel="left" width={width} limits={SIDEBAR} measure={() => ref.current!.offsetWidth} onResize={resize} onFold={(folded) => { if (useWorkspace.getState().collapsed !== folded) toggleSidebar() }} />
    </div>
  )
}

/** What only the web version has. It is handed in, so that none of it is in the desktop app. */
export interface Cloud {
  /** The workspaces and the account, first in the top bar. */
  menu: ReactNode
  /** The button that makes a link to the open document. */
  share: (path: string | null) => ReactNode
  openShare: (path: string) => void
  /** Opens the people of the workspace. Only for those who may invite someone. */
  invite?: () => void
}

function Shell({ cloud }: { cloud: Cloud | null }) {
  const { docs, active, toast, busy } = useDocs()
  const message = busy ?? toast?.text
  const toasts = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLElement>(null)
  // Messages sit above the canvas toolbar however many rows that takes, or near the bottom without one.
  useLayoutEffect(() => {
    if (!message) return
    const bar = document.querySelector('main > section:not([hidden]) .toolbar')
    const place = () => {
      const r = bar?.getBoundingClientRect(), { style } = toasts.current!
      style.bottom = `${r ? window.innerHeight - r.top + 12 : 24}px`
      style.left = r ? `${r.left + r.width / 2}px` : '50%'
    }
    place()
    // Watches the toolbar too: it can wrap to another row after the window has already changed size.
    const ro = new ResizeObserver(place)
    if (bar) ro.observe(bar)
    ro.observe(area.current!)
    return () => ro.disconnect()
  }, [message, active])
  const shown = useTheme((s) => s.shown)
  const mcp = useMcp(), sync = useSync(), { web } = window.api
  // Someone who only reads a workspace has nothing to make in it.
  const makes = !web || canEdit(web.workspace.role)
  const recent = useRecent((s) => s.files)
  const collapsed = useWorkspace((s) => s.collapsed)
  const layers = usePanels((s) => visible(s).layers), properties = usePanels((s) => visible(s).properties)
  const board = docs.find((d) => d.id === active)?.kind === 'canvas'
  // Panels that open slide in. Not when the app starts or another tab brings its own.
  const were = useRef({ collapsed, layers, properties })
  useLayoutEffect(() => {
    const before = were.current, { dataset } = document.documentElement
    were.current = { collapsed, layers, properties }
    const opened = before.collapsed && !collapsed ? 'files' : !before.layers && layers ? 'layers' : !before.properties && properties ? 'properties' : null
    if (!opened) return
    dataset.opening = opened
    const timer = setTimeout(() => { delete dataset.opening }, 220)
    return () => { clearTimeout(timer); delete dataset.opening }
  }, [collapsed, layers, properties])
  const fold = (name: string, on: boolean, Icon: typeof Plus, toggle: () => void, disabled = false) => (
    <button className="panel-toggle" disabled={disabled} data-on={on} aria-label={`${on ? 'Hide' : 'Show'} ${name}`} title={`${on ? 'Hide' : 'Show'} ${name}`} onClick={toggle}><Icon size={16} /></button>
  )
  // The sidebar takes room from the document area, so its own width decides the compact layout, not the window's.
  useLayoutEffect(() => {
    const el = area.current!
    const measure = () => { el.dataset.size = el.clientWidth <= 700 ? 'small' : 'large'; usePanels.setState({ area: el.clientWidth }) }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return (
    <div
      className="app" data-platform={web ? 'web' : mac ? 'mac' : 'other'}
      onDragOver={(e) => e.preventDefault()}
      onDropCapture={(e) => {
        // Runs before the code editor, which would insert the file's text into the open document.
        const files = filesOf(e).filter((f) => kindFromName(f.name))
        if (!files.length || (e.target as Element).closest('.canvas')) return
        e.preventDefault()
        e.stopPropagation()
        void openDropped(files)
      }}
      onDrop={(e) => {
        if (e.defaultPrevented) return
        e.preventDefault()
        const [f] = filesOf(e)
        if (f) notify(`${f.name} can’t be opened. Use Markdown, HTML or .board files.`, true)
      }}
    >
      {/* Keys pressed here belong to the focused control, not to the board's single-key shortcuts.
          Tauri drags the window only from elements that carry the attribute themselves, so tabs and menus stay clickable. */}
      <nav className="tabs" aria-label="Documents" data-tauri-drag-region="" onKeyDown={(e) => { if (!e.metaKey && !e.ctrlKey) e.stopPropagation() }}>
        {cloud?.menu}
        {fold('sidebar', !collapsed, PanelLeft, toggleSidebar)}
        {/* On the side it opens on, and always there, so that tabs stay where they are. */}
        {docs.length > 0 && fold('pages', layers, Layers, () => run('toggle-layers'), !board)}
        {docs.length > 0 && <Tabs docs={docs} active={active} />}
        {makes && <Menu label="New document" icon={Plus} items={newItems} />}
        <div className="drag" data-tauri-drag-region="" />
        <Presence />
        {board && fold('properties', properties, SlidersHorizontal, () => run('toggle-properties'))}
        {window.api.sync && <SyncButton status={sync.status} onOpen={() => useSync.setState({ open: true })} />}
        {!web && <McpButton state={!mcp.status?.enabled ? 'off' : mcp.status.error ? 'error' : 'on'} onOpen={() => run('mcp-settings')} />}
        <Menu label="Theme" icon={shown === 'dark' ? Moon : Sun} items={themeItems} />
        {active && makes && cloud?.share(docs.find((d) => d.id === active)?.path ?? null)}
        {active && <Menu label="Export" icon={Download} disabled={!!busy} items={exportItems} wide />}
      </nav>
      <div className="workbench">
        <Sidebar><Workspace onShare={cloud?.openShare} onInvite={cloud?.invite} /></Sidebar>
        <main ref={area}>
          {docs.map((d) => (
            <section key={d.id} data-doc={d.id} id={`panel-${d.id}`} role="tabpanel" aria-labelledby={`tab-${d.id}`} hidden={d.id !== active}>
              <Boundary what={d.name} onSave={() => void saveDoc(d.id, true)}>
                {d.kind === 'canvas' ? <CanvasView board={d.board} active={d.id === active} /> : <DocumentEditor id={d.id} kind={d.kind} text={d.text} path={d.path} onChange={(t) => setText(d.id, t)}><span className="grow" /></DocumentEditor>}
              </Boundary>
            </section>
          ))}
          {!docs.length && (
            <div className="home">
              <h1><Mark size={24} />{makes ? 'What are you making?' : web!.workspace.name}</h1>
              {makes && <StartTiles kinds={KINDS.map(([kind, title, text, shortcut]) => [kind, title, text, web ? '' : keys(shortcut)])} onPick={(kind) => run(`new-${kind}`)} />}
              <RecentFiles files={recent} onOpen={(path) => void openRecent(path)}>
                <button className="button open" onClick={() => void openDialog()}><FolderOpen size={15} /> Open a file</button>
              </RecentFiles>
            </div>
          )}
        </main>
      </div>
      {mcp.open && <McpSettings onClose={() => useMcp.setState({ open: false })} />}
      {sync.open && <Sync status={sync.status} onStatus={(status) => useSync.setState({ status })} onClose={() => useSync.setState({ open: false })} />}
      {!web && <McpApproval />}
      <Tooltip />
      {/* Always present, so screen readers announce messages as they appear. */}
      <div className="toasts" role="status" ref={toasts}>
        {message && (
          <div className={`toast ${!busy && toast?.error ? 'error' : ''}`}>
            <span>{message}</span>
            {!busy && <button aria-label="Dismiss" title="Dismiss" onMouseDown={(e) => e.preventDefault()} onClick={() => useDocs.setState({ toast: null })}><X size={14} /></button>}
          </div>
        )}
      </div>
    </div>
  )
}

/** Commands and the close prompt are wired outside the boundary, so saving works even if the shell fails to draw. */
export function App({ cloud }: { cloud: Cloud | null }) {
  useEffect(() => {
    const off = [window.api.onCommand(run), window.api.onOpenFile(openFile), window.api.onCloseRequest(() => void closeAll())]
    const { sync, web } = window.api
    if (!web) {
      off.push(window.api.onMcpStatus((status) => useMcp.setState({ status })))
      window.api.mcpStatus().then((status) => useMcp.setState({ status }), () => {})
    }
    if (sync) {
      off.push(sync.onStatus((status) => useSync.setState({ status })))
      sync.status().then((status) => useSync.setState({ status }), () => {})
    }
    void loadRecent()
    void window.api.ready().then((files) => files.forEach(openFile))
    // In a browser these keys belong to the browser's own tabs.
    if (!web) window.addEventListener('keydown', switchTab, true)
    return () => { off.forEach((f) => f()); window.removeEventListener('keydown', switchTab, true) }
  }, [])
  const title = useDocs((s) => s.docs.find((d) => d.id === s.active)?.name ?? APP_NAME)
  useEffect(() => { document.title = title }, [title])
  return <Boundary what="The window"><Shell cloud={cloud} /></Boundary>
}
