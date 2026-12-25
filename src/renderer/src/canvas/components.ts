import { ALL_SLOTS, type Slot } from './colors'
import { rotate, center, translate } from './geometry'
import { EPS, FILL, inFlow, isAuto, isGlued, resized, roots, shiftOf, SIDES, SIZE, type AutoFrame } from './layout'
import { alike, OVERRIDABLE, type Layers, type Override } from './links'
import { groupPaths, layerElements, layerTree, MAX_ELEMENTS, tidyGroups, type El, type Group, type LayerNode, type Pt } from './model'
import { fitText, REFLOWS } from './svg'
import { shiftSpans } from './text'

/**
 * Reusable components. A main component is a folder, and so is each of its instances, so everything on the board stays an
 * ordinary element. A part of an instance names the element it copies in `source`, and what it has of its own in `overrides`;
 * folders inside an instance have a `source` too. After every change the instances are brought in line with their main.
 */

/** Finds the outermost instance something in the given folder is in. */
export function instanceAt(groups: Group[]): (folder?: string) => Group | undefined {
  const all = new Map(groups.filter((g) => g.instance).map((g) => [g.id, g]))
  if (!all.size) return () => undefined
  const path = groupPaths(groups)
  return (folder) => { const id = path(folder).find((g) => all.has(g)); return id === undefined ? undefined : all.get(id) }
}

/** Which main components have instances of which others in them. */
function needsOf(groups: Group[]): Map<string, Set<string>> {
  const path = groupPaths(groups), mains = new Set(groups.filter((g) => g.component).map((g) => g.id)), needs = new Map<string, Set<string>>()
  for (const g of groups) if (g.instance) for (const m of path(g.parentId)) if (mains.has(m)) needs.set(m, (needs.get(m) ?? new Set()).add(g.instance))
  return needs
}
function reaches(needs: Map<string, Set<string>>, from: string, to: string): boolean {
  const seen = new Set([from])
  for (const m of seen) { if (m === to) return true; for (const n of needs.get(m) ?? []) seen.add(n) }
  return false
}
/** Main components in an order in which each comes after those it has instances of, and the needs that make this impossible. */
function sorted(groups: Group[]): { order: string[]; cut: [string, string][] } {
  const needs = needsOf(groups), done = new Set<string>(), open = new Set<string>(), cut: [string, string][] = []
  // Not by recursion: a file can hold a longer chain than the stack.
  for (const g of groups) if (g.component && !done.has(g.id)) for (const walk = [{ id: g.id, left: [...(needs.get(g.id) ?? [])] }]; walk.length;) {
    const at = walk.at(-1)!, next = at.left.pop()
    open.add(at.id)
    if (next === undefined) { open.delete(at.id); done.add(at.id); walk.pop() }
    else if (open.has(next)) cut.push([at.id, next])
    else if (!done.has(next)) walk.push({ id: next, left: [...(needs.get(next) ?? [])] })
  }
  return { order: [...done], cut }
}
/** Instances because of which a component would contain itself. */
function circles(groups: Group[]): string[] {
  const { cut } = sorted(groups)
  if (!cut.length) return []
  const path = groupPaths(groups)
  return groups.filter((g) => g.instance && cut.some(([main, of]) => g.instance === of && path(g.parentId).includes(main))).map((g) => g.id)
}

/** Whether folders may go into another one. Nothing can be added to an instance, and a component never gets to contain an instance of itself. */
export function canHold(groups: Group[], into: string | undefined, moved: string[]): boolean {
  if (!into || !groups.some((g) => g.component || g.instance)) return true
  const path = groupPaths(groups), target = new Set(path(into))
  if (groups.some((g) => g.instance && target.has(g.id))) return false
  const mains = groups.filter((g) => g.component && target.has(g.id)), brought = groups.filter((g) => g.instance && path(g.id).some((p) => moved.includes(p)))
  if (!mains.length || !brought.length) return true
  const needs = needsOf(groups)
  return !brought.some((g) => mains.some((m) => reaches(needs, g.instance!, m.id)))
}

