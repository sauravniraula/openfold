import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { byPointer } from './Toolbar'

const SWATCHES = [['#1f2430', 'Ink'], ['#ffffff', 'White'], ['#dbe7ff', 'Light blue'], ['#2f5bea', 'Blue'], ['#d8f3e3', 'Light green'], ['#1e9e62', 'Green'], ['#ffe58a', 'Yellow'], ['#e58a00', 'Orange'], ['#ffd9d6', 'Light red'], ['#d93a34', 'Red'], ['#ead9ff', 'Light purple'], ['#7c3aed', 'Purple']]
const round = (v: number) => Math.round(v * 100) / 100
/** The value every item shares, or null when they differ. */
export const same = <T,>(values: T[]): T | null => (values.length && values.every((v) => v === values[0]) ? values[0] : null)

/** A text field that commits on Enter and blur and cancels on Escape. `value` is null when the selection has mixed values. */
function Field({ value, name, onCommit, onStep, ...rest }: { value: string | null; name: string; onCommit: (text: string) => void; onStep?: (by: number, draft: string | null) => void } & Pick<React.ComponentProps<'input'>, 'inputMode' | 'disabled'>) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  return (
    <input
      {...rest} type="text" value={draft ?? value ?? ''} placeholder={value === null ? 'Mixed' : undefined} aria-label={name} spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setDraft(null)
        if (draft !== null && !cancelled.current) onCommit(draft)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') {
          cancelled.current = true
          e.currentTarget.blur()
          cancelled.current = false
        } else if (onStep && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault()
          setDraft(null)
          onStep((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1), draft)
        }
      }}
    />
  )
}

/** `name` is what assistive technology reads when the label is terse. */
/** `step` is what an arrow key adds. */
export function Num({ label, name = label, value, onChange, min = -Infinity, max = Infinity, step = 1, disabled }: { label: string; name?: string; value: number | null; onChange: (v: number) => void; min?: number; max?: number; step?: number; disabled?: boolean }) {
  const parse = (s: string | null) => {
    const v = s?.trim() ? Number(s) : NaN
    // Larger numbers lose whole-pixel precision and can overflow to Infinity, which a board file cannot store.
    return Math.abs(v) <= Number.MAX_SAFE_INTEGER ? v : null
  }
  const apply = (v: number | null) => {
    if (v === null) return
    const next = Math.max(min, Math.min(max, v))
    if (value === null || round(next) !== round(value)) onChange(next)
  }
  return (
    <label className="num">
      <span>{label}</span>
      <Field
        name={name} disabled={disabled} inputMode="decimal" value={value === null ? null : String(round(value))} onCommit={(s) => apply(parse(s))}
        onStep={(by, draft) => { const from = parse(draft) ?? value; if (from !== null) apply(round(from + by * step)) }}
      />
    </label>
  )
}

/** Webviews without a colour picker turn the input into a text box; the hex field covers for it there. */
const HAS_PICKER = (() => { const i = document.createElement('input'); i.type = 'color'; return i.type === 'color' })()
const parseHex = (s: string) => {
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s.trim())?.[1].toLowerCase()
  return hex ? `#${hex.length === 3 ? hex.replace(/./g, '$&$&') : hex}` : null
}

const ARROWS: Record<string, number> = { ArrowLeft: -2, ArrowRight: 2, ArrowUp: -1, ArrowDown: 1 }

/** Places a popup beside the panel it belongs to and closes it on Escape and on a press elsewhere. */
export function usePopup(open: boolean, setOpen: (open: boolean) => void, root: RefObject<HTMLElement | null>, trigger: RefObject<HTMLElement | null>, popup: RefObject<HTMLElement | null>, focus: () => void): void {
  useLayoutEffect(() => {
    if (!open) return
    // Beside the panel, which would clip it, and level with its row.
    const place = () => {
      const p = popup.current!, panel = root.current!.closest('.panel')!.getBoundingClientRect()
      p.style.left = `${Math.max(8, panel.left - p.offsetWidth - 10)}px`
      p.style.top = `${Math.max(8, Math.min(trigger.current!.getBoundingClientRect().top - 12, window.innerHeight - p.offsetHeight - 12))}px`
    }
    place()
    focus()
    const outside = (e: PointerEvent) => {
      if (root.current!.contains(e.target as Node)) return
      // A half-typed value is applied on blur, which closing first would skip.
      if (root.current!.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
      setOpen(false)
    }
    // Before the board, where Escape clears the selection.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      const inside = popup.current!.contains(document.activeElement)
      // Closed first: moving the focus out of the field would apply the value this drops.
      flushSync(() => setOpen(false))
      if (inside) trigger.current!.focus()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
}

/**
 * One row that shows a colour and opens a popover to change it.
 * `onPick` runs when the custom picker opens; `live` marks the stream of changes it then sends.
 */
export function Color({ label, value, onChange, onPick, none }: { label: string; value: string | null; onChange: (v: string, live?: boolean) => void; onPick: () => void; none?: boolean }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const current = value?.toLowerCase(), shown = value === null ? 'Mixed' : current === 'none' ? 'None' : current
  const swatches = () => [...popup.current!.querySelectorAll<HTMLElement>('.swatches .swatch')]
  usePopup(open, setOpen, root, trigger, popup, () => { if (!byPointer()) (popup.current!.querySelector<HTMLElement>('[aria-pressed=true]') ?? swatches()[0]).focus() })
  const swatch = (c: string, title: string, name: string) => (
    <button key={c} className={`swatch ${c === 'none' ? 'none' : ''}`} style={c === 'none' ? undefined : { background: c }} title={title} aria-label={name} aria-pressed={current === c} onClick={() => { if (current !== c) onChange(c) }} />
  )
  return (
    <div className="color" role="group" aria-label={label} ref={root} onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
      <h3>{label}</h3>
      <button ref={trigger} className="color-value" aria-label={`${label} color: ${shown}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`swatch ${value === null ? 'mixed' : current === 'none' ? 'none' : ''}`} style={value === null || current === 'none' ? undefined : { background: value }} />
        <span className="grow">{shown}</span>
      </button>
      {open && (
        <div className="popup color-popup" role="dialog" aria-label={`${label} color`} ref={popup}>
          {/* Columns pair a light colour with its strong one. */}
          <div
            className="swatches"
            onKeyDown={(e) => {
              const all = swatches(), i = all.indexOf(e.target as HTMLElement), by = ARROWS[e.key]
              if (i < 0 || !by) return
              e.preventDefault()
              e.stopPropagation()
              all[i + by]?.focus()
            }}
          >{SWATCHES.map(([c, title]) => swatch(c, title, `${label} ${c}`))}</div>
          <div className="color-custom">
            {HAS_PICKER && <input type="color" aria-label={`${label} custom`} title="Custom color" value={/^#[0-9a-f]{6}$/i.test(value ?? '') ? value! : '#ffffff'} onClick={onPick} onChange={(e) => onChange(e.target.value, true)} />}
            <label className="num"><span>Hex</span><Field name={`${label} hex`} value={value} onCommit={(s) => { const c = parseHex(s); if (c && c !== current) onChange(c) }} /></label>
            {none && swatch('none', 'None', `${label} none`)}
          </div>
        </div>
      )}
    </div>
  )
}
