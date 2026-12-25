import { Eraser, Frame, Grid3x3, Hand, ImagePlus, Magnet, Maximize, Minus, MousePointer2, Pencil, PenTool, Plus, Redo2, StickyNote, Type, Undo2 } from 'lucide-react'
import { memo, useRef } from 'react'
import { MAX_ZOOM, MIN_ZOOM, type Board, type BoardState } from './board'
import type { Tool } from './model'
import { LINE_ICONS } from './shape-icons'
import { ToolMenu } from './ToolMenu'
import { KindIcon } from '../components/icons'

/** A name stands for a group of tools behind one button. */
const TOOLS: ([Tool, typeof Hand, string, string] | 'shapes' | 'lines' | null)[] = [
  ['select', MousePointer2, 'Select', 'V'], ['hand', Hand, 'Pan', 'H'], null,
  ['frame', Frame, 'Frame', 'F'], 'shapes', 'lines', null,
  ['pen', PenTool, 'Pen', 'B'], ['draw', Pencil, 'Draw', 'P'], ['eraser', Eraser, 'Eraser', 'E'], null,
  ['text', Type, 'Text', 'T'], ['sticky', StickyNote, 'Sticky note', 'S']
]

/** Skips a panel's render unless the board state it shows changed. Panning replaces `state` on every frame. */
export const sameState = (...keys: (keyof BoardState)[]) =>
  (a: { board: Board; state: BoardState }, b: { board: Board; state: BoardState }) => a.board === b.board && keys.every((k) => a.state[k] === b.state[k])

let pointerUsed = false
/** Whether the last input in a panel came from the pointer rather than the keyboard. */
export const byPointer = () => pointerUsed

/**
 * Spread on every panel. Pointer use leaves the keyboard with the canvas, so shortcuts keep working and Space
 * does not press the last button again. Keyboard use keeps Enter and Space from also reaching the canvas.
 */
export const panelInput = {
  onPointerDownCapture: () => { pointerUsed = true },
  onMouseDown: (e: React.MouseEvent) => {
    const t = e.target as Element
    if (t.closest('input, select, label') || !t.closest('button, li')) return
    e.preventDefault()
    // Blurring commits a half-typed value or text edit before the button acts on it.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    window.focus()
  },
  onKeyDownCapture: () => { pointerUsed = false },
  onKeyDown: (e: React.KeyboardEvent) => {
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as Element).closest('button')) e.stopPropagation()
  }
}

/** Arrow keys move between tools, so the toolbar is a single Tab stop. */
function toolbarKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  panelInput.onKeyDown(e)
  if (e.metaKey || e.ctrlKey || e.altKey) return
  const all = [...e.currentTarget.querySelectorAll('button')], i = all.indexOf(e.target as HTMLButtonElement)
  const next = ({ ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: -1 } as Record<string, number>)[e.key]
  if (i < 0 || next === undefined) return
  e.preventDefault()
  e.stopPropagation()
  all.at(next % all.length)!.focus()
}

/** How the pen gets from point to point. Shown above the toolbar while the pen is in use. */
const PenLine = ({ board, curved }: { board: Board; curved: boolean }) => (
  <div className="pen-line" role="group" aria-label="Pen line">
    {([[false, 'Straight', LINE_ICONS.line, 'Click for straight pieces, drag for a curve'], [true, 'Curved', LINE_ICONS.curve, 'Every click adds to one flowing curve']] as const).map(([on, label, Icon, hint]) =>
      <button key={label} title={hint} aria-pressed={curved === on} tabIndex={-1} onClick={() => board.set({ penCurved: on })}><Icon size={15} />{label}</button>)}
  </div>
)

// The callbacks only read live board state, so an older copy of them behaves the same.
export const Toolbar = memo(function Toolbar({ board, state, onDoc, onFiles }: { board: Board; state: BoardState; onDoc: (kind: 'markdown' | 'html') => void; onFiles: (f: File[]) => void }) {
  const file = useRef<HTMLInputElement>(null)
  return (
    <div className="toolbar floating" data-ui role="toolbar" aria-label="Canvas tools" {...panelInput} onKeyDown={toolbarKeys}>
      {state.tool === 'pen' && <PenLine board={board} curved={state.penCurved} />}
      {TOOLS.map((t, i) => {
        if (!t) return <i key={i} />
        if (typeof t === 'string') return <ToolMenu key={t} group={t} tool={state.tool} board={board} />
        const [id, Icon, label, key] = t
        return <button key={id} title={key ? `${label} (${key})` : label} aria-label={label} aria-pressed={state.tool === id} tabIndex={state.tool === id ? 0 : -1} onClick={() => board.set({ tool: id, editing: null })}><Icon size={18} /></button>
      })}
      <i />
      <button title="Add Markdown document" aria-label="Add Markdown document" tabIndex={-1} onClick={() => onDoc('markdown')}><KindIcon kind="markdown" size={18} /></button>
      <button title="Add HTML document" aria-label="Add HTML document" tabIndex={-1} onClick={() => onDoc('html')}><KindIcon kind="html" size={18} /></button>
      <button title="Add image or document from file" aria-label="Add from file" tabIndex={-1} onClick={() => file.current!.click()}><ImagePlus size={18} /></button>
      <input ref={file} type="file" multiple hidden accept="image/*,.md,.markdown,.html,.htm" onChange={(e) => { onFiles([...e.target.files!]); e.target.value = '' }} />
    </div>
  )
}, sameState('tool', 'penCurved'))

export const ZoomBar = memo(function ZoomBar({ board, state }: { board: Board; state: BoardState }) {
  const { z } = state.camera, percent = `${Math.round(z * 100)}%`
  return (
    <div className="zoombar floating" data-ui role="group" aria-label="History, snapping and zoom" {...panelInput}>
      <button aria-label="Undo" title="Undo (⌘/Ctrl+Z)" disabled={!state.canUndo} onClick={board.undo}><Undo2 size={16} /></button>
      <button aria-label="Redo" title="Redo (⌘/Ctrl+Shift+Z)" disabled={!state.canRedo} onClick={board.redo}><Redo2 size={16} /></button>
      <i />
      <button aria-label="Snap to objects" title="Snap to objects (hold ⌘/Ctrl to bypass)" aria-pressed={state.snapObjects} onClick={() => board.set({ snapObjects: !state.snapObjects })}><Magnet size={16} /></button>
      <button aria-label="Snap to grid" title="Snap to grid" aria-pressed={state.snapGrid} onClick={() => board.set({ snapGrid: !state.snapGrid })}><Grid3x3 size={16} /></button>
      <i />
      <button aria-label="Zoom out" title="Zoom out (⌘/Ctrl+-)" disabled={z <= MIN_ZOOM} onClick={() => board.zoomAt(z / 1.25)}><Minus size={16} /></button>
      <button className="zoom" aria-label={`Reset zoom, now ${percent}`} title="Reset to 100% (⌘/Ctrl+0)" onClick={() => board.zoomAt(1)}>{percent}</button>
      <button aria-label="Zoom in" title="Zoom in (⌘/Ctrl++)" disabled={z >= MAX_ZOOM} onClick={() => board.zoomAt(z * 1.25)}><Plus size={16} /></button>
      <button aria-label="Zoom to fit" title="Zoom to fit (Shift+1)" onClick={() => board.fit()}><Maximize size={16} /></button>
    </div>
  )
}, (a, b) => sameState('canUndo', 'canRedo', 'snapObjects', 'snapGrid')(a, b) && a.state.camera.z === b.state.camera.z)
