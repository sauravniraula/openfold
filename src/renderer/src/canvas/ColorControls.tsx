import { Plus, X } from 'lucide-react'
import { useMemo } from 'react'
import type { Board } from './board'
import { freeName, linksOf, type BoardColor } from './colors'
import { Color, Field, Palette } from './fields'
import type { El, FrameEl } from './model'

/** Offers the named colours of a board to every colour field inside. */
export function WithPalette({ board, colors, children }: { board: Board; colors: BoardColor[]; children: React.ReactNode }) {
  const palette = useMemo(() => ({ colors, add: (color: string, use: (id: string) => void) => {
    // Naming a colour and using it is one step to undo.
    const id = board.addColor(color), at = board.point()
    use(id)
    board.squash(at)
  } }), [board, colors])
  return <Palette.Provider value={palette}>{children}</Palette.Provider>
}

/** The list of named colours, shown while nothing is selected. `drag` makes one undo step of what the colour picker sends. */
export function BoardColors({ board, colors, elements, drag, onPick }: { board: Board; colors: BoardColor[]; elements: El[]; drag: (key: string, fn: () => void) => void; onPick: () => void }) {
  const uses = useMemo(() => { const n = new Map<string, number>(); for (const e of elements) for (const id of new Set(linksOf(e))) n.set(id, (n.get(id) ?? 0) + 1); return n }, [elements])
  const set = (id: string, change: Partial<BoardColor>, live?: boolean) => {
    const next = board.get().colors.map((c) => (c.id === id ? { ...c, ...change } : c)), key = `color-${id}-${Object.keys(change)[0]}`
    if (live) drag(key, () => board.setColors(next, { live: true }))
    else board.setColors(next, { key })
  }
  return (
    <section className="board-colors" aria-label="Board colors">
      <header><h3>Colors</h3><button aria-label="Add color" title="Add color" onClick={() => board.addColor('#2f5bea')}><Plus size={14} /></button></header>
      {!colors.length && <p className="muted">Name a color to use it in many places and change it once.</p>}
      {colors.map((c) => {
        const n = uses.get(c.id) ?? 0
        return <div className="board-color" role="group" aria-label={c.name} key={c.id}>
          <header>
            <label className="num"><Field name={`Name of ${c.name}`} value={c.name} onCommit={(name) => { if (name.trim() && name.trim() !== c.name) set(c.id, { name: freeName(colors, name, c.id) }) }} /></label>
            <span className="muted" title={n === 1 ? 'Used by 1 element' : `Used by ${n} elements`}>{n}</span>
            <button aria-label={`Remove ${c.name}`} title="Remove. What uses it keeps its look." onClick={() => board.setColors(colors.filter((x) => x.id !== c.id))}><X size={13} /></button>
          </header>
          <Color label={`${c.name} light`} title="Light" value={c.light} onPick={onPick} onChange={(light, live) => set(c.id, { light }, live)} plain />
          <Color label={`${c.name} dark`} title="Dark" value={c.dark ?? 'none'} onPick={onPick} onChange={(dark, live) => set(c.id, { dark: dark === 'none' ? undefined : dark }, live)} none plain />
        </div>
      })}
    </section>
  )
}

/** Which values named colours have on a frame. */
export function ThemeControl({ items, change }: { items: El[]; change: (name: string, fn: (e: El) => El) => void }) {
  const frames = items.filter((e): e is FrameEl => e.type === 'frame')
  if (!frames.length || frames.length < items.length) return null
  const now = frames.every((e) => e.theme === frames[0].theme) ? (frames[0].theme ?? 'around') : ''
  return <label className="pick"><span>Theme</span><select aria-label="Theme" value={now} onChange={(ev) => {
    const theme = ev.target.value
    change('theme', (e) => (e.type === 'frame' ? { ...e, theme: theme === 'light' || theme === 'dark' ? theme : undefined } : e))
    ev.target.blur()
  }}><option value="" hidden disabled>Mixed</option><option value="around">As around it</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
}
