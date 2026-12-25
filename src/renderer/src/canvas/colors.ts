import { inFrame } from './geometry'
import type { El, FrameEl } from './model'

/**
 * Named colours of a board, each with a light and an optional dark value. An element keeps the colour it shows, and next to it
 * which named colour that is: in `refs` for its own fields, in `ref` for a gradient stop, a shadow, another stroke or a part of a text. So
 * drawing, exports and older versions of the app only ever deal with plain colours.
 *
 * A link counts while the colour next to it is one of the two values. Anything that sets another colour, here or in another
 * program, ends the link without having to know about it.
 */
export interface BoardColor { id: string; name: string; light: string; /** On dark frames. The light one is used when absent. */ dark?: string }
export const SLOTS = ['fill', 'stroke', 'color'] as const
export type Slot = (typeof SLOTS)[number]
/** What a named size can be. `gap` and `padding` are those of auto layout. See values.ts. */
export const SIZE_SLOTS = ['w', 'h', 'radius', 'strokeWidth', 'fontSize', 'gap', 'padding'] as const
export type SizeSlot = (typeof SIZE_SLOTS)[number]
export type VarSlot = SizeSlot | 'font'
export const ALL_SLOTS = [...SLOTS, ...SIZE_SLOTS, 'font'] as const
export type Refs = Partial<Record<Slot | VarSlot, string>>
export const MAX_COLORS = 1000

type Colored = { color: string; ref?: string }
type Look = (color: string, ref: string) => Colored
const isSame = (a: string, b?: string) => a.toLowerCase() === b?.toLowerCase()
const listsOf = (e: El): (Partial<Colored>[] | undefined)[] => ['gradient' in e ? e.gradient?.stops : undefined, e.effects as Partial<Colored>[] | undefined, 'spans' in e ? e.spans : undefined, 'strokes' in e ? e.strokes : undefined]
const isNamed = (x: object) => !!(x as Partial<Colored>).ref
/** Asked of every element in each step of a drag, so it makes no lists. */
export const hasLinks = (e: El): boolean =>
  !!(e.refs || e.effects?.some(isNamed) || ('gradient' in e && e.gradient?.stops.some(isNamed)) || ('spans' in e && e.spans?.some(isNamed)) || ('strokes' in e && e.strokes?.some(isNamed)))
/** The named colours, sizes and fonts an element uses. */
export const linksOf = (e: El): string[] => [...Object.values(e.refs ?? {}), ...listsOf(e).flatMap((l) => l?.flatMap((x) => x.ref ?? []) ?? [])]

/** Links that say something, or none. */
export const refsOf = (refs: Refs): Refs | undefined => { const all = ALL_SLOTS.flatMap((k) => (refs[k] ? [[k, refs[k]]] : [])); return all.length ? Object.fromEntries(all) : undefined }
/** Gives a field a colour, linked or plain. */
export const colored = <E extends El>(e: E, slot: Slot, color: string, ref?: string): E => ({ ...e, [slot]: color, refs: refsOf({ ...e.refs, [slot]: ref }) })

/** Looks at every linked colour of an element. One that stays as it is keeps its identity. */
function mapLinks(e: El, look: Look): El {
  if (!hasLinks(e)) return e
  const was = e as unknown as Record<string, unknown>, out: Record<string, unknown> = { ...was }
  let changed = false
  for (const k of SLOTS) {
    const ref = e.refs?.[k]
    if (!ref) continue
    const n: Partial<Colored> = typeof was[k] === 'string' ? look(was[k], ref) : {}
    if (n.color !== undefined && n.color !== was[k]) { out[k] = n.color; changed = true }
    if (n.ref !== ref) { out.refs = refsOf({ ...(out.refs as Refs | undefined), [k]: n.ref }); changed = true }
  }
  const each = <T extends Partial<Colored>>(list: T[]): T[] => {
    let other = false
    const next = list.map((x) => {
      if (!x.ref) return x
      const { ref, ...rest } = x, n: Partial<Colored> = x.color === undefined ? {} : look(x.color, ref)
      if (n.color === x.color && n.ref === ref) return x
      other = true
      return { ...rest, ...n } as T
    })
    changed ||= other
    return other ? next : list
  }
  if ('gradient' in e && e.gradient) { const stops = each(e.gradient.stops); if (stops !== e.gradient.stops) out.gradient = { ...e.gradient, stops } }
  if (e.effects) out.effects = each(e.effects as Partial<Colored>[])
  if ('spans' in e && e.spans) out.spans = each(e.spans)
  if ('strokes' in e && e.strokes) out.strokes = each(e.strokes)
  return changed ? (out as unknown as El) : e
}
function mapped(els: El[], fn: (e: El) => El): El[] {
  let changed = false
  const next = els.map((e) => { const n = fn(e); if (n !== e) changed = true; return n })
  return changed ? next : els
}