/** The main component behind a folder: its own, or for a copy inside an instance the one its original belongs to. */
export function mainOf(groups: Group[], folder: string): string | undefined {
  const byId = new Map(groups.map((g) => [g.id, g])), seen = new Set<string>()
  for (let g = byId.get(folder); g && !seen.has(g.id); g = byId.get(g.source ?? '')) {
    if (g.instance) return g.instance
    if (g.component && g.id !== folder) return g.id
    seen.add(g.id)
  }
  return undefined
}
/** What a folder is, for the layer list. */
export const roleOf = (groups: Group[], g: Group): 'component' | 'instance' | undefined => (g.component ? 'component' : g.instance || (g.source && mainOf(groups, g.id)) ? 'instance' : undefined)

/** A part of an instance as its original looks, with its own overrides on top. Text gets the room it needs. */
function dress(e: El, own: El | undefined, over: Override[]): El {
  if (!own || !over.length) return { ...e, overrides: undefined }
  const from = own as unknown as Record<string, unknown>, next = { ...e, ...Object.fromEntries(over.map((k) => [k, from[k]])), overrides: over } as El
  // Which named colour, size or font a field is comes with the field.
  if (e.refs || own.refs) next.refs = Object.fromEntries(ALL_SLOTS.map((k) => [k, ((over as string[]).includes(k) ? own : e).refs?.[k]]))
  // Parts of a text belong to its words. When only one of the two is its own, the parts move to where they are in the other words.
  if ('text' in e && 'text' in next && e.text !== next.text && !over.includes('spans')) next.spans = shiftSpans(e.spans, e.text, next.text)
  if ('text' in own && 'text' in next && over.includes('spans') && !over.includes('text')) next.spans = shiftSpans(own.spans, own.text, next.text)
  return 'text' in e && 'text' in next && over.some((k) => k === 'text' || (REFLOWS as readonly string[]).includes(k)) ? fitText(e, next as typeof e) : next
}
/** The point of an element that does not move when its size follows from its content. */
export const pin = (e: El): Pt => (e.type === 'line' ? e.a : rotate({ x: e.x, y: e.y }, center(e), e.rotation))

/** The auto layout frame that holds all of a component. An instance can give it a size of its own, in which its parts are arranged again. */
export function wholeFrame(top: El[]): AutoFrame | undefined {
  const [frame, more] = top
  return !more && isAuto(frame) ? frame : undefined
}
/** That frame as an instance has it: `mine` is the one it has now, `over` what it has of its own. Whether it fills a frame around it is always up to the instance. */
export function ownSized(m: AutoFrame, mine: El | undefined, over: ReadonlySet<Override>): AutoFrame {
  const [w, h] = SIDES.map((k) => (mine && (over.has(k) || mine[FILL[k]]) ? mine[k] : m[k])), kept = SIDES.filter((k) => over.has(k))
  return { ...resized(m, w, h), fillWidth: mine?.fillWidth, fillHeight: mine?.fillHeight, ...(kept.length ? { layout: { ...m.layout, ...Object.fromEntries(kept.map((k) => [SIZE[k], 'fixed'])) } } : {}) }
}

/** How far all of the elements were moved together, or nowhere if only some were. Connectors follow what they are glued to. */
function commonShift(pairs: [El, El][]): Pt {
  const none = { x: 0, y: 0 }, list = pairs.filter(([p, n]) => !isGlued(p) && !isGlued(n))
  if (!list.length) return none
  const d = shiftOf(...list[0])
  if (!d.x && !d.y) return none
  return list.every(([p, n]) => { const o = shiftOf(p, n); return Math.abs(o.x - d.x) < 1e-6 && Math.abs(o.y - d.y) < 1e-6 }) ? d : none
}

/** The same id for the same part every time, so repeating a step of a drag does not make new elements. */
function partId(instance: string, source: string): string {
  let a = 0x811c9dc5, b = 0x9e3779b9
  for (const c of `${instance}/${source}`) { a = Math.imul(a ^ c.codePointAt(0)!, 0x01000193); b = Math.imul(b ^ c.codePointAt(0)!, 0x5bd1e995) ^ (b >>> 13) }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
}

const sameItems = <T>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i])
const byIdOf = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]))

