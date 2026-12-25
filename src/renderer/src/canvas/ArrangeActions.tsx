import { CaretsToAxisDashedVertical, CaretsToAxisDashedHorizontal, Group, MoveHorizontal, MoveVertical, RotateCw, Ungroup } from 'lucide-react'
import type { Board } from './board'
import { shortcut } from './ContextMenu'

/** Buttons with words, because grouping is looked for by name. */
export function GroupActions({ board, group, ungroup }: { board: Board; group: boolean; ungroup: boolean }) {
  if (!group && !ungroup) return null
  return (
    <div className="group-actions">
      {group && <button className="button" aria-label="Group" title={`Group (${shortcut('Mod+G')})`} onClick={() => board.group()}><Group size={15} />Group</button>}
      {ungroup && <button className="button" aria-label="Ungroup" title={`Ungroup (${shortcut('Shift+Mod+G')})`} onClick={() => board.ungroup()}><Ungroup size={15} />Ungroup</button>}
    </div>
  )
}

/** Mirroring, quarter turns and, for several items, matching sizes. */
export function ArrangeActions({ board, several }: { board: Board; several: boolean }) {
  const btn = (label: string, Icon: typeof Group, run: () => void, keys?: string) =>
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
