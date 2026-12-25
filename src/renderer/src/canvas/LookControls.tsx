import { Plus, Scan, X } from 'lucide-react'
import { colored } from './colors'
import { Color, Num, same } from './fields'
import { BLENDS, MAX_STROKE, MAX_STROKES, type Blend, type Cap, type Dash, type Corners as Radii, type Effect, type El, type FrameEl, type Gradient, type ImageEl, type Join, type LineEl, type PathEl, type ShapeEl, type Sides, type Stroke } from './model'
import { cornerRadii, hasCorners } from './outline'

/** Corners, gradients, effects and blending in the properties panel. `items` are the selected elements an edit would reach. */
interface Props { items: El[]; change: (name: string, fn: (e: El) => El, live?: boolean) => void; onPick?: () => void }

export const hasRadius = (e: El): e is ShapeEl | PathEl | FrameEl | ImageEl => e.type === 'frame' || e.type === 'image' || e.type === 'path' || (e.type === 'shape' && hasCorners(e.shape))
/** Boxes can round each corner on its own. */
const isBox = (e: El): e is ShapeEl | FrameEl | ImageEl => e.type === 'frame' || e.type === 'image' || (e.type === 'shape' && e.shape === 'rect')
const CORNERS = [['TL', 'Top left radius'], ['TR', 'Top right radius'], ['BL', 'Bottom left radius'], ['BR', 'Bottom right radius']] as const
/** Where those are in the list, which goes around the box. */
const PLACE = [0, 1, 3, 2]
const alike = <T,>(values: T[]) => values.every((v) => JSON.stringify(v) === JSON.stringify(values[0]))
const done = (e: React.ChangeEvent<HTMLSelectElement>) => e.target.blur()

export function Corners({ items, change }: Props) {
  const boxes = items.filter(isBox)
  if (!boxes.length || boxes.length < items.length) return null
  const each = boxes.some((e) => e.radii)
  const set = (i: number, r: number) => change(`radius-${i}`, (e) => (isBox(e) ? ({ ...e, radii: cornerRadii(e).map((v, k) => (k === i ? r : v)) as Radii } as El) : e))
  return <>
    <button className="button wide" onClick={() => change('radii', (e) => (isBox(e) ? ({ ...e, ...(each ? { radius: cornerRadii(e)[0], radii: undefined } : { radii: cornerRadii(e) }) } as El) : e))}><Scan size={14} />{each ? 'Same radius for all corners' : 'Round each corner'}</button>
    {each && <div className="grid2">{CORNERS.map(([label, name], k) => <Num key={label} label={label} name={name} min={0} value={same(boxes.map((e) => Math.round(cornerRadii(e)[PLACE[k]] * 100) / 100))} onChange={(r) => set(PLACE[k], r)} />)}</div>}
  </>
}

type Fillable = Extract<El, { fill: string }>
const canBlend = (e: El): e is ShapeEl | PathEl | FrameEl => e.type === 'shape' || e.type === 'path' || e.type === 'frame'
const hexOf = (c: string) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#dbe7ff')
const between = (a: string, b: string) => `#${[1, 3, 5].map((i) => Math.round((parseInt(hexOf(a).slice(i, i + 2), 16) + parseInt(hexOf(b).slice(i, i + 2), 16)) / 2).toString(16).padStart(2, '0')).join('')}`

