import { Contrast, Plus, Sparkles, StrokeLineCapButt, StrokeLineCapRound, StrokeLineCapSquare, StrokeLineJoinBevel, StrokeLineJoinMiter, StrokeLineJoinRound, StrokeWidth, X } from 'lucide-react'
import { colored } from './colors'
import { Add, ICONS, Pick, Seg, type Icon } from './controls'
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

/** At the end of the radius: whether each corner has its own. Nothing where that is not possible. */
export function cornerToggle({ items, change }: Props) {
  const boxes = items.filter(isBox), each = boxes.some((e) => e.radii), name = each ? 'Same radius for all corners' : 'Round each corner'
  if (!boxes.length || boxes.length < items.length) return null
  return <button className="after" title={name} aria-label={name} aria-pressed={each} onClick={() => change('radii', (e) => (isBox(e) ? ({ ...e, ...(each ? { radius: cornerRadii(e)[0], radii: undefined } : { radii: cornerRadii(e) }) } as El) : e))}><ICONS.corners size={13} /></button>
}
export function Corners({ items, change }: Props) {
  const boxes = items.filter(isBox)
  if (!boxes.some((e) => e.radii) || boxes.length < items.length) return null
  const set = (i: number, r: number) => change(`radius-${i}`, (e) => (isBox(e) ? ({ ...e, radii: cornerRadii(e).map((v, k) => (k === i ? r : v)) as Radii } as El) : e))
  return <div className="grid4 corners">{CORNERS.map(([label, name], k) => <Num key={label} label={label} name={name} icon={CORNER[k]} min={0} value={same(boxes.map((e) => Math.round(cornerRadii(e)[PLACE[k]] * 100) / 100))} onChange={(r) => set(PLACE[k], r)} />)}</div>
}
/** The corner it is about, in the order of the fields. */
const CORNER = [0, 90, 270, 180].map((deg): Icon => ({ size = 14, className = '' }) => <svg className={`lucide ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden><path d="M5 20v-5A10 10 0 0 1 15 5h5" transform={`rotate(${deg} 12 12)`} /></svg>)

type Fillable = Extract<El, { fill: string }>
const canBlend = (e: El): e is ShapeEl | PathEl | FrameEl => e.type === 'shape' || e.type === 'path' || e.type === 'frame'
const hexOf = (c: string) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#dbe7ff')
const between = (a: string, b: string) => `#${[1, 3, 5].map((i) => Math.round((parseInt(hexOf(a).slice(i, i + 2), 16) + parseInt(hexOf(b).slice(i, i + 2), 16)) / 2).toString(16).padStart(2, '0')).join('')}`

export function FillType({ items, change }: Props & { items: Fillable[] }) {
  if (!items.length || !items.every(canBlend)) return null
  return <Seg<'solid' | Gradient['type']> label="Fill type" title="Fill" value={same(items.map((e) => e.gradient?.type ?? 'solid'))} options={[['solid', 'Solid', ICONS.fill], ['linear', 'Linear gradient', ICONS.linear], ['radial', 'Radial gradient', ICONS.radial]]} onChange={(type) => change('fill-type', (e) => {
    if (!canBlend(e)) return e
    if (type === 'solid') { const s = e.gradient?.stops[0]; return s ? colored({ ...e, gradient: undefined }, 'fill', s.color, s.ref) : e }
    return { ...e, gradient: e.gradient ? { ...e.gradient, type } : { type, angle: 180, stops: [{ at: 0, color: hexOf(e.fill), ...(e.refs?.fill ? { ref: e.refs.fill } : {}) }, { at: 1, color: hexOf(e.fill) === '#2f5bea' ? '#ead9ff' : '#2f5bea' }] } }
  })} />
}
/** A gradient: how it runs along the top, then a color and its place in each row. */
export function FillStops({ items, change, onPick }: Props & { items: Fillable[] }) {
  const gradients = items.map((e) => (canBlend(e) ? e.gradient : undefined)), g = alike(gradients) ? gradients[0] : undefined
  // Some can be plain, and only the gradients can be told apart.
  const differ = !g && gradients.every((x) => x)
  const put = (key: string, next: (g: Gradient) => Gradient, live?: boolean) => change(`gradient-${key}`, (e) => (canBlend(e) && e.gradient ? { ...e, gradient: next(e.gradient) } : e), live)
  const stops = (key: string, fn: (s: Gradient['stops']) => Gradient['stops'], live?: boolean) => put(key, (v) => ({ ...v, stops: fn(v.stops) }), live)
  return <>
    <div className="line">
      {g?.type === 'linear' ? <Num label="Angle" name="Gradient angle" icon={ICONS.angle} value={g.angle} onChange={(v) => put('angle', (x) => ({ ...x, angle: v % 360 }))} /> : <span className="num muted"><ICONS.fill size={14} className="lead" />{g ? '' : 'Mixed'}</span>}
      <FillType items={items} change={change} />
      {g && <button className="end" aria-label="Add color" title="Add color" onClick={() => stops('add', (all) => { const [a, b] = all.slice(-2); return [...all.slice(0, -1), { at: (a.at + b.at) / 2, color: between(a.color, b.color) }, b] })}><Plus size={15} /></button>}
    </div>
    {differ && <p className="muted">Different gradients.</p>}
    {g?.stops.map((s, i) => <div className="stop" key={i}>
      <Color label={`Color ${i + 1}`} title="" value={s.color} link={s.ref} onPick={onPick ?? (() => {})} onChange={(color, live, ref) => stops(`color-${i}`, (all) => all.map((x, k) => (k === i ? { ...x, color, ref } : x)), live)} />
      <Num label="%" name={`Color ${i + 1} position`} value={Math.round(s.at * 100)} min={0} onChange={(v) => stops(`at-${i}`, (all) => all.map((x, k) => (k === i ? { ...x, at: Math.max(all[i - 1]?.at ?? 0, Math.min(all[i + 1]?.at ?? 1, v / 100)) } : x)))} />
      {g.stops.length > 2 && <button aria-label={`Remove color ${i + 1}`} title="Remove" onClick={() => stops('remove', (all) => all.filter((_, k) => k !== i))}><X size={13} /></button>}
    </div>)}
  </>
}

type Side = 'inside' | 'center' | 'outside'
export const DASHES = [['solid', 'Solid', ICONS.solid], ['dashed', 'Dashed', ICONS.dashed], ['dotted', 'Dotted', ICONS.dotted]] as const
const PLACES = [['inside', 'Inside', ICONS.inside], ['center', 'Center', ICONS.center], ['outside', 'Outside', ICONS.outside]] as const
/** Which side of the outline the stroke is on. */
export function StrokeSide({ items, change }: Props) {
  const areas = items.filter((e): e is ShapeEl | PathEl | FrameEl => canBlend(e))
  return areas.length > 0 && <Seg<Side> label="Stroke position" value={same(areas.map((e) => e.strokeAlign ?? 'center'))} options={PLACES} onChange={(at) =>
    change('stroke-side', (e) => (e.type === 'shape' || e.type === 'frame' || (e.type === 'path' && e.closed) ? { ...e, strokeAlign: at === 'center' ? undefined : at } : e))} />
}
/** At the end of the width: whether each side has its own. Nothing where that is not possible. */
export function sidesToggle({ items, change }: Props) {
  const boxes = items.filter(hasSides), each = boxes.some((e) => e.strokeWidths), name = each ? 'Same width on all sides' : 'Width for each side'
  if (!boxes.length || boxes.length < items.length) return null
  return <button className="after" title={name} aria-label={name} aria-pressed={each} onClick={() => change('sides', (e) => (hasSides(e) ? { ...e, strokeWidths: each ? undefined : widthsOf(e) } : e))}><ICONS.sides size={13} /></button>
}
export function AddStroke({ items, change }: Props) {
  if (!items.length || !items.every(isOutlined)) return null
  return <button className="end" title="Add stroke" aria-label="Add stroke" disabled={items.some((e) => (e.strokes?.length ?? 0) >= MAX_STROKES)} onClick={() => change('strokes-add', (e) => {
    if (!isOutlined(e)) return e
    const all = e.strokes ?? []
    return { ...e, strokes: [...all, { color: '#2f5bea', width: Math.max(e.strokeWidth, ...all.map((s) => s.width)) + 3, dash: 'solid', align: 'outside' }] }
  })}><Plus size={15} /></button>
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
    {each && <div className="grid4">{SIDES.map(([label, i]) => <Num key={label} label={label[0]} name={`${label} stroke width`} min={0} max={MAX_STROKE} value={same(boxes.map((e) => widthsOf(e)[i]))} onChange={(w) => setSide(i, w)} />)}</div>}
    {mixed && <p className="muted">Different further strokes. <button className="link" onClick={() => write('clear', () => [])}>Remove all</button></p>}
    {strokes.map((s, i) => <div className="effect" role="group" aria-label={`Stroke ${i + 2}`} key={i}>
      <Color label={`Stroke ${i + 2}`} title="Stroke" icon={ICONS.stroke} value={s.color} link={s.ref} onPick={onPick ?? (() => {})} onChange={(color, live, ref) => set(i, 'color', { color, ref }, live)}><Seg<Side> label={`Stroke ${i + 2} position`} value={s.align ?? 'center'} options={PLACES} onChange={(at) => set(i, 'align', { align: at === 'center' ? undefined : at })} /></Color>
      <div className="line">
        <Num label="Width" name={`Stroke ${i + 2} width`} icon={StrokeWidth} value={s.width} min={0} max={MAX_STROKE} onChange={(width) => set(i, 'width', { width })} />
        <Seg<Dash> label={`Stroke ${i + 2} style`} value={s.dash} options={DASHES} onChange={(dash) => set(i, 'dash', { dash })} />
        <button className="end" aria-label={`Remove stroke ${i + 2}`} title="Remove" onClick={() => write('remove', (list) => list.filter((_, k) => k !== i))}><X size={14} /></button>
      </div>
    </div>)}
  </>
}

const ENDS = [['butt', 'Flat', StrokeLineCapButt], ['round', 'Round', StrokeLineCapRound], ['square', 'Square', StrokeLineCapSquare]] as const, TURNS = [['miter', 'Pointed', StrokeLineJoinMiter], ['round', 'Round', StrokeLineJoinRound], ['bevel', 'Cut off', StrokeLineJoinBevel]] as const
/** Ends and corners of lines and paths. What is not set shows as it is drawn. */
export function LineEnds({ items, change }: Props) {
  type Lined = LineEl | PathEl
  const lines = items.filter((e): e is Lined => e.type === 'line' || e.type === 'path')
  const ended = lines.filter((e) => e.type === 'line' || !e.closed || e.dash !== 'solid' || e.strokes?.some((s) => s.dash !== 'solid')), turning = lines.filter((e) => e.type === 'path' || e.route === 'elbow' || e.startArrow || e.endArrow)
  const put = (key: 'cap' | 'join', v: string, of: Lined[]) => { const ids = new Set(of.map((e) => e.id)); change(key, (e) => (ids.has(e.id) ? ({ ...e, [key]: v } as El) : e)) }
  if (!ended.length && !turning.length) return null
  return <div className="line pair">
    {ended.length > 0 && <Seg<Cap> label="Line ends" value={same(ended.map((e) => e.cap ?? (e.dash === 'dashed' ? 'butt' : 'round')))} options={ENDS} onChange={(v) => put('cap', v, ended)} />}
    {turning.length > 0 && <Seg<Join> label="Line corners" value={same(turning.map((e) => e.join ?? 'round'))} options={TURNS} onChange={(v) => put('join', v, turning)} />}
  </div>
}

const NAMES: Record<Effect['type'], string> = { 'drop-shadow': 'Drop shadow', 'inner-shadow': 'Inner shadow', 'layer-blur': 'Layer blur', 'background-blur': 'Background blur' }
const NEW: Record<Effect['type'], Effect> = {
  'drop-shadow': { type: 'drop-shadow', x: 0, y: 4, blur: 12, spread: 0, color: '#000000', opacity: 0.25 }, 'inner-shadow': { type: 'inner-shadow', x: 0, y: 2, blur: 6, spread: 0, color: '#000000', opacity: 0.25 },
  'layer-blur': { type: 'layer-blur', blur: 8 }, 'background-blur': { type: 'background-blur', blur: 16 }
}
const LOOKS: Record<Effect['type'], Icon> = { 'drop-shadow': ICONS.dropShadow, 'inner-shadow': ICONS.innerShadow, 'layer-blur': ICONS.blur, 'background-blur': ICONS.blur }
/** Documents are pages of their own, which effects are not drawn on. */
const effectsOn = (all: El[]) => all.filter((e) => e.type !== 'doc')
const writer = (change: Props['change']) => (key: string, fn: (list: Effect[]) => Effect[], live?: boolean) => change(`effect-${key}`, (e) => { if (e.type === 'doc') return e; const next = fn(e.effects ?? []); return { ...e, effects: next.length ? next : undefined } }, live)
export function AddEffect({ items, change }: Props) {
  return effectsOn(items).length > 0 && <Add label="Add effect" icon={Sparkles} options={(Object.keys(NAMES) as Effect['type'][]).map((t) => [t, NAMES[t]])} onAdd={(t) => writer(change)('add', (list) => [...list, NEW[t as Effect['type']]])} />
}
export function Effects({ items: all, change, onPick }: Props) {
  const items = effectsOn(all), lists = items.map((e) => e.effects ?? [])
  if (!items.length) return null
  const mixed = !alike(lists), effects = mixed ? [] : lists[0], write = writer(change)
  const set = (i: number, key: string, p: Partial<Effect>, live?: boolean) => write(`${i}-${key}`, (list) => list.map((f, k) => (k === i ? ({ ...f, ...p } as Effect) : f)), live)
  return <>
    {mixed && <p className="muted">Different effects. <button className="link" onClick={() => write('clear', () => [])}>Remove all</button></p>}
    {effects.map((f, i) => {
      const name = NAMES[f.type], Look = LOOKS[f.type]
      return <div className="effect" role="group" aria-label={name} key={i}>
        <header><Look size={14} /><h3>{name}</h3><button aria-label={`Remove ${name.toLowerCase()}`} title="Remove" onClick={() => write('remove', (list) => list.filter((_, k) => k !== i))}><X size={13} /></button></header>
        {'x' in f && <div className="line">
          <Color label={`${name} color`} title="Color" icon={ICONS.fill} value={f.color} link={f.ref} onPick={onPick ?? (() => {})} onChange={(color, live, ref) => set(i, 'color', { color, ref }, live)} />
          <Num label="Opacity" name={`${name} opacity`} icon={Contrast} value={Math.round(f.opacity * 100)} min={0} onChange={(v) => set(i, 'opacity', { opacity: Math.min(1, v / 100) })} />
        </div>}
        <div className="grid4">
          {'x' in f && <><Num label="X" name={`${name} X`} value={f.x} onChange={(x) => set(i, 'x', { x })} /><Num label="Y" name={`${name} Y`} value={f.y} onChange={(y) => set(i, 'y', { y })} /></>}
          <Num label="Blur" name={`${name} blur`} icon={ICONS.blur} value={f.blur} min={0} onChange={(blur) => set(i, 'blur', { blur: Math.min(500, blur) })} />
          {'x' in f && <Num label="Spread" name={`${name} spread`} icon={ICONS.spread} value={f.spread} onChange={(spread) => set(i, 'spread', { spread: Math.max(-500, Math.min(500, spread)) })} />}
        </div>
      </div>
    })}
  </>
}

export function BlendControl({ items, change, icon }: Props & { icon: Icon }) {
  return <Pick label="Blend mode" icon={icon} value={same(items.map((e) => e.blend ?? 'normal')) ?? ''} options={BLENDS.map((b) => [b, b[0].toUpperCase() + b.slice(1).replace('-', ' ')])} onChange={(blend) => change('blend', (e) => ({ ...e, blend: blend === 'normal' ? undefined : (blend as Blend) }))} />
}
