import { Captions, MoveHorizontal, MoveVertical } from 'lucide-react'
import type { Board } from './board'
import { Pick, Toggle } from './controls'
import { same } from './fields'
import { canFill, FILL, isAuto, SIDES, SIZE, sizingOf, withSizing, type Sizing } from './layout'
import type { El, FrameEl } from './model'

/** The title of frames, and the sizes that depend on the frame around an element, in the properties panel. */

const NAMES: Record<Sizing, string> = { hug: 'Hug', fixed: 'Fixed', fill: 'Fill' }

/** Whether elements have a size of their own, hug their content or fill the frame they are in. Shows nothing where there is no choice. */
export function SizeControls({ board, items, of }: { board: Board; items: El[]; of: 'Frame' | 'Element' }) {
  const { elements } = board.get(), hug = items.every(isAuto), ids = items.map((e) => e.id)
  const homes = items.map((e) => elements.find((f): f is FrameEl => f.id === e.frameId && f.type === 'frame'))
  // Several elements in a folder are arranged as one, so none of them can fill the frame.
  const single = (e: El, f: FrameEl) => e.groupId === f.groupId || !elements.some((x) => x !== e && x.frameId === f.id && x.groupId === e.groupId)
  const picks = SIDES.flatMap((k) => {
    const fill = items.every((e, i) => { const f = homes[i]; return !!f && single(e, f) && canFill(f, e, k) })
    if (!items.length || (!hug && !fill)) return []
    const full = homes.some((f) => isAuto(f) && (f.layout.direction === 'vertical') === (k === 'h') && f.layout[SIZE[k]] === 'hug' && !f[FILL[k]])
    return [
      <Pick key={k} label={`${of} ${SIZE[k]}`} icon={k === 'w' ? MoveHorizontal : MoveVertical} title={fill && full ? `The frame around this hugs its content, so it has no ${SIZE[k]} left to fill.` : `${k === 'w' ? 'Width' : 'Height'}: hug, fixed or fill`} value={same(items.map((e) => sizingOf(e, k))) ?? ''}
        options={([...(hug && !items.some((e) => e.source) ? ['hug'] : []), 'fixed', ...(fill ? ['fill'] : [])] as Sizing[]).map((v) => [v, NAMES[v], v === 'fill' && full])} onChange={(to) => board.patch(ids, (e) => withSizing(e, k, to as Sizing), `size-${k}:${ids.join()}`)} />
    ]
  })
  return picks.length > 0 && <div className="grid2">{picks}</div>
}

export function TitleControl({ items, change }: { items: El[]; change: (name: string, fn: (e: El) => El) => void }) {
  const frames = items.filter((e): e is FrameEl => e.type === 'frame'), on = same(frames.map((e) => !e.hideTitle))
  if (!frames.length) return null
  return <Toggle label="Show title" icon={Captions} on={on} onChange={(on) => change('title', (e) => (e.type === 'frame' ? { ...e, hideTitle: on ? undefined : true } : e))} />
}
