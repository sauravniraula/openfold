import { merged } from '../lib/merge'
import { shaded, type BoardColor } from './colors'
import { lineWith, resolveBindings } from './geometry'
import { alike } from './links'
import { tidyGroups, type El, type Group, type Page, type PageContent } from './model'
import { withText } from './text'
import type { BoardFont, BoardSize } from './values'

/**
 * What others change on a board while someone works on it. The difference between two states is kept element by element and
 * field by field, so it can be put into any other state of the board: the one on screen, and those that undo goes back to.
 */

/** Everything a board file holds, with the open page apart from the others. */
export interface Snap extends PageContent { colors: BoardColor[]; sizes: BoardSize[]; fonts: BoardFont[]; pages: Page[]; page: string; others: Readonly<Record<string, PageContent>> }

export const contentOf = (s: Snap, id: string): PageContent | undefined => (id === s.page ? s : s.others[id])

interface Item { id: string }
/** `texts` holds each text before and after, because two people can write in one at once. */
interface Fields { set: Record<string, unknown>; /** Not there any more. Types are told apart by which fields they have. */ drop: string[]; texts?: Record<string, [string, string]> }
/** By id: gone, there from now on, or with other fields. `order` is there when something was added or has another place, and `placed` says what. */
interface ListDelta<T> { gone: Set<string>; whole: Map<string, T>; fields: Map<string, Fields>; order?: { ids: string[]; placed: Set<string> } }
/** `home` is the page itself, when something was put on it. Someone may take the page back meanwhile, but not what others have on it. */
interface PageDelta { background?: string; home?: { page: Page; groups: Group[]; background: string }; elements: ListDelta<El> | null; groups: ListDelta<Group> | null }
export interface Delta { colors: ListDelta<BoardColor> | null; sizes: ListDelta<BoardSize> | null; fonts: ListDelta<BoardFont> | null; pages: ListDelta<Page> | null; added: Map<string, PageContent>; content: Map<string, PageDelta> }

/** Texts that people write in. */
const TEXTS = new Set(['text', 'content'])

function fieldsOf(was: object, now: object): Fields | null {
  const p = was as Record<string, unknown>, q = now as Record<string, unknown>, set: Record<string, unknown> = {}, drop: string[] = []
  let texts: Fields['texts'], any = false
  for (const k of new Set([...Object.keys(p), ...Object.keys(q)])) {
    const a = p[k], b = q[k]
    if (alike(a, b)) continue
    any = true
    if (TEXTS.has(k) && typeof a === 'string' && typeof b === 'string') (texts ??= {})[k] = [a, b]
    else if (k in q) set[k] = b
    else drop.push(k)
  }
  return any ? { set, drop, texts } : null
}

/** The fewest ids that have to move to get from one order to the other. Both hold the same ids. */
function movedIn(was: string[], now: string[]): string[] {
  if (was.every((id, i) => id === now[i])) return []
  // What stays is the longest run that is in the same order in both.
  const at = new Map(was.map((id, i) => [id, i])), tails: number[] = [], before = new Array<number>(now.length)
  now.forEach((id, i) => {
    let lo = 0, hi = tails.length
    while (lo < hi) { const m = (lo + hi) >> 1; if (at.get(now[tails[m]])! < at.get(id)!) lo = m + 1; else hi = m }
    before[i] = lo ? tails[lo - 1] : -1
    tails[lo] = i
  })
  const stay = new Set<number>()
  for (let i = tails.at(-1) ?? -1; i >= 0; i = before[i]) stay.add(i)
  return now.filter((_, i) => !stay.has(i))
}

