import type { BoardState } from './board'
import { pathSegs, segsPath } from './curves'
import type { PathEl, PathPt, Pt } from './model'
import { boardPoints, isSmooth, penStyle, smoothed } from './pen'
import { pathSvg } from './svg'

const num = (v: number) => String(Math.round(v * 100) / 100)
type ToScreen = (p: Pt) => Pt
const onScreen = (pts: PathPt[], s: ToScreen): PathPt[] => pts.map((p) => ({ ...s(p), ...(p.in ? { in: s(p.in) } : {}), ...(p.out ? { out: s(p.out) } : {}) }))

function Knob({ p, name, smooth, on }: { p: Pt; name: string; smooth: boolean; on: boolean }) {
  const shared = { className: `handle point ${on ? 'on' : ''}`, 'data-handle': name, style: { cursor: 'move' } }
  return smooth ? <circle {...shared} cx={p.x} cy={p.y} r={4.5} /> : <rect {...shared} x={p.x - 4} y={p.y - 4} width={8} height={8} rx={1} />
}
function Arms({ p, i, only }: { p: PathPt; i: number; only?: 'in' | 'out' }) {
  return (['in', 'out'] as const).map((k) => {
    const q = p[k]
    return q && (!only || only === k) && <g key={`${i}${k}`}>{['casing', 'outline'].map((c) => <line key={c} className={c} x1={p.x} y1={p.y} x2={q.x} y2={q.y} />)}<circle className="handle arm" data-handle={`${k}:${i}`} cx={q.x} cy={q.y} r={3.5} style={{ cursor: 'move' }} /></g>
  })
}

/** Points and handles of the path being edited, in screen space. CanvasView does the dragging, through `data-handle`. */
export function PathEditor({ e, point, s, viewport: v }: { e: PathEl; point?: number; s: ToScreen; viewport: BoardState['viewport'] }) {
  const pts = onScreen(boardPoints(e), s), n = pts.length
  // Points and pieces are counted through all outlines. A piece has the number of the point it starts at.
  let from = 0
  const rings = [e.points, ...(e.subpaths ?? [])].map((r) => ({ from, size: (from += r.length, r.length) })), pieces = rings.flatMap((r) => pathSegs(pts.slice(r.from, r.from + r.size), e.closed).map((g, k) => ({ g, i: r.from + k })))
  const line = rings.map((r) => segsPath(pathSegs(pts.slice(r.from, r.from + r.size), e.closed), false, num)).join('')
  // Long paths have thousands of points, of which only the visible ones are worth drawing.
  const seen = (p: Pt) => p.x > -20 && p.y > -20 && p.x < v.w + 20 && p.y < v.h + 20
  const at = point !== undefined && point < n ? point : null, own = at === null ? null : rings.findLast((r) => r.from <= at)!, last = own ? own.from + own.size - 1 : -1
  const prev = at === null || !own ? -1 : at > own.from ? at - 1 : e.closed ? last : -1, next = at === null || !own ? -1 : at < last ? at + 1 : e.closed ? own.from : -1
  return (
    <g data-testid="path-editor">
      <path className="casing" d={line} />
      <path className="outline" d={line} />
      {pieces.map(({ g, i }) => (n < 300 || seen(g.a) || seen(g.b)) && <path key={i} className="piece" data-handle={`piece:${i}`} d={segsPath([g], false, num)}><title>Drag to bend, click to add a point</title></path>)}
      {pts[prev] && prev !== next && <Arms p={pts[prev]} i={prev} only="out" />}
      {pts[next] && prev !== next && <Arms p={pts[next]} i={next} only="in" />}
      {pts[next] && prev === next && <Arms p={pts[next]} i={next} />}
      {at !== null && <Arms p={pts[at]} i={at} />}
      {pts.map((p, i) => seen(p) && <Knob key={i} p={p} name={`point:${i}`} smooth={isSmooth(p)} on={i === at} />)}
    </g>
  )
}

/** The path being drawn, the way it will look, and the piece the next click would add. */
export function PenPreview({ pen, style, curved, z, s }: { pen: NonNullable<BoardState['pen']>; style: BoardState['style']; curved: boolean; z: number; s: ToScreen }) {
  const pts = onScreen(pen.points, s), last = pts.at(-1)!, to = pen.next && s(pen.next)
  const closing = !!to && pts.length > 1 && pen.next!.x === pen.points[0].x && pen.next!.y === pen.points[0].y
  const look = penStyle(style), adds = !!to && !closing && (to.x !== last.x || to.y !== last.y)
  const all = adds ? [...pts, to] : pts, flow = curved ? smoothed(all, closing) : all, next = closing || adds ? pathSegs(flow, closing).at(-1)! : null
  return (
    <g data-testid="pen-preview">
      <g opacity={look.opacity} dangerouslySetInnerHTML={{ __html: pathSvg(flow.slice(0, pts.length), { ...look, strokeWidth: look.strokeWidth * z, closed: false }) }} />
      {next && ['casing', 'outline next'].map((c) => <path key={c} className={c} d={segsPath([next], false, num)} />)}
      <Arms p={last} i={pts.length - 1} />
      {pts.map((p, i) => <rect key={i} className={`handle point ${i === pts.length - 1 || (closing && !i) ? 'on' : ''}`} x={p.x - 4} y={p.y - 4} width={8} height={8} rx={1} />)}
    </g>
  )
}
