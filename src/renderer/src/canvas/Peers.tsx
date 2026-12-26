import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { colorOf, othersIn, useLive, type Other } from '../lib/live'
import type { Board, Camera } from './board'
import { boxOf } from './select'
import { corners } from './geometry'
import type { El } from './model'

const NOBODY = createStore<Other[]>(() => [])

/** Outlines of elements, measured from the first one, so that places far away keep their precision. */
function outlineOf(els: El[]): { x: number; y: number; d: string; left: number; top: number } | null {
  if (!els.length) return null
  const { x, y } = els[0], box = boxOf(els), around = (points: { x: number; y: number }[]) => `M${points.map((p) => `${p.x - x} ${p.y - y}`).join('L')}Z`
  // Around many, one box says as much.
  return { x, y, left: box.x, top: box.y, d: els.length > 20 ? around(corners({ ...boxOf(els), rotation: 0 })) : els.map((e) => around(corners(e))).join('') }
}

/** Pointers and selections of the others on the page. Over the board and not in it, so panning only moves them. */
export const Peers = memo(function Peers({ board }: { board: Board }) {
  // Joining a room comes after the board is drawn for the first time.
  useLive()
  const others = useStore(othersIn(board) ?? NOBODY), page = useStore(board.store, (s) => s.page)
  const here = useMemo(() => others.filter((o) => o.page === page && (o.pointer || o.selection.length)), [others, page])
  return here.length ? <Shown board={board} here={here} /> : null
})

function Shown({ board, here }: { board: Board; here: Other[] }) {
  const elements = useStore(board.store, (s) => s.elements), root = useRef<HTMLDivElement>(null)
  const outlines = useMemo(() => {
    const wanted = new Set(here.flatMap((o) => o.selection)), found = wanted.size ? new Map(elements.flatMap((e) => (wanted.has(e.id) && !e.hidden ? [[e.id, e] as const] : []))) : new Map<string, El>()
    return here.map((o) => outlineOf(o.selection.flatMap((id) => found.get(id) ?? [])))
  }, [elements, here])
  // Written straight to the page, as with the camera of the board: this runs with every frame of a pan.
  useLayoutEffect(() => {
    const place = ({ x, y, z }: Camera) => {
      for (const el of root.current!.querySelectorAll<HTMLElement | SVGElement>('[data-x]')) {
        const at = `${(Number(el.dataset.x) - x) * z}px, ${(Number(el.dataset.y) - y) * z}px`
        el.style.transform = el instanceof SVGElement ? `translate(${at}) scale(${z})` : `translate(${at})`
      }
    }
    place(board.get().camera)
    return board.store.subscribe((s, was) => { if (s.camera !== was.camera) place(s.camera) })
  }, [board, here, outlines])
  return (
    <div className="peers" ref={root} aria-hidden="true">
      <svg>
        {outlines.map((o, i) => o && (
          <g key={here[i].client} data-person={colorOf(here[i].user.id)}>{['casing', 'line'].map((k) => <path key={k} className={k} d={o.d} data-x={o.x} data-y={o.y} vectorEffect="non-scaling-stroke" />)}</g>
        ))}
      </svg>
      {/* A colour alone does not say who it is, and the pointer can be somewhere else. */}
      {outlines.map((o, i) => o && <div key={`tag-${here[i].client}`} className="peer-tag" data-person={colorOf(here[i].user.id)} data-x={o.left} data-y={o.top}><span>{here[i].user.name}</span></div>)}
      {here.map((o) => o.pointer && (
        <div key={o.client} className="peer" data-person={colorOf(o.user.id)} data-x={o.pointer.x} data-y={o.pointer.y}>
          <svg width="22" height="25" viewBox="0 0 16 18"><path d="M1.500 1.500v13l3.700-3.300h5.600z" /></svg>
          <span>{o.user.name}</span>
        </div>
      ))}
    </div>
  )
}
