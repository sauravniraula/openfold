import { Check, ChevronRight, Moon, Palette, Plus, Ruler, Search, Sun, Trash2, Type, Unlink, Variable as VariableIcon, X } from 'lucide-react'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { create, useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { activeDoc, toast } from '../lib/docs'
import type { Board, BoardState } from './board'
import { freeName, MAX_COLORS, type BoardColor } from './colors'
import { Color, Field } from './fields'
import { FontPicker } from './FontPicker'
import { panelInput } from './Toolbar'
import { joinName, MAX_SIZE, splitName, type BoardFont, type BoardSize, type Kind } from './values'

/** Named values. A color has one for light and one for dark frames, a size and a font have one. */
export const KINDS: [Kind, string, string, typeof Ruler][] = [['color', 'Colors', 'color', Palette], ['size', 'Sizes', 'size', Ruler], ['font', 'Fonts', 'font', Type]]
const wordOf = (kind: Kind) => KINDS.find(([k]) => k === kind)![2]

type Variable = { id: string; name: string } & ({ kind: 'color'; light: string; dark?: string } | { kind: 'size'; value: number } | { kind: 'font'; font?: string })
const listOf = (s: Pick<BoardState, 'colors' | 'sizes' | 'fonts'>, kind: Kind): Variable[] =>
  kind === 'color' ? s.colors.map((x) => ({ kind, ...x })) : kind === 'size' ? s.sizes.map((x) => ({ kind, ...x })) : s.fonts.map((x) => ({ kind, ...x }))
const textOf = (x: Variable) => (x.kind === 'color' ? x.light : x.kind === 'size' ? String(x.value) : (x.font ?? 'System'))
const useVariables = (board: Board): Record<Kind, Variable[]> => {
  const s = useStore(board.store, useShallow((s) => ({ colors: s.colors, sizes: s.sizes, fonts: s.fonts })))
  return { color: listOf(s, 'color'), size: listOf(s, 'size'), font: listOf(s, 'font') }
}
/** By group, in the order they first appear. What has no group comes first. */
const byGroup = (list: Variable[]): [string, Variable[]][] => {
  const all = new Map<string, Variable[]>([['', []]])
  for (const x of list) { const { group } = splitName(x.name); all.set(group, [...(all.get(group) ?? []), x]) }
  return [...all].filter(([, l]) => l.length)
}
const matching = (list: Variable[], query: string) => { const q = query.trim().toLowerCase(); return q ? list.filter((x) => x.name.toLowerCase().includes(q)) : list }

/** What a variable looks like: its color, its letters, or a bar as long as the size, up to what fits. */
export function Glyph({ of }: { of: Variable }) {
  if (of.kind === 'color') return <span className="swatch" style={{ background: of.light }} />
  if (of.kind === 'font') return <span className="glyph font-glyph" style={of.font ? { fontFamily: `'${of.font}'` } : undefined}>Ag</span>
  const svg = (d: string) => <span className="glyph"><svg width={18} height={18} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg></span>
  if (/radius|corner/i.test(splitName(of.name).group)) { const r = Math.max(2, Math.min(11, of.value / 3)); return svg(`M3 15V${3 + r}A${r} ${r} 0 0 1 ${3 + r} 3H15`) }
  const half = Math.max(1.5, Math.min(8, of.value / 5))
  return svg(`M${9 - half} 5.5v7M${9 + half} 5.5v7M${9 - half} 9H${9 + half}`)
}

const SearchField = ({ value, onChange, onKeyDown }: { value: string; onChange: (text: string) => void; onKeyDown?: React.KeyboardEventHandler }) => (
  <label className="num"><Search size={14} /><input type="text" aria-label="Search variables" placeholder="Search" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} /></label>
)

