import { ChevronRight, CodeXml, Ellipsis, File, FilePlus, FileText, Folder, FolderOpen, FolderPlus, Image, UserPlus } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { APP_NAME, type Entry } from '../../../shared/api'
import { canEdit } from '../../../shared/cloud'
import { activeDoc, toast, useDocs } from '../lib/docs'
import {
  attempt, changeLibrary, confirmAndTrash, createEntry, expand, moveEntry, openEntry, openLibrary, parentOf, reason, rebase, refresh, renameEntry,
  select, startWorkspace, useWorkspace, type NewKind
} from '../lib/workspace'
import { Mark } from './Art'
import { BoardIcon } from './icons'
import './workspace.css'

const ROW = 28
const ICONS = { folder: Folder, canvas: BoardIcon, markdown: FileText, html: CodeXml, other: File }
const NEW: [NewKind, string, string][] = [['canvas', 'New canvas', '.board'], ['markdown', 'New Markdown document', '.md'], ['html', 'New HTML document', '.html'], ['folder', 'New folder', '']]
const DOCUMENT = /\.(md|markdown|html?|board)$/i
const EMBEDS = /\.(md|markdown|html?|png|jpe?g|gif|webp|svg|avif)$/i
const mac = navigator.platform.startsWith('Mac')

interface Row { entry: Entry | null; path: string; level: number; pos: number; size: number }
interface MenuItem { label: string; run: () => unknown; disabled?: boolean; danger?: boolean }
interface MenuState { x: number; y: number; items: (MenuItem | null)[] }
interface Drag { entry: Entry; x: number; y: number; to: string | null; canvas: boolean }

/** The open canvas, if there is one to drop on. */
const canvasElement = () => document.querySelector('main > section:not([hidden]) .canvas')

function Popup({ x, y, items, onClose }: MenuState & { onClose: (refocus: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!, box = el.getBoundingClientRect()
    el.style.left = `${Math.max(4, Math.min(x, innerWidth - box.width - 4))}px`
    el.style.top = `${Math.max(4, Math.min(y, innerHeight - box.height - 4))}px`
    el.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
  }, [x, y])
  useEffect(() => {
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(false) }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('blur', close)
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('blur', close) }
  }, [onClose])
  const keys = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); return onClose(true) }
    const all = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')], i = all.indexOf(document.activeElement as HTMLElement)
    const to = { ArrowDown: (i + 1) % all.length, ArrowUp: (i - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key]
    if (to !== undefined) { e.preventDefault(); all[to].focus() }
  }
  return (
    <div className="popup workspace-menu" role="menu" ref={ref} onKeyDown={keys} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}>
      {items.map((m, i) => (m ? <button key={i} role="menuitem" tabIndex={-1} className={m.danger ? 'danger' : undefined} disabled={m.disabled} onPointerMove={(e) => e.currentTarget.focus()} onClick={() => { onClose(true); void m.run() }}>{m.label}</button> : <hr key={i} />))}
    </div>
  )
}

/** Types a name in place. `submit` rejects with the reason a name can't be used, which stays on screen until it is fixed. */
function NameInput({ value, label, submit, done }: { value: string; label: string; submit: (name: string) => Promise<unknown>; done: (refocus: boolean) => void }) {
  const [error, setError] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  const state = useRef<'typing' | 'saving' | 'closed'>('typing')
  useEffect(() => {
    const el = ref.current!, dot = DOCUMENT.exec(value)?.index
    el.focus()
    el.setSelectionRange(0, dot ?? value.length)
  }, [value])
  const finish = async (refocus: boolean) => {
    if (state.current !== 'typing') return
    const name = ref.current!.value.trim()
    if (!name || name === value) { state.current = 'closed'; return done(refocus) }
    state.current = 'saving'
    try {
      await submit(name)
      state.current = 'closed'
      done(refocus)
    } catch (e) {
      state.current = 'typing'
      // Clicking elsewhere gives up instead of trapping the focus.
      if (refocus) setError(reason(e))
      else { state.current = 'closed'; done(false); toast(reason(e), true) }
    }
  }
  return (
    <span className="workspace-name">
      <input
        ref={ref} defaultValue={value} aria-label={label} aria-invalid={!!error} spellCheck={false} autoComplete="off"
        onInput={() => setError('')} onBlur={() => void finish(false)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') { e.preventDefault(); void finish(true) }
          if (e.key === 'Escape') { state.current = 'closed'; done(true) }
        }}
      />
      {error && <span className="workspace-name-error" role="alert">{error}</span>}
    </span>
  )
}