function listDelta<T extends Item>(was: T[], now: T[]): ListDelta<T> | null {
  if (was === now) return null
  const old = new Map(was.map((x) => [x.id, x])), ids = new Set(now.map((x) => x.id))
  const d: ListDelta<T> = { gone: new Set(), whole: new Map(), fields: new Map() }
  for (const x of was) if (!ids.has(x.id)) d.gone.add(x.id)
  for (const x of now) {
    const o = old.get(x.id), f = o && o !== x && fieldsOf(o, x)
    if (!o) d.whole.set(x.id, x)
    else if (f) d.fields.set(x.id, f)
  }
  const kept = (list: T[]) => list.flatMap((x) => (old.has(x.id) && ids.has(x.id) ? [x.id] : [])), placed = new Set([...d.whole.keys(), ...movedIn(kept(was), kept(now))])
  if (placed.size) d.order = { ids: now.map((x) => x.id), placed }
  return d.gone.size || d.fields.size || placed.size ? d : null
}

function withFields<T extends object>(x: T, { set, drop, texts }: Fields): T {
  let next = { ...x, ...set } as T
  for (const k of drop) delete (next as Record<string, unknown>)[k]
  for (const k in texts) {
    const [was, now] = texts[k], mine = (x as Record<string, unknown>)[k], text = typeof mine === 'string' ? merged(was, now, mine) : now
    // It was made into something without a text here.
    if (typeof mine !== 'string' && !('type' in set)) continue
    // Parts with a look of their own are counted in characters. Those of the others only fit the text that they have.
    if (k === 'text' && text !== now) next = { ...withText({ ...(next as unknown as El & { type: 'text' }), text: mine as string, spans: (x as { spans?: never }).spans }, text) } as unknown as T
    else next = { ...next, [k]: text }
  }
  // Each end of a line can come from someone else, and its box has to hold both.
  return (next as { type?: unknown }).type === 'line' ? (((l) => lineWith(l, l.a, l.b))(next as unknown as Extract<El, { type: 'line' }>) as unknown as T) : next
}

function withList<T extends Item>(list: T[], d: ListDelta<T> | null): T[] {
  if (!d) return list
  let next = d.gone.size || d.fields.size || d.whole.size
    ? list.flatMap((x) => { const w = d.whole.get(x.id), f = d.fields.get(x.id); return d.gone.has(x.id) ? [] : w ? [w] : f ? [withFields(x, f)] : [x] })
    : list
  if (!d.order) return next
  const { ids, placed } = d.order, items = new Map([...d.whole, ...next.flatMap((x) => (placed.has(x.id) ? [[x.id, x] as const] : []))])
  // Each goes after what is before it for the others. What only is here stays where it is.
  next = next.filter((x) => !placed.has(x.id))
  const here = new Set(next.map((x) => x.id)), after = new Map<string, T[]>()
  let last = ''
  for (const id of ids) {
    const x = items.get(id)
    if (here.has(id)) last = id
    else if (x && placed.has(id)) { const l = after.get(last); if (l) l.push(x); else after.set(last, [x]) }
  }
  return [...(after.get('') ?? []), ...next.flatMap((x) => [x, ...(after.get(x.id) ?? [])])]
}

/** What changed from one state to another. Null when nothing did. Which page is open does not matter. */
export function difference(was: Snap, now: Snap): Delta | null {
  const d: Delta = { colors: listDelta(was.colors, now.colors), sizes: listDelta(was.sizes, now.sizes), fonts: listDelta(was.fonts, now.fonts), pages: listDelta(was.pages, now.pages), added: new Map(), content: new Map() }
  for (const page of now.pages) {
    const { id } = page, a = contentOf(was, id), b = contentOf(now, id)!
    if (!a) { d.added.set(id, { elements: b.elements, groups: b.groups, background: b.background }); continue }
    const p: PageDelta = { elements: listDelta(a.elements, b.elements), groups: listDelta(a.groups, b.groups), ...(a.background !== b.background ? { background: b.background } : {}) }
    if (p.elements?.whole.size) p.home = { page, groups: b.groups, background: b.background }
    if (p.elements || p.groups || p.background !== undefined) d.content.set(id, p)
  }
  return d.colors || d.sizes || d.fonts || d.pages || d.content.size ? d : null
}

