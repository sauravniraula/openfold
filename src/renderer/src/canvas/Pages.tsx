import { CopyPlus, PenLine, Plus, Search, Trash2 } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from '../lib/docs'
import { foldSection, usePanels } from '../lib/panels'
import type { Board, BoardState } from './board'
import { isMenuKey, MenuItems, PopupMenu, type MenuSpot } from './ContextMenu'
import { Layers, SectionTitle, useRowDrag } from './Layers'
import { MAX_PAGES } from './model'
import { finishPen } from './pen'
import { byPointer, panelInput, sameState } from './Toolbar'

/** Row height and the space above the first row in app.css. */
const ROW = 28, TOP = 1

/** Two sections: the pages of the board, and below them the layers of the page on screen. A board always has a page. */
export function Pages({ board, state, onMenu }: { board: Board; state: BoardState; onMenu: (spot: MenuSpot) => void }) {
  const folded = usePanels((s) => s.folded.layers)
  return (
    <div className="pages" data-layers-folded={folded || undefined}>
      <PageSection board={board} state={state} />
      <Layers board={board} state={state} onMenu={onMenu} />
    </div>
  )
}

/** What is being written or drawn belongs to the page it was started on, so that comes first. */
function finishWork(board: Board) {
  finishPen(board)
  if (board.get().editing) board.set({ editing: null })
}
const pageAt = (t: EventTarget) => (t as Element).closest<HTMLElement>('[data-page]')?.dataset.page