export function FillType({ items, change, onPick }: Props & { items: Fillable[] }) {
  if (!items.length || !items.every(canBlend)) return null
  const gradients = items.map((e) => e.gradient), kind = same(gradients.map((g) => g?.type ?? 'solid')), g = alike(gradients) ? gradients[0] : undefined
  const put = (key: string, next: (g: Gradient) => Gradient, live?: boolean) => change(`gradient-${key}`, (e) => (canBlend(e) && e.gradient ? { ...e, gradient: next(e.gradient) } : e), live)
  const stops = (key: string, fn: (s: Gradient['stops']) => Gradient['stops'], live?: boolean) => put(key, (v) => ({ ...v, stops: fn(v.stops) }), live)
  return <>
    <label className="pick"><span>Fill type</span><select aria-label="Fill type" value={kind ?? ''} onChange={(ev) => {
      const type = ev.target.value as 'solid' | Gradient['type']
      change('fill-type', (e) => {
        if (!canBlend(e)) return e
        if (type === 'solid') { const s = e.gradient?.stops[0]; return s ? colored({ ...e, gradient: undefined }, 'fill', s.color, s.ref) : e }
        return { ...e, gradient: e.gradient ? { ...e.gradient, type } : { type, angle: 180, stops: [{ at: 0, color: hexOf(e.fill), ...(e.refs?.fill ? { ref: e.refs.fill } : {}) }, { at: 1, color: hexOf(e.fill) === '#2f5bea' ? '#ead9ff' : '#2f5bea' }] } }
      })
      done(ev)
    }}><option value="" hidden disabled>Mixed</option><option value="solid">Solid</option><option value="linear">Linear gradient</option><option value="radial">Radial gradient</option></select></label>
    {g && <>
      {g.stops.map((s, i) => <div className="stop" key={i}>
        <Color label={`Color ${i + 1}`} value={s.color} link={s.ref} onPick={onPick ?? (() => {})} onChange={(color, live, ref) => stops(`color-${i}`, (all) => all.map((x, k) => (k === i ? { ...x, color, ref } : x)), live)} />
        <Num label="%" name={`Color ${i + 1} position`} value={Math.round(s.at * 100)} min={0} onChange={(v) => stops(`at-${i}`, (all) => all.map((x, k) => (k === i ? { ...x, at: Math.max(all[i - 1]?.at ?? 0, Math.min(all[i + 1]?.at ?? 1, v / 100)) } : x)))} />
        {g.stops.length > 2 && <button aria-label={`Remove color ${i + 1}`} title="Remove" onClick={() => stops('remove', (all) => all.filter((_, k) => k !== i))}><X size={13} /></button>}
      </div>)}
      <div className="grid2">
        {g.type === 'linear' && <Num label="Angle" name="Gradient angle" value={g.angle} onChange={(v) => put('angle', (x) => ({ ...x, angle: v % 360 }))} />}
        <button className="button" onClick={() => stops('add', (all) => { const [a, b] = all.slice(-2); return [...all.slice(0, -1), { at: (a.at + b.at) / 2, color: between(a.color, b.color) }, b] })}><Plus size={13} />Color</button>
      </div>
    </>}
    {!g && kind !== 'solid' && kind !== null && <p className="muted">Different gradients.</p>}
  </>
}

/** Where the stroke is, with buttons for a width per side and for another stroke. */
export function StrokeSide({ items, change }: Props) {
  const areas = items.filter((e): e is ShapeEl | PathEl | FrameEl => canBlend(e))
  if (!areas.length) return null
  const boxes = items.filter(hasSides), each = boxes.some((e) => e.strokeWidths), outlined = items.every(isOutlined), sides = each ? 'Same width on all sides' : 'Width for each side'
  return <div className="with-buttons"><label className="pick"><span>Position</span><select aria-label="Stroke position" value={same(areas.map((e) => e.strokeAlign ?? 'center')) ?? ''} onChange={(ev) => {
    const at = ev.target.value
    change('stroke-side', (e) => (e.type === 'shape' || e.type === 'frame' || (e.type === 'path' && e.closed) ? { ...e, strokeAlign: at === 'inside' || at === 'outside' ? at : undefined } : e))
    done(ev)
  }}><option value="" hidden disabled>Mixed</option><option value="inside">Inside</option><option value="center">Center</option><option value="outside">Outside</option></select></label>
    {boxes.length === items.length && <button title={sides} aria-label={sides} aria-pressed={each} onClick={() => change('sides', (e) => (hasSides(e) ? { ...e, strokeWidths: each ? undefined : widthsOf(e) } : e))}><Scan size={14} /></button>}
    {outlined && <button title="Add a stroke beneath, which shows where it is wider" aria-label="Add stroke" disabled={areas.some((e) => (e.strokes?.length ?? 0) >= MAX_STROKES)} onClick={() => change('strokes-add', (e) => {
      if (!isOutlined(e)) return e
      const all = e.strokes ?? []
      return { ...e, strokes: [...all, { color: '#2f5bea', width: Math.max(e.strokeWidth, ...all.map((s) => s.width)) + 3, dash: 'solid', align: 'outside' }] }
    })}><Plus size={14} /></button>}
  </div>
}

type Outlined = ShapeEl | PathEl | FrameEl
const isOutlined = (e: El): e is Outlined => e.type === 'shape' || e.type === 'frame' || (e.type === 'path' && e.closed)
const hasSides = (e: El): e is ShapeEl | FrameEl => e.type === 'frame' || (e.type === 'shape' && e.shape === 'rect')
const widthsOf = (e: ShapeEl | FrameEl): Sides => e.strokeWidths ?? [e.strokeWidth, e.strokeWidth, e.strokeWidth, e.strokeWidth]
const SIDES = [['Top', 0], ['Right', 1], ['Bottom', 2], ['Left', 3]] as const

