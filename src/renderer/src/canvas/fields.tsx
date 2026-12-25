import { Palette as PaletteIcon, SwatchBook, Variable as VariableIcon } from 'lucide-react'
import { createContext, useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { Board } from './board'
import type { BoardColor } from './colors'
import { Seg, type Icon } from './controls'
import type { El } from './model'
import { byPointer } from './Toolbar'
import { hasSlot, slotValue, splitName, type SizeSlot, type VarSlot } from './values'
import { VariableList } from './Variables'

const SWATCHES = [['#1f2430', 'Ink'], ['#ffffff', 'White'], ['#dbe7ff', 'Light blue'], ['#2f5bea', 'Blue'], ['#d8f3e3', 'Light green'], ['#1e9e62', 'Green'], ['#ffe58a', 'Yellow'], ['#e58a00', 'Orange'], ['#ffd9d6', 'Light red'], ['#d93a34', 'Red'], ['#ead9ff', 'Light purple'], ['#7c3aed', 'Purple']]
const round = (v: number) => Math.round(v * 100) / 100
/** The value every item shares, or null when they differ. */
export const same = <T,>(values: T[]): T | null => (values.length && values.every((v) => v === values[0]) ? values[0] : null)

/** The named colours that colour fields offer. `add` names a colour and hands over its id. */
export const Palette = createContext<{ board: Board; colors: BoardColor[]; add: (color: string, use: (id: string) => void) => void } | null>(null)

/** A text field that commits on Enter and blur and cancels on Escape. `value` is null when the selection has mixed values. */
export function Field({ value, name, placeholder, onCommit, onStep, ...rest }: { value: string | null; name: string; onCommit: (text: string) => void; onStep?: (by: number, draft: string | null) => void } & Pick<React.ComponentProps<'input'>, 'inputMode' | 'disabled' | 'placeholder'>) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  return (
    <input
      {...rest} type="text" value={draft ?? value ?? ''} placeholder={value === null ? 'Mixed' : placeholder} aria-label={name} spellCheck={false}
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

/** The board and the elements a change in the panel reaches, for the fields that can follow a variable. */
export const Bound = createContext<{ board: Board; items: El[] } | null>(null)

/** Which variable the elements follow in a slot, and how to change that. Null where nothing can follow one. */
export function useVariable(slot: VarSlot | undefined) {
  const bound = useContext(Bound), of = slot && bound?.items.filter((e) => hasSlot(e, slot))
  if (!of?.length) return null
  const { board } = bound!, ids = of.map((e) => e.id), id = same(of.map((e) => e.refs?.[slot!]))
  return {
    board, now: (slot === 'font' ? board.get().fonts : board.get().sizes).find((v) => v.id === id),
    /** What a new size would be. Several elements show the box around them, which is the size of none of them. */
    size: slot === 'font' ? null : (same(of.map((e) => slotValue(e, slot!))) ?? null),
    pick: (to: string | null) => board.bind(slot!, to, ids),
    /** Naming a value and following it is one step to undo. */
    add: (value: number | string | undefined) => { board.nameValue(slot!, value, '', ids) }
  }
}

/**
 * `name` is what assistive technology reads when the label is terse, and what the tooltip says. `step` is what an arrow key adds.
 * With `none`, zero shows as that word, and emptying the field sets it. `slot` lets it follow a variable, whose name then replaces the number.
 */
export function Num({ label, name = label, icon: Icon, after, slot, value, onChange, min = -Infinity, max = Infinity, step = 1, none, disabled }: { label: string; name?: string; /** Says what it is instead of the label. */ icon?: Icon; /** A button at its end. */ after?: React.ReactNode; slot?: SizeSlot; value: number | null; onChange: (v: number) => void; min?: number; max?: number; step?: number; none?: string; disabled?: boolean }) {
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
  const variable = useVariable(slot), follows = value === null ? undefined : variable?.now, [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const pick = usePopup(open, setOpen, root, trigger, popup, () => popup.current!.querySelector('input')!.focus())
  const lead = Icon ? <Icon size={14} className="lead" /> : <span>{label}</span>
  const plain = (
    <label className="num" title={Icon || label !== name ? name : undefined}>
      {lead}
      <Field
        name={name} disabled={disabled} inputMode="decimal" placeholder={none} value={value === null ? null : none && !value ? '' : String(round(value))} onCommit={(s) => apply(none && !s.trim() ? 0 : parse(s))}
        onStep={(by, draft) => { const from = parse(draft) ?? value; if (from !== null) apply(round(from + by * step)) }}
      />
    </label>
  )
  if (!variable && !after) return plain
  return (
    <div className="field" ref={root} data-after={after ? '' : undefined} data-open={open || undefined}>
      {follows ? <div className="num">{lead}</div> : plain}
      {variable && (follows
        ? <button ref={trigger} className="chip" aria-label={`${name}: ${follows.name}`} title={`${name}: ${follows.name}, ${round(value!)}`} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}><span>{splitName(follows.name).name}</span></button>
        : <button ref={trigger} className="bind" aria-label={`Use a variable for ${name.toLowerCase()}`} title="Use a variable" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}><VariableIcon size={13} /></button>)}
      {after}
      {open && variable && <div className="popup variable-popup" role="dialog" aria-label={`Variables for ${name.toLowerCase()}`} ref={popup}>
        <VariableList board={variable.board} kind="size" value={variable.size === null ? 'mixed' : String(round(variable.size))} current={follows?.id} onPick={(id) => pick(() => variable.pick(id))} onNew={() => { const { size } = variable; if (size !== null) pick(() => variable.add(size)) }} />
      </div>}
    </div>
  )
}

/** The two parts of a popup for a value that can also follow a variable. */
export type Tab = 'own' | 'named'
export const Tabs = ({ label, own, icon, tab, onChange }: { label: string; own: string; icon: Icon; tab: Tab; onChange: (tab: Tab) => void }) =>
  <Seg<Tab> wide label={label} value={tab} options={[['own', own, icon], ['named', 'Variables', SwatchBook]]} onChange={onChange} />

/** Webviews without a colour picker turn the input into a text box; the hex field covers for it there. */
const HAS_PICKER = (() => { const i = document.createElement('input'); i.type = 'color'; return i.type === 'color' })()
const parseHex = (s: string) => {
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s.trim())?.[1].toLowerCase()
  return hex ? `#${hex.length === 3 ? hex.replace(/./g, '$&$&') : hex}` : null
}

