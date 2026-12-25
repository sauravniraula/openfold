import { ChevronUp } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Board } from './board'
import type { Tool } from './model'
import { LINE_ICONS, SHAPE_ICONS } from './shape-icons'

type Item = [tool: Tool, label: string, key?: string]
const GROUPS = {
  shapes: {
    label: 'shapes', columns: 6,
    items: [
      ['rect', 'Rectangle', 'R'], ['round-rect', 'Rounded rectangle'], ['ellipse', 'Ellipse', 'O'], ['diamond', 'Diamond', 'D'], ['triangle', 'Triangle', 'Y'], ['right-triangle', 'Right triangle'],
      ['pentagon', 'Pentagon'], ['hexagon', 'Hexagon'], ['octagon', 'Octagon'], ['parallelogram', 'Parallelogram'], ['trapezoid', 'Trapezoid'], ['cylinder', 'Cylinder'],
      ['star', 'Star'], ['heart', 'Heart'], ['cloud', 'Cloud'], ['speech-bubble', 'Speech bubble'], ['cross', 'Cross'], ['block-arrow', 'Block arrow']
    ] as Item[]
  },
  lines: { label: 'lines', columns: 4, items: [['line', 'Line', 'L'], ['arrow', 'Arrow', 'A'], ['curve', 'Curve'], ['elbow', 'Elbow']] as Item[] }
}
const ICONS = { ...SHAPE_ICONS, ...LINE_ICONS } as Record<string, (typeof SHAPE_ICONS)['rect']>
/** The last choice of each group, shared by all open boards. */
const last: Record<keyof typeof GROUPS, Tool> = { shapes: 'rect', lines: 'arrow' }

/** One toolbar button for a group of tools: it shows the last one used, and a second button opens the rest. */
export function ToolMenu({ group, tool, board }: { group: keyof typeof GROUPS; tool: Tool; board: Board }) {
  const { label, items, columns } = GROUPS[group]
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null), more = useRef<HTMLButtonElement>(null), byKey = useRef(false)
  // Tools are also picked with keys, and those count as the last choice too.
  if (items.some(([t]) => t === tool)) last[group] = tool
  const current = items.find(([t]) => t === last[group])!

  useEffect(() => {
    if (!open) return
    if (byKey.current) box.current?.querySelector<HTMLElement>('.popup [aria-pressed=true], .popup button')?.focus()
    const press = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      if (byKey.current) more.current?.focus()
    }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', press, true); window.removeEventListener('keydown', key, true) }
  }, [open])

  const button = ([id, name, key]: Item) => {
    const Icon = ICONS[id], on = tool === id
    return <button key={id} title={key ? `${name} (${key})` : name} aria-label={name} aria-pressed={on} tabIndex={on || open ? 0 : -1} onClick={() => { last[group] = id; setOpen(false); board.set({ tool: id, editing: null }) }}><Icon size={18} /></button>
  }
  return (
    <div className="tool-split" ref={box} onBlur={(e) => { if (e.relatedTarget && !box.current?.contains(e.relatedTarget)) setOpen(false) }}>
      {button(current)}
      <button
        ref={more} className="tool-more" title={`More ${label}`} aria-label={`More ${label}`} aria-haspopup="true" aria-expanded={open} tabIndex={-1}
        // A click made with the keyboard has no click count.
        onClick={(e) => { byKey.current = e.detail === 0; setOpen(!open) }}
      ><ChevronUp size={12} /></button>
      {open && <div className="popup" role="group" aria-label={`All ${label}`}><div className="shape-grid" style={{ '--columns': columns } as React.CSSProperties}>{items.map(button)}</div></div>}
    </div>
  )
}