/**
 * Makes the links of a board sound: instances whose main component is gone become ordinary folders, instances inside those
 * get their own link back, and everything that cannot be part of an instance leaves it. `prev` tells what was there before.
 */
export function checkLinks(prev: Layers, next: Layers): Layers {
  const folders = new Map(next.groups.map((g) => [g.id, { ...g }])), els = new Map(next.elements.map((e) => [e.id, e])), oldEls = byIdOf(prev.elements), oldGroups = byIdOf(prev.groups)
  const list = () => [...folders.values()]
  const wasIn = new Map<string, string>(), oldInstance = instanceAt(prev.groups)
  for (const e of prev.elements) { const i = e.source && oldInstance(e.groupId); if (i) wasIn.set(e.id, i.id) }

  // Folders someone put into an instance leave it, and parts taken out of it go back.
  const at = groupPaths(next.groups), within = instanceAt(next.groups), sent = new Set<string>()
  for (const g of next.groups.toSorted((a, b) => at(a.id).length - at(b.id).length)) {
    const i = !g.source && within(g.parentId), above = at(g.parentId)
    if (!i || above.slice(above.indexOf(i.id)).some((id) => sent.has(id))) continue
    folders.get(g.id)!.parentId = i.parentId
    sent.add(g.id)
  }
  if (wasIn.size) {
    const path = groupPaths(list())
    for (const e of next.elements) { const home = wasIn.get(e.id); if (home && folders.get(home)?.instance && !path(e.groupId).includes(home)) els.set(e.id, { ...e, groupId: home }) }
  }
  /** Follows one link: what a copy inside an instance was copied from has a link of its own. */
  const step = (e: El): El => {
    const from = e.source ? (els.get(e.source) ?? oldEls.get(e.source)) : undefined, over = new Set([...(from?.overrides ?? []), ...(e.overrides ?? [])])
    return { ...e, source: from?.source, overrides: over.size ? OVERRIDABLE.filter((k) => over.has(k)) : undefined }
  }
  const kids = new Map<string, Group[]>(), held = new Map<string, string[]>(), put = <T>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]) }
  const order: Group[] = [...folders.values()].filter((g) => !g.parentId || !folders.has(g.parentId)), closed = new Set<string>()
  for (const g of folders.values()) if (g.parentId) put(kids, g.parentId, g)
  for (const e of els.values()) if (e.source && e.groupId) put(held, e.groupId, e.id)
  /** Everything in a copy inside an instance that lost its main component gets linked to what its originals are linked to. */
  const relink = (top: Group) => {
    for (const list = [top]; list.length;) {
      const g = list.pop()!
      list.push(...(kids.get(g.id) ?? []))
      if (g !== top) g.source = (folders.get(g.source ?? '') ?? oldGroups.get(g.source ?? ''))?.source
      for (const id of held.get(g.id) ?? []) els.set(id, step(els.get(id)!))
    }
  }
  // From the outside in: a folder in an instance is only ever a copy.
  for (const g of order) {
    order.push(...(kids.get(g.id) ?? []))
    if (g.parentId && closed.has(g.parentId)) { closed.add(g.id); g.instance = g.component = undefined; continue }
    if (g.component) { g.instance = g.source = undefined; continue }
    for (;;) {
      if (g.instance) {
        if (folders.get(g.instance)?.component) { closed.add(g.id); g.source = undefined; break }
        g.instance = undefined
      }
      const from = g.source ? (folders.get(g.source) ?? oldGroups.get(g.source)) : undefined
      g.source = undefined
      if (from?.component) g.instance = from.id
      else if (from?.instance) { g.instance = from.instance; relink(g) }
      else break
    }
  }
  // Only a damaged file has a component in itself. The instance that closes the circle is let go, with everything in it.
  for (const id of circles(list())) folders.get(id)!.instance = undefined

  const inside = instanceAt(list()), parts = new Map<string, Set<string>>(), path = groupPaths(list()), mainEls = new Map<string, Set<string>>(), dropped = new Set<string>()
  for (const e of els.values()) for (const id of path(e.groupId)) if (folders.get(id)!.component) mainEls.set(id, (mainEls.get(id) ?? new Set()).add(e.id))
  for (const e of els.values()) {
    const i = inside(e.groupId), seen = i && (parts.get(i.id) ?? parts.set(i.id, new Set()).get(i.id)!)
    if (i && e.source && mainEls.get(i.instance!)?.has(e.source) && !seen!.has(e.source)) seen!.add(e.source)
    else if (i && e.source && (oldEls.has(e.source) || !oldEls.has(e.id)) && !seen!.has(e.source) && prev !== next) dropped.add(e.id)
    else if (e.source || e.overrides || i) els.set(e.id, { ...e, source: undefined, overrides: undefined, ...(i ? { groupId: i.parentId } : {}) })
  }
  const elements = [...els.values()].filter((e) => !dropped.has(e.id)), groups = list()
  if (sameItems(elements, next.elements) && alike(groups, next.groups)) return next
  return tidyGroups(elements, groups)
}