/** A width for each side of a box, and more strokes on the same outline. */
export function Strokes({ items, change, onPick }: Props) {
  if (!items.length || !items.every(isOutlined)) return null
  const boxes = items.filter(hasSides), sided = boxes.length === items.length, each = sided && boxes.some((e) => e.strokeWidths)
  const lists = items.map((e) => e.strokes ?? []), mixed = !alike(lists), strokes = mixed ? [] : lists[0]
  const write = (key: string, fn: (list: Stroke[]) => Stroke[], live?: boolean) => change(`strokes-${key}`, (e) => { if (!isOutlined(e)) return e; const next = fn(e.strokes ?? []); return { ...e, strokes: next.length ? next : undefined } }, live)
  const set = (i: number, key: string, p: Partial<Stroke>, live?: boolean) => write(`${i}-${key}`, (list) => list.map((s, k) => (k === i ? { ...s, ...p } : s)), live)
  const setSide = (i: number, w: number) => change(`side-${i}`, (e) => { if (!hasSides(e)) return e; const strokeWidths = widthsOf(e).map((v, k) => (k === i ? w : v)) as Sides; return { ...e, strokeWidths, strokeWidth: Math.max(...strokeWidths) } })
  return <>
    {each && <div className="grid2">{SIDES.map(([label, i]) => <Num key={label} label={label} name={`${label} stroke width`} min={0} max={MAX_STROKE} value={same(boxes.map((e) => widthsOf(e)[i]))} onChange={(w) => setSide(i, w)} />)}</div>}
    {mixed && <p className="muted">Different further strokes. <button className="link" onClick={() => write('clear', () => [])}>Remove all</button></p>}
    {strokes.map((s, i) => <div className="effect" role="group" aria-label={`Stroke ${i + 2}`} key={i}>
      <header><h3>Stroke {i + 2}</h3><button aria-label={`Remove stroke ${i + 2}`} title="Remove" onClick={() => write('remove', (list) => list.filter((_, k) => k !== i))}><X size={13} /></button></header>
      <Color label={`Stroke ${i + 2}`} title="Color" value={s.color} link={s.ref} onPick={onPick ?? (() => {})} onChange={(color, live, ref) => set(i, 'color', { color, ref }, live)} />
      <div className="grid2">
        <Num label="Width" name={`Stroke ${i + 2} width`} value={s.width} min={0} max={MAX_STROKE} onChange={(width) => set(i, 'width', { width })} />
        <select aria-label={`Stroke ${i + 2} style`} value={s.dash} onChange={(e) => { set(i, 'dash', { dash: e.target.value as Dash }); done(e) }}><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select>
      </div>
      <label className="pick"><span>Position</span><select aria-label={`Stroke ${i + 2} position`} value={s.align ?? 'center'} onChange={(e) => { const at = e.target.value; set(i, 'align', { align: at === 'inside' || at === 'outside' ? at : undefined }); done(e) }}><option value="inside">Inside</option><option value="center">Center</option><option value="outside">Outside</option></select></label>
    </div>)}
  </>
}

const ENDS: [Cap, string][] = [['butt', 'Flat'], ['round', 'Round'], ['square', 'Square']], TURNS: [Join, string][] = [['miter', 'Pointed'], ['round', 'Round'], ['bevel', 'Cut off']]
/** Ends and corners of lines and paths. What is not set shows as it is drawn. */
export function LineEnds({ items, change }: Props) {
  type Lined = LineEl | PathEl
  const lines = items.filter((e): e is Lined => e.type === 'line' || e.type === 'path')
  const ended = lines.filter((e) => e.type === 'line' || !e.closed || e.dash !== 'solid' || e.strokes?.some((s) => s.dash !== 'solid')), turning = lines.filter((e) => e.type === 'path' || e.route === 'elbow' || e.startArrow || e.endArrow)
  const row = (key: 'cap' | 'join', label: string, of: Lined[], now: (e: Lined) => string, options: [string, string][]) => of.length > 0 && (
    <label className="pick"><span>{label}</span><select aria-label={`Line ${label.toLowerCase()}`} value={same(of.map(now)) ?? ''} onChange={(ev) => {
      const v = ev.target.value, ids = new Set(of.map((e) => e.id))
      change(key, (e) => (ids.has(e.id) ? ({ ...e, [key]: v } as El) : e))
      done(ev)
    }}><option value="" hidden disabled>Mixed</option>{options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}</select></label>
  )
  return <>
    {row('cap', 'Ends', ended, (e) => e.cap ?? (e.dash === 'dashed' ? 'butt' : 'round'), ENDS)}
    {row('join', 'Corners', turning, (e) => e.join ?? 'round', TURNS)}
  </>
}