/** The variables a field can follow, in the same popup for every kind of field. */
export function VariableList({ board, kind, value, current, onPick, onNew }: { board: Board; kind: Kind; value: string; /** The one that is followed. */ current?: string | null; /** With null the field stops following. */ onPick: (id: string | null) => void; onNew: () => void }) {
  const all = useVariables(board)[kind], [query, setQuery] = useState(''), rows = useRef<HTMLDivElement>(null)
  const found = matching(all, query), options = () => [...rows.current!.querySelectorAll<HTMLElement>('[role=option]')]
  // Opens at the one in use.
  useLayoutEffect(() => rows.current!.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }), [])
  const move = (e: React.KeyboardEvent) => {
    const by = ({ ArrowDown: 1, ArrowUp: -1 } as Record<string, number>)[e.key]
    if (!by) return
    e.preventDefault()
    e.stopPropagation()
    const list = options(), i = list.indexOf(e.target as HTMLElement) + by
    // Above the first one is the search.
    if (i < 0) (e.currentTarget.querySelector('input') as HTMLElement).focus()
    else list[i]?.focus()
  }
  return <div className="variable-list" onKeyDown={move}>
    <SearchField value={query} onChange={setQuery} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && query.trim()) { e.preventDefault(); options()[0]?.click() } }} />
    <div ref={rows} className="variable-rows" role="listbox" aria-label="Variables">
      {byGroup(found).map(([group, list]) => <Fragment key={group}>
        {group && <h3>{group}</h3>}
        {list.map((x) => <button key={x.id} role="option" aria-selected={x.id === current} onClick={() => onPick(x.id)}><Glyph of={x} /><span className="grow">{splitName(x.name).name}</span><span className="muted">{textOf(x)}</span><span className="check">{x.id === current && <Check size={13} />}</span></button>)}
      </Fragment>)}
      {!found.length && <p className="muted">{all.length ? `No ${wordOf(kind)} with that name.` : `No ${wordOf(kind)} has a name yet.`}</p>}
    </div>
    <div className="variable-foot">
      <button disabled={value === 'mixed' || all.length >= MAX_COLORS} title={all.length >= MAX_COLORS ? `A board can have ${MAX_COLORS} ${wordOf(kind)}s` : undefined} onClick={onNew}><Plus size={14} />New from {value}</button>
      {current && <button title="Detach. The value stays" aria-label="Detach" onClick={() => onPick(null)}><Unlink size={14} /></button>}
    </div>
  </div>
}

/** Which board has the editor open, and at what. */
const useEditor = create<{ board: Board | null; kind: Kind }>(() => ({ board: null, kind: 'color' }))
/** Opens the editor on the board in front, or closes it. */
export function openVariables(kind: Kind | null): void {
  const doc = activeDoc()
  useEditor.setState(kind && doc?.kind === 'canvas' ? { board: doc.board, kind } : { board: null })
}

/** On an empty selection: the way to the variables, one row for each kind. */
export function VariableRows({ board }: { board: Board }) {
  const all = useVariables(board)
  return <section className="variable-kinds" aria-label="Variables">
    <header><h3>Variables</h3><button aria-label="Edit variables" title="Edit variables" onClick={() => openVariables('color')}><VariableIcon size={15} /></button></header>
    {KINDS.map(([kind, name, , Icon]) => <button key={kind} aria-label={`${name}, ${all[kind].length}`} onClick={() => openVariables(kind)}>
      <Icon size={14} /><span>{name}</span>
      <span className="grow">{kind === 'color' && all.color.slice(0, 6).map((x) => <i key={x.id} className="swatch" style={{ background: textOf(x) }} />)}</span>
      <span className="muted">{all[kind].length}</span><ChevronRight size={13} />
    </button>)}
  </section>
}

/** All variables of the board, over the canvas, so that a change is seen at once. */
export function VariableEditor({ board }: { board: Board }) {
  const open = useEditor((s) => s.board === board), [layout, setLayout] = useState<Element | null>(null)
  // Next to the canvas in the page rather than in it: the canvas would clip the pickers.
  return open ? <><i hidden ref={(el) => { if (el) setLayout(el.closest('.canvas-layout')) }} />{layout && createPortal(<Editor board={board} />, layout)}</> : null
}

/** How many elements follow each variable. Counted again once the board rests, not on every step of a drag. */
function useUses(board: Board): Map<string, number> {
  const [uses, setUses] = useState(() => board.uses())
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = board.store.subscribe((s, was) => {
      if (s.elements === was.elements && s.others === was.others) return
      clearTimeout(timer)
      timer = setTimeout(() => setUses(board.uses()), 150)
    })
    return () => { stop(); clearTimeout(timer) }
  }, [board])
  return uses
}

const CLIPBOARD = ['copy', 'cut', 'paste', 'beforecopy', 'beforecut', 'beforepaste']
const isText = (t: EventTarget | null) => t instanceof HTMLInputElement && t.type === 'text'