/** Fields every element can have. The others only make sense while the part is of the type they were set on. */
const COMMON = new Set<Override>(['name', 'opacity', 'effects', 'blend', 'hidden'])

/**
 * Brings every instance in line with its main component. What someone changed on a part since `prev` becomes an override, a
 * deleted part is hidden, and moving a whole instance moves it. While dragging (`live`), parts are missing because each step
 * starts over from the beginning, not because they were deleted. Null when a board cannot hold as many elements as that takes.
 */
export function sync(prev: Layers, next: Layers, live = false, checked = checkLinks(prev, next)): Layers | null {
  const old = byIdOf(prev.elements), oldTree = layerTree(prev.elements, prev.groups), oldInstance = instanceAt(prev.groups)
  const wasPart = new Map<string, Map<string, El>>()
  for (const e of prev.elements) { const i = e.source && oldInstance(e.groupId); if (i) (wasPart.get(i.id) ?? wasPart.set(i.id, new Map()).get(i.id)!).set(e.source!, e) }

  const folders = byIdOf(checked.groups), tree = layerTree(checked.elements, checked.groups)
  const settled = alike(prev.groups, checked.groups), taken = new Set([...checked.elements, ...checked.groups].map((x) => x.id))
  const inside = instanceAt(checked.groups), oldNames = new Map(prev.groups.map((g) => [g.id, g.name]))
  const copies = new Map<string, Group[]>()
  for (const g of checked.groups) if (g.instance) { const l = copies.get(g.instance); if (l) l.push(g); else copies.set(g.instance, [g]) }
  let count = checked.elements.length
  for (const main of sorted(checked.groups).order) {
    if (!copies.has(main)) continue
    const mains = layerElements(tree, main), wasMain = layerElements(oldTree, main), mainSame = settled && sameItems(mains, wasMain)
    const allHidden = mains.every((e) => e.hidden), top = roots(mains), direct = new Set(top.map((e) => e.id)), whole = wholeFrame(top)
    const mainShift = mainSame ? { x: 0, y: 0 } : commonShift(mains.flatMap((e): [El, El][] => { const p = direct.has(e.id) && old.get(e.id); return p ? [[p, e]] : [] }))
    for (const at of copies.get(main)!) {
      const parts = layerElements(tree, at.id)
      if (mainSame && sameItems(parts, layerElements(oldTree, at.id))) continue
      // Components in components can multiply without end.
      if ((count += mains.length - parts.length) > MAX_ELEMENTS) return null
      const was = wasPart.get(at.id), now = new Map(parts.map((e) => [e.source!, e]))
      const fresh = (source: string) => { let id = partId(at.id, source); while (taken.has(id)) id = partId(id, source); taken.add(id); return id }
      const ids = new Map(mains.map((m) => [m.id, now.get(m.id)?.id ?? was?.get(m.id)?.id ?? fresh(m.id)])), own = new Set(ids.values())

      // Where the instance is: compared with the main component before this change, if it was there already.
      // One that just became an instance of another component is already where it should be.
      const before = was ? wasMain.flatMap((m): [El, El][] => { const i = was.get(m.id); return i ? [[m, i]] : [] }) : [], known = before.length > 0
      const pairs = known ? before : mains.flatMap((m): [El, El][] => { const i = now.get(m.id); return i ? [[m, i]] : [] })
      const [m0, i0] = pairs.find(([m]) => !isGlued(m)) ?? pairs[0] ?? [mains[0], mains[0]], p = pin(i0), q = pin(dress(m0, i0, (i0.overrides ?? []).filter((k) => k !== 'w' && k !== 'h')))
      // Dragging the left or upper side of an instance moves the corner that otherwise stays.
      const sized = whole && now.get(whole.id), last = whole && was?.get(whole.id), dragged = sized && last && SIDES.some((k) => sized.overrides?.includes(k) && Math.abs(sized[k] - last[k]) > EPS)
      const shift = dragged ? { x: pin(sized).x - pin(last).x, y: pin(sized).y - pin(last).y } : known ? commonShift(parts.flatMap((e): [El, El][] => { const o = direct.has(e.source!) && !e.locked && old.get(e.id); return o ? [[o, e]] : [] })) : { x: 0, y: 0 }, less = known ? mainShift : { x: 0, y: 0 }
      const dx = p.x - q.x + shift.x - less.x, dy = p.y - q.y + shift.y - less.y
      const outer = parts.find((e) => e.frameId && !own.has(e.frameId) && taken.has(e.frameId) && !parts.some((x) => x.id === e.frameId))?.frameId

      const make = (m: El, folder: string): El => {
        const i = now.get(m.id), o = was?.get(m.id), mine = i ?? (o && !live ? { ...o, hidden: true, overrides: [...(o.overrides ?? []), 'hidden' as const] } : o)
        const over = new Set(mine?.overrides)
        if (i && o && i !== o) for (const k of OVERRIDABLE) {
          // Layout changes sizes as well. Those that someone chose are marked already, see `keepSizes`.
          if (k === 'w' || k === 'h') continue
          const get = (e: El) => [(e as unknown as Record<string, unknown>)[k], e.refs?.[k as Slot]]
          if ((k === 'hidden' && allHidden) || alike(get(i), get(o))) continue
          if (alike(get(i), get(m))) over.delete(k)
          else over.add(k)
        }
        if (mine && mine.type !== m.type) for (const k of over) if (!(k in m) && !COMMON.has(k)) over.delete(k)
        // Given the size of the main component, or none because it fills a frame, it has none of its own.
        const frame = m === whole ? whole : undefined
        for (const k of SIDES) if (!frame || mine?.[FILL[k]] || (i && o && i[k] !== o[k] && frame.layout[SIZE[k]] === 'fixed' && alike(i[k], m[k]))) over.delete(k)
        const base = { ...translate(frame ? ownSized(frame, mine, over) : m, dx, dy), id: ids.get(m.id)!, source: m.id, groupId: folder, frameId: (m.frameId && ids.get(m.frameId)) || (direct.has(m.id) ? outer : undefined), locked: mine?.locked } as El
        if (base.type === 'line') {
          const bind = (b: typeof base.aBind) => (b && ids.has(b.id) ? { ...b, id: ids.get(b.id)! } : undefined)
          base.aBind = bind(base.aBind)
          base.bBind = bind(base.bBind)
        }
        const n = dress(base, mine, OVERRIDABLE.filter((k) => over.has(k)))
        // Hiding a main component, to have it out of the way, leaves its instances.
        if (allHidden) n.hidden = mine?.hidden
        return i && alike(i, n) ? i : n
      }
      const oldFolders = new Map<string, Group>()
      for (const g of checked.groups) if (g.source && inside(g.parentId) === at) { oldFolders.set(g.source, g); folders.delete(g.id); tree.delete(g.id) }
      const rows = (from: string, into: string): LayerNode[] => tree.get(from)!.map((row) => {
        if (row.el) { const el = make(row.el, into); return { id: el.id, el } }
        const g = folders.get(row.id)!, id = oldFolders.get(g.id)?.id ?? fresh(g.id)
        folders.set(id, { ...oldFolders.get(g.id), id, name: g.name, parentId: into, source: g.id })
        tree.set(id, rows(g.id, id))
        return { id }
      })
      tree.set(at.id, rows(main, at.id))
      const name = folders.get(main)!.name
      if (oldNames.get(at.id) === at.name && oldNames.get(main) === at.name && name !== at.name) folders.set(at.id, { ...at, name })
    }
  }
  return { elements: layerElements(tree), groups: [...folders.values()] }
}

