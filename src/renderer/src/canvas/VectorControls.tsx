import { VectorSquare } from 'lucide-react'
import type { Board, BoardState } from './board'
import { ICONS, Seg, Toggle } from './controls'
import { pathSegs } from './curves'
import { same } from './fields'
import { fitPath, pathPoints, withRoute } from './geometry'
import type { El } from './model'
import { editPoints, pointAt, toggleAt } from './pen'
import { LINE_ICONS } from './shape-icons'

const CLOSED = ICONS.stroke
const ROUTES = [['straight', 'Straight', LINE_ICONS.line], ['curve', 'Curved', LINE_ICONS.curve], ['elbow', 'Elbow', LINE_ICONS.elbow]] as const

/** Properties only lines, paths and drawings have. `items` are the selected elements an edit would reach, `children` go in the middle. */
export function VectorControls({ board, state, items, children }: { board: Board; state: BoardState; items: El[]; children?: React.ReactNode }) {
  const lines = items.filter((e) => e.type === 'line'), paths = items.filter((e) => e.type === 'path'), inks = items.filter((e) => e.type === 'draw')
  const shapes = items.filter((e) => e.type === 'shape'), one = items.length === 1 ? (paths[0] ?? shapes[0]) : undefined
  const point = state.editing?.mode === 'points' ? state.editing.point : undefined, at = one?.type === 'path' && point !== undefined ? pointAt(one, point) : undefined
  const editing = state.editing?.mode === 'points', closed = same(paths.map((e) => !!e.closed))
  const curved = paths.map((e) => [e.points, ...(e.subpaths ?? [])].every((r) => pathSegs(r, e.closed).every((s) => !!(s.c1 || s.c2))) ? 'curve' : 'straight')
  if (!lines.length && !paths.length && !one && !inks.length) return null
  return <div className="line vector">
    {lines.length > 0 && <Seg label="Line route" value={same(lines.map((e) => e.route ?? 'straight'))} options={ROUTES} onChange={(route) => board.patch(lines.map((e) => e.id), (e) => (e.type === 'line' ? withRoute(e, route) : e))} />}
    {paths.length > 0 && <Seg label="Path line" value={same(curved)} options={[ROUTES[0], ROUTES[1]]} onChange={(v) => board.curvePaths(v === 'curve', paths.map((e) => e.id))} />}
    {children}
    {paths.length > 0 && <Toggle label="Closed" icon={CLOSED} on={closed} onChange={(on) => board.patch(paths.map((e) => e.id), (e) => (e.type === 'path' ? fitPath(e, pathPoints(e), on) : e))} />}
    {at && <Toggle label={at.in || at.out ? 'Make point a corner' : 'Make point smooth'} icon={LINE_ICONS.curve} on={!!(at.in || at.out)} onChange={() => toggleAt(board, one!.id, point!)} />}
    {one && <Toggle label={editing ? 'Done editing points' : 'Edit points'} icon={VectorSquare} on={editing} onChange={() => { if (editing) board.set({ editing: null }); else editPoints(board, one) }} />}
    {inks.length > 0 && <Toggle label="Close shape" icon={CLOSED} on={false} onChange={() => board.closeShape(inks.map((e) => e.id))} />}
  </div>
}
