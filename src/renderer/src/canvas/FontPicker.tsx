import { CaseSensitive, Check, Download, LoaderCircle, Plus, Search, Trash2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from '../lib/docs'
import { addGoogleFont, googleFonts, importFonts, removeFont, useFonts } from '../lib/fonts'
import { Tabs, usePopup, useVariable, type Tab } from './fields'
import { splitName } from './values'
import { VariableList } from './Variables'

const ROW = 30, LIST = 330, USUAL = 'System default'
type Row = { kind: 'title'; text: string } | { kind: 'font'; from: 'usual' | 'added' | 'system' | 'google'; name: string }
const say = (e: unknown) => toast(e instanceof Error ? e.message : String(e))

/** `value` is undefined for the usual font and null when the selected texts differ. */
export function FontPicker({ value, onChange }: { value: string | undefined | null; onChange: (font: string | undefined) => void }) {
  const [open, setOpen] = useState(false), [tab, setTab] = useState<Tab>('own')
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const pick = usePopup(open, setOpen, root, trigger, popup, () => popup.current!.querySelector('input')!.focus())
  const missing = useFonts((s) => !!value && s.system.length > 0 && ![...s.system, ...s.added.map((a) => a.family)].some((n) => n.toLowerCase() === value.toLowerCase()))
  const variable = useVariable('font'), follows = value === null ? undefined : variable?.now, font = value === null ? 'Mixed' : value ?? USUAL, shown = follows?.name ?? font
  return (
    <div className="font" ref={root} onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
      <button ref={trigger} className="color-value" aria-label={`Font: ${shown}`} aria-haspopup="dialog" aria-expanded={open} title={missing ? `${font} is not on this computer` : follows ? `Font: ${shown}, ${font}` : 'Font'} onClick={() => { setTab(follows ? 'named' : 'own'); setOpen(!open) }}>
        <CaseSensitive size={16} className="lead" />
        {follows ? <><span className="chip"><span>{splitName(follows.name).name}</span></span><span className="grow" /></> : <span className="grow" style={value && !missing ? { fontFamily: `'${value}'` } : undefined}>{shown}</span>}
        {missing && <span className="muted">Missing</span>}
      </button>
      {open && <div className="popup font-popup" role="dialog" aria-label="Font" ref={popup}>
        {variable && <Tabs label="Kind of font" own="Any font" icon={CaseSensitive} tab={tab} onChange={setTab} />}
        {variable && tab === 'named'
          ? <VariableList board={variable.board} kind="font" value={value === null ? 'mixed' : font} current={follows?.id} onPick={(id) => pick(() => variable.pick(id))} onNew={() => { if (value !== null) pick(() => variable.add(value)) }} />
          : <FontList value={follows ? null : value} onPick={(font) => {
            // The font of the variable, but for its own sake.
            if (follows && font === value) variable!.pick(null); else onChange(font)
            setOpen(false)
            trigger.current?.focus()
          }} />}
      </div>}
    </div>
  )
}

function FontList({ value, onPick }: { value: string | undefined | null; onPick: (font: string | undefined) => void }) {
  const { system, added, google } = useFonts()
  const [query, setQuery] = useState(''), [at, setAt] = useState(-1), [top, setTop] = useState(0)
  const [offline, setOffline] = useState(''), [busy, setBusy] = useState('')
  const list = useRef<HTMLDivElement>(null), alive = useRef(true)
  useEffect(() => { alive.current = true; googleFonts().catch((e: unknown) => setOffline(String(e))); return () => { alive.current = false } }, [])

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase(), hit = (n: string) => n.toLowerCase().includes(q)
    // Names that start with what was typed come first.
    const found = (names: string[]) => { const all = names.filter(hit); return q ? [...all.filter((n) => n.toLowerCase().startsWith(q)), ...all.filter((n) => !n.toLowerCase().startsWith(q))] : all }
    const out: Row[] = [], own = added.map((a) => a.family), have = new Set([...own, ...system].map((n) => n.toLowerCase()))
    const part = (text: string, from: Extract<Row, { kind: 'font' }>['from'], names: string[]) => { if (names.length) out.push({ kind: 'title', text }, ...names.map((name) => ({ kind: 'font' as const, from, name }))) }
    if (hit(USUAL)) out.push({ kind: 'font', from: 'usual', name: USUAL })
    part('Added', 'added', found(own))
    part('On this computer', 'system', found(system.filter((n) => !own.includes(n))))
    part('Google Fonts', 'google', found((google ?? []).map((g) => g.family).filter((n) => !have.has(n.toLowerCase()))))
    return out
  }, [query, system, added, google])
  const isOn = (r: Row) => r.kind === 'font' && (r.from === 'usual' ? value === undefined : r.name === value)
  const show = (i: number) => {
    const el = list.current!, y = i * ROW
    if (y < el.scrollTop + ROW) el.scrollTop = i <= 1 ? 0 : y - ROW
    else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight
  }
  // Opens at the current font, and at the first result while searching.
  useLayoutEffect(() => {
    const i = query ? rows.findIndex((r) => r.kind === 'font') : rows.findIndex(isOn)
    setAt(i)
    list.current!.scrollTop = query || i < 0 ? 0 : Math.max(0, i * ROW - LIST / 2)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])
  const move = (by: number) => {
    let i = at + by
    while (rows[i]?.kind === 'title') i += by
    if (rows[i]) { setAt(i); show(i) }
  }
  const run = (name: string, job: () => Promise<string | undefined>) => {
    if (busy) return
    setBusy(name)
    // The picker may have been closed while this was going on. Then the font is there but nothing changes.
    job().then((font) => { if (font && alive.current) onPick(font) }, say).finally(() => setBusy(''))
  }
  const pick = (r: Row | undefined) => {
    if (r?.kind !== 'font') return
    if (r.from === 'google') run(r.name, () => addGoogleFont(r.name))
    else if (!busy) onPick(r.from === 'usual' ? undefined : r.name)
  }
  // Drawing every name in its own font would load hundreds of them, so only the rows in view exist.
  const first = Math.max(0, Math.floor(top / ROW) - 4), last = Math.min(rows.length, Math.ceil((top + LIST) / ROW) + 4)
  return (
    <>
      <label className="num"><Search size={14} /><input
        type="text" role="combobox" aria-label="Search fonts" aria-expanded aria-controls="font-list" aria-activedescendant={rows[at] ? `font-${at}` : undefined} placeholder="Search fonts" spellCheck={false} value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1) }
          else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); pick(rows[at]) }
        }}
      /></label>
      <div className="font-list" id="font-list" role="listbox" aria-label="Fonts" ref={list} style={{ maxHeight: LIST }} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
        <div role="presentation" style={{ height: rows.length * ROW }}>
          {rows.slice(first, last).map((r, k) => {
            const i = first + k, style = { top: i * ROW, height: ROW }
            if (r.kind === 'title') return <h3 key={r.text} role="presentation" style={style}>{r.text}</h3>
            return (
              <div key={`${r.from}-${r.name}`} id={`font-${i}`} role="option" aria-selected={isOn(r)} aria-label={r.name} className={`font-row ${i === at ? 'at' : ''}`} style={style}
                onPointerMove={() => { if (i !== at) setAt(i) }} onPointerDown={(e) => e.preventDefault()} onClick={() => pick(r)}>
                <span className="check">{isOn(r) && <Check size={14} />}</span>
                <span className="grow" style={r.from === 'added' || r.from === 'system' ? { fontFamily: `'${r.name}'` } : undefined}>{r.name}</span>
                {busy === r.name ? <LoaderCircle size={14} className="spin" /> : r.from === 'google' ? <Download size={14} /> : r.from === 'added' &&
                  <button title="Remove from Openpleat" aria-label={`Remove ${r.name}`} onClick={(e) => { e.stopPropagation(); run(r.name, async () => { await removeFont(r.name); return undefined }) }}><Trash2 size={14} /></button>}
              </div>
            )
          })}
        </div>
        {!rows.length && <p className="muted">No fonts found.</p>}
      </div>
      {offline && <p className="muted">{offline}</p>}
      <button className="font-add" disabled={!!busy} onClick={() => run('file', async () => (await importFonts())[0])}><Plus size={14} />Add font files…</button>
    </>
  )
}