/** `onShare` makes a link to a document, which only the web version can. */
export function Workspace({ onShare, onInvite }: { onShare?: (path: string) => void; onInvite?: () => void }) {
  const { root, dirs, expanded, selected, cut, edit, error, collapsed } = useWorkspace()
  const openPath = useDocs((s) => s.docs.find((d) => d.id === s.active)?.path)
  const tree = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 600 })
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const press = useRef<{ entry: Entry; x: number; y: number; id: number } | null>(null)
  const dragged = useRef(false)
  const typed = useRef({ text: '', at: 0 })

  useEffect(startWorkspace, [])

  const rows = useMemo(() => {
    const out: Row[] = []
    const walk = (dir: string, level: number) => {
      const list = dirs[dir] ?? [], draft = edit && 'parent' in edit && edit.parent === dir ? 1 : 0, size = list.length + draft
      if (draft) out.push({ entry: null, path: dir, level, pos: 1, size })
      list.forEach((entry, i) => {
        out.push({ entry, path: entry.path, level, pos: i + 1 + draft, size })
        if (entry.kind === 'folder' && expanded.has(entry.path)) walk(entry.path, level + 1)
      })
    }
    if (root) walk(root.path, 1)
    return out
  }, [root, dirs, expanded, edit])

  const current = rows.findIndex((r) => r.entry && r.path === selected)
  const editing = edit ? rows.findIndex((r) => ('path' in edit ? r.entry && r.path === edit.path : !r.entry)) : -1
  const shown = !!root && !collapsed && !error

  useLayoutEffect(() => {
    const el = tree.current
    if (!el) return
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight })
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [shown])

  // Only what the user is working on scrolls into view; a refresh that shifts rows does not.
  const target = editing >= 0 ? editing : current
  useLayoutEffect(() => {
    const el = tree.current
    if (!el || target < 0) return
    const top = target * ROW
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, edit, shown])

  // Escape gives up a drag. The canvas must not see the key.
  useEffect(() => {
    if (!drag) return
    const stop = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); press.current = null; setDrag(null) } }
    window.addEventListener('keydown', stop, true)
    return () => window.removeEventListener('keydown', stop, true)
  }, [drag])

  // Resting on a closed folder opens it, and the edges scroll.
  const over = drag?.to
  useEffect(() => {
    if (!over || over === useWorkspace.getState().root?.path || useWorkspace.getState().expanded.has(over)) return
    const timer = setTimeout(() => void expand(over, true), 700)
    return () => clearTimeout(timer)
  }, [over])
  const edge = drag?.to && tree.current ? (drag.y < tree.current.getBoundingClientRect().top + 20 ? -1 : drag.y > tree.current.getBoundingClientRect().bottom - 20 ? 1 : 0) : 0
  useEffect(() => {
    if (!edge) return
    const timer = setInterval(() => tree.current?.scrollBy(0, edge * 8), 16)
    return () => clearInterval(timer)
  }, [edge])

  // On the web the library is a workspace of several people: it has no folder on this computer, and some only read it.
  const { web } = window.api, changes = !web || canEdit(web.workspace.role), what = web ? 'Workspace' : 'Library'
  if (collapsed) return null
  if (!root || error) return (
    <aside className="workspace" aria-label={what}>
      <header className="workspace-head"><h2 title={root?.path ?? APP_NAME} aria-label={root?.name ?? APP_NAME}><Mark /></h2></header>
      {error && (
        <div className="workspace-state" role="alert">
          <strong>{web ? 'This workspace' : 'Your library'} can’t be shown</strong>
          <p>{error}</p>
          <div className="actions"><button className="button" onClick={() => void openLibrary()}>Try again</button>{!web && <button className="button" onClick={() => void attempt(changeLibrary())}>Change folder…</button>}</div>
        </div>
      )}
    </aside>
  )

  const setEdit = (edit: ReturnType<typeof useWorkspace.getState>['edit']) => useWorkspace.setState({ edit })
  const focusTree = () => tree.current?.focus({ preventScroll: true })
  const closeEdit = (refocus: boolean) => { setEdit(null); if (refocus) focusTree() }
  const closeMenu = (refocus: boolean) => { setMenu(null); if (refocus) focusTree() }
  /** Where new and pasted things go: the folder itself, or the folder a file is in. */
  const folderOf = (e: Entry | null) => (!e ? root.path : e.kind === 'folder' ? e.path : parentOf(e.path))

  const startNew = async (kind: NewKind, parent: string) => {
    if (parent !== root.path) await expand(parent, true)
    setEdit({ parent, kind })
  }
  const create = (kind: NewKind, parent: string) => (name: string) => {
    const end = NEW.find(([k]) => k === kind)![2]
    const has = kind === 'html' ? /\.html?$/i : kind === 'markdown' ? /\.(md|markdown)$/i : /\.board$/i
    return createEntry(parent, kind === 'folder' || has.test(name) ? name : name + end, kind === 'folder')
  }
  /** A document keeps its ending when only the name was typed. */
  const rename = (e: Entry) => (name: string) => renameEntry(e.path, e.kind !== 'folder' && DOCUMENT.test(e.name) && !DOCUMENT.test(name) ? name + DOCUMENT.exec(e.name)![0] : name)
  const move = (path: string, to: string) => attempt(moveEntry(path, to))
  const paste = (e: Entry | null) => cut && move(cut, folderOf(e))
  const activateRow = (e: Entry) => {
    if (e.kind === 'folder') void expand(e.path)
    else if (e.kind !== 'other') void attempt(openEntry(e.path))
  }
  const addToCanvas = (e: Entry) => {
    const b = canvasElement()!.getBoundingClientRect()
    return attempt(window.api.dropEntry(e.path, b.left + b.width / 2, b.top + b.height / 2))
  }

  const actions = (e: Entry | null): (MenuItem | null)[] => {
    const groups: MenuItem[][] = [
      [
        ...(e && e.kind !== 'folder' && e.kind !== 'other' ? [{ label: 'Open', run: () => activateRow(e) }, ...(onShare && changes ? [{ label: 'Share…', run: () => onShare(e.path) }] : [])] : []),
        ...(e && EMBEDS.test(e.name) && e.kind !== 'folder' && activeDoc()?.kind === 'canvas' && changes ? [{ label: 'Add to canvas', run: () => addToCanvas(e) }] : []),
        ...((e && e.kind !== 'folder') || !changes ? [] : NEW.map(([kind, label]) => ({ label, run: () => startNew(kind, folderOf(e)) })))
      ],
      [
        ...(e && changes ? [{ label: 'Rename', run: () => setEdit({ path: e.path }) }, { label: 'Cut', run: () => useWorkspace.setState({ cut: e.path }) }] : []),
        ...(changes ? [{ label: 'Paste', run: () => paste(e), disabled: !cut }] : []),
        ...(web ? [] : [{ label: mac ? 'Reveal in Finder' : 'Show in file manager', run: () => attempt(window.api.revealEntry(e?.path ?? root.path)) }])
      ],
      e ? (changes ? [{ label: 'Move to trash', run: () => attempt(confirmAndTrash(e)), danger: true }] : [])
        : [{ label: 'Refresh', run: () => refresh() }, ...(web ? [] : [{ label: 'Change folder…', run: () => attempt(changeLibrary()) }, ...(root.isDefault ? [] : [{ label: 'Use default folder', run: () => attempt(changeLibrary(true)) }])])]
    ]
    return groups.filter((g) => g.length).flatMap((g, i) => (i ? [null, ...g] : g))
  }
  const below = (el: Element, items: MenuState['items']) => { const b = el.getBoundingClientRect(); setMenu({ x: b.left, y: b.bottom + 4, items }) }
  const rowElement = (i: number) => tree.current?.querySelector(`#workspace-row-${i}`)

  const keys = (e: KeyboardEvent) => {
    // The canvas listens on the window, and these keys are not meant for it.
    const mod = e.metaKey || e.ctrlKey, row = rows[current], entry = row?.entry ?? null, k = e.key
    const run = (fn: () => unknown) => { e.preventDefault(); e.stopPropagation(); void fn() }
    const go = (i: number) => run(() => { const r = rows[Math.max(0, Math.min(rows.length - 1, i))]; if (r?.entry) select(r.path) })
    // Keys that change something do nothing for someone who only reads.
    if (!changes && (k === 'Backspace' || k === 'Delete' || k === 'F2' || (mod && /^[xv]$/i.test(k)))) return run(() => {})
    if (mod && k === 'Backspace') return run(() => entry && attempt(confirmAndTrash(entry)))
    if (mod && k.toLowerCase() === 'x') return run(() => entry && useWorkspace.setState({ cut: entry.path }))
    if (mod && k.toLowerCase() === 'v') return run(() => paste(entry))
    if (mod || e.altKey) return e.stopPropagation()
    if (k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) return run(() => below(rowElement(current) ?? tree.current!, actions(entry)))
    if (k === 'ArrowDown') return go(current + 1)
    if (k === 'ArrowUp') return go(current < 0 ? rows.length - 1 : current - 1)
    if (k === 'Home') return go(0)
    if (k === 'End') return go(rows.length - 1)
    const page = Math.max(1, Math.floor(view.height / ROW) - 1)
    if (k === 'PageDown') return go(current + page)
    if (k === 'PageUp') return go(current - page)
    if (k === 'ArrowRight') return run(() => { if (entry?.kind !== 'folder') return; if (!expanded.has(entry.path)) return expand(entry.path, true); if (rows[current + 1]?.level > row.level) select(rows[current + 1].path) })
    if (k === 'ArrowLeft') return run(() => { if (!entry) return; if (entry.kind === 'folder' && expanded.has(entry.path)) return expand(entry.path, false); if (row.level > 1) select(parentOf(entry.path)) })
    if (k === 'F2') return run(() => entry && setEdit({ path: entry.path }))
    if (k === 'Delete') return run(() => entry && attempt(confirmAndTrash(entry)))
    if (k === 'Escape') return run(() => useWorkspace.setState({ cut: null }))
    const typing = e.timeStamp - typed.current.at < 700
    if (k === 'Enter' || (k === ' ' && !typing)) return run(() => entry && activateRow(entry))
    if (k.length !== 1) return
    run(() => {
      const text = (typing ? typed.current.text : '') + k.toLowerCase()
      typed.current = { text, at: e.timeStamp }
      // Another letter narrows the match, while a new search starts below the current row.
      const from = text.length > 1 ? Math.max(0, current) : current + 1
      const found = rows.map((_, i) => (from + i) % rows.length).find((i) => rows[i].entry?.name.toLowerCase().startsWith(text))
      if (found !== undefined) select(rows[found].path)
    })
  }

  /** Works from coordinates, because the pointer is captured while dragging. */
  const dropAt = (entry: Entry, x: number, y: number): Pick<Drag, 'to' | 'canvas'> => {
    const el = document.elementFromPoint(x, y)
    // A board dropped on a canvas opens in a tab, like any other dropped file it can't embed.
    if (!el || !tree.current?.contains(el)) return { to: null, canvas: !!el?.closest('.canvas') && (entry.kind === 'canvas' || (entry.kind !== 'folder' && EMBEDS.test(entry.name))) }
    const hit = el.closest<HTMLElement>('[role=treeitem]'), to = folderOf(hit ? (rows[Number(hit.dataset.index)]?.entry ?? null) : null)
    return { to: to === parentOf(entry.path) || rebase(to, entry.path, '') !== null ? null : to, canvas: false }
  }
  const pointerMove = (e: PointerEvent) => {
    const p = press.current
    if (!p || p.id !== e.pointerId || (!dragged.current && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5)) return
    if (!dragged.current) {
      // Captured, so previews in frames can't swallow the pointer.
      tree.current!.setPointerCapture(e.pointerId)
      dragged.current = true
      select(p.entry.path)
    }
    setDrag({ entry: p.entry, x: e.clientX, y: e.clientY, ...dropAt(p.entry, e.clientX, e.clientY) })
  }
  const pointerUp = (e: PointerEvent) => {
    const p = press.current
    press.current = null
    if (!p || !dragged.current) return
    setDrag(null)
    // The click that ends a drag comes right after this and must not open the row.
    setTimeout(() => { dragged.current = false })
    const { to, canvas } = dropAt(p.entry, e.clientX, e.clientY)
    if (to) void move(p.entry.path, to)
    else if (canvas) void attempt(window.api.dropEntry(p.entry.path, e.clientX, e.clientY))
  }

  const first = Math.max(0, Math.floor(view.top / ROW) - 8), last = Math.ceil((view.top + view.height) / ROW) + 8
  // The focused and edited rows stay in the page even when scrolled away, or they would lose the focus.
  const visible = rows.map((r, i) => [r, i] as const).filter(([, i]) => (i >= first && i < last) || i === current || i === editing)

  return (
    <aside className="workspace" aria-label={what}>
      <header className="workspace-head">
        <h2 title={root.path} aria-label={root.name}><Mark /></h2>
        {changes && <><button aria-label="New file" title="New file" aria-haspopup="menu" onClick={(e) => below(e.currentTarget, NEW.filter(([kind]) => kind !== 'folder').map(([kind, label]) => ({ label, run: () => startNew(kind, folderOf(rows[current]?.entry ?? null)) })))}><FilePlus size={15} /></button>
        <button aria-label="New folder" title="New folder" onClick={() => void startNew('folder', folderOf(rows[current]?.entry ?? null))}><FolderPlus size={15} /></button></>}
        <button aria-label={`${what} actions`} title={`${what} actions`} aria-haspopup="menu" onClick={(e) => below(e.currentTarget, actions(null))}><Ellipsis size={15} /></button>
      </header>
      <div
        className={`workspace-tree ${drag?.to === root.path ? 'is-drop-target' : ''}`} role="tree" aria-label={root.name} aria-busy={!dirs[root.path]} tabIndex={0} ref={tree}
        // The empty part stands for the library itself, so what is made next goes there.
        onClick={(e) => { if (!dragged.current && !(e.target as Element).closest('[role=treeitem]')) select(null) }}
        aria-activedescendant={current >= 0 ? `workspace-row-${current}` : undefined}
        onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
        onKeyDown={keys}
        onFocus={(e) => { if (e.target === tree.current && current < 0 && rows[0]?.entry && tree.current.matches(':focus-visible')) select(rows[0].path) }}
        onCopy={(e) => e.stopPropagation()} onCut={(e) => e.stopPropagation()} onPaste={(e) => e.stopPropagation()}
        onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={() => { press.current = null; setDrag(null) }}
        onContextMenu={(e) => {
          e.preventDefault()
          const hit = (e.target as Element).closest<HTMLElement>('[role=treeitem]'), entry = hit ? (rows[Number(hit.dataset.index)]?.entry ?? null) : null
          if (entry) select(entry.path)
          setMenu({ x: e.clientX, y: e.clientY, items: actions(entry) })
        }}
      >
        <div className="workspace-rows" role="none" style={{ height: rows.length * ROW }}>
          {visible.map(([{ entry, path, level, pos, size }, i]) => {
            const kind = entry?.kind ?? (edit && 'kind' in edit ? edit.kind : 'other'), open = kind === 'folder' && !!entry && expanded.has(path)
            const picture = kind === 'other' && EMBEDS.test(path)
            const Icon = open ? FolderOpen : picture ? Image : ICONS[kind]
            return (
              <div
                key={entry ? path : 'new'} id={`workspace-row-${i}`} data-index={i} role="treeitem" aria-label={entry?.name ?? 'New'} aria-level={level} aria-posinset={pos} aria-setsize={size}
                aria-selected={i === current} aria-expanded={kind === 'folder' && entry ? open : undefined} aria-busy={(open && !dirs[path]) || undefined} aria-current={(!!entry && path === openPath) || undefined} data-kind={kind}
                className={`workspace-row ${kind === 'other' ? 'is-unsupported' : ''} ${path === cut && entry ? 'is-cut' : ''} ${entry && drag?.to === path ? 'is-drop-target' : ''}`}
                title={!entry ? undefined : picture ? `${entry.name}\nDrag it onto a canvas to add it` : kind === 'other' ? `${entry.name}\n${APP_NAME} can’t open this kind of file` : entry.name}
                style={{ top: i * ROW, height: ROW, paddingLeft: 4 + (level - 1) * 12, '--depth': level - 1 } as CSSProperties}
                onPointerDown={(e) => { dragged.current = false; if (entry && changes && e.button === 0 && i !== editing) press.current = { entry, x: e.clientX, y: e.clientY, id: e.pointerId } }}
                onClick={() => { if (!entry || dragged.current || i === editing) return; select(path); activateRow(entry) }}
              >
                <ChevronRight className="workspace-twist" size={13} visibility={kind === 'folder' ? undefined : 'hidden'} /><Icon className={`icon kind-${kind}`} size={14} />
                {i !== editing ? <span className="workspace-label">{entry!.name}</span>
                  : entry ? <NameInput value={entry.name} label={`New name for ${entry.name}`} submit={rename(entry)} done={closeEdit} />
                  : <NameInput value="" label={`${NEW.find(([k]) => k === kind)![1]} name`} submit={create(kind as NewKind, path)} done={closeEdit} />}
              </div>
            )
          })}
        </div>
        {!rows.length && (dirs[root.path]
          ? <div className="workspace-state"><strong>Nothing here yet</strong><p>{!web ? 'Everything you make is saved in this folder.' : changes ? `Everything you make is saved here, for everyone in ${root.name}.` : 'Documents show up here once someone adds them.'}</p>{onInvite && <div className="actions"><button className="button" onClick={onInvite}><UserPlus size={14} />Invite people…</button></div>}</div>
          : <p className="workspace-loading">Loading…</p>)}
      </div>
      {drag && <div className={`workspace-ghost ${drag.to || drag.canvas ? '' : 'is-refused'}`} style={{ left: drag.x + 12, top: drag.y + 8 }}>{drag.entry.name}</div>}
      {menu && <Popup {...menu} onClose={closeMenu} />}
    </aside>
  )
}
