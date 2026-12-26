import { ChevronDown, ChevronRight, Eye, EyeOff, Component, Diamond, Folder, FolderOpen, FolderPlus, Frame, Image, Lock, LockOpen, Pencil, StickyNote, Type, Ungroup } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Board, BoardState } from './board'
import { roleOf } from './components'
import { isMenuKey, type MenuSpot } from './ContextMenu'
import { unmask } from './mask'
import { elementLabel, type El, type Group } from './model'
import { LINE_ICONS, MASK_ICON, SHAPE_ICONS } from './shape-icons'
import { panelInput, sameState } from './Toolbar'
import { KindIcon } from '../components/icons'
import { foldSection, usePanels } from '../lib/panels'

const TYPE_ICONS = { sticky: StickyNote, text: Type, frame: Frame, draw: Pencil, image: Image }
/** What a row draws in front of its name, as a plain value so rows stay memoized. */
const glyphOf = (e: El): string => (e.type === 'shape' ? e.shape : e.type === 'line' ? e.route ?? (e.startArrow || e.endArrow ? 'arrow' : 'line') : e.type === 'doc' ? e.kind : e.type)
function Glyph({ of, open }: { of: string; open: boolean | null }) {
  if (of === 'markdown' || of === 'html') return <span className="icon"><KindIcon kind={of} /></span>
  if (of === 'component' || of === 'instance') { const Icon = of === 'component' ? Component : Diamond; return <span className="icon" role="img" aria-label={of === 'component' ? 'Main component' : 'Instance'} title={of === 'component' ? 'Main component' : 'Instance'}><Icon /></span> }
  const Icon = open !== null ? (open ? FolderOpen : Folder) : ({ ...SHAPE_ICONS, ...LINE_ICONS, ...TYPE_ICONS } as Record<string, (typeof SHAPE_ICONS)['rect']>)[of]
  return <Icon className="icon" />
}

/** Row height in app.css. */
const ROW = 28
/** Height of the title in app.css. It stays while the rows scroll beneath it. */
const HEAD = 38
const INDENT = 12
/** The list renders in blocks of rows, so scrolling rarely re-renders it. */
const BLOCK = 10

/** An element or a folder in the tree. */
interface Item {
  id: string; label: string; glyph: string; parent: Item | null; depth: number; index: number
  /** Top first. Null for elements. */
  children: Item[] | null
  /** The elements this row stands for: itself, or everything inside the folder. */
  members: string[]
  locked: boolean; hidden: boolean; mask?: boolean
}

function buildTree(elements: El[], groups: Group[]): Item[] {
  const roots: Item[] = [], folders = new Map<string, Item>(), byId = new Map(groups.map((g) => [g.id, g]))
  const add = (item: Omit<Item, 'depth' | 'index'>): Item => {
    const list = item.parent?.children ?? roots
    const full = { ...item, depth: item.parent ? item.parent.depth + 1 : 0, index: list.length }
    list.push(full)
    return full
  }
  // A folder sits where its topmost element is.
  const folder = (id: string | undefined, seen: string[] = []): Item | null => {
    const g = id === undefined || seen.includes(id) ? undefined : byId.get(id)
    if (!g) return null
    let f = folders.get(g.id)
    if (!f) {
      f = add({ id: g.id, label: g.name, glyph: roleOf(groups, g) ?? 'folder', parent: folder(g.parentId, [...seen, g.id]), children: [], members: [], locked: true, hidden: true })
      folders.set(g.id, f)
    }
    return f
  }
  for (let i = elements.length - 1; i >= 0; i--) {
    const e = elements[i], parent = folder(e.groupId)
    add({ id: e.id, label: elementLabel(e), glyph: glyphOf(e), parent, children: null, members: [e.id], locked: !!e.locked, hidden: !!e.hidden, mask: e.mask })
    for (let f = parent; f; f = f.parent) {
      f.members.push(e.id)
      f.locked &&= !!e.locked
      f.hidden &&= !!e.hidden
    }
  }
  return roots
}

