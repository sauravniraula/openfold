import { freeName, refsOf, SIZE_SLOTS, type SizeSlot, type VarSlot } from './colors'
import { resized, withSizing } from './layout'
import type { AutoLayout } from './links'
import type { El } from './model'
import { refit, restyle } from './svg'

export { SIZE_SLOTS, type SizeSlot, type VarSlot } from './colors'

/**
 * Named sizes and fonts of a board, next to its named colours. They work the same way: an element keeps the plain value and, in
 * `refs`, which variable that is. The link counts while the two agree, so whatever sets another value ends it without knowing.
 */
export type Kind = 'color' | 'size' | 'font'
export interface BoardSize { id: string; name: string; value: number }
export interface BoardFont { id: string; name: string; /** The usual font when absent. */ font?: string }
export interface Values { sizes: BoardSize[]; fonts: BoardFont[] }
/** Larger ones are of no use, and could add up to numbers a file cannot store. */
export const MAX_SIZE = 100_000

/** 'Surface / Paper' is Paper in the group Surface. */
export function splitName(name: string): { group: string; name: string } {
  const i = name.lastIndexOf('/'), group = name.slice(0, Math.max(0, i)).trim(), own = name.slice(i + 1).trim()
  return i < 0 || !own || !group ? { group: '', name: own || name.trim() } : { group, name: own }
}
export const joinName = (group: string, name: string): string => (group.trim() ? `${group.trim()} / ${name.trim()}` : name.trim())

const hasRadius = (e: El): e is Extract<El, { radius?: number }> => e.type === 'shape' || e.type === 'frame' || e.type === 'image' || e.type === 'path'
/** What a slot of an element holds. Undefined where it has none, and where sides or corners differ. */
export function slotValue(e: El, slot: SizeSlot): number | undefined {
  switch (slot) {
    case 'w': return e.type === 'line' ? undefined : e.w
    // The height of a text follows from its words.
    case 'h': return e.type === 'line' || e.type === 'text' ? undefined : e.h
    case 'radius': return !hasRadius(e) || ('radii' in e && e.radii) ? undefined : (e.radius ?? 0)
    case 'strokeWidth': return !('strokeWidth' in e) || ('strokeWidths' in e && e.strokeWidths) ? undefined : e.strokeWidth
    case 'fontSize': return 'fontSize' in e ? e.fontSize : undefined
    case 'gap': return e.type === 'frame' ? e.layout?.gap : undefined
    case 'padding': return e.type === 'frame' && e.layout?.padding.every((p, _, all) => p === all[0]) ? e.layout.padding[0] : undefined
  }
}
/** Whether an element has such a slot, whatever is in it. */
export function hasSlot(e: El, slot: VarSlot): boolean {
  if (slot === 'font') return 'fontSize' in e
  if (slot === 'radius') return hasRadius(e)
  if (slot === 'strokeWidth') return 'strokeWidth' in e
  return slot === 'gap' || slot === 'padding' ? e.type === 'frame' && !!e.layout : slotValue(e, slot) !== undefined
}

/** Gives a slot a value, with what follows from it for the element itself. */
export function withSlot(e: El, slot: SizeSlot, v: number): El {
  switch (slot) {
    case 'w': case 'h': return slotValue(e, slot) === undefined ? e : refit(resized(withSizing(e, slot, 'fixed'), slot === 'w' ? Math.max(1, v) : e.w, slot === 'h' ? Math.max(1, v) : e.h))
    case 'radius': return hasRadius(e) ? ({ ...e, radius: v, ...('radii' in e ? { radii: undefined } : {}) } as El) : e
    case 'strokeWidth': return 'strokeWidth' in e ? ({ ...e, strokeWidth: v, ...('strokeWidths' in e ? { strokeWidths: undefined } : {}) } as El) : e
    case 'fontSize': return !('fontSize' in e) || v < 1 ? e : e.type === 'text' ? restyle(e, { fontSize: v }) : { ...e, fontSize: v }
    case 'gap': case 'padding': return e.type === 'frame' && e.layout ? { ...e, layout: { ...e.layout, ...(slot === 'gap' ? { gap: v } : { padding: [v, v, v, v] as AutoLayout['padding'] }) } } : e
  }
}
const withFont = (e: El, font?: string): El => (!('fontSize' in e) ? e : e.type === 'text' ? restyle(e, { font }) : { ...e, font })

