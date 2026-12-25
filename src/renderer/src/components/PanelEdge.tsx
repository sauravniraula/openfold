import type { Limits } from '../lib/panels'

interface Props {
  label: string
  className: string
  /** The chosen width. The one on screen can be smaller where room is short. */
  width: number
  limits: Limits
  /** Which side of the edge the panel is on. */
  panel: 'left' | 'right'
  /** The width on screen, 0 when folded. */
  measure: () => number
  onResize: (width: number) => void
  onFold: (folded: boolean) => void
}

/**
 * The draggable edge of a panel. Pulling it almost shut folds the panel, and pulling it back, in the same drag or later,
 * opens it again. A double-click restores the usual width.
 */
export function PanelEdge({ label, className, width, limits, panel, measure, onResize, onFold }: Props) {
  const way = panel === 'left' ? 1 : -1
  const clamp = (w: number) => Math.round(Math.max(limits.min, Math.min(limits.max, w)))
  return (
    <div
      className={className} data-ui role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0} title="Drag to resize or fold"
      aria-valuenow={width} aria-valuemin={limits.min} aria-valuemax={limits.max}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        const { clientX: x, pointerId } = e, start = measure(), kept = start ? clamp(start) : width, { dataset } = document.documentElement
        let folded = !start, moved = false
        // On the window, because the edge itself goes away with a panel that folds.
        const move = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return
          moved ||= Math.abs(ev.clientX - x) > 3
          if (!moved) return
          const next = start + way * (ev.clientX - x), shut = next < limits.min * 0.6
          if (shut !== folded) {
            folded = shut
            // It comes back as wide as it was, not as narrow as the drag left it.
            if (shut) onResize(kept)
            onFold(shut)
          }
          if (!shut) onResize(clamp(next))
        }
        const end = (ev: Event) => {
          if (ev instanceof PointerEvent && ev.pointerId !== pointerId) return
          window.removeEventListener('pointermove', move)
          for (const n of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(n, end)
          delete dataset.resizing
          // A click on the edge of a folded panel opens it.
          if (!moved && folded && ev.type === 'pointerup') onFold(false)
        }
        dataset.resizing = ''
        window.addEventListener('pointermove', move)
        for (const n of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(n, end)
      }}
      onDoubleClick={() => onResize(limits.start)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key], now = measure()
        if (!step && e.key !== 'Enter') return
        e.preventDefault()
        e.stopPropagation()
        if (!step || !now) onFold(!!now)
        else onResize(clamp(now + way * step))
      }}
    />
  )
}