const NAMES: Record<Effect['type'], string> = { 'drop-shadow': 'Drop shadow', 'inner-shadow': 'Inner shadow', 'layer-blur': 'Layer blur', 'background-blur': 'Background blur' }
const NEW: Record<Effect['type'], Effect> = {
  'drop-shadow': { type: 'drop-shadow', x: 0, y: 4, blur: 12, spread: 0, color: '#000000', opacity: 0.25 }, 'inner-shadow': { type: 'inner-shadow', x: 0, y: 2, blur: 6, spread: 0, color: '#000000', opacity: 0.25 },
  'layer-blur': { type: 'layer-blur', blur: 8 }, 'background-blur': { type: 'background-blur', blur: 16 }
}
export function Effects({ items: all, change, onPick }: Props) {
  // Documents are pages of their own, which these are not drawn on.
  const items = all.filter((e) => e.type !== 'doc'), lists = items.map((e) => e.effects ?? [])
  if (!items.length) return null
  const mixed = !alike(lists), effects = mixed ? [] : lists[0]
  const write = (key: string, fn: (list: Effect[]) => Effect[], live?: boolean) => change(`effect-${key}`, (e) => { if (e.type === 'doc') return e; const next = fn(e.effects ?? []); return { ...e, effects: next.length ? next : undefined } }, live)
  const set = (i: number, key: string, p: Partial<Effect>, live?: boolean) => write(`${i}-${key}`, (list) => list.map((f, k) => (k === i ? ({ ...f, ...p } as Effect) : f)), live)
  return <section className="effects">
    <label className="pick"><span>Effects</span><select aria-label="Add effect" value="" onChange={(e) => { const type = e.target.value as Effect['type']; write('add', (list) => [...list, NEW[type]]); done(e) }}>
      <option value="" hidden disabled>Add…</option>{(Object.keys(NAMES) as Effect['type'][]).map((t) => <option key={t} value={t}>{NAMES[t]}</option>)}
    </select></label>
    {mixed && <p className="muted">Different effects. <button className="link" onClick={() => write('clear', () => [])}>Remove all</button></p>}
    {effects.map((f, i) => {
      const name = NAMES[f.type]
      return <div className="effect" role="group" aria-label={name} key={i}>
        <header><h3>{name}</h3><button aria-label={`Remove ${name.toLowerCase()}`} title="Remove" onClick={() => write('remove', (list) => list.filter((_, k) => k !== i))}><X size={13} /></button></header>
        <div className="grid2">
          {'x' in f && <><Num label="X" name={`${name} X`} value={f.x} onChange={(x) => set(i, 'x', { x })} /><Num label="Y" name={`${name} Y`} value={f.y} onChange={(y) => set(i, 'y', { y })} /></>}
          <Num label="Blur" name={`${name} blur`} value={f.blur} min={0} onChange={(blur) => set(i, 'blur', { blur: Math.min(500, blur) })} />
          {'x' in f && <><Num label="Spread" name={`${name} spread`} value={f.spread} onChange={(spread) => set(i, 'spread', { spread: Math.max(-500, Math.min(500, spread)) })} />
            <Num label="Opacity" name={`${name} opacity`} value={Math.round(f.opacity * 100)} min={0} onChange={(v) => set(i, 'opacity', { opacity: Math.min(1, v / 100) })} /></>}
        </div>
        {'x' in f && <Color label="Color" value={f.color} link={f.ref} onPick={onPick ?? (() => {})} onChange={(color, live, ref) => set(i, 'color', { color, ref }, live)} />}
      </div>
    })}
  </section>
}

export function BlendControl({ items, change }: Props) {
  return <label className="pick"><span>Blend</span><select aria-label="Blend mode" value={same(items.map((e) => e.blend ?? 'normal')) ?? ''} onChange={(ev) => {
    const blend = ev.target.value as Blend
    change('blend', (e) => ({ ...e, blend: blend === 'normal' ? undefined : blend }))
    done(ev)
  }}><option value="" hidden disabled>Mixed</option>{BLENDS.map((b) => <option key={b} value={b}>{b[0].toUpperCase() + b.slice(1).replace('-', ' ')}</option>)}</select></label>
}