/** Makes a slot follow a size or font, or with null none. An element without the slot stays as it is. */
export function bound(e: El, slot: VarSlot, to: BoardSize | BoardFont | null): El {
  if (!hasSlot(e, slot)) return e
  const n = !to ? e : slot === 'font' ? withFont(e, (to as BoardFont).font) : withSlot(e, slot, (to as BoardSize).value)
  return to || e.refs?.[slot] ? { ...n, refs: refsOf({ ...n.refs, [slot]: to?.id }) } : n
}

const follows = (e: El): boolean => { const r = e.refs; return !!r && !!(r.w || r.h || r.radius || r.strokeWidth || r.fontSize || r.gap || r.padding || r.font) }
const agrees = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 1e-6
const known = new WeakMap<object[], Map<string, unknown>>()
/** By id. Asked for in each step of a drag, so it is made once for a list. */
function byId<T extends { id: string }>(list: T[]): Map<string, T> {
  let m = known.get(list) as Map<string, T> | undefined
  if (!m) known.set(list, (m = new Map(list.map((x) => [x.id, x]))))
  return m
}
function mapped(els: El[], fn: (e: El) => El): El[] {
  let changed = false
  const next = els.map((e) => { const n = follows(e) ? fn(e) : e; if (n !== e) changed = true; return n })
  return changed ? next : els
}

/** Ends the links that no longer hold. */
export function sound(els: El[], { sizes, fonts }: Values): El[] {
  const size = byId(sizes), font = byId(fonts)
  return mapped(els, (e) => {
    const out = SIZE_SLOTS.filter((k) => { const id = e.refs![k]; return id && !(size.has(id) && agrees(slotValue(e, k), size.get(id)!.value)) }) as VarSlot[], f = e.refs!.font
    if (f && !(font.has(f) && 'fontSize' in e && e.font === font.get(f)!.font)) out.push('font')
    return out.length ? { ...e, refs: refsOf({ ...e.refs, ...Object.fromEntries(out.map((k) => [k, undefined])) }) } : e
  })
}
/** Gives everything that follows a size or font the value it has in these lists. What followed one that is gone keeps its look. */
export function revalued(els: El[], { sizes, fonts }: Values): El[] {
  const size = byId(sizes), font = byId(fonts)
  return mapped(els, (e) => {
    let n = e
    for (const k of SIZE_SLOTS) {
      const to = size.get(n.refs?.[k] ?? '')
      if (n.refs?.[k] && !(to && agrees(slotValue(n, k), to.value))) n = bound(n, k, to ?? null)
    }
    const to = font.get(n.refs?.font ?? '')
    return n.refs?.font && !(to && 'fontSize' in n && n.font === to.font) ? bound(n, 'font', to ?? null) : n
  })
}

/** Sizes and fonts that come with elements from another board. Like `adopt` for colours. */
export function adoptValues(els: El[], from: Values, here: Values): { elements: El[] } & Values {
  const used = new Set(els.flatMap((e) => (follows(e) ? Object.values(e.refs!) : []))), ids = new Map<string, string>()
  const take = <T extends { id: string; name: string }>(list: T[], own: T[], same: (a: T, b: T) => boolean): T[] => {
    let all = own
    for (const x of list) {
      if (!used.has(x.id)) continue
      const twin = all.find((o) => (o.id === x.id || o.name.toLowerCase() === x.name.toLowerCase()) && same(o, x))
      if (twin) { ids.set(x.id, twin.id); continue }
      let id = x.id
      while (all.some((o) => o.id === id)) id += '-2'
      ids.set(x.id, id)
      all = [...all, { ...x, id, name: freeName(all, x.name) }]
    }
    return all
  }
  const sizes = take(from.sizes, here.sizes, (a, b) => a.value === b.value), fonts = take(from.fonts, here.fonts, (a, b) => a.font === b.font)
  return { sizes, fonts, elements: mapped(els, (e) => ({ ...e, refs: refsOf({ ...e.refs, ...Object.fromEntries([...SIZE_SLOTS, 'font' as const].map((k) => [k, ids.get(e.refs![k] ?? '')])) }) })) }
}
