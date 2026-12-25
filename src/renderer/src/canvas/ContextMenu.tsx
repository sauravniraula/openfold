import { Component, Layers2, LayoutList, Locate, RotateCcw, Spline, Unlink, X, ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, ClipboardPaste, Copy, CopyPlus, Eye, EyeOff, CaretsToAxisDashedVertical, CaretsToAxisDashedHorizontal, Group, Lock, LockOpen, MessageSquareQuote, PenLine, RotateCw, Scan, Scissors, Shapes, SquareDashedMousePointer, Trash2, Ungroup } from 'lucide-react'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { exportDoc } from '../lib/docs'
import { copyForAi } from '../lib/selection'
import { isFolder } from './arrange'
import type { Board } from './board'
import { areasIn, offersFlatten } from './combine'
import { maskFor, masksIn, unmask } from './mask'
import { freedom, isMain } from './components'
import type { Pt } from './model'
import { editPoints } from './pen'
import { COMBINE, convertToShapes, tryCombine, FLATTEN, MASK_KEYS, useMask } from './ShapeControls'
import { MASK_ICON } from './shape-icons'
import { canConvert } from './svg-import'
import { canCombine, mainsOf } from './variants'

/** Where the menu opens and what for. It acts on the selection. */
export interface MenuSpot {
  x: number; y: number
  /** The point on the board that was clicked, or null in the layers panel. */
  at: Pt | null
  /** Opened from the keyboard, so the first item is ready to run. */
  byKey: boolean
  row?: { id: string; folder: boolean; rename: () => void }
}
export type Clipboard = (what: 'cut' | 'copy' | 'paste', at?: Pt) => void

interface Item { label: string; keys?: string; icon: typeof Copy; run: () => void; danger?: boolean }

const mac = navigator.platform.startsWith('Mac')
const SIGNS: Record<string, string> = { Alt: '⌥', Shift: '⇧', Mod: '⌘', Delete: '⌫' }
/** `Shift+Mod+G` as the platform writes it: ⇧⌘G or Ctrl+Shift+G. */
export function shortcut(keys: string): string {
  const parts = keys.split('+')
  if (mac) return parts.map((k) => SIGNS[k] ?? k).join('')
  return [...(parts.includes('Mod') ? ['Ctrl'] : []), ...parts.filter((k) => k !== 'Mod')].join('+')
}

/** The keys that open a menu on Windows and Linux. */
export const isMenuKey = (e: { key: string; shiftKey: boolean }) => e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)