/** Folders and stacking in step, and connectors at what they are glued to. Nothing else follows: whoever made a change has worked that out. */
export function settledPage(elements: El[], groups: Group[], colors: BoardColor[]): Pick<PageContent, 'elements' | 'groups'> {
  const all = tidyGroups(elements, groups)
  return { elements: shaded(resolveBindings(all.elements), colors), groups: all.groups }
}

/** Puts a change into another state of the board. */
export function withDelta(s: Snap, d: Delta): Snap {
  const pages = [...withList(s.pages, d.pages)], colors = withList(s.colors, d.colors), all: Record<string, PageContent> = {}
  // Where someone else put an element on another page, it is only there.
  const moved = new Map([...d.content].flatMap(([page, p]) => [...(p.elements?.whole.keys() ?? [])].map((id) => [id, page] as const)))
  for (const [page, c] of d.added) for (const e of c.elements) moved.set(e.id, page)
  const homes = new Map([...d.content].flatMap(([id, { home }]) => (home && !pages.some((p) => p.id === id) ? [[id, home] as const] : [])))
  for (const { page } of homes.values()) pages.push(page)
  for (const { id } of pages) {
    const home = homes.get(id), c = contentOf(s, id) ?? d.added.get(id) ?? (home && { ...home, elements: [] }), p = d.content.get(id)
    if (!c) continue
    const stay = moved.size && c.elements.some((e) => (moved.get(e.id) ?? id) !== id) ? c.elements.filter((e) => (moved.get(e.id) ?? id) === id) : c.elements
    if (!p && stay === c.elements) { all[id] = { elements: c.elements, groups: c.groups, background: c.background }; continue }
    all[id] = { ...settledPage(withList(stay, p?.elements ?? null), withList(c.groups, p?.groups ?? null), colors), background: p?.background ?? c.background }
  }
  const left = pages.filter((p) => all[p.id])
  // The page someone is on can be gone. The one that took its place comes next.
  const page = all[s.page] ? s.page : (left[Math.min(Math.max(0, s.pages.findIndex((p) => p.id === s.page)), left.length - 1)]?.id ?? s.page)
  if (!all[page]) return s
  const { [page]: open, ...others } = all
  return { ...open, colors, sizes: withList(s.sizes, d.sizes), fonts: withList(s.fonts, d.fonts), pages: left, page, others }
}

/** The same content, with the very objects of another state wherever they are equal. Whether something changed is told by identity. */
export function sharing(s: Snap, like: Snap): Snap {
  const list = <T extends Item>(a: T[], b: T[] | undefined): T[] => {
    if (!b || a === b) return a
    let byId: Map<string, T> | undefined, same = a.length === b.length
    const next = a.map((x, i) => {
      if (x === b[i]) return x
      const o = (byId ??= new Map(b.map((y) => [y.id, y]))).get(x.id), y = o && alike(o, x) ? o : x
      if (y !== b[i]) same = false
      return y
    })
    return same ? b : next
  }
  const page = (id: string): PageContent => {
    const a = contentOf(s, id)!, b = contentOf(like, id), elements = list(a.elements, b?.elements), groups = list(a.groups, b?.groups)
    return b && b !== like && elements === b.elements && groups === b.groups && a.background === b.background ? b : { elements, groups, background: a.background }
  }
  const others = Object.fromEntries(Object.keys(s.others).map((id) => [id, page(id)])), keys = Object.keys(others)
  return {
    ...page(s.page), page: s.page, pages: list(s.pages, like.pages), colors: list(s.colors, like.colors), sizes: list(s.sizes, like.sizes), fonts: list(s.fonts, like.fonts),
    others: s.page === like.page && keys.length === Object.keys(like.others).length && keys.every((id) => others[id] === like.others[id]) ? like.others : others
  }
}