/**
 * Decides what copies of components become. While the main component is on the board, a copy of it or of an instance is an
 * instance. Elsewhere a copied main component is a main component of its own, and copied instances follow it if they came
 * with it. Without a main component to follow, a copy is made of ordinary elements.
 */
export function copyLinks(from: Layers, ids: Map<string, string>, folders: Map<string, string>, here: Group[]) {
  const path = groupPaths(from.groups), byId = byIdOf(from.groups), linked = new Set(here.filter((g) => g.component).map((g) => g.id))
  const rootOf = (folder?: string) => {
    const g = path(folder).map((id) => byId.get(id)!).find((g) => g && folders.has(g.id) && (g.instance || (g.component && linked.has(g.id))))
    const main = g && (g.component ? g.id : g.instance!)
    return g && main ? { g, main: linked.has(main) ? main : folders.get(main), stays: linked.has(main) } : undefined
  }
  return {
    group(g: Group): Pick<Group, 'component' | 'instance' | 'source'> {
      const r = rootOf(g.id), none = { component: undefined, instance: undefined, source: undefined }
      if (!r) return { ...none, component: g.component }
      if (!r.main) return none
      if (r.g === g) return { ...none, instance: r.main }
      return { ...none, source: r.g.component ? g.id : g.source && (r.stays ? g.source : folders.get(g.source)) }
    },
    element(e: El): Pick<El, 'source' | 'overrides'> {
      const r = rootOf(e.groupId), none = { source: undefined, overrides: undefined }
      if (!r?.main) return none
      return r.g.component ? { ...none, source: e.id } : { source: e.source && (r.stays ? e.source : ids.get(e.source)), overrides: e.overrides }
    }
  }
}