/** What applies to the selection, in groups. */
function menuItems(board: Board, { at, row }: MenuSpot, clipboard: Clipboard): Item[][] {
  const { elements, groups } = board.get(), sel = board.selected(), free = sel.filter((e) => !e.locked), ids = sel.map((e) => e.id)
  const item = (label: string, icon: typeof Copy, run: () => void, keys?: string): Item => ({ label, icon, run, keys })
  const only = (when: unknown, ...items: Item[]) => (when ? items : [])
  const instances = board.instances(), whole = !instances.length || freedom({ elements, groups }, free).whole, main = isMain({ elements, groups }, ids)
  // Dissolving the outermost folder, as for a selection, would be wrong for the row of a folder inside it.
  const exact = row?.folder && board.groupMembers(row.id).length === ids.length ? row.id : undefined
  return [
    [
      ...only(free.length, item('Cut', Scissors, () => clipboard('cut'), 'Mod+X')),
      ...only(sel.length, item('Copy', Copy, () => clipboard('copy'), 'Mod+C')),
      ...only(sel.length, item('Copy for AI', MessageSquareQuote, () => void copyForAi(board, exact), 'Shift+Mod+C')),
      ...only(at, item('Paste here', ClipboardPaste, () => clipboard('paste', at!), 'Mod+V')),
      ...only(sel.length, item('Duplicate', CopyPlus, () => board.duplicate(), 'Mod+D')),
      ...only(free.length, { ...item('Delete', Trash2, board.remove, 'Delete'), danger: true })
    ],
    [
      ...only(sel.length === 1 && free.length && !sel[0].hidden && (sel[0].type === 'shape' || sel[0].type === 'path') && !sel[0].source, item('Edit points', Spline, () => editPoints(board, sel[0]))),
      ...only(free.some(canConvert), item('Convert to shapes', Shapes, () => convertToShapes(board))),
      ...only(free.length > 1 && !isFolder(elements, groups, free.map((e) => e.id)), item('Group', Group, () => board.group(), 'Mod+G')),
      ...only(free.some((e) => e.groupId), item('Ungroup', Ungroup, () => board.ungroup(exact), 'Shift+Mod+G')),
      ...only(maskFor(sel), item('Use as mask', MASK_ICON as typeof Copy, () => useMask(board), MASK_KEYS)),
      ...only(masksIn(board).length, item('Remove mask', MASK_ICON as typeof Copy, () => unmask(board), MASK_KEYS)),
      ...only(offersFlatten(areasIn(sel)), item(FLATTEN[1], FLATTEN[2], () => tryCombine(board, 'flatten'), FLATTEN[3])),
      ...only(row, item('Rename', PenLine, () => row!.rename(), 'F2'))
    ],
    [
      ...only(free.length && (instances.length === 0 || whole), item('Auto layout', LayoutList, () => board.autoLayout(), 'Shift+A')),
      ...only(free.some((e) => e.type === 'frame' && e.layout && !e.source), item('Remove auto layout', X, () => board.setLayout(board.editable(), null), 'Alt+Shift+A')),
      ...only(free.length && !main && (instances.length === 0 || whole), item('Create component', Component, () => board.createComponent(), 'Alt+Mod+K')),
      ...only(canCombine(groups, mainsOf({ elements, groups }, sel)), item('Combine as variants', Layers2, () => board.combineVariants())),
      ...only(board.mainOfSelection(), item('Go to main component', Locate, board.goToMain)),
      ...only(free.some((e) => e.overrides), item('Reset overrides', RotateCcw, board.resetOverrides)),
      ...only(instances.length, item('Detach instance', Unlink, () => board.detach(), 'Alt+Mod+B'))
    ],
    only(free.length && free.length < elements.length,
      item('Bring to front', ArrowUpToLine, () => board.order('front'), 'Alt+Mod+]'), item('Bring forward', ArrowUp, () => board.order('forward'), 'Mod+]'),
      item('Send backward', ArrowDown, () => board.order('backward'), 'Mod+['), item('Send to back', ArrowDownToLine, () => board.order('back'), 'Alt+Mod+[')),
    only(free.length && !free.some((e) => e.source),
      item('Flip horizontally', CaretsToAxisDashedVertical, () => board.flip('x'), 'Shift+H'), item('Flip vertically', CaretsToAxisDashedHorizontal, () => board.flip('y'), 'Shift+V'),
      item('Rotate by 90°', RotateCw, board.turn, 'Shift+R')),
    [
      ...only(free.length, item('Lock', Lock, () => board.setFlag(ids, 'locked', true))),
      ...only(free.length < sel.length, item('Unlock', LockOpen, () => board.setFlag(ids, 'locked', false))),
      ...only(sel.some((e) => !e.hidden), item('Hide', EyeOff, () => board.setFlag(ids, 'hidden', true))),
      ...only(sel.some((e) => e.hidden), item('Show', Eye, () => board.setFlag(ids, 'hidden', false)))
    ],
    [
      ...only(elements.some((e) => !e.locked && !e.hidden && !ids.includes(e.id)), item('Select all', SquareDashedMousePointer, () => board.selectAll(), 'Mod+A')),
      ...only(sel.some((e) => !e.hidden), item('Zoom to selection', Scan, () => board.fit(ids), 'Shift+2'))
    ]
  ].filter((items) => items.length)
}

