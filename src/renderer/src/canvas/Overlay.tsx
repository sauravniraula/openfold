import { memo, useMemo, useRef } from 'react'
import { useStore } from 'zustand'
import { openFolder } from './arrange'
import { bendPoint, bounds, center, corners, rotate, union, ANCHORS, bindPoint, lineSegs, type Handle } from './geometry'
import { segsPath } from './curves'
import { EPS, shiftOf } from './layout'
import { boxOf, thingsOf } from './select'
import type { Box, El, Pt } from './model'
import { PathEditor, PenPreview } from './PathEditor'
import type { Board } from './board'

const HANDLES: [Handle, number, number][] = [['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5], ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5]]
const CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize']
const ANGLE: Record<Handle, number> = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 }
const cursorFor = (h: Handle, rotation: number) => CURSORS[Math.round((((ANGLE[h] + rotation) % 180) + 180) % 180 / 45) % 4]

/** A small mark with a larger area around it to grab. */
function Dot({ name, p, r, grip = 8, cursor, turn = 0, square, on, title }: { name: string; p: Pt; r: number; grip?: number; cursor: string; turn?: number; square?: boolean; on?: boolean; title?: string }) {
  return (
    <g className={`handle ${on ? 'bound' : ''}`} data-handle={name} style={{ cursor }} transform={turn ? `rotate(${turn} ${p.x} ${p.y})` : undefined}>
      {title && <title>{title}</title>}
      <circle className="grip" cx={p.x} cy={p.y} r={grip} />
      {square ? <rect x={p.x - r} y={p.y - r} width={r * 2} height={r * 2} rx={1.5} /> : <circle cx={p.x} cy={p.y} r={r} />}
    </g>
  )
}

/** Whether elements were only moved, all by the same distance. */
function movedTogether(was: El[], now: El[]): boolean {
  if (was.length !== now.length || !now.length) return false
  const by = shiftOf(was[0], now[0])
  return now.every((e, i) => { const o = was[i], d = shiftOf(o, e); return o.type === e.type && o.rotation === e.rotation && Math.abs(o.w - e.w) < EPS && Math.abs(o.h - e.h) < EPS && Math.abs(d.x - by.x) < EPS && Math.abs(d.y - by.y) < EPS })
}

/** Selection chrome, snapping guides and marquee, drawn in screen space so they stay crisp at any zoom. */
export const Overlay = memo(function Overlay({ board, near }: { board: Board; near: string | null }) {
  const { camera: c, elements, groups, selection, guides, marquee, editing, tool, pen, penCurved, style, viewport } = useStore(board.store)
  const s = (p: Pt): Pt => ({ x: (p.x - c.x) * c.z, y: (p.y - c.y) * c.z })
  const poly = (pts: Pt[]) => pts.map(s).map((p) => `${p.x},${p.y}`).join(' ')

  const folder = useMemo(() => union(openFolder(elements, groups, selection).map(bounds)), [elements, groups, selection])
  /** The outlines are long for a large selection, and moving it does not change them. */
  const drawn = useRef<{ sel: El[]; outline: string; ends: string }>(null)
  const { sel, single, own, box, outline, ends, origin } = useMemo(() => {
    const ids = new Set(selection), sel = elements.filter((e) => ids.has(e.id) && !e.hidden)
    const single = sel.length === 1 ? sel[0] : null
    // Handles act on what is not locked, so they surround only that.
    const free = sel.filter((e) => !e.locked), around = union((free.length ? free : sel).map(bounds)), own = board.sized(elements.filter((e) => ids.has(e.id) && !e.locked)), alone = own ?? single
    const box: (Box & { rotation: number }) | null = alone ? { x: alone.x, y: alone.y, w: alone.w, h: alone.h, rotation: alone.rotation } : around && { ...around, rotation: 0 }
    // One path for every outline, relative to a nearby origin so that far away coordinates keep their precision.
    // Panning then only changes its transform, however much is selected.
    const origin = sel[0] ?? { x: 0, y: 0 }
    const near = (p: Pt) => ({ x: p.x - origin.x, y: p.y - origin.y })
    const at = { x: origin.x, y: origin.y }
    if (!single && drawn.current && movedTogether(drawn.current.sel, sel)) return { sel, single, own, box, outline: drawn.current.outline, ends: drawn.current.ends, origin: at }
    // A folder or a frame is one thing. What is in it gets no outline, and on its own it only has the box with the handles.
    const things = single ? [{ members: sel }] : thingsOf({ elements, groups, selection }).flatMap(({ members }) => { const seen = members.filter((e) => !e.hidden); return seen.length ? [{ members: seen }] : [] })
    const alike = things.length > 1 || single ? things : [], lone = alike.flatMap(({ members: [e, more] }) => (more ? [] : [e]))
    // Among others, a line is marked at its ends: an outline would hide its colour.
    const ends = single ? '' : lone.flatMap((e) => (e.type === 'line' ? [near(e.a), near(e.b)] : [])).map((p) => `M${p.x} ${p.y}h.001`).join('')
    const outline = alike.map(({ members }) => {
      const [e, more] = members
      if (more) return `M${corners({ ...boxOf(members), rotation: 0 }).map(near).map((p) => `${p.x} ${p.y}`).join('L')}Z`
      if (e.type === 'line' && !single) return ''
      if (e.type === 'line') return segsPath(lineSegs(e).map((g) => ({ a: near(g.a), b: near(g.b), ...(g.c1 && g.c2 ? { c1: near(g.c1), c2: near(g.c2) } : {}) })), false, String)
      return `M${corners(e).map(near).map((p) => `${p.x} ${p.y}`).join('L')}Z`
    }).join('')
    drawn.current = { sel, outline, ends }
    return { sel, single, own, box, outline, ends, origin: at }
  }, [board, elements, groups, selection])

  const select = tool === 'select', points = editing?.mode === 'points' && single?.type === 'path' ? single : null
  const at = (nx: number, ny: number) => box && s(rotate({ x: box.x + nx * box.w, y: box.y + ny * box.h }, center(box), box.rotation))
  const showHandles = box && select && editing?.mode !== 'text' && !points && (own ? !own.hidden : sel.some((e) => !e.locked && !e.source)) && !sel.every((e) => e.type === 'line')
  const o = s(origin)
  const anchors = near ? elements.find((e) => e.id === near) : undefined
  return (
    <svg className="overlay">
      {folder && (() => {
        // Set back a little, so it never covers the outline of what is selected in it.
        const p = s(folder), at = { x: p.x - 6, y: p.y - 6, width: folder.w * c.z + 12, height: folder.h * c.z + 12, rx: 4 }
        return ['casing', 'outline folder'].map((k) => <rect key={k} className={k} data-group-outline={k === 'casing' ? undefined : ''} {...at} />)
      })()}
      {/* A single line shows its handles instead: an outline would hide its colour. A locked one has no handles. */}
      {outline && !points && (single?.type !== 'line' || single.locked) && (single ? ['casing', 'outline'] : ['casing member', 'outline member']).map((k) => <path key={k} className={k} d={outline} transform={`translate(${o.x} ${o.y}) scale(${c.z})`} vectorEffect="non-scaling-stroke" />)}
      {ends && ['casing ends', 'outline ends'].map((k) => <path key={k} className={k} d={ends} transform={`translate(${o.x} ${o.y}) scale(${c.z})`} vectorEffect="non-scaling-stroke" />)}
      {box && !single && ['casing', 'outline'].map((k) => <polygon key={k} className={k} points={poly(corners(box))} />)}
      {showHandles && <>
        {/* Just outside a corner turns, and the sides can be grabbed along their whole length. Neither draws anything. An instance has the angle of its main component. */}
        {!own && HANDLES.filter(([h]) => h.length === 2).map(([h, nx, ny]) => {
          const p = at(nx, ny)!, q = rotate({ x: p.x + (nx * 2 - 1) * 11, y: p.y + (ny * 2 - 1) * 11 }, p, box.rotation)
          return <circle key={h} className="grip turn" data-handle="rotate" cx={q.x} cy={q.y} r={11} />
        })}
        {/* They need room between the corners. Text has none at the top and bottom: its height follows its content. */}
        {HANDLES.filter(([h]) => h.length === 1 && (h === 'n' || h === 's' ? box.w * c.z >= 24 && single?.type !== 'text' : box.h * c.z >= 24)).map(([h, nx, ny]) => {
          const p = at(nx, ny)!, flat = h === 'n' || h === 's', length = (flat ? box.w : box.h) * c.z, depth = (flat ? box.h : box.w) * c.z
          // Most of a slim box must stay free, to move it by.
          const long = depth < 16 ? Math.min(18, length / 3) : length - 12, inside = Math.min(4, depth / 4)
          const [w, t] = flat ? [long, 4 + inside] : [4 + inside, long]
          return <rect key={h} className="grip" data-handle={h} x={p.x - (flat ? w / 2 : nx ? inside : 4)} y={p.y - (flat ? (ny ? inside : 4) : t / 2)} width={w} height={t} transform={`rotate(${box.rotation} ${p.x} ${p.y})`} style={{ cursor: cursorFor(h, box.rotation) }} />
        })}
        {HANDLES.filter(([h]) => h.length === 2).map(([h, nx, ny]) => <Dot key={h} name={h} p={at(nx, ny)!} r={3.5} grip={Math.max(3.5, Math.min(8, (Math.min(box.w, box.h) * c.z) / 3))} square turn={box.rotation} cursor={cursorFor(h, box.rotation)} />)}
      </>}
      {single?.type === 'line' && !single.locked && select && (['a', 'b'] as const).map((k) => {
        return <Dot key={k} name={k} p={s(single[k])} r={4} cursor="move" on={!!single[`${k}Bind`]} />
      })}
      {single?.type === 'line' && single.route === 'curve' && !single.locked && select && <Dot name="bend" p={s(bendPoint(single))} r={4} cursor="move" title="Drag to bend, double-click to straighten" />}
      {points && editing?.mode === 'points' && <PathEditor e={points} point={editing.point} s={s} viewport={viewport} />}
      {pen && <PenPreview pen={pen} style={style} curved={penCurved} z={c.z} s={s} />}
      {anchors && ANCHORS.map(([nx, ny], i) => {
        const p = s(bindPoint(anchors, { id: anchors.id, nx, ny }))
        return <circle key={i} className="anchor" cx={p.x} cy={p.y} r={4} />
      })}
      {/* Where both edges line up the middle does too: a line through it would only cross the drawing. */}
      {guides.filter((g) => g.type !== 'line' || !(['lo', 'hi'] as const).every((side) => guides.some((o) => o.type === 'line' && o.axis === g.axis && (side === 'lo' ? o.at < g.at : o.at > g.at)))).map((g, i) => {
        if (g.type === 'angle') {
          const m = s(g.at), t = (g.deg * Math.PI) / 180, dx = Math.cos(t) * (g.reach * c.z + 16), dy = Math.sin(t) * (g.reach * c.z + 16), w = (g.label?.length ?? 0) * 6 + 8
          return <g key={i} className="guide angle" data-guide="angle">
            {['under', undefined].map((k) => <line key={k ?? 'line'} className={k} x1={m.x - dx} y1={m.y - dy} x2={m.x + dx} y2={m.y + dy} />)}
            {g.label && <><rect x={m.x + dx - w / 2} y={m.y + dy - 7} width={w} height={14} rx={3.5} /><text x={m.x + dx} y={m.y + dy + 3.5} textAnchor="middle">{g.label}</text></>}
          </g>
        }
        const pt = (along: number, cross: number) => s(g.axis === 'x' ? { x: along, y: cross } : { x: cross, y: along })
        const [p, q] = g.type === 'line' ? [pt(g.at, g.from), pt(g.at, g.to)] : [pt(g.from, g.at), pt(g.to, g.at)]
        const label = g.type === 'gap' ? Math.round(g.to - g.from) : null
        const w = String(label).length * 6 + 8
        // Beside the gap it measures, so the label never hides a small one.
        const tag = { x: (p.x + q.x) / 2 + (g.axis === 'y' ? 6 + w / 2 : 0), y: (p.y + q.y) / 2 - (g.axis === 'x' ? 12 : 0) }
        return <g key={i} className={`guide ${g.type}`} data-guide={g.type}>
          {['under', undefined].map((k) => <line key={k ?? 'line'} className={k} x1={p.x} y1={p.y} x2={q.x} y2={q.y} />)}
          {label !== null && <>
            <rect x={tag.x - w / 2} y={tag.y - 7} width={w} height={14} rx={3.5} />
            <text x={tag.x} y={tag.y + 3.5} textAnchor="middle">{label}</text>
          </>}
        </g>
      })}
      {marquee && (() => { const p = s(marquee); return ['casing', 'marquee'].map((k) => <rect key={k} className={k} x={p.x} y={p.y} width={marquee.w * c.z} height={marquee.h * c.z} />) })()}
    </svg>
  )
})
