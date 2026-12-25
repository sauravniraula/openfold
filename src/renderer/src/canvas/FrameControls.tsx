import type { Board } from './board'
import { same } from './fields'
import { canFill, FILL, isAuto, SIDES, SIZE, sizingOf, withSizing, type Sizing } from './layout'
import type { El, FrameEl } from './model'
import { byPointer } from './Toolbar'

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
      <select key={k} aria-label={`${of} ${SIZE[k]}`} title={fill && full ? `The frame around this hugs its content, so it has no ${SIZE[k]} left to fill.` : undefined} value={same(items.map((e) => sizingOf(e, k))) ?? ''} onChange={(ev) => {
        const to = ev.target.value as Sizing
        board.patch(ids, (e) => withSizing(e, k, to), `size-${k}:${ids.join()}`)
        ev.target.blur()
      }}>
        <option value="" hidden disabled>Mixed</option>
        {([...(hug && !items.some((e) => e.source) ? ['hug'] : []), 'fixed', ...(fill ? ['fill'] : [])] as Sizing[]).map((v) => <option key={v} value={v} disabled={v === 'fill' && full}>{NAMES[v]} {SIZE[k]}</option>)}
      </select>
    ]
  })
  return picks.length > 0 && <div className="grid2">{picks}</div>
}

export function TitleControl({ items, change }: { items: El[]; change: (name: string, fn: (e: El) => El) => void }) {
  const frames = items.filter((e): e is FrameEl => e.type === 'frame'), on = frames.every((e) => !e.hideTitle)
  if (!frames.length) return null
  return (
    <div className="checks">
      <label><input type="checkbox" checked={on} ref={(el) => { if (el) el.indeterminate = !on && frames.some((e) => !e.hideTitle) }} onChange={(ev) => {
        change('title', (e) => (e.type === 'frame' ? { ...e, hideTitle: on || undefined } : e))
        if (byPointer()) ev.target.blur()
      }} />Show title</label>
    </div>
  )
}
