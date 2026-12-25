import { refsOf, type BoardColor, type Refs } from '../../canvas/colors'
import type { El } from '../../canvas/model'
import { joinName, SIZE_SLOTS, slotValue, splitName, type BoardFont, type BoardSize, type Kind, type SizeSlot, type VarSlot } from '../../canvas/values'
import type { Fields, Given } from './elements'

/** Finds the colors, sizes and fonts of a board by the names a client uses for them. */

export interface Variables { colors: BoardColor[]; sizes: BoardSize[]; fonts: BoardFont[] }

/** Capitals, and spaces around the slash of a group, make no difference. */
const key = (name: string) => { const s = splitName(name.trim()); return joinName(s.group, s.name).toLowerCase() }
export const named = <V extends { name: string }>(all: V[], name: string) => all.find((v) => key(v.name) === key(name))

/** What there is instead of a name nothing has: names like it, or else all of them. */
export function suggest(all: { name: string }[], name: string): string {
  if (!all.length) return 'change_variables adds one.'
  const want = key(name), last = (k: string) => splitName(k).name, close = all.filter((v) => { const k = key(v.name); return k.includes(want) || want.includes(k) || last(k) === last(want) })
  const shown = close.length ? close : all
  return `${close.length ? 'Close to it' : 'It has'}: ${shown.slice(0, 40).map((v) => v.name).join(', ')}${shown.length > 40 ? ' and more' : ''}.`
}
function lookUp<V extends { name: string }>(all: V[], v: string, kind: Kind, at: string): V {
  const name = v.slice(1).trim(), found = named(all, name)
  if (!found) throw new Error(`${at}: this board has no ${kind} named "${name}". ${suggest(all, name)}`)
  return found
}
/** Looks up a color given as "$Name". */
export function namedColor(colors: BoardColor[], v: string, at: string): { color: string; ref?: string } {
  if (!v.startsWith('$')) return { color: v }
  const c = lookUp(colors, v, 'color', at)
  return { color: c.light, ref: c.id }
}
export function namedSize(sizes: BoardSize[], v: number | string, at: string): { value: number; ref?: string } {
  if (typeof v === 'number') return { value: v }
  const s = lookUp(sizes, v, 'size', at)
  return { value: s.value, ref: s.id }
}

/** The fields that take a size, and what an element calls them. */
const SIZED = { width: 'w', height: 'h', radius: 'radius', stroke_width: 'strokeWidth', font_size: 'fontSize' } as const
const at2 = (at: string, field: string) => (at ? `${at}.${field}` : field)

/** Replaces "$Name" by the value of the variable with that name, wherever there can be one. */
export function withVariables<F extends Fields>({ colors, sizes, fonts }: Variables, f: Given<F>, at: string): F {
  const n = { ...f } as unknown as Fields, refs: Refs = {}, find = (v: string, field: string) => namedColor(colors, v, at2(at, field))
  for (const [k, slot] of [['fill', 'fill'], ['stroke', 'stroke'], ['text_color', 'color']] as const) {
    const v = f[k]
    if (v === undefined) continue
    const { color, ref } = find(v, k)
    n[k] = color
    if (ref) refs[slot] = ref
  }
  const size = (v: number | string, field: string, slot: SizeSlot) => {
    const { value, ref } = namedSize(sizes, v, at2(at, field))
    if (ref) refs[slot] = ref
    return value
  }
  for (const k of Object.keys(SIZED) as (keyof typeof SIZED)[]) { const v = f[k]; if (v !== undefined) n[k] = size(v, k, SIZED[k]) }
  if (f.layout) {
    const { gap, padding, ...rest } = f.layout
    n.layout = { ...rest, ...(gap !== undefined ? { gap: size(gap, 'layout.gap', 'gap') } : {}), ...(padding !== undefined ? { padding: Array.isArray(padding) ? padding : size(padding, 'layout.padding', 'padding') } : {}) }
  }
  if (f.font?.startsWith('$')) {
    const { id, font } = lookUp(fonts, f.font, 'font', at2(at, 'font'))
    n.font = font ?? ''
    refs.font = id
  }
  const each = <T extends { color?: string }>(list: T[], field: string) => list.map((x, i) => (x.color === undefined ? x : { ...x, ...find(x.color, `${field}[${i}].color`) }))
  if (f.gradient) n.gradient = { ...f.gradient, stops: each(f.gradient.stops, 'gradient.stops') }
  if (f.effects) n.effects = each(f.effects, 'effects')
  if (f.strokes) n.strokes = each(f.strokes, 'strokes')
  if (f.text_runs) n.text_runs = f.text_runs.map((x, i) => { if (x.text_color === undefined) return x; const { color, ref } = find(x.text_color, `text_runs[${i}].text_color`); return { ...x, text_color: color, ref } })
  return { ...n, refs } as F
}

/** What an element follows after the fields are set: a name starts it, and any plain value ends it, even an equal one. */
export function followed(e: El, f: Fields): El['refs'] {
  const free = (fills: boolean | undefined, side: 'width' | 'height') => fills || f.layout?.[side] === 'hug' || undefined
  const given: Record<keyof Refs, unknown> = {
    fill: f.fill, stroke: f.stroke, color: f.text_color, font: f.font, w: f.width ?? free(f.fill_width, 'width'), h: f.height ?? free(f.fill_height, 'height'), radius: f.radius ?? f.corner_radii,
    strokeWidth: f.stroke_width ?? f.stroke_widths, fontSize: f.font_size, gap: f.layout?.gap, padding: f.layout?.padding
  }
  const kept = Object.entries(e.refs ?? {}).filter(([k]) => given[k as keyof Refs] === undefined)
  return kept.length || f.refs ? refsOf({ ...Object.fromEntries(kept), ...f.refs }) : undefined
}
/** Refuses a size that the element does not take as it is, such as a height for a text, because it would not follow it. */
export function checkFollowed(e: El, f: Fields, at: string) {
  const given: Partial<Record<SizeSlot, unknown>> = { ...Object.fromEntries(Object.entries(SIZED).map(([k, slot]) => [slot, f[k as keyof typeof SIZED]])), gap: f.layout?.gap, padding: f.layout?.padding }
  const slot = SIZE_SLOTS.find((k) => f.refs?.[k] && slotValue(e, k) !== given[k])
  if (slot) throw new Error(`${at2(at, Object.entries(SIZED).find(([, k]) => k === slot)?.[0] ?? `layout.${slot}`)}: this element cannot have exactly ${given[slot]} here, so it cannot follow that size.`)
}

/** The name of what a field follows, or else its value. */
export const followedName = ({ sizes, fonts }: Variables, e: El, slot: VarSlot, value: unknown) => {
  const id = e.refs?.[slot], v = id ? [...sizes, ...fonts].find((x) => x.id === id) : undefined
  return v ? `$${v.name}` : value
}