/** What was worked out for a list of colours. Elements never change, so each has one light and one dark version. */
interface Known { byId: Map<string, BoardColor>; light: WeakMap<El, El>; dark: WeakMap<El, El> }
const known = new WeakMap<BoardColor[], Known>()
function knownFor(colors: BoardColor[]): Known {
  let k = known.get(colors)
  if (!k) known.set(colors, (k = { byId: new Map(colors.map((c) => [c.id, c])), light: new WeakMap(), dark: new WeakMap() }))
  return k
}

/** Every linked colour with its light value, whatever frame it is on, and without the links that no longer hold. */
export function lit(els: El[], colors: BoardColor[]): El[] {
  const { byId, light } = knownFor(colors)
  return mapped(els, (e) => {
    if (!hasLinks(e)) return e
    let n = light.get(e)
    if (!n) light.set(e, (n = mapLinks(e, (color, ref) => { const c = byId.get(ref); return c && (isSame(color, c.light) || isSame(color, c.dark)) ? { color: c.light, ref } : { color } })))
    return n
  })
}
/** Gives lit elements the light values of another list of colours. */
export function relit(els: El[], colors: BoardColor[]): El[] {
  const { byId } = knownFor(colors)
  return mapped(els, (e) => mapLinks(e, (color, ref) => { const c = byId.get(ref); return c ? { color: c.light, ref } : { color } }))
}
/** Ends the links to some colours. What they show stays. */
export const unlinked = (els: El[], gone: ReadonlySet<string>): El[] => mapped(els, (e) => mapLinks(e, (color, ref) => (gone.has(ref) ? { color } : { color, ref })))

/** Gives lit elements on dark frames the dark values. The innermost frame that has a theme decides, for itself too. */
export function shaded(els: El[], colors: BoardColor[]): El[] {
  if (!els.some((e) => e.type === 'frame' && e.theme === 'dark') || !colors.some((c) => c.dark)) return els
  const { byId, light, dark } = knownFor(colors), themed: FrameEl[] = []
  const frames = new Map(els.flatMap((e) => (e.type === 'frame' ? [[e.id, e] as const] : [])))
  const themeOf = (e: El): FrameEl['theme'] => {
    if (e.type === 'frame' && e.theme) return e.theme
    // What an auto layout frame arranges belongs to it, wherever it is.
    const seen = new Set<string>()
    for (let f = frames.get(e.frameId ?? ''); f && !seen.has(f.id); f = frames.get(f.frameId ?? '')) {
      if (f.theme) return f.theme
      seen.add(f.id)
      e = f
    }
    return themed.findLast((f) => inFrame(f, e))?.theme
  }
  return mapped(els, (e) => {
    const isDark = hasLinks(e) && themeOf(e) === 'dark'
    // Contents are above their frame, so every frame that can hold an element was here before it.
    if (e.type === 'frame' && e.theme) themed.push(e)
    if (!isDark) return e
    let n = dark.get(e)
    if (!n) {
      dark.set(e, (n = mapLinks(e, (color, ref) => ({ color: byId.get(ref)?.dark ?? color, ref }))))
      light.set(n, e)
    }
    return n
  })
}

/** A name that no other colour, size or font in the list has. Names are how MCP clients refer to them. */
export function freeName(colors: readonly { id: string; name: string }[], name: string, except?: string): string {
  const taken = new Set(colors.flatMap((c) => (c.id === except ? [] : [c.name.toLowerCase()]))), base = name.trim() || 'Color'
  let next = base
  for (let n = 2; taken.has(next.toLowerCase()); n++) next = `${base} ${n}`
  return next
}
/**
 * Colours that come with elements from another board. Those with the same name and values are the same colour here, and others
 * are added. Returns the elements linked to what is on this board.
 */
export function adopt(els: El[], from: BoardColor[], colors: BoardColor[]): { elements: El[]; colors: BoardColor[] } {
  const own = lit(els, from), used = new Set(own.flatMap(linksOf)), ids = new Map<string, string>()
  let all = colors
  for (const c of from) {
    if (!used.has(c.id)) continue
    const twin = all.find((x) => (x.id === c.id || isSame(x.name, c.name)) && isSame(x.light, c.light) && (x.dark ?? '').toLowerCase() === (c.dark ?? '').toLowerCase())
    if (twin) { ids.set(c.id, twin.id); continue }
    if (all.length >= MAX_COLORS) continue
    let id = c.id
    while (all.some((x) => x.id === id)) id += '-2'
    ids.set(c.id, id)
    all = [...all, { ...c, id, name: freeName(all, c.name) }]
  }
  return { elements: mapped(own, (e) => mapLinks(e, (color, ref) => ({ color, ref: ids.get(ref) }))), colors: all }
}
