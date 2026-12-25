import type { Board, BoardState } from './board'
import { pathSegs } from './curves'
import { fitPath, pathPoints, withRoute } from './geometry'
import type { El } from './model'
import { editPoints, pointAt, toggleAt } from './pen'
import { LINE_ICONS } from './shape-icons'

const ROUTES = [['straight', 'Straight', LINE_ICONS.line], ['curve', 'Curved', LINE_ICONS.curve], ['elbow', 'Elbow', LINE_ICONS.elbow]] as const

/** Properties only lines, paths and drawings have. `items` are the selected elements an edit would reach. */
export function VectorControls({ board, state, items }: { board: Board; state: BoardState; items: El[] }) {
  const lines = items.filter((e) => e.type === 'line'), paths = items.filter((e) => e.type === 'path'), inks = items.filter((e) => e.type === 'draw')
  const shapes = items.filter((e) => e.type === 'shape'), one = items.length === 1 ? (paths[0] ?? shapes[0]) : undefined
  const point = state.editing?.mode === 'points' ? state.editing.point : undefined, at = one?.type === 'path' && point !== undefined ? pointAt(one, point) : undefined
  const editing = state.editing?.mode === 'points', closed = paths.every((e) => e.closed)
  return <>
    {lines.length > 0 && <div className="row routes" role="group" aria-label="Line route">
      {ROUTES.map(([route, label, Icon]) => {
        const on = lines.every((e) => (e.route ?? 'straight') === route)
        return <button key={route} title={label} aria-label={label} aria-pressed={on} onClick={() => { if (!on) board.patch(lines.map((e) => e.id), (e) => (e.type === 'line' ? withRoute(e, route) : e)) }}><Icon size={16} /></button>
      })}
    </div>}
    {paths.length > 0 && <div className="row routes" role="group" aria-label="Path line">
      {([[false, 'Straight', LINE_ICONS.line], [true, 'Curved', LINE_ICONS.curve]] as const).map(([curved, label, Icon]) => {
        const on = paths.every((e) => [e.points, ...(e.subpaths ?? [])].every((r) => pathSegs(r, e.closed).every((s) => !!(s.c1 || s.c2) === curved)))
        return <button key={label} title={curved ? 'Curved: one flowing line through all points' : 'Straight between all points'} aria-label={label} aria-pressed={on} onClick={() => { if (!on) board.curvePaths(curved, paths.map((e) => e.id)) }}><Icon size={16} /></button>
      })}
    </div>}
    {paths.length > 0 && <div className="checks">
      <label><input type="checkbox" checked={closed} ref={(el) => { if (el) el.indeterminate = !closed && paths.some((e) => e.closed) }} onChange={() => board.patch(paths.map((e) => e.id), (e) => (e.type === 'path' ? fitPath(e, pathPoints(e), !closed) : e))} />Closed</label>
    </div>}
    {at && <button className="button wide" title="Or double-click the point" onClick={() => toggleAt(board, one!.id, point!)}>{at.in || at.out ? 'Make point a corner' : 'Make point smooth'}</button>}
    {one && <button className="button wide" title="Move points, and drag the sides to bend them" aria-pressed={editing} onClick={() => { if (editing) board.set({ editing: null }); else editPoints(board, one) }}>{editing ? 'Done editing points' : 'Edit points'}</button>}
    {inks.length > 0 && <button className="button wide" title="Turn into a closed shape that can be filled" onClick={() => board.closeShape(inks.map((e) => e.id))}>Close shape</button>}
  </>
}