const ARROWS: Record<string, number> = { ArrowLeft: -2, ArrowRight: 2, ArrowUp: -1, ArrowDown: 1 }

/** Places a popup beside the panel it belongs to and closes it on Escape and on a press elsewhere. Returns what does something and closes it. */
export function usePopup(open: boolean, setOpen: (open: boolean) => void, root: RefObject<HTMLElement | null>, trigger: RefObject<HTMLElement | null>, popup: RefObject<HTMLElement | null>, focus: () => void): (run: () => void) => void {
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
    // Another part of the popup can be higher.
    const size = new ResizeObserver(place)
    size.observe(popup.current!)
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
      size.disconnect()
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  return (run) => {
    flushSync(() => { setOpen(false); run() })
    // Pointer use leaves the keyboard with the canvas.
    if (!byPointer()) trigger.current?.focus()
  }
}

/**
 * One row that shows a colour and opens a popover to change it.
 * `onPick` runs when the custom picker opens; `live` marks the stream of changes it then sends.
 * `link` is the named colour the value is, and `ref` the one that was picked. `plain` leaves named colours out.
 * An `icon` says what it is instead of the title, and the tooltip has the name. `children` are controls at the end of the row.
 */
export function Color({ label, title = label, icon: Icon, children, value, link, onChange, onPick, none, plain }: { label: string; title?: string; icon?: Icon; children?: React.ReactNode; value: string | null; link?: string | null; onChange: (v: string, live?: boolean, ref?: string) => void; onPick: () => void; /** Offers no color, under this word if it is one. */ none?: boolean | string; plain?: boolean }) {
  const palette = useContext(Palette), named = plain || !palette ? undefined : palette, linked = value === null ? undefined : named?.colors.find((c) => c.id === link)
  const [open, setOpen] = useState(false), [tab, setTab] = useState<Tab>('own')
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const current = value?.toLowerCase(), shown = value === null ? 'Mixed' : linked ? linked.name : current === 'none' ? (typeof none === 'string' ? none : 'None') : current
  const swatches = () => [...popup.current!.querySelectorAll<HTMLElement>('.swatches .swatch')]
  const pick = usePopup(open, setOpen, root, trigger, popup, () => { if (!byPointer()) (popup.current!.querySelector<HTMLElement>('[aria-pressed=true]') ?? swatches()[0] ?? popup.current!.querySelector('input')).focus() })
  const swatch = (c: string, title: string, name: string) => (
    <button key={c} className={`swatch ${c === 'none' ? 'none' : ''}`} style={c === 'none' ? undefined : { background: c }} title={title} aria-label={name} aria-pressed={current === c && !linked} onClick={() => { if (current !== c || linked) onChange(c) }} />
  )
  return (
    <div className={Icon ? 'color led' : 'color'} role="group" aria-label={label} ref={root} onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
      {!Icon && title && <h3>{title}</h3>}
      <button ref={trigger} className="color-value" aria-label={`${label} color: ${shown}`} aria-haspopup="dialog" aria-expanded={open} title={linked ? `${title || label}: ${linked.name}, ${current}` : Icon || !title ? title || label : undefined} onClick={() => { setTab(linked ? 'named' : 'own'); setOpen(!open) }}>
        {Icon && <Icon size={14} className="lead" />}
        <span className={`swatch ${value === null ? 'mixed' : current === 'none' ? 'none' : ''}`} style={value === null || current === 'none' ? undefined : { background: value }} />
        {linked ? <span className="chip"><span>{splitName(linked.name).name}</span></span> : <span className="grow">{shown}</span>}
      </button>
      {children}
      {open && (
        <div className="popup color-popup" role="dialog" aria-label={`${label} color`} ref={popup}>
          {named && <Tabs label="Kind of color" own="Any color" icon={PaletteIcon} tab={tab} onChange={setTab} />}
          {named && tab === 'named' ? <VariableList board={named.board} kind="color" value={current && current !== 'none' ? current : 'mixed'} current={linked?.id} onPick={(id) => {
            const to = named.colors.find((c) => c.id === id)
            pick(() => { if (to !== linked) onChange(to?.light ?? value!, false, to?.id) })
          }} onNew={() => { if (current && current !== 'none') pick(() => named.add(value!, (id) => onChange(value!, false, id))) }} /> : <>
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
            <label className="num" title="Hex"><span>#</span><Field name={`${label} hex`} value={value?.replace('#', '') ?? null} onCommit={(s) => { const c = parseHex(s); if (c && (c !== current || linked)) onChange(c) }} /></label>
            {none && swatch('none', 'None', `${label} none`)}
          </div>
          </>}
        </div>
      )}
    </div>
  )
}