const PageSection = memo(function PageSection({ board, state: { pages, page, readOnly } }: { board: Board; state: BoardState }) {
  const folded = usePanels((s) => s.folded.pages)
  const list = useRef<HTMLUListElement>(null), finder = useRef<HTMLButtonElement>(null)
  /** What to find, or null while the field is closed. */
  const [query, setQuery] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; byKey: boolean } | null>(null)
  const [active, setActive] = useState<string | null>(null)
  /** The page being dragged and the gap between rows it would land in. */
  const [drag, setDrag] = useState<{ id: string; line: number } | null>(null)
  const press = useRef<{ id: string; startY: number; y: number; moved: boolean } | null>(null)
  /** As in the layers: a Control-click on a Mac opens the menu, and its release still counts as a click. */
  const viaMenu = useRef(false)
  const hadFocus = useRef(false), wantFocus = useRef<string | null>(null), renamedByKey = useRef(false)

  const words = query?.trim().toLowerCase(), shown = words ? pages.filter((p) => p.id === renaming || p.name.toLowerCase().includes(words)) : pages
  const current = (shown.find((p) => p.id === active) ?? shown.find((p) => p.id === page) ?? shown[0])?.id
  const rowOf = (id: string) => list.current?.querySelector<HTMLElement>(`[data-page="${CSS.escape(id)}"]`)

  useEffect(() => { if (folded) setQuery(null) }, [folded])
  // The open page is in view, whoever opened it.
  useLayoutEffect(() => {
    const l = list.current, y = rowOf(page)?.offsetTop
    if (l && y !== undefined) l.scrollTop = Math.max(y + ROW + TOP - l.clientHeight, Math.min(y - TOP, l.scrollTop))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, folded])
  useLayoutEffect(() => {
    const id = wantFocus.current ?? (hadFocus.current && document.activeElement === document.body ? current : null), row = id && rowOf(id)
    if (!row) return
    wantFocus.current = null
    row.focus()
  })

  const rename = (id: string, byKey: boolean) => { renamedByKey.current = byKey; setRenaming(id) }
  const onRename = (id: string, name: string | null) => {
    setRenaming(null)
    hadFocus.current = false
    if (renamedByKey.current) wantFocus.current = id
    const next = name?.trim()
    if (next && next !== board.get().pages.find((p) => p.id === id)?.name) board.renamePage(id, next)
  }
  const open = (id: string) => { if (id !== board.get().page) { finishWork(board); board.showPage(id) } }
  const full = () => toast(board.get().pages.length < MAX_PAGES ? 'This board has no room for a copy of that page.' : `A board can have up to ${MAX_PAGES} pages.`, true)
  const add = () => {
    finishWork(board)
    const id = board.addPage()
    if (!id) return full()
    foldSection('pages', false)
    setQuery(null)
    rename(id, !byPointer())
  }
  const duplicate = (id: string, byKey: boolean) => {
    finishWork(board)
    const made = board.duplicatePage(id)
    if (!made) return full()
    if (byKey) wantFocus.current = made
  }
  const remove = (id: string) => {
    const i = shown.findIndex((p) => p.id === id), next = shown[i + 1] ?? shown[i - 1]
    if (id === board.get().page) finishWork(board)
    if (board.removePage(id) && next) setActive(next.id)
  }
  const openMenu = (id: string, x: number, y: number, byKey: boolean) => setMenu({ id, x, y, byKey })

  const onKeyDown = (e: React.KeyboardEvent) => {
    const id = (e.target as HTMLElement).dataset.page, i = shown.findIndex((p) => p.id === id), mod = e.metaKey || e.ctrlKey
    // Not while a name is typed.
    if (!id || i < 0) return
    // Someone who may only look can still go from page to page.
    if (readOnly && (mod || e.altKey || isMenuKey(e) || ['F2', 'Delete', 'Backspace'].includes(e.key))) return
    const go = (to: number) => rowOf(shown[Math.max(0, Math.min(shown.length - 1, to))].id)?.focus()
    if (isMenuKey(e)) { const r = rowOf(id)!.getBoundingClientRect(); openMenu(id, r.left + 24, r.bottom, true) }
    else if (mod) { if (e.key.toLowerCase() !== 'd' || e.shiftKey || e.altKey) return; duplicate(id, true) }
    // As in the layers, Alt moves the row instead.
    else if (e.altKey) { if (!e.key.startsWith('Arrow')) return; if (!words && /Up|Down/.test(e.key)) move(id, i + (e.key === 'ArrowUp' ? -1 : 1)) }
    else if (e.key === 'ArrowUp') go(i - 1)
    else if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(shown.length - 1)
    else if (e.key === 'Enter' || e.key === ' ') open(id)
    else if (e.key === 'F2') rename(id, true)
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(id)
    else if (!e.key.startsWith('Arrow')) return
    // The board would otherwise do the same with what is selected on it.
    e.preventDefault()
    e.stopPropagation()
  }

  const move = (id: string, to: number) => { if (to >= 0 && to < pages.length && pages[to].id !== id) board.movePage(id, to) }
  const lineAt = (y: number) => Math.max(0, Math.min(pages.length, Math.round((y - list.current!.getBoundingClientRect().top + list.current!.scrollTop - TOP) / ROW)))
  const onPointerDown = (e: React.PointerEvent) => {
    viaMenu.current = false
    const id = pageAt(e.target)
    if (readOnly || e.button || e.pointerType === 'touch' || !id || (e.target as Element).closest('input')) return
    press.current = { id, startY: e.clientY, y: e.clientY, moved: false }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current
    // Some of the rows say nothing about a place among all of them.
    if (!p || words) return
    if (!e.buttons) { press.current = null; return }
    p.y = e.clientY
    if (!p.moved) {
      if (Math.abs(p.y - p.startY) < 5) return
      p.moved = true
      // Capturing also stops the release from counting as a click on a row.
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    setDrag({ id: p.id, line: lineAt(p.y) })
  }
  const endDrag = () => { press.current = null; setDrag(null) }
  const onPointerUp = (e: React.PointerEvent) => {
    const p = press.current, from = pages.findIndex((x) => x.id === p?.id)
    if (p?.moved && from >= 0) { const line = lineAt(e.clientY); move(p.id, line > from ? line - 1 : line) }
    endDrag()
  }
  useRowDrag(!!drag, list, { y: () => press.current?.y, cancel: endDrag, scrolled: () => { const p = press.current; if (p) setDrag({ id: p.id, line: lineAt(p.y) }) } })

  const last = pages.length === 1
  return <>
    <section className="page-section" aria-label="Pages" {...panelInput}>
      <header>
        <SectionTitle name="Pages" folded={folded} onFold={(v) => foldSection('pages', v)} />
        {folded && <span className="muted">{pages.find((p) => p.id === page)?.name}</span>}
        {!folded && <button ref={finder} aria-label="Find a page" title="Find a page" aria-pressed={query !== null} onClick={() => setQuery(query === null ? '' : null)}><Search size={15} /></button>}
        {!readOnly && <button aria-label="New page" title="New page" onClick={add}><Plus size={16} /></button>}
      </header>
      {!folded && query !== null && <label className="num"><Search size={14} /><input
        type="text" autoFocus aria-label="Page to find" placeholder="Find a page" spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') { setQuery(null); finder.current?.focus() }
          else if (e.key === 'ArrowDown' && shown.length) rowOf(shown[0].id)?.focus()
          else if (e.key === 'Enter' && words && shown.length) open(shown[0].id)
          else return
          e.preventDefault()
        }}
      /></label>}
      {!folded && (shown.length ? <ul
        ref={list} className="page-list" role="listbox" aria-label="Pages" onKeyDown={onKeyDown}
        onClick={(e) => { const id = pageAt(e.target); if (id && !(e.target as Element).closest('input') && !(viaMenu.current && e.detail)) open(id) }}
        onDoubleClick={(e) => { const id = pageAt(e.target); if (id && !readOnly && !(e.target as Element).closest('input')) rename(id, false) }}
        onContextMenu={(e) => {
          const id = pageAt(e.target)
          if (!id || (e.target as Element).closest('input')) return
          e.preventDefault()
          if (readOnly) return
          press.current = null
          viaMenu.current = true
          openMenu(id, e.clientX, e.clientY, false)
        }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={endDrag}
        onFocus={(e) => { hadFocus.current = true; const id = pageAt(e.target); if (id) setActive(id) }} onBlur={() => { hadFocus.current = false }}
      >
        {shown.map(({ id, name }) => (
          <li key={id} data-page={id} className="page" role="option" aria-selected={id === page} tabIndex={id === current ? 0 : -1} data-menu={menu?.id === id || undefined} style={{ opacity: drag?.id === id ? 0.5 : undefined }}>
            {renaming === id
              ? <input
                  autoFocus defaultValue={name} aria-label="Page name" spellCheck={false} onFocus={(e) => e.target.select()} onBlur={(e) => onRename(id, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') onRename(id, null)
                  }}
                />
              : <span className="name">{name}</span>}
          </li>
        ))}
        {drag && <li role="none" className="page-drop" data-testid="page-drop" style={{ top: drag.line * ROW }} />}
      </ul> : <p className="muted">No page has that name.</p>)}
    </section>
    {menu && <PopupMenu key={`${menu.id},${menu.x},${menu.y}`} x={menu.x} y={menu.y} byKey={menu.byKey} label="Page actions" onClose={() => setMenu(null)}>{(pick) => <MenuItems pick={pick} groups={[
      [
        { label: 'Rename', icon: PenLine, keys: 'F2', run: () => rename(menu.id, menu.byKey) },
        { label: 'Duplicate', icon: CopyPlus, keys: 'Mod+D', run: () => duplicate(menu.id, menu.byKey) }
      ],
      [{ label: 'Delete', icon: Trash2, keys: 'Delete', danger: true, disabled: last, run: () => remove(menu.id) }]
    ]} />}</PopupMenu>}
  </>
}, sameState('pages', 'page', 'readOnly'))
