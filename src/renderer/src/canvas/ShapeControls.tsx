import { Combine as Flatten, SquaresExclude, SquaresIntersect, SquaresSubtract, SquaresUnite } from 'lucide-react'
import { toast } from '../lib/docs'
import type { Board } from './board'
import { areasIn, combineSelected, type Combine } from './combine'
import { shortcut } from './ContextMenu'
import { maskFor, masksIn, maskSelected, unmask } from './mask'
import type { Pt } from './model'
import { MASK_ICON } from './shape-icons'
import { addSvg, convertImages, isSvg, named } from './svg-import'

export const COMBINE = [
  ['union', 'Union', SquaresUnite, 'Alt+Shift+U'], ['subtract', 'Subtract', SquaresSubtract, 'Alt+Shift+S'],
  ['intersect', 'Intersect', SquaresIntersect, 'Alt+Shift+I'], ['exclude', 'Exclude', SquaresExclude, 'Alt+Shift+E']
] as const
export const FLATTEN = ['flatten', 'Flatten', Flatten, 'Alt+Shift+F'] as const
export const MASK_KEYS = 'Alt+Shift+M'

const attempt = (run: () => void) => { try { run() } catch (e) { toast((e as Error).message, true) } }
export const tryCombine = (board: Board, op: Combine) => attempt(() => { combineSelected(board, op) })
export const useMask = (board: Board) => attempt(() => { maskSelected(board) })
const tellMissing = (missing: string[]) => { if (missing.length) toast(`Could not convert all of this SVG: ${named(missing)}.`, true) }
export const convertToShapes = (board: Board) => attempt(() => tellMissing(convertImages(board, board.editable()).missing))
/** Pastes SVG markup as shapes. Returns false for any other text. */
export function pasteSvg(board: Board, text: string, at: Pt): boolean {
  if (!isSvg(text)) return false
  attempt(() => tellMissing(addSvg(board, text, { center: at }).missing))
  return true
}

/** What Alt+Shift with a letter does to the selection, or undefined. Reads the key by its place, because Alt changes what it types on a Mac. */
export function shapeKey(board: Board, e: KeyboardEvent): (() => void) | undefined {
  if (!e.altKey || !e.shiftKey || !board.get().selection.length) return undefined
  const op = [...COMBINE, FLATTEN].find(([, , , keys]) => e.code === `Key${keys.at(-1)}`)
  if (op) return () => tryCombine(board, op[0])
  return e.code === `Key${MASK_KEYS.at(-1)}` ? () => (!maskFor(board.selected()) && masksIn(board).length ? unmask(board) : useMask(board)) : undefined
}

/** Combining several shapes, and masks. Shown only while the selection allows it. */
export function ShapeActions({ board }: { board: Board }) {
  const several = areasIn(board.selected()).length > 1, mask = maskFor(board.selected()), masked = masksIn(board).length > 0
  if (!several && !mask && !masked) return null
  const btn = (label: string, Icon: typeof Flatten | typeof MASK_ICON, run: () => void, keys: string, pressed?: boolean) =>
    <button key={label} aria-label={label} title={`${label} (${shortcut(keys)})`} aria-pressed={pressed} onClick={run}><Icon size={16} /></button>
  return (
    <div className="row" role="group" aria-label="Combine and mask">
      {several && [...COMBINE, FLATTEN].map(([op, label, Icon, keys]) => btn(label, Icon, () => tryCombine(board, op), keys))}
      {several && (mask || masked) && <i />}
      {mask && btn('Use as mask', MASK_ICON, () => useMask(board), MASK_KEYS)}
      {masked && btn('Remove mask', MASK_ICON, () => unmask(board), MASK_KEYS, true)}
    </div>
  )
}