function visibleRows(items: Item[], collapsed: Set<string>, out: Item[] = []): Item[] {
  for (const item of items) {
    out.push(item)
    if (item.children && !collapsed.has(item.id)) visibleRows(item.children, collapsed, out)
  }
  return out
}
const isInside = (item: Item | null, ids: Set<string>) => { for (let i = item; i; i = i.parent) if (ids.has(i.id)) return true; return false }

/** Where dragged rows land: under `before` in `parent`, or at its top. `line` is the row gap to mark, or null to mark the folder itself. */
interface Drop { parent: Item | null; before: Item | null; line: number | null }
interface Drag { ids: Set<string>; drop: Drop }

interface RowProps {
  id: string; label: string; glyph: string; depth: number; position: number; siblings: number; open: boolean | null
  on: boolean; locked: boolean; hidden: boolean; mask?: boolean; current: boolean; dragged: boolean; renaming: boolean; onRename: (id: string, name: string | null) => void
}

/** Takes plain values, so moving an element on the canvas does not re-render its row. */
const Row = memo(function Row({ id, label, glyph, depth, position, siblings, open, on, locked, hidden, mask, current, dragged, renaming, onRename }: RowProps) {
  const tab = current ? 0 : -1
  return (
    <li
      data-layer={id} className={`${on ? 'on' : ''} ${hidden ? 'dim' : ''}`} style={{ '--depth': depth, paddingLeft: 2 + depth * INDENT, opacity: dragged ? 0.5 : undefined } as React.CSSProperties}
      role="treeitem" aria-label={mask ? `${label}, mask` : label} aria-level={depth + 1} aria-posinset={position} aria-setsize={siblings} aria-expanded={open ?? undefined} aria-selected={on} tabIndex={tab}
    >
      {open === null
        ? <i className="fold" />
        // Left and Right do the same from the keyboard.
        : <button className="set fold" data-fold tabIndex={-1} aria-label={open ? 'Collapse' : 'Expand'} title={open ? 'Collapse' : 'Expand'}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button>}
      <Glyph of={glyph} open={open} />
      {renaming
        ? <input
            autoFocus defaultValue={label} aria-label="Layer name" onFocus={(e) => e.target.select()} onBlur={(e) => onRename(id, e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') onRename(id, null)
            }}
          />
        : <span className="name" title={label}>{label}</span>}
      {open !== null && !locked && <button data-flag="ungroup" tabIndex={tab} aria-label="Ungroup" title="Ungroup"><Ungroup size={13} /></button>}
      {mask && <button data-flag="mask" tabIndex={tab} className="set" disabled={locked} aria-label="Remove mask" title="Mask of its group. Click to remove"><MASK_ICON size={13} /></button>}
      <button data-flag="locked" tabIndex={tab} className={locked ? 'set' : ''} aria-label={locked ? 'Unlock' : 'Lock'} title={locked ? 'Unlock' : 'Lock'}>{locked ? <Lock size={13} /> : <LockOpen size={13} />}</button>
      <button data-flag="hidden" tabIndex={tab} className={hidden ? 'set' : ''} aria-label={hidden ? 'Show' : 'Hide'} title={hidden ? 'Show' : 'Hide'}>{hidden ? <EyeOff size={13} /> : <Eye size={13} />}</button>
    </li>
  )
})

const rowOf = (t: EventTarget) => (t as Element).closest<HTMLElement>('[data-layer]')?.dataset.layer

/** The title of a section of the sidebar, which folds it. The arrow always shows, so it is clear that it does. */
export function SectionTitle({ name, folded, onFold }: { name: string; folded: boolean; onFold: (folded: boolean) => void }) {
  return <h2><button aria-expanded={!folded} title={`${folded ? 'Show' : 'Hide'} ${name.toLowerCase()}`} onClick={() => onFold(!folded)}>{folded ? <ChevronRight size={13} /> : <ChevronDown size={13} />}{name}</button></h2>
}