function Editor({ board }: { board: Board }) {
  const kind = useEditor((s) => s.kind), all = useVariables(board), uses = useUses(board), narrow = useStore(board.store, (s) => s.viewport.w < 560)
  const [picked, setGroup] = useState<string | null>(null), [query, setQuery] = useState(''), [naming, setNaming] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null), word = wordOf(kind), mine = all[kind], groups = byGroup(mine)
  const group = groups.some(([g]) => g === picked) ? picked : null
  // A search looks through all groups.
  const shown = query.trim() ? byGroup(matching(mine, query)) : groups.filter(([g]) => group === null || g === group)

  const rest = () => root.current?.focus({ preventScroll: true })
  useEffect(() => {
    const was = document.activeElement, el = root.current!
    rest()
    // While the focus is in here, the clipboard is not for the elements behind.
    const own = (e: Event) => { if (el.contains(document.activeElement) && !isText(document.activeElement)) e.stopPropagation() }
    CLIPBOARD.forEach((n) => window.addEventListener(n, own, true))
    return () => {
      CLIPBOARD.forEach((n) => window.removeEventListener(n, own, true))
      // Someone who went on to the canvas stays there.
      if ((el.contains(document.activeElement) || document.activeElement === document.body) && was instanceof HTMLElement && was.isConnected && was !== document.body) was.focus({ preventScroll: true })
    }
  }, [])
  const go = (kind: Kind) => { setGroup(null); setQuery(''); setNaming(null); useEditor.setState({ kind }) }

  /** Where the running drag in a color picker left the board. Anything else in between, such as undo, starts a new step. */
  const drag = useRef<{ key: string; at: object } | null>(null)
  const save = (id: string, change: object, live = false) => {
    const s = board.get(), at = <T extends { id: string }>(list: T[]) => list.map((x) => (x.id === id ? { ...x, ...change } : x)), key = `${kind}-${id}-${Object.keys(change)[0]}`
    if (live) {
      const now = board.snapshot() as unknown as Record<string, unknown>, was = drag.current?.at as Record<string, unknown> | undefined
      if (drag.current?.key !== key || Object.keys(now).some((k) => now[k] !== was![k])) board.mark()
    }
    if (kind === 'color') board.setColors(at<BoardColor>(s.colors), { key, live })
    else if (kind === 'size') board.setSizes(at<BoardSize>(s.sizes), { key, live })
    else board.setFonts(at<BoardFont>(s.fonts), { key, live })
    if (live) drag.current = { key, at: board.snapshot() }
  }
  const endDrag = () => { drag.current = null }

  const add = () => {
    // A file is read up to this many.
    if (mine.length >= MAX_COLORS) return toast(`A board can have ${MAX_COLORS} ${word}s.`, true)
    const name = group ? joinName(group, word[0].toUpperCase() + word.slice(1)) : undefined
    const id = kind === 'color' ? board.addColor(against(board.get().background), name) : kind === 'size' ? board.addSize(8, name) : board.addFont(undefined, name)
    setQuery('')
    setNaming(id)
  }
  const rename = (x: Variable, text: string | null) => {
    setNaming(null)
    const typed = text?.trim()
    if (!typed) return
    // A name alone stays in its group. With a slash in front it leaves it.
    const old = splitName(x.name), to = typed.includes('/') ? splitName(typed.replace(/^\/\s*/, '')) : { group: old.group, name: typed }
    if (!to.name.trim()) return
    const name = joinName(to.group, to.name)
    if (name === x.name) return
    save(x.id, { name: freeName(mine, name, x.id) })
    // It stays in sight, wherever it went.
    if (group !== null && to.group !== group) setGroup(null)
    if (!matching([{ ...x, name }], query).length) setQuery('')
  }
  const remove = (x: Variable) => {
    const left = <T extends { id: string }>(list: T[]) => list.filter((y) => y.id !== x.id), s = board.get()
    if (kind === 'color') board.setColors(left(s.colors))
    else if (kind === 'size') board.setSizes(left(s.sizes))
    else board.setFonts(left(s.fonts))
    rest()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const undoing = (e.metaKey || e.ctrlKey) && /^[zy]$/i.test(e.key), left = isText(e.target)
    // Undo and redo are for the board. No other key goes past the editor.
    if (!undoing) e.stopPropagation()
    // WebKit would leave the page with it.
    if (e.key === 'Backspace' && !left) e.preventDefault()
    if (e.key === 'Escape' && !e.nativeEvent.isComposing && !left) return e.preventDefault(), openVariables(null)
    // A field gives up the focus with Enter and Escape. It stays in the editor.
    if ((e.key === 'Enter' || e.key === 'Escape') && document.activeElement === document.body) rest()
  }
  const value = (x: Variable) => {
    const { name } = splitName(x.name)
    if (x.kind === 'color') return <>
      <Color label={`${name} light`} title="" value={x.light} onPick={endDrag} onChange={(light, live) => save(x.id, { light }, live)} plain />
      <Color label={`${name} dark`} title="" value={x.dark ?? 'none'} onPick={endDrag} onChange={(dark, live) => save(x.id, { dark: dark === 'none' ? undefined : dark }, live)} none="Same" plain />
    </>
    if (x.kind === 'font') return <FontPicker value={x.font} onChange={(font) => { if (font !== x.font) save(x.id, { font }) }} />
    const set = (v: number) => { const to = Math.max(0, Math.min(MAX_SIZE, v)); if (to !== x.value && !Number.isNaN(to)) save(x.id, { value: to }) }
    return <label className="num"><Field name={`${name} size`} inputMode="decimal" value={String(x.value)} onCommit={(s) => { if (s.trim()) set(Number(s)) }}
      onStep={(by, draft) => { const from = draft?.trim() ? Number(draft) : x.value; set(Math.round((from + by) * 100) / 100) }} /></label>
  }

  return (
    <div className="variables panel" role="dialog" aria-label="Variables" data-ui data-narrow={narrow || undefined} tabIndex={-1} ref={root}
      onPointerDownCapture={panelInput.onPointerDownCapture} onKeyDownCapture={panelInput.onKeyDownCapture} onKeyDown={onKeyDown}>
      <nav aria-label="Kinds of variables">
        <h2>Variables</h2>
        {KINDS.map(([k, name, , Icon]) => <Fragment key={k}>
          <button aria-current={k === kind && group === null ? 'page' : undefined} onClick={() => go(k)}><Icon size={15} /><span className="grow">{name}</span><span className="muted">{all[k].length}</span></button>
          {k === kind && !narrow && groups.length > 1 && groups.map(([g]) => g && <button key={g} className="inner" title={g} aria-current={g === group ? 'page' : undefined} onClick={() => { setQuery(''); setGroup(g === group ? null : g) }}><span className="grow">{g}</span></button>)}
        </Fragment>)}
      </nav>
      <div className="variable-table" data-kind={kind}>
        <header>
          <SearchField value={query} onChange={setQuery} onKeyDown={(e) => { if (e.key === 'Escape') { if (query) setQuery(''); else openVariables(null) } }} />
          <button aria-label={`New ${word}`} title={`New ${word}`} onClick={add}><Plus size={16} /></button><button aria-label="Close" title="Close" onClick={() => openVariables(null)}><X size={16} /></button>
        </header>
        {mine.length ? <div className="variable-body">
          {kind === 'color' && <div className="variable-row heads"><span /><span title="On light frames"><Sun size={14} /></span><span title="On dark frames"><Moon size={14} /></span><span /></div>}
          {shown.map(([g, list]) => <Fragment key={g}>
            {g && <h3>{g}</h3>}
            {list.map((x) => { const { name } = splitName(x.name), n = uses.get(x.id) ?? 0; return <div className="variable-row" role="group" aria-label={x.name} key={x.id}>
              <span className="name">{x.kind !== 'color' && <Glyph of={x} />}{naming === x.id
                ? <Name value={name} onDone={(text, byKey) => { rename(x, text); if (byKey) rest() }} />
                : <button className="grow" aria-label={`Rename ${name}`} title="Double-click to rename. “Group / Name” moves it" onDoubleClick={() => setNaming(x.id)} onClick={(e) => { if (!e.detail) setNaming(x.id) }}>{name}</button>}</span>
              {value(x)}
              <span className="uses"><span className="muted" title={n === 1 ? 'Used by 1 element' : `Used by ${n} elements`}>{n}</span><button aria-label={`Remove ${name}`} title="Remove. What uses it keeps its look" onClick={() => remove(x)}><Trash2 size={14} /></button></span>
            </div> })}
          </Fragment>)}
          {!shown.length && <p className="muted">No {word} with that name.</p>}
        </div> : <div className="variable-none"><p>Name a {word} once and use it in any field.</p><button className="button" onClick={add}><Plus size={14} />New {word}</button></div>}
      </div>
    </div>
  )
}

/** A new color is one that can be seen on the board. */
function against(background: string): string {
  const [r, g, b] = /^#[0-9a-f]{6}$/i.test(background) ? [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16)) : [255, 255, 255]
  return r * 0.299 + g * 0.587 + b * 0.114 > 127 ? '#1f2430' : '#ffffff'
}

function Name({ value, onDone }: { value: string; onDone: (text: string | null, byKey: boolean) => void }) {
  // Leaving the field also happens when it goes away, after the key that ended it.
  const done = useRef(false), end = (text: string | null, byKey: boolean) => { if (!done.current) { done.current = true; onDone(text, byKey) } }
  return <input type="text" autoFocus defaultValue={value} aria-label="Variable name" spellCheck={false} onFocus={(e) => { e.target.select(); e.target.scrollIntoView({ block: 'nearest' }) }} onBlur={(e) => end(e.target.value, false)}
    onKeyDown={(e) => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Enter') end(e.currentTarget.value, true)
      else if (e.key === 'Escape') end(null, true)
    }} />
}
