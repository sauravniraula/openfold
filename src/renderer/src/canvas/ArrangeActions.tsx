import { CaretsToAxisDashedHorizontal, CaretsToAxisDashedVertical, MoveHorizontal, MoveVertical, RotateCw } from 'lucide-react'
import type { Board } from './board'
import { shortcut } from './ContextMenu'

/** Mirroring, quarter turns and, for several items, matching sizes. */
export function ArrangeActions({ board, several }: { board: Board; several: boolean }) {
  const btn = (label: string, Icon: typeof RotateCw, run: () => void, keys?: string) =>
    <button aria-label={label} title={keys ? `${label} (${shortcut(keys)})` : label} onClick={run}><Icon size={16} /></button>
  return (
    <div className="row" role="group" aria-label="Flip, rotate and match size">
      {btn('Flip horizontally', CaretsToAxisDashedVertical, () => board.flip('x'), 'Shift+H')}
      {btn('Flip vertically', CaretsToAxisDashedHorizontal, () => board.flip('y'), 'Shift+V')}
      <i />
      {btn('Rotate by 90°', RotateCw, board.turn, 'Shift+R')}
      {several && <>
        <i />
        {btn('Same width', MoveHorizontal, () => board.match('w'))}
        {btn('Same height', MoveVertical, () => board.match('h'))}
      </>}
    </div>
  )
}