/** While rows are dragged, holding them near the top or bottom edge scrolls the list, and Escape gives up. `y` is where the pointer is. */
export function useRowDrag(dragging: boolean, panel: RefObject<HTMLElement | null>, on: { y: () => number | undefined; scrolled: () => void; cancel: () => void }, head = 0) {
  const now = useRef(on)
  now.current = on
  useEffect(() => {
    if (!dragging) return
    const cancel = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); now.current.cancel() } }
    window.addEventListener('keydown', cancel, true)
    let frame = requestAnimationFrame(function scroll() {
      frame = requestAnimationFrame(scroll)
      const p = panel.current!, box = p.getBoundingClientRect(), y = now.current.y() ?? box.top + box.height / 2, from = p.scrollTop
      p.scrollTop += y < box.top + head + ROW ? -8 : y > box.bottom - ROW ? 8 : 0
      if (p.scrollTop !== from) now.current.scrolled()
    })
    return () => { window.removeEventListener('keydown', cancel, true); cancelAnimationFrame(frame) }
  }, [dragging, panel, head])
}

export const Layers = memo(function Layers({ board, state, onMenu }: { board: Board; state: BoardState; onMenu: (spot: MenuSpot) => void }) {
  const folded = usePanels((s) => s.folded.layers)
  const panel = useRef<HTMLElement>(null), list = useRef<HTMLUListElement>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const tree = useMemo(() => buildTree(state.elements, state.groups), [state.elements, state.groups])
  const rows = useMemo(() => visibleRows(tree, collapsed), [tree, collapsed])
  const selected = useMemo(() => new Set(state.selection), [state.selection])
  const [view, setView] = useState({ first: 0, size: 40 })
  const [active, setActive] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  /** A pressed row that becomes a drag once the pointer moves far enough. */
  const press = useRef<{ id: string; startX: number; startY: number; x: number; y: number; ids?: Set<string> } | null>(null)
  /** The press opened the menu. On a Mac that can be a Control-click, whose release still counts as a click on the row. */
  const viaMenu = useRef(false)
  /** Where a Shift range starts: the last row picked here, or null after selecting on the canvas. */
  const anchor = useRef<string | null>(null)
  /** The selection as last set from this panel. */
  const picked = useRef('')
  /** Rows to focus or scroll to once they are rendered. */
  const wantFocus = useRef<string | null>(null), wantReveal = useRef<string | null>(null)
  const hadFocus = useRef(false)
  const renamedByKey = useRef(false)

  const isOn = (r: Item) => r.members.every((id) => selected.has(id))
  /** Whether a row shows as selected. A folder does so for all that is in it, unless the only thing in it was picked here itself. */
  const single = state.selection.join() === picked.current ? rows.find((r) => r.id === anchor.current) : undefined
  const stands = (r: Item) => {
    if (!isOn(r)) return false
    const own = (f: Item) => single && f !== single && f.members.length === single.members.length && isInside(single, new Set([f.id]))
    return !own(r) && !(r.parent && isOn(r.parent) && !own(r.parent))
  }
  const rename = (id: string, byKey: boolean) => { renamedByKey.current = byKey; setRenaming(id) }
  const fold = (id: string, open: boolean) => setCollapsed((c) => { const next = new Set(c); if (open) next.delete(id); else next.add(id); return next })

  // Only rows near the visible part exist, so boards with thousands of elements stay fast.
  const listTop = () => list.current!.getBoundingClientRect().top - panel.current!.getBoundingClientRect().top
  const measure = () => {
    const p = panel.current
    if (!p?.clientHeight || !list.current) return
    const first = Math.max(0, Math.floor(-listTop() / ROW / BLOCK) - 1) * BLOCK, size = Math.ceil(p.clientHeight / ROW) + BLOCK * 3
    setView((v) => (v.first === first && v.size === size ? v : { first, size }))
  }
  const first = Math.min(view.first, Math.max(0, rows.length - view.size))
  const shown = rows.slice(first, first + view.size)
  const current = (shown.find((r) => r.id === active) ?? shown.find(isOn) ?? shown[0])?.id

  useLayoutEffect(() => {
    const ro = new ResizeObserver(measure)
    ro.observe(panel.current!)
    return () => ro.disconnect()
  }, [])
  useLayoutEffect(measure, [rows.length, folded])

  const isVisible = (i: number) => { const y = listTop() + i * ROW; return y >= HEAD && y + ROW <= panel.current!.clientHeight }
  const reveal = (i: number) => {
    const p = panel.current!
    if (i < 0 || !p.clientHeight || !list.current || isVisible(i)) return
    const y = listTop() + i * ROW
    p.scrollTop += y < HEAD ? y - HEAD - ROW : y + ROW * 2 - p.clientHeight
    measure()
  }

  // Another page starts at its top, with nothing half done. The folders that were closed stay closed.
  useLayoutEffect(() => {
    setRenaming(null)
    endDrag()
    anchor.current = null
    panel.current!.scrollTop = 0
    measure()
  }, [state.page])

  // Shows the selected layer after selecting on the canvas, unless part of the selection is already in view.
  const selectionKey = state.selection.join()
  useEffect(() => {
    if (selectionKey !== picked.current) anchor.current = null
    if (!selectionKey || !panel.current!.clientHeight || !list.current) return
    if (rows.some((r, i) => isOn(r) && isVisible(i))) return
    // A fully selected folder stands for its content; anything less is worth opening folders for.
    const find = (items: Item[]): Item | undefined => { for (const r of items) { const hit = isOn(r) ? r : r.children && find(r.children); if (hit) return hit } }
    const target = find(tree)
    if (!target) return
    const closed = new Set(collapsed)
    for (let p = target.parent; p; p = p.parent) closed.delete(p.id)
    if (closed.size === collapsed.size) return reveal(rows.indexOf(target))
    wantReveal.current = target.id
    setCollapsed(closed)
    // Only a new selection scrolls the list; edits to the board must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey])

  useLayoutEffect(() => {
    if (wantReveal.current) {
      const id = wantReveal.current
      wantReveal.current = null
      reveal(rows.findIndex((r) => r.id === id))
    }
    const id = wantFocus.current ?? (hadFocus.current && document.activeElement === document.body ? current : null)
    const li = id && list.current?.querySelector<HTMLElement>(`[data-layer="${CSS.escape(id)}"]`)
    if (!li) return
    wantFocus.current = null
    li.focus({ preventScroll: true })
  })

  const select = (row: Item, { range, toggle }: { range: boolean; toggle: boolean }) => {
    const { selection, editing } = board.get()
    if (editing) board.set({ editing: null })
    const pick = (ids: string[]) => { board.select(ids); picked.current = board.get().selection.join() }
    setActive(row.id)
    if (range) {
      const to = rows.indexOf(row), start = rows.findIndex((r) => (anchor.current ? r.id === anchor.current : isOn(r))), from = start < 0 ? to : start
      anchor.current = rows[from].id
      const span = rows.slice(Math.min(from, to), Math.max(from, to) + 1).flatMap((r) => (r.children && !collapsed.has(r.id) && r !== row ? [] : r.members))
      return pick(toggle ? [...selection, ...span] : span)
    }
    anchor.current = row.id
    if (!toggle) return pick(row.members)
    const mine = new Set(row.members)
    pick(isOn(row) ? selection.filter((id) => !mine.has(id)) : [...selection, ...row.members])
  }

  const onRename = useMemo(() => (id: string, name: string | null) => {
    setRenaming(null)
    // Renaming from the keyboard returns to the row. After a double-click the keyboard goes back to the canvas.
    hadFocus.current = false
    if (renamedByKey.current) wantFocus.current = id
    const next = name?.trim(), g = board.get().groups.find((x) => x.id === id), e = board.get().elements.find((x) => x.id === id)
    if (next === undefined) return
    if (g) { if (next && next !== g.name) board.renameGroup(id, next) }
    // Clearing the name goes back to the automatic one. Documents and folders always need one.
    else if (e && next !== elementLabel(e) && (next || (e.type !== 'doc' && e.name))) board.patch([id], (x) => (x.type === 'doc' ? { ...x, title: next } : { ...x, name: next || undefined }))
  }, [board])

  const newFolder = () => {
    const before = new Set(board.get().groups.map((g) => g.id))
    board.group()
    const made = board.get().groups.find((g) => !before.has(g.id))
    if (!made) return
    anchor.current = made.id
    wantReveal.current = made.id
    rename(made.id, false)
  }

  const onClick = (e: React.MouseEvent) => {
    const row = rows.find((r) => r.id === rowOf(e.target)), t = e.target as Element
    if (!row || t.closest('input') || (viaMenu.current && e.detail)) return
    if (t.closest('[data-fold]')) return fold(row.id, collapsed.has(row.id))
    const flag = t.closest<HTMLElement>('[data-flag]')?.dataset.flag as 'locked' | 'hidden' | 'ungroup' | 'mask' | undefined
    if (flag === 'mask') return unmask(board, [row.id])
    if (flag === 'ungroup') return board.ungroup(row.id)
    if (flag) return board.setFlag(row.members, flag, !row[flag])
    select(row, { range: e.shiftKey, toggle: e.metaKey || e.ctrlKey })
  }

  /** Acts on the selection when the row is part of it, otherwise on just the row. */
  const openMenu = (row: Item, x: number, y: number, byKey: boolean) => {
    if (isOn(row)) setActive(row.id)
    else select(row, { range: false, toggle: false })
    onMenu({ x, y, at: null, byKey, row: { id: row.id, folder: !!row.children, rename: () => rename(row.id, byKey) } })
  }
  const onContextMenu = (e: React.MouseEvent) => {
    const row = rows.find((r) => r.id === rowOf(e.target))
    if (!row || (e.target as Element).closest('input')) return
    e.preventDefault()
    press.current = null
    viaMenu.current = true
    openMenu(row, e.clientX, e.clientY, false)
  }

  const siblingsOf = (parent: Item | null) => parent?.children ?? tree
  const move = (ids: Set<string>, { parent, before }: Pick<Drop, 'parent' | 'before'>) => {
    const siblings = siblingsOf(parent), rest = siblings.filter((r) => !ids.has(r.id))
    // Nothing changes when the rows already are where they would go, so no undo step either.
    const at = before ? rest.indexOf(before) + 1 : 0, moved = siblings.filter((r) => ids.has(r.id))
    if (moved.length === ids.size && [...rest.slice(0, at), ...moved, ...rest.slice(at)].every((r, i) => r === siblings[i])) return
    if (parent) fold(parent.id, true)
    board.moveInLayers([...ids], { groupId: parent?.id ?? null, before: before?.id ?? null })
  }
  /** Alt with an arrow moves the focused row: past its neighbour, out of its folder, or into the folder above it. */
  const moveByKey = (row: Item, key: string) => {
    const { parent, index } = row, siblings = siblingsOf(parent), above = siblings[index - 1], ids = new Set([row.id])
    const last = index === siblings.length - 1
    if (key === 'ArrowUp' && above) move(ids, { parent, before: siblings[index - 2] ?? null })
    else if (key === 'ArrowUp' && parent) move(ids, { parent: parent.parent, before: siblingsOf(parent.parent)[parent.index - 1] ?? null })
    else if (key === 'ArrowDown' && !last) move(ids, { parent, before: siblings[index + 1] })
    else if ((key === 'ArrowDown' || key === 'ArrowLeft') && parent) move(ids, { parent: parent.parent, before: parent })
    else if (key === 'ArrowRight' && above?.children) move(ids, { parent: above, before: above.children.at(-1) ?? null })
    else return
    wantFocus.current = wantReveal.current = row.id
    setActive(row.id)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    panelInput.onKeyDown(e)
    const i = rows.findIndex((r) => r.id === (e.target as HTMLElement).dataset.layer), row = rows[i]
    if (!row || e.metaKey || e.ctrlKey) return
    const go = (to: number, range = false) => {
      wantFocus.current = rows[to].id
      select(rows[to], { range, toggle: false })
      reveal(to)
    }
    const open = row.children && !collapsed.has(row.id)
    if (isMenuKey(e)) {
      const r = (e.target as Element).getBoundingClientRect()
      openMenu(row, r.left + 24, r.bottom, true)
    } else if (e.altKey) { if (!e.key.startsWith('Arrow')) return; moveByKey(row, e.key) }
    else if (e.key === 'ArrowUp') go(Math.max(0, i - 1), e.shiftKey)
    else if (e.key === 'ArrowDown') go(Math.min(rows.length - 1, i + 1), e.shiftKey)
    else if (e.key === 'Home') go(0, e.shiftKey)
    else if (e.key === 'End') go(rows.length - 1, e.shiftKey)
    else if (e.key === 'ArrowRight') { if (open) go(i + 1); else if (row.children) fold(row.id, true) }
    else if (e.key === 'ArrowLeft') { if (open) fold(row.id, false); else if (row.parent) go(rows.indexOf(row.parent)) }
    else if (e.key === 'Enter' || e.key === 'F2') rename(row.id, true)
    else if (e.key === ' ') select(row, { range: false, toggle: true })
    else return
    // The canvas would otherwise nudge, edit or pan with the same key.
    e.preventDefault()
    e.stopPropagation()
  }

  /** The middle of a folder drops into it. Between rows, moving sideways picks how deep the rows land. */
  const dropAt = (ids: Set<string>, x: number, y: number): Drop => {
    const box = list.current!.getBoundingClientRect(), at = (y - box.top) / ROW
    const over = rows[Math.floor(at)]
    if (over?.children && !isInside(over, ids) && Math.abs((at % 1) - 0.5) < 0.25) return { parent: over, before: null, line: null }
    const line = Math.max(0, Math.min(rows.length, Math.round(at))), below = rows[line]
    let above: Item | null = rows[line - 1] ?? null
    if (!above) return { parent: null, before: null, line }
    let deepest = above.children && !collapsed.has(above.id) ? above.depth + 1 : above.depth
    // A folder cannot go into itself, so the space inside a dragged folder counts as the space under it.
    for (let p: Item | null = above; p; p = p.parent) if (ids.has(p.id)) { above = p; deepest = p.depth }
    const depth = Math.min(deepest, Math.max(below?.depth ?? 0, Math.floor((x - box.left - 2) / INDENT)))
    if (depth > above.depth) return { parent: above, before: null, line }
    let before: Item | null = above
    while (before.depth > depth) before = before.parent!
    const { parent } = before
    while (before && ids.has(before.id)) before = siblingsOf(parent)[before.index - 1] ?? null
    return { parent, before, line }
  }
  /** The selected rows, whole folders as one. A row that is only selected through its folder is dragged by itself. */
  const grabbed = (row: Item): Set<string> => {
    const holds = (r: Item) => { for (let p = row.parent; p; p = p.parent) if (p === r) return true; return false }
    const from = rows.find((r) => r.id === anchor.current)
    if (!isOn(row) || (row.parent && isOn(row.parent) && (!from || holds(from)))) return new Set([row.id])
    const out = new Set<string>()
    const walk = (items: Item[]) => { for (const r of items) if (isOn(r) && !holds(r)) out.add(r.id); else if (r.children) walk(r.children) }
    walk(tree)
    return out
  }

  const onPointerDown = (e: React.PointerEvent) => {
    viaMenu.current = false
    const id = rowOf(e.target)
    if (e.button || e.pointerType === 'touch' || !id || (e.target as Element).closest('button, input')) return
    press.current = { id, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current
    if (!p) return
    p.x = e.clientX
    p.y = e.clientY
    if (p.ids) return setDrag({ ids: p.ids, drop: dropAt(p.ids, p.x, p.y) })
    const row = rows.find((r) => r.id === p.id)
    if (!row || Math.hypot(p.x - p.startX, p.y - p.startY) < 5) return
    // Capturing also stops the release from counting as a click on a row.
    e.currentTarget.setPointerCapture(e.pointerId)
    const ids = p.ids = grabbed(row)
    if (ids.size === 1 && ids.has(row.id)) select(row, { range: false, toggle: false })
    setDrag({ ids, drop: dropAt(ids, p.x, p.y) })
  }
  const endDrag = () => { press.current = null; setDrag(null) }
  const onPointerUp = (e: React.PointerEvent) => {
    // Not from the drag state: a quick release comes before the last moves, or even the first, are rendered.
    const ids = press.current?.ids
    if (ids) move(ids, dropAt(ids, e.clientX, e.clientY))
    endDrag()
  }
  useRowDrag(!!drag, panel, { y: () => press.current?.y, cancel: endDrag, scrolled: () => { const p = press.current; if (drag && p) setDrag({ ids: drag.ids, drop: dropAt(drag.ids, p.x, p.y) }) } }, HEAD)

  const mark = drag && { position: 'absolute', right: 4, boxSizing: 'border-box', pointerEvents: 'none' } as const
  return (
    <aside ref={panel} className="panel layers" aria-label="Layers" {...panelInput} onScroll={measure}>
      <div className="layers-head">
        <SectionTitle name="Layers" folded={folded} onFold={(v) => foldSection('layers', v)} />
        {!folded && !state.readOnly && <button aria-label="New folder from selection" title="New folder from selection (⌘/Ctrl+G)" disabled={!state.elements.some((e) => selected.has(e.id) && !e.locked)} onClick={newFolder}><FolderPlus size={15} /></button>}
      </div>
      {folded ? null : rows.length ? <div style={{ position: 'relative' }}>
        <ul
          ref={list} role="tree" aria-label="Layer order" aria-multiselectable style={{ height: rows.length * ROW, paddingTop: first * ROW }}
          onClick={onClick} onKeyDown={onKeyDown} onContextMenu={onContextMenu}
          onDoubleClick={(e) => { const id = rowOf(e.target); if (id && !(e.target as Element).closest('button, input')) rename(id, false) }}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={endDrag}
          onFocus={(e) => { hadFocus.current = true; const id = rowOf(e.target); if (id) setActive(id) }} onBlur={() => { hadFocus.current = false }}
        >
          {shown.map((r) => <Row
            key={r.id} id={r.id} label={r.label} glyph={r.glyph} depth={r.depth} position={r.index + 1} siblings={siblingsOf(r.parent).length} open={r.children && !collapsed.has(r.id)}
            on={stands(r)} locked={r.locked} hidden={r.hidden} mask={r.mask} current={r.id === current} dragged={!!drag && isInside(r, drag.ids)} renaming={renaming === r.id} onRename={onRename}
          />)}
        </ul>
        {drag && (drag.drop.line === null
          ? <div data-testid="layer-drop-folder" style={{ ...mark!, left: 2 + drag.drop.parent!.depth * INDENT, top: rows.indexOf(drag.drop.parent!) * ROW, height: ROW, borderRadius: 5, border: '2px solid var(--accent)' }} />
          : <div data-testid="layer-drop" style={{ ...mark!, left: 6 + (drag.drop.parent ? drag.drop.parent.depth + 1 : 0) * INDENT, top: drag.drop.line * ROW - 1, height: 2, borderRadius: 1, background: 'var(--accent)' }} />)}
      </div> : <p className="muted">Nothing on this page yet.</p>}
    </aside>
  )
}, sameState('elements', 'selection', 'groups', 'page'))
