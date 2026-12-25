import { ChevronDown } from 'lucide-react'
import { flushSync } from 'react-dom'
import { byPointer } from './Toolbar'

/** The small controls of the properties panel. An icon says which property it is, its title has the name. Words are left for values. */
export type Icon = React.ComponentType<{ size?: number; className?: string }>
/** For what Lucide has no icon, on the same grid with the same pen. `faint` parts stand back. */
const drawn = (d: string, faint = ''): Icon => ({ size = 24, className = '' }) => (
  <svg className={`lucide ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{faint && <path d={faint} opacity={0.4} />}<path d={d} /></svg>
)
export const ICONS = {
  solid: drawn('M3 12h18'), dashed: drawn('M3 12h4M10 12h4M17 12h4'), dotted: drawn('M4 12h.01M9.33 12h.01M14.66 12h.01M20 12h.01'),
  inside: drawn('M8 8h8v8H8Z', 'M3 3h18v18H3Z'), center: drawn('M5.5 5.5h13v13h-13Z', 'M2 2h20v20H2ZM9 9h6v6H9Z'), outside: drawn('M3 3h18v18H3Z', 'M8 8h8v8H8Z'),
  fill: drawn('M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7.5 8h9M7.5 12h9M7.5 16h9'),
  linear: drawn('M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7.5 16.5h9M7.5 12.5h9M7.5 8.5h.01M12 8.5h.01M16.5 8.5h.01'),
  radial: drawn('M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z'),
  startArrow: drawn('M21 12H4M9 6.5 3.5 12 9 17.5'), endArrow: drawn('M3 12h17M15 6.5l5.5 5.5-5.5 5.5'),
  lines: drawn('M4 6h16M4 12h16M5 18h.01M10 18h.01M15 18h.01'), angle: drawn('M20 19H4L15 5M12.5 19a9 9 0 0 0-2.8-7'),
  sides: drawn('M4 8v8M20 8v8M8 4h8M8 20h8'), corners: drawn('M3 8V6a3 3 0 0 1 3-3h2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2'),
  stroke: drawn('M4 4h16v16H4Z'), spread: drawn('M9 9h6v6H9Z', 'M3 3h18v18H3Z'), blur: drawn('M12 3v.01M12 21v.01M3 12h.01M21 12h.01M5.6 5.6h.01M18.4 5.6h.01M5.6 18.4h.01M18.4 18.4h.01M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'),
  dropShadow: drawn('M4 3h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z', 'M20 8v12H8'), innerShadow: drawn('M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z', 'M8 17V8h9')
} satisfies Record<string, Icon>

const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }
/** One of a few, as icons. `value` is null when the selection has mixed values. `title` is what tooltips call it, if not `label`. Arrow keys choose, so all of it is a single Tab stop. */
export function Seg<T extends string>({ label, title = label, value, options, onChange, disabled, wide }: { label: string; title?: string; value: T | null; options: readonly (readonly [T, string, Icon])[]; onChange: (v: T) => void; disabled?: boolean; /** Across the top of a popup, where the names say enough. */ wide?: boolean }) {
  const on = options.findIndex(([v]) => v === value)
  return <div className={wide ? 'seg wide' : 'seg'} role="radiogroup" aria-label={label} onKeyDown={(e) => {
    const by = STEPS[e.key], i = [...e.currentTarget.children].indexOf(e.target as Element), panel = e.currentTarget.closest('.panel, [role=dialog]')
    if (!by || i < 0) return
    e.preventDefault()
    e.stopPropagation()
    flushSync(() => onChange(options.at((i + by) % options.length)![0]))
    // A choice can change what is around it, and then this is another row of buttons.
    panel?.querySelector<HTMLElement>(`[role=radiogroup][aria-label="${label}"] [aria-checked=true]`)?.focus()
  }}>{options.map(([v, name, Icon], i) =>
    <button key={v} role="radio" aria-checked={i === on} tabIndex={i === Math.max(0, on) ? 0 : -1} aria-label={name} title={wide ? name : `${title}: ${name.toLowerCase()}`} disabled={disabled} onClick={() => { if (i !== on) onChange(v) }}><Icon size={15} /></button>)}</div>
}

/** One of many, as words behind an icon. */
export function Pick({ label, icon: Icon, value, options, onChange, title }: { label: string; icon: Icon; value: string; options: readonly (readonly [string, string, boolean?])[]; onChange: (v: string) => void; title?: string }) {
  return <label className="iconed" title={title ?? label}><Icon size={14} /><select aria-label={label} value={value} onChange={(e) => { onChange(e.target.value); if (byPointer()) e.target.blur() }}>
    <option value="" hidden disabled>Mixed</option>{options.map(([v, name, off]) => <option key={v} value={v} disabled={off}>{name}</option>)}
  </select><ChevronDown size={12} /></label>
}

/** A list of things to add behind a plus. */
export function Add({ label, icon: Icon, options, onAdd }: { label: string; icon: Icon; options: readonly (readonly [string, string])[]; onAdd: (v: string) => void }) {
  return <label className="add" title={label}><Icon size={16} /><select aria-label={label} value="" onChange={(e) => { onAdd(e.target.value); e.target.blur() }}><option value="" hidden disabled>Add…</option>{options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select></label>
}

/** `on` is null when the selection has mixed values. */
export function Toggle({ label, icon: Icon, on, onChange, disabled }: { label: string; icon: Icon; on: boolean | null; onChange: (on: boolean) => void; disabled?: boolean }) {
  return <button className="toggle" title={label} aria-label={label} aria-pressed={on ?? 'mixed'} disabled={disabled} onClick={() => onChange(!on)}><Icon size={16} /></button>
}