/** Which of the usual changes the selection allows. Parts keep the place and size their main component gives them. `whole` is false when some parts of an instance are left out. */
export function freedom(now: Layers, picked: El[]): { move: boolean; size: boolean; whole: boolean } {
  const ids = new Set(picked.map((e) => e.id)), size = !picked.some((e) => e.source), instance = instanceAt(size ? [] : now.groups)
  const partial = new Set(size ? [] : now.elements.flatMap((e) => { const i = e.source && !ids.has(e.id) && !e.locked && instance(e.groupId); return i ? [i.id] : [] }))
  const whole = !picked.some((e) => { const i = e.source && instance(e.groupId); return !!i && partial.has(i.id) })
  return { size, whole, move: whole && !inFlow(now, ids) }
}
/** The frame to change for giving an instance a size of its own, when it is all of that instance that is picked, or only this frame. */
export function sizedFrame({ elements, groups }: Layers, picked: El[]): AutoFrame | undefined {
  if (!picked.length || !picked.every((e) => e.source)) return undefined
  const inside = instanceAt(groups), at = inside(picked[0].groupId), path = groupPaths(groups)
  if (!at || !picked.every((e) => inside(e.groupId) === at)) return undefined
  const whole = wholeFrame(roots(elements.filter((e) => path(e.groupId).includes(at.instance!)))), ids = new Set(picked.map((e) => e.id))
  const parts = elements.filter((e) => inside(e.groupId) === at), frame = whole && parts.find((e) => e.source === whole.id)
  return isAuto(frame) && !frame.locked && ids.has(frame.id) && (ids.size === 1 || parts.every((e) => ids.has(e.id) || e.locked)) ? frame : undefined
}
/** Whether the ids are all that can be selected of one main component. */
export function isMain({ elements, groups }: Layers, ids: string[]): boolean {
  const on = new Set(ids), first = elements.find((e) => on.has(e.id)), mains = groups.filter((g) => g.component)
  if (!mains.length || !first) return false
  const path = groupPaths(groups)
  return mains.some((g) => path(first.groupId).includes(g.id) && elements.every((e) => on.has(e.id) === path(e.groupId).includes(g.id) || e.locked))
}