const FORMATS = ['pdf', 'png', 'svg', 'html'] as const
/** Space kept between the menu and the edge of the window. */
const EDGE = 8

export function ContextMenu({ board, spot, clipboard, onClose }: { board: Board; spot: MenuSpot; clipboard: Clipboard; onClose: () => void }) {
  const list = useRef<HTMLDivElement>(null)
  const [back] = useState(() => document.activeElement)
  // Read once: the menu describes the moment it was opened.
  const [groups] = useState(() => menuItems(board, spot, clipboard))
  const [exports] = useState(() => board.selected().some((e) => !e.hidden))
  const [combines] = useState(() => areasIn(board.selected()).length > 1)
  const [place, setPlace] = useState({ left: spot.x, top: spot.y })
  const options = () => [...list.current!.querySelectorAll<HTMLElement>('[role=menuitem]')]
  const close = () => {
    onClose()
    if (back instanceof HTMLElement) back.focus({ preventScroll: true })
  }
  const pick = (run: () => void) => ({ role: 'menuitem', tabIndex: -1, onPointerMove: (e: React.PointerEvent<HTMLElement>) => e.currentTarget.focus({ preventScroll: true }), onClick: () => { close(); run() } })

  useLayoutEffect(() => {
    const { offsetWidth: w, offsetHeight: h } = list.current!
    setPlace({
      left: Math.max(EDGE, spot.x + w > window.innerWidth - EDGE ? spot.x - w : spot.x),
      top: Math.max(EDGE, Math.min(spot.y, window.innerHeight - EDGE - h))
    })
    ;(spot.byKey ? options()[0] : list.current)?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const outside = (e: Event) => { if (!list.current?.contains(e.target as Node)) onClose() }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('wheel', outside, { capture: true, passive: true })
    // A click in an embedded page only reaches this window as a blur.
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('wheel', outside, true)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Nothing typed here is meant for the board.
    e.stopPropagation()
    const all = options(), i = all.indexOf(document.activeElement as HTMLElement), go = (n: number) => all.at(n % all.length)?.focus()
    const row = all[i]?.closest('.formats')
    if (e.key === 'Escape' || e.key === 'Tab') close()
    else if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (row && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      const next = all[i + (e.key === 'ArrowRight' ? 1 : -1)]
      if (next && row.contains(next)) next.focus()
    } else if (/^[a-z]$/i.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const from = [...all.slice(i + 1), ...all.slice(0, i + 1)]
      from.find((o) => o.textContent!.toLowerCase().startsWith(e.key.toLowerCase()))?.focus()
    } else return
    e.preventDefault()
  }
  return (
    <div className="menu context" style={place} onKeyDown={onKeyDown} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}>
      <div role="menu" aria-label={spot.row ? 'Layer actions' : 'Canvas actions'} tabIndex={-1} ref={list}>
        {groups.map((items, i) => <Fragment key={i}>
          {i > 0 && <hr />}
          {items.map(({ label, keys, icon: Icon, run, danger }) => <button key={label} className={danger ? 'danger' : undefined} {...pick(run)}><Icon size={15} />{label}{keys && <kbd aria-hidden="true">{shortcut(keys)}</kbd>}</button>)}
        </Fragment>)}
        {combines && <>
          <hr />
          <div className="formats" role="group" aria-label="Combine shapes">
            <span aria-hidden="true">Combine</span>
            {COMBINE.map(([op, label, Icon, keys]) => <button key={op} {...pick(() => tryCombine(board, op))} aria-label={label} title={`${label} (${shortcut(keys)})`}><Icon size={15} /></button>)}
          </div>
        </>}
        {exports && <>
          <hr />
          <div className="formats" role="group" aria-label="Export selection">
            <span aria-hidden="true">Export selection</span>
            {FORMATS.map((f) => <button key={f} {...pick(() => void exportDoc(f))} aria-label={`Export selection as ${f.toUpperCase()}`}>{f.toUpperCase()}</button>)}
          </div>
        </>}
      </div>
    </div>
  )
}
