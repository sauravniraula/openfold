import { createStore } from 'zustand/vanilla'
import { movedBy, splice } from '../lib/merge'
import { flip, heldBack, quarterTurn, sameSize } from './arrange'
import { adopt, freeName, linksOf, lit, relit, shaded, unlinked, type BoardColor, type VarSlot } from './colors'
import { canHold, copyLinks, instanceAt, mainOf, sizedFrame } from './components'
import { fitClosed } from './fit'
import { textOn } from './combine'
import { follow, opened, type How } from './follow'
import { bounds, center, fitPath, fitRings, inFrame, intersects, lineWith, pathRings, reaches, translate, union } from './geometry'
import { besideOriginals, inFlow, stepInFlow, withAutoLayout } from './layout'
import { alike, isLinked, type AutoLayout, type Layers } from './links'
import { lendsSame, mainsFor, NOTHING, sameLayers, withMains, withoutMains } from './mains'
import { looseMasks, masksOf } from './mask'
import { finishPen, shapePath, smoothed, straightened } from './pen'
import { elementLabel, groupPaths, layerElements, layerTree, MAX_ELEMENTS, MAX_PAGES, parseBoard, readColors, readContent, readFonts, readSizes, serializeBoard, tidyGroups, uid, type Box, type Dash, type El, type FrameEl, type Group, type LayerNode, type LineEl, type Page, type PageContent, type PathEl, type PathPt, type Pt, type Tool } from './model'
import { contentOf, difference, sharing, withDelta, type Delta, type Snap } from './remote'
import type { AngleGuide, Guide } from './snap'
import { stepsFrom } from './steps'
import { adoptValues, bound, revalued, sound, type BoardFont, type BoardSize, type Values } from './values'
import { canCombine, combined, mainsOf, switched, variantsOf } from './variants'

export interface Camera { x: number; y: number; z: number }
export interface Style { fill: string; stroke: string; strokeWidth: number; dash: Dash; opacity: number }
export type Editing = { id: string; mode: 'text' | 'source' | 'interact' } | { id: string; mode: 'points'; point?: number } | null

export interface BoardState {
  /** Bottom to top. Members of a folder are always next to each other. */
  elements: El[]
  groups: Group[]
  background: string
  /** All pages in order, and the open one. Elements, folders, background, selection and camera are those of the open page. */
  pages: Page[]
  page: string
  /** What is on the pages that are not open. */
  others: Readonly<Record<string, PageContent>>
  /** Named colours, in the order they are listed. */
  colors: BoardColor[]
  /** Named sizes and fonts. See values.ts. */
  sizes: BoardSize[]
  fonts: BoardFont[]
  selection: string[]
  camera: Camera
  viewport: { w: number; h: number }
  tool: Tool
  editing: Editing
  /** What is selected in the text being edited. The two are the same where there is only a caret. */
  textRange: { id: string; from: number; to: number; /** Went along with what someone else wrote, so the editor has to select it again. */ moved?: true } | null
  expanded: string | null
  snapObjects: boolean
  snapGrid: boolean
  guides: (Guide | AngleGuide)[]
  marquee: Box | null
  /** The path being drawn with the pen, in board units, and where its next point would go. Not on the board yet. */
  pen: { points: PathPt[]; next?: Pt } | null
  /** Whether the pen draws one flowing line through the points, instead of straight pieces. */
  penCurved: boolean
  style: Style
  canUndo: boolean
  canRedo: boolean
  /** Nothing on the board can be changed here. */
  readOnly: boolean
}
interface Vars extends Values { colors: BoardColor[] }
/** A state to go back to. What others changed after `at` is only put into it when it is needed: undo takes back nothing but one's own changes. */
interface Step { snap: Snap; at: number; /** Whether changes of others are in it. */ mixed?: true }

export const MIN_ZOOM = 0.02
export const MAX_ZOOM = 64
const HISTORY = 200

export type Board = ReturnType<typeof createBoard>

const encloses = (o: Box, i: Box) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h
const glued = (e: El): e is LineEl => e.type === 'line' && !!(e.aBind || e.bBind)
const plainContent = ({ elements, groups, background }: PageContent): PageContent => ({ elements, groups, background })
/** The same board with another page open. */
function turnedTo(s: Snap, id: string): Snap {
  if (id === s.page || !s.others[id]) return s
  const { [id]: next, ...rest } = s.others
  return { ...s, ...next, page: id, others: { ...rest, [s.page]: plainContent(s) } }
}
const sameList = <T>(a: T[], b: T[]) => a === b || (a.length === b.length && a.every((e, i) => e === b[i]))

/** The ids plus everything unlocked on their frames, including nested frames. Contents always stack above their frame. */
function withContents(els: El[], ids: Iterable<string>): Set<string> {
  const out = new Set(ids)
  els.forEach((f, i) => {
    if (f.type !== 'frame' || !out.has(f.id)) return
    for (let j = i + 1; j < els.length; j++) if (!els[j].locked && inFrame(f, els[j])) out.add(els[j].id)
  })
  return out
}

/** What moves with a selection: the ids plus everything sitting on the selected frames. */
export function withFrameContents(els: El[], ids: string[]): Set<string> {
  const own = new Set(ids), out = withContents(els, ids)
  // A connector to something outside the frame stays glued at both ends; moving it as contents would detach it.
  const outside = els.filter((e) => glued(e) && !own.has(e.id) && [e.aBind, e.bBind].some((b) => b && !out.has(b.id)))
  for (const e of outside) out.delete(e.id)
  return out
}

/** Moves an element with others. A connector stays glued if one of its targets moves too; moved without them it detaches. */
export function moveWith(e: El, dx: number, dy: number, moving: Set<string>): El {
  if (!dx && !dy) return e
  if (!glued(e) || ![e.aBind, e.bBind].some((b) => b && moving.has(b.id))) return translate(e, dx, dy, moving)
  const free = (p: Pt) => ({ x: p.x + dx, y: p.y + dy })
  return lineWith(e, e.aBind ? e.a : free(e.a), e.bBind ? e.b : free(e.b))
}

/** Puts a frame directly beneath the content it surrounds, but above any larger frame it sits on. */
function insertFrame(els: El[], groups: Group[], f: FrameEl): El[] {
  const box = bounds(f)
  const holds = (o: El) => (o.type === 'frame' ? encloses(box, bounds(o)) : inFrame(f, o))
  const from = els.findLastIndex((o) => o.type === 'frame' && !holds(o) && inFrame(o, f)) + 1
  const at = els.findIndex((o, i) => i >= from && holds(o))
  if (at < 0) return [...els, f]
  // Landing between two members of a folder makes the frame part of that folder.
  const path = groupPaths(groups), above = path(els[at].groupId), below = path(els[at - 1]?.groupId)
  const groupId = above.findLast((id) => below.includes(id))
  return [...els.slice(0, at), groupId ? { ...f, groupId } : f, ...els.slice(at)]
}

/** Folders whose members are all in the set. Locked members cannot be selected with the rest, so they do not count against it. */
export function wholeGroups({ elements, groups }: Layers, ids: Set<string>): Set<string> {
  const path = groupPaths(groups), whole = new Set<string>(), partial = new Set<string>()
  for (const e of elements) {
    const to = ids.has(e.id) ? whole : e.locked ? null : partial
    if (to) for (const id of path(e.groupId)) to.add(id)
  }
  for (const id of partial) whole.delete(id)
  return whole
}

/** Puts all pages in order, as when a file is opened. */
const inOrder = (pages: (Pick<Page, 'id'> & PageContent)[], { colors, sizes, fonts }: Vars) => pages.map((p) => {
  const mains = mainsFor(p.groups, pages.filter((o) => o !== p)), l = withoutMains(opened(withMains({ elements: lit(p.elements, colors), groups: p.groups }, mains)), mains)
  return { id: p.id, content: { background: p.background, groups: l.groups, elements: sound(shaded(l.elements, colors), { sizes, fonts }) } }
})

export function createBoard(text: string) {
  const { pages: read, colors, sizes, fonts } = parseBoard(text)
  const [first, ...rest] = inOrder(read, { colors, sizes, fonts })
  const initial: Snap = { ...first.content, colors, sizes, fonts, pages: read.map(({ id, name }) => ({ id, name })), page: first.id, others: Object.fromEntries(rest.map((p) => [p.id, p.content])) }
  const store = createStore<BoardState>(() => ({
    ...initial, selection: [], camera: { x: -400, y: -300, z: 1 }, viewport: { w: 0, h: 0 },
    tool: 'select', editing: null, textRange: null, expanded: null, snapObjects: true, snapGrid: false, guides: [], marquee: null, pen: null, penCurved: false,
    style: { fill: 'none', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', opacity: 1 }, canUndo: false, canRedo: false, readOnly: false
  }))
  const { getState: get, setState: write } = store
  let past: Step[] = []
  let future: Step[] = []
  /** What others changed, oldest first, as far back as a step still needs it. `forgotten` counts those before. */
  let foreign: Delta[] = [], forgotten = 0
  /** The states around the latest of those, to which the next can be added while no step was made in between. */
  let latestForeign: { from: Snap; to: Snap } | null = null
  let lastKey = '', lastAt = 0
  let saved: Snap = initial
  /** Folders made for copies, looked up when elements naming them arrive on the board. */
  const minted = new Map<string, Group>()
  /** History as it was before the latest step, so a gesture that changes nothing costs neither undo nor redo. */
  let before: { step: Step; past: Step[]; future: Step[] } | null = null
  let gesture: 'none' | 'live' | 'cancelled' = 'none'
  /** While a pointer holds something, and when a gesture last took a step. Changes of others wait for its end. */
  let holding = false, steppedAt = 0
  /** What the steps of the running gesture start over from: the board before it, or after the last command during it. */
  let base: Snap | null = null
  /** Works out steps from there, and the latest one that was worked out with a part of the board. */
  let steps: { from: Snap; step: ReturnType<typeof stepsFrom> } | null = null
  let latest: { from: Snap; elements: El[]; held?: ReadonlySet<string>; shown?: El[] } | null = null
  /** Tells copies made here from copies of another board, which can have the same ids. */
  const boardId = uid()

  /** Where each page was looked at. */
  const cameras = new Map<string, Camera>()

  const snapshot = (): Snap => { const { elements, groups, background, colors, sizes, fonts, pages, page, others } = get(); return { elements, groups, background, colors, sizes, fonts, pages, page, others } }
  const sameContent = (a?: PageContent, b?: PageContent) => a === b || (!!a && !!b && a.background === b.background && sameList(a.elements, b.elements) && sameList(a.groups, b.groups))
  /** Which page is open is no change. */
  const isCurrent = (s?: Snap) => !!s && same(s, get())
  const stepHere = (): Step => ({ snap: snapshot(), at: forgotten + foreign.length })
  /** A step with everything that others changed since. */
  function fresh(s: Step): Snap {
    const now = forgotten + foreign.length
    if (s.at < now) {
      for (const d of foreign.slice(s.at - forgotten)) s.snap = withDelta(s.snap, d)
      s.snap = sharing(s.snap, snapshot())
      s.at = now
      s.mixed = true
    }
    return s.snap
  }
  const isHere = (s?: Step) => !!s && isCurrent(fresh(s))
  /** What a step shows. With changes of others in it, auto layout has to look at it again. */
  function readied(step: Step): Snap {
    const s = fresh(step)
    if (!step.mixed) return s
    const pages = inOrder(s.pages.map((p) => ({ id: p.id, ...plainContent(contentOf(s, p.id)!) })), s), all = Object.fromEntries(pages.map((p) => [p.id, p.content])), { [s.page]: open, ...others } = all
    return sharing({ ...s, ...open, others }, snapshot())
  }
  const flags = () => ({ canUndo: past.length > 1 || (past.length === 1 && !isHere(past[0])), canRedo: future.length > 0 })
  /** Selection and editing state limited to elements that still exist. */
  const pruned = (els: El[]): Partial<BoardState> => {
    const { selection, editing, expanded } = get()
    if (!selection.length && !editing && !expanded) return {}
    const ids = new Set(els.map((e) => e.id))
    // Undoing can turn the path whose points are edited back into a shape.
    const edits = !!editing && ids.has(editing.id) && (editing.mode !== 'points' || els.find((e) => e.id === editing.id)?.type === 'path')
    return {
      selection: selection.every((id) => ids.has(id)) ? selection : selection.filter((id) => ids.has(id)),
      editing: edits ? editing : null, expanded: expanded && ids.has(expanded) ? expanded : null
    }
  }
  /** Whether two states hold the same. */
  const same = (a: Snap, b: Snap) => a.colors === b.colors && a.sizes === b.sizes && a.fonts === b.fonts && sameList(a.pages, b.pages) && a.pages.every((p) => sameContent(contentOf(a, p.id), contentOf(b, p.id)))
  /** What is selected in a text while someone else writes in it as well. */
  function keptRange(was: El[], now: El[]): Partial<BoardState> {
    const { textRange: r } = get(), text = (els: El[]) => { const e = r && els.find((x) => x.id === r.id); return e && 'text' in e ? e.text : null }, a = text(was), b = text(now)
    if (!r || a === null || b === null || a === b) return {}
    const s = splice(a, b)
    return { textRange: { id: r.id, from: movedBy(r.from, s), to: movedBy(r.to, s), moved: true } }
  }
  /** Opens another page of what is given, where it was last looked at. */
  function turn(s: Snap) {
    const from = get().page, moved = s.page !== from
    if (moved) cameras.set(from, get().camera)
    const camera = moved ? cameras.get(s.page) : undefined
    write({ ...s, guides: [], ...pruned(s.elements), ...(moved ? { selection: [], editing: null, textRange: null, expanded: null, marquee: null, pen: null } : {}), ...(camera ? { camera } : {}) })
    if (moved && !camera) fit()
  }
  /** Goes to an earlier or later state, on the page that is different in it. */
  const apply = (s: Snap) => {
    const now = get(), differs = (id: string) => !sameContent(contentOf(s, id), contentOf(now, id))
    const at = [now.page, s.page].find((id) => contentOf(s, id) && differs(id)) ?? s.pages.find((p) => differs(p.id))?.id ?? (contentOf(s, now.page) ? now.page : s.page)
    turn(turnedTo(s, at))
    write(flags())
  }
  /** The other pages, for a page of a snapshot. */
  const besides = (s: Snap, id: string): Layers[] => s.pages.flatMap((p) => (p.id === id ? [] : [contentOf(s, p.id)!]))
  /** Main components on other pages than the open one. They stay the same during a drag and most other changes. */
  let lent: { groups: Group[]; others: Snap['others']; mains: Layers } | null = null
  const borrowed = (groups: Group[], others = get().others): Layers => {
    if (lent?.groups !== groups || lent.others !== others) lent = { groups, others, mains: mainsFor(groups, Object.values(others)) }
    return lent.mains
  }
  /**
   * `follow`, for a board with named colours. It gets every one of them with its light value, so that being on a dark frame
   * does not look like a change. `to` has the ones to end up with; the lists of elements were made with those in `now`, and
   * what is added with them. `mains` are the components on other pages, before and after. `by` does the work, and may give up.
   */
  function followedBy(by: (prev: Layers, next: Layers, how: How) => Layers | null, prev: Layers & Pick<Vars, 'colors'>, next: Layers, how: How, to: Vars = get(), now = get().colors, mains: [Layers, Layers] = [NOTHING, NOTHING]): Layers | null {
    const { colors } = to, before = withMains(prev, mains[0]), after = withMains({ ...next, elements: sound(next.elements, to) }, mains[1])
    const end = (l: Layers) => { const all = withoutMains(l, mains[1]); return { groups: all.groups, elements: sound(all.elements, to) } }
    if (!now.length && !colors.length) { const all = by(before, after, how); return all && end(all) }
    const was = colors === now ? now : [...now, ...colors.filter((c) => !now.some((x) => x.id === c.id))]
    const plain = (els: El[], from: BoardColor[]) => { const l = lit(els, from); return from === colors ? l : relit(l, colors) }
    const all = by(
      { elements: plain(before.elements, prev.colors), groups: before.groups }, { elements: plain(after.elements, was), groups: after.groups },
      { ...how, now: how.now && plain(how.now, was), reuse: how.reuse && plain(how.reuse, was) }
    )
    if (!all) return null
    const { elements, groups } = end(all)
    // A named colour that was set again is no change.
    let byId: Map<string, El> | undefined
    const old = (e: El, i: number) => (prev.elements[i]?.id === e.id ? prev.elements[i] : (byId ??= new Map(prev.elements.map((o) => [o.id, o]))).get(e.id))
    return { elements: shaded(elements, colors).map((e, i) => { const o = old(e, i); return o && o !== e && alike(o, e) ? o : e }), groups }
  }
  /** For the open page. */
  const followed = (prev: Snap, next: Layers, how: How = {}): Layers => {
    const mains = get().pages.length > 1 ? borrowed(tidyGroups(next.elements, next.groups, how.known).groups) : NOTHING
    return followedBy(follow, prev, next, how, get(), get().colors, [mains, mains])!
  }
  const tidy = (elements: El[], groups: Group[]) => followed(get(), { elements: looseMasks(elements), groups }, { known: minted })
  /**
   * What a change comes to on all pages. `dirty` are the pages that were changed. The others follow when a named colour, size or
   * font has another value, and when a main component that they have instances of looks different. `live` leaves out the open page,
   * whose steps followed already.
   */
  function settledOn(was: Snap, raw: Snap, dirty: string[], live = false): Snap {
    const vars = was.colors !== raw.colors || was.sizes !== raw.sizes || was.fonts !== raw.fonts, values = was.sizes !== raw.sizes || was.fonts !== raw.fonts
    const now = { ...raw, others: { ...raw.others } }, used = new Map<string, Layers>()
    const put = (id: string, l: Layers) => { if (id === now.page) Object.assign(now, l); else now.others[id] = { ...now.others[id], ...l } }
    const revalue = (els: El[]) => (values ? revalued(els, raw) : els)
    for (const { id } of raw.pages) {
      const old = contentOf(was, id), c = contentOf(raw, id)!
      if (!(dirty.includes(id) || (vars && old && !(live && id === raw.page)))) continue
      // Only other pages can lend main components, and finding out which are needed takes a while on a large board.
      const alone = raw.pages.length < 2 && was.pages.length < 2, elements = revalue(looseMasks(c.elements)), prev = old ?? { elements: c.elements, groups: c.groups }
      const groups = alone ? c.groups : tidyGroups(elements, c.groups, minted).groups, had = new Set(alone ? [] : prev.groups.map((g) => g.id))
      const same = !alone && id === was.page && id === raw.page && was.others === raw.others && sameList(groups, prev.groups)
      const before = alone ? NOTHING : same ? borrowed(prev.groups, was.others) : mainsFor([...prev.groups, ...groups.filter((g) => !had.has(g.id) && !g.component)], besides(was, id)), after = alone ? NOTHING : same ? before : mainsFor(groups, besides(raw, id))
      const l = followedBy(follow, { ...prev, colors: was.colors }, { elements, groups: c.groups }, { known: minted }, raw, was.colors, [before, values && after !== NOTHING ? { ...after, elements: revalue(after.elements) } : after])!
      used.set(id, after)
      if (!sameLayers(l, c)) put(id, l)
    }
    // Most changes are to nothing that another page has instances of.
    const apart = !vars && sameList(was.pages, raw.pages) && raw.pages.every(({ id }) => { const old = contentOf(was, id)!; return sameList(old.groups, contentOf(raw, id)!.groups) && lendsSame(old, contentOf(now, id)!) })
    if (!apart && (was.pages.length > 1 || raw.pages.length > 1)) {
      const lend = (s: Snap, id: string) => mainsFor(contentOf(now, id)!.groups, besides(s, id))
      // Everything that uses a variable has its new value by now, so only other changes of main components are left.
      if (vars) used.clear()
      for (const { id } of raw.pages) if (!used.has(id)) used.set(id, lend(vars ? now : was, id))
      // A component can have instances of one on another page in it, which has the same again.
      for (let round = 0, again = true; again && round < 10; round++) {
        again = false
        for (const { id } of raw.pages) {
          const had = used.get(id)!, has = lend(now, id), c = contentOf(now, id)!
          used.set(id, has)
          if (sameLayers(had, has)) continue
          const l = followedBy(follow, { ...c, colors: raw.colors }, c, {}, raw, raw.colors, [had, has])!
          if (!sameLayers(l, c)) { put(id, l); again = true }
        }
      }
    }
    return Object.keys(now.others).every((id) => now.others[id] === raw.others[id]) ? { ...now, others: raw.others } : now
  }
  /** Stores new layers. An identical list keeps its identity, so it does not count as a change. */
  const setLayers = (next: Layers) => {
    const { elements, groups } = get()
    if (sameList(elements, next.elements) && sameList(groups, next.groups)) return
    write({ elements: next.elements, groups: sameList(groups, next.groups) ? groups : next.groups, ...(next.elements.length < elements.length || isLinked(get()) ? pruned(next.elements) : {}) })
  }
  /** For view state. A new selection ends the running merged step. */
  function set(p: Partial<BoardState>) {
    if (get().readOnly) {
      const { background: _background, pen: _pen, ...view } = p
      p = view
      if (p.tool && p.tool !== 'hand') p = { ...p, tool: 'select' }
      if (p.editing && p.editing.mode !== 'interact') p = { ...p, editing: null }
    }
    write(p)
    if (p.selection) lastKey = ''
    if (p.background !== undefined) write(flags())
  }

  function record() {
    before = { step: stepHere(), past, future }
    // A step that changed nothing is reused, otherwise its undo would do nothing.
    if (!isHere(past.at(-1))) past = [...past, before.step].slice(-HISTORY)
    future = []
    lastKey = ''
  }
  /** Records an undo step for a gesture that is about to start. */
  function mark() {
    if (get().readOnly) return
    steppedAt = Date.now()
    record()
    gesture = 'live'
    base = snapshot()
    write(flags())
  }
  /** Ends a gesture, dropping its undo step if nothing changed. */
  function settle() {
    const start = before && fresh(before.step)
    // What stays is worked out on the whole board, so it does not depend on what the steps left out.
    if (latest && latest.from === base && latest.shown === get().elements) setLayers(wholeStep(latest.elements, latest.held))
    // Frames are drawn starting from an empty box, so what they surround is only known at the end.
    const { elements: els, groups } = get(), last = els.at(-1)
    if (start && last?.type === 'frame' && !last.groupId && !start.elements.some((e) => e.id === last.id)) setLayers(tidy(insertFrame(els.slice(0, -1), groups, last), groups))
    if (start && isLinked(get())) {
      // What was drawn joins the frame it is on, and what was dragged goes to the place kept for it.
      const old = new Set(start.elements.map((e) => e.id)), movers = new Set(get().elements.flatMap((e) => (old.has(e.id) || e.frameId ? [] : [e.id])))
      setLayers(followed(get(), get(), { known: minted, movers, reuse: start.elements }))
    }
    if (start && get().pages.length > 1) spread(settledOn(start, snapshot(), [], true))
    if (before && isCurrent(start!)) ({ past, future } = before)
    before = base = steps = latest = null
    gesture = 'none'
    lastKey = ''
    write({ guides: [], ...flags() })
  }
  /** Stores what a change came to, on all pages. */
  function spread(next: Snap) {
    if (next.others !== get().others) write({ others: next.others })
    setLayers(next)
  }
  /** Abandons the running gesture and ignores the rest of its movement until it settles. */
  function cancel() {
    if (gesture !== 'live' || !before) return
    const snap = fresh(before.step)
    ;({ past, future } = before)
    before = base = steps = latest = null
    gesture = 'cancelled'
    apply(snap)
  }
  /** What a step of a gesture comes to. */
  const wholeStep = (elements: El[], held?: ReadonlySet<string>) =>
    base && isLinked(base) ? followed(base, { elements, groups: base.groups }, { known: minted, live: true, held, now: get().elements }) : tidy(elements, get().groups)
  /** The same with only what the step concerns, or null when that is not enough. */
  function smallStep(elements: El[], held?: ReadonlySet<string>): Layers | null {
    if (!base || elements.length !== base.elements.length || (base.groups !== get().groups && !isLinked(base))) return null
    const from = base
    let part = false
    const small = followedBy((prev, next, how) => {
      if (steps?.from !== from) steps = { from, step: stepsFrom(prev) }
      const all = steps.step(next.elements, how)
      part = all !== next.elements
      return all && { elements: all, groups: prev.groups }
    }, from, { elements, groups: from.groups }, { known: minted, live: true, held, now: get().elements }, get(), get().colors, [borrowed(from.groups), borrowed(from.groups)])
    if (small && part) latest = { from, elements, held }
    return small
  }
  /** A step of a gesture. `held` are the elements that follow the pointer. */
  const update = (fn: (els: El[]) => El[], held?: ReadonlySet<string>) => {
    if (gesture === 'cancelled' || get().readOnly) return
    steppedAt = Date.now()
    latest = null
    const elements = fn(get().elements)
    setLayers(smallStep(elements, held) ?? wholeStep(elements, held))
    if (latest) (latest as { shown?: El[] }).shown = get().elements
  }
  /** One undoable change. Rapid changes sharing a `key` merge into one step. */
  function commit(fn: (els: El[]) => El[], key = '') { commitLayers(fn(get().elements), get().groups, key) }
  /** Changes the open page, and with `more` the named colours, sizes and fonts. */
  const commitLayers = (elements: El[], groups: Group[], key = '', more: Partial<Vars> = {}) => commitBoard({ ...snapshot(), elements, groups, ...more }, key)
  /** `dirty` are the pages with other content than now. */
  function commitBoard(raw: Snap, key = '', dirty = [raw.page]) {
    if (get().readOnly) return
    const cur = get(), next = settledOn(snapshot(), raw, dirty)
    // Passing the very same arrays still records a step: that is how changes outside the layers, like the background, are made undoable.
    if ((raw.elements !== cur.elements || raw.groups !== cur.groups || raw.others !== cur.others) && raw.pages === cur.pages && isCurrent(next)) return
    const now = Date.now()
    if (!key || key !== lastKey || now - lastAt > 800) {
      // A command during a gesture must not move the point that cancelling returns to.
      const start = gesture === 'live' ? before : null
      record()
      before = start ?? before
    }
    if (gesture === 'cancelled') gesture = 'none'
    lastKey = key
    lastAt = now
    if (raw.colors !== cur.colors || raw.sizes !== cur.sizes || raw.fonts !== cur.fonts || raw.pages !== cur.pages) write({ colors: raw.colors, sizes: raw.sizes, fonts: raw.fonts, pages: raw.pages })
    if (next.page !== cur.page) turn(next)
    else spread(next)
    if (base) base = snapshot()
    write(flags())
  }
  const patch = (ids: string[], fn: (e: El) => El, key = '') => {
    const s = new Set(ids)
    commit((els) => els.map((e) => (s.has(e.id) ? fn(e) : e)), key)
  }

  const selected = () => { const s = new Set(get().selection); return get().elements.filter((e) => s.has(e.id)) }
  const editable = () => selected().filter((e) => !e.locked).map((e) => e.id)
  const viewBox = (): Box => { const { camera: c, viewport: v } = get(); return { x: c.x, y: c.y, w: v.w / c.z, h: v.h / c.z } }

  function select(ids: string[]) {
    // What could not be added cannot be selected either.
    if (get().readOnly) { const here = new Set(get().elements.map((e) => e.id)); ids = ids.filter((id) => here.has(id)) }
    set({ selection: [...new Set(ids)] })
  }
  /** Adds everything in the outermost folders the ids belong to. Locked members stay out; hidden ones still belong to the group. */
  function expandGroups(ids: string[]): string[] {
    const { elements: els, groups } = get(), s = new Set(ids), path = groupPaths(groups), sets = new Set(groups.flatMap((g) => (g.variants ? [g.id] : [])))
    // Variants lie in one folder, but each is a thing of its own.
    const root = (e: El) => (sets.size ? path(e.groupId).find((g) => !sets.has(g)) : path(e.groupId)[0])
    const roots = new Set(els.flatMap((e) => (e.groupId && s.has(e.id) ? [root(e)] : [])))
    roots.delete(undefined)
    return els.filter((e) => s.has(e.id) || (e.groupId && !e.locked && roots.has(root(e)))).map((e) => e.id)
  }

  function groupMembers(id: string): string[] {
    const path = groupPaths(get().groups)
    return get().elements.filter((e) => path(e.groupId).includes(id)).map((e) => e.id)
  }

  /** Files over the limit cannot be opened again, so a board never grows past it. */
  const hasRoom = (n: number) => Object.values(get().others).reduce((sum, c) => sum + c.elements.length, get().elements.length) + n <= MAX_ELEMENTS

  function add(items: El[], opts: { select?: boolean } = {}) {
    if (!items.length || !hasRoom(items.length)) return
    // A frame that was given a place in another one goes after its other children, and not beneath what happens to be there.
    commit((els) => items.reduce<El[]>((next, e) => (e.type === 'frame' && !e.frameId ? insertFrame(next, get().groups, e) : [...next, e]), els))
    if (opts.select !== false) select(items.map((e) => e.id))
  }

  /** Adds elements that come with folders of their own, on top or in the place of an element, and selects them. One undo step. */
  function insert(parts: (Layers & { instead?: string })[]): boolean {
    const { elements: els, groups } = get(), swap = new Map(parts.flatMap((p) => (p.instead ? [[p.instead, p.elements] as const] : []))), all = parts.flatMap((p) => p.elements)
    if (!all.length || !hasRoom(all.length)) return false
    commitLayers([...els.flatMap((e) => [e, ...(swap.get(e.id) ?? [])]), ...parts.flatMap((p) => (p.instead ? [] : p.elements))], [...groups, ...parts.flatMap((p) => p.groups)])
    if (swap.size) {
      // What is replaced goes last. A component that is nothing but that would otherwise be empty for a moment, and lose its instances.
      const start = past.at(-1)
      commit((now) => now.filter((e) => !swap.has(e.id)))
      squash(start)
    }
    select(all.map((e) => e.id))
    return true
  }
  function squash(to: Step | undefined) {
    const i = to ? past.lastIndexOf(to) : -1
    if (i < 0 || i === past.length - 1) return
    past = past.slice(0, i + 1)
    before = null; lastKey = ''
    write(flags())
  }

  /** The folders of all pages. Components and their instances can be on different ones. */
  const allGroups = (): Group[] => { const { groups, others, pages } = get(); return pages.length > 1 ? [...groups, ...Object.values(others).flatMap((c) => c.groups)] : groups }
  /** Copies with fresh ids, keeping connectors and completely copied folders intact. Other copies leave their folder. */
  function cloneElements(items: El[], dx: number, dy: number, from: Layers = get(), here = true, known = here ? allGroups() : []): El[] {
    const ids = new Map(items.map((e) => [e.id, uid()])), kept = new Set(ids.keys())
    const folders = new Map([...wholeGroups(from, kept)].map((id) => [id, uid()]))
    const link = copyLinks(from, ids, folders, known)
    for (const g of from.groups) {
      const id = folders.get(g.id)
      // Copies of the variants on this board are instances, no variants themselves.
      if (id) minted.set(id, { ...g, ...link.group(g), variants: known.some((x) => x.id === g.id) ? undefined : g.variants, id, parentId: g.parentId && folders.get(g.parentId) })
    }
    return items.map((e) => {
      const copy = { ...translate(e, dx, dy, kept), ...link.element(e), id: ids.get(e.id)!, frameId: e.frameId && ids.get(e.frameId) }
      if (copy.groupId) copy.groupId = folders.get(copy.groupId)
      if (copy.type === 'line') {
        if (copy.aBind) copy.aBind = { ...copy.aBind, id: ids.get(copy.aBind.id)! }
        if (copy.bBind) copy.bBind = { ...copy.bBind, id: ids.get(copy.bBind.id)! }
      }
      return copy
    })
  }

  /** Adds copies on top and selects them. Contents of a copied frame come along without being selected themselves. */
  function place(copies: El[], add = (els: El[]) => [...els, ...copies], more: Partial<Vars> = {}) {
    commitLayers(add(get().elements), get().groups, '', more)
    const inside = new Set<string>()
    for (const f of copies) {
      if (f.type !== 'frame' || inside.has(f.id)) continue
      for (const id of withContents(copies, [f.id])) if (id !== f.id) inside.add(id)
    }
    select(expandGroups(copies.filter((e) => !inside.has(e.id)).map((e) => e.id)))
  }

  /** What align, distribute and matching sizes treat as one: a completely selected folder, a frame with its contents, or a single element. */
  function units(): { ids: Set<string>; items: El[]; box: Box }[] {
    const els = get().elements, byKey = new Map<string, El[]>(), taken = new Set<string>()
    const whole = wholeGroups(get(), new Set(get().selection)), path = groupPaths(get().groups)
    for (const e of selected()) {
      const folder = path(e.groupId).find((id) => whole.has(id))
      // Loose connectors follow what they are glued to.
      if (e.locked || (glued(e) && !folder)) continue
      const key = folder ?? e.id, list = byKey.get(key)
      if (list) list.push(e)
      else byKey.set(key, [e])
    }
    const out: ReturnType<typeof units> = []
    // Frames come before their contents, so contents that are selected as well are already taken.
    for (const all of byKey.values()) {
      const items = all.filter((e) => !taken.has(e.id))
      if (!items.length) continue
      const ids = items.some((e) => e.type === 'frame') ? withFrameContents(els, items.map((e) => e.id)) : new Set(items.map((e) => e.id))
      for (const id of ids) if (taken.has(id)) ids.delete(id); else taken.add(id)
      out.push({ ids, items, box: union(items.map(bounds))! })
    }
    return out
  }
  function moveUnits(list: { ids: Set<string> }[], by: (i: number) => Pt) {
    const moves = new Map<string, { d: Pt; ids: Set<string> }>()
    // An auto layout frame aligns its children itself.
    const holder = new Map(get().elements.flatMap((e) => (e.frameId ? [[e.id, e.frameId] as const] : [])))
    const arranged = (ids: Set<string>) => { if (holder.size) for (const id of ids) { const f = holder.get(id); if (f && !ids.has(f)) return true } return false }
    list.forEach(({ ids }, i) => { if (arranged(ids)) return; const d = by(i); ids.forEach((id) => moves.set(id, { d, ids })) })
    commit((els) => els.map((e) => { const m = moves.get(e.id); return m ? moveWith(e, m.d.x, m.d.y, m.ids) : e }))
  }
  /** Changes the selection, with what sits on its frames, around its middle. */
  function around(fn: (els: El[], ids: Set<string>, c: Pt) => El[]) {
    const els = get().elements, picked = new Set(editable()), ids = withFrameContents(els, [...picked])
    // A connector to something that stays would pull the middle towards it.
    const box = union(els.filter((e) => picked.has(e.id) && !heldBack(e, ids)).map(bounds))
    if (box) commit(() => fn(els, ids, center(box)))
  }

  function setCamera(c: Camera) {
    // One bad number here would leave the canvas blank with no way back.
    if (![c.x, c.y, c.z].every(Number.isFinite)) return
    set({ camera: { ...c, z: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.z)) } })
  }
  /** Zooms while keeping the given screen point (relative to the viewport) in place. */
  function zoomAt(z: number, at?: Pt) {
    const { camera: c, viewport: v } = get()
    const p = at ?? { x: v.w / 2, y: v.h / 2 }
    const nz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))
    setCamera({ x: c.x + p.x / c.z - p.x / nz, y: c.y + p.y / c.z - p.y / nz, z: nz })
  }
  function fit(ids?: string[]) {
    const { elements, groups, viewport: v } = get()
    if (!v.w || !v.h) return
    const only = ids && new Set(ids)
    const shown = elements.filter((e) => !e.hidden && (!only || only.has(e.id))), masks = masksOf(elements, groups), seen = shown.flatMap((e) => masks.cut(e) ?? [])
    const boxes = seen.length ? seen : shown.map(bounds)
    const box = union(boxes)
    if (!box) { if (!ids) setCamera({ x: -v.w / 2, y: -v.h / 2, z: 1 }); return }
    // Leave room for the toolbars, but never more than a small window can spare.
    const w = v.w - Math.min(160, v.w * 0.3), h = v.h - Math.min(200, v.h * 0.3)
    const wanted = Math.min(ids ? 4 : 1, w / Math.max(1, box.w), h / Math.max(1, box.h))
    const z = Math.max(MIN_ZOOM, wanted)
    let c = center(box)
    if (wanted < MIN_ZOOM) {
      // Too spread out to show at once, and the middle may be empty: go to the element nearest to it.
      const mid = c, far = (b: Box) => Math.hypot(center(b).x - mid.x, center(b).y - mid.y)
      c = center(boxes.reduce((best, b) => (far(b) < far(best) ? b : best)))
    }
    setCamera({ x: c.x - v.w / 2 / z, y: c.y - v.h / 2 / z, z })
  }

  /** The instances that selected elements belong to. */
  function instances(): Group[] {
    const inside = instanceAt(get().groups)
    return [...new Set(selected().flatMap((e) => inside(e.groupId) ?? []))]
  }
  /** The main component of what is selected. */
  function mainOfSelection(): string | undefined {
    const { elements, groups, selection } = get(), [e] = selected(), path = groupPaths(groups)
    const i = instanceAt(groups)(e?.groupId), on = new Set(selection)
    if (!e || !i) return undefined
    if (elements.every((x) => on.has(x.id) || x.locked || !path(x.groupId).includes(i.id))) return i.instance
    return path(e.groupId).toReversed().map((g) => mainOf(groups, g)).find((m) => allGroups().some((g) => g.id === m && g.component))
  }

  /** Changes named colours, sizes or fonts, and with them everything that uses them. `live` is for the steps of a drag, where other pages wait for its end. */
  function setVars(elements: El[], more: Partial<Vars>, key: string, live: boolean) {
    if (get().readOnly) return
    steppedAt = Date.now()
    const cur = snapshot(), raw = { ...cur, elements, ...more }
    if (!live) return commitLayers(elements, cur.groups, key, more)
    if (gesture !== 'live') { const next = settledOn(cur, raw, []); write(more); spread(next); return write(flags()) }
    const values = more.sizes || more.fonts, revalue = (els: El[]) => (values ? revalued(els, raw) : els), mains = borrowed(cur.groups), after = values ? { ...mains, elements: revalue(mains.elements) } : mains
    const next = followedBy(follow, cur, { elements: revalue(looseMasks(elements)), groups: cur.groups }, { known: minted }, raw, cur.colors, [mains, after])!
    write(more)
    setLayers(next)
    if (base) base = snapshot()
  }
  function putPage(page: Page, content: PageContent, after: string, others: Record<string, PageContent>, show: boolean): string {
    const s = snapshot(), next = { ...s, pages: s.pages.toSpliced(s.pages.findIndex((p) => p.id === after) + 1, 0, page), others: { ...others, [page.id]: content } }
    commitBoard(show ? turnedTo(next, page.id) : next, '', [])
    return page.id
  }

  const api = {
    store, get, set, mark, settle, cancel, update, instances, mainOfSelection, commit, patch, selected, editable, viewBox, select, expandGroups, add, insert, cloneElements, setCamera, zoomAt, fit,
    /** During a gesture this abandons the gesture instead. */
    undo() {
      if (gesture === 'live') return cancel()
      const { pen, readOnly } = get()
      if (readOnly) return
      // While drawing with the pen, the latest thing done is the last point.
      if (pen) return set({ pen: pen.points.length > 1 ? { ...pen, points: pen.points.slice(0, -1) } : null })
      while (isHere(past.at(-1))) past = past.slice(0, -1)
      const s = past.at(-1)
      if (!s) return write(flags())
      past = past.slice(0, -1)
      future = [...future, stepHere()]
      before = null; lastKey = ''
      apply(readied(s))
    },
    redo() {
      const s = future.at(-1)
      if (!s || gesture === 'live' || get().readOnly) return
      future = future.slice(0, -1)
      past = [...past, stepHere()]
      before = null; lastKey = ''
      apply(readied(s))
    },
    /** The latest step in the history, to `squash` everything after it into it. */
    point: (): Step | undefined => past.at(-1),
    squash,
    /** Changes the named colours, and with them everything that uses them. What used one that is gone keeps its look. `live` is for the steps of a drag. */
    setColors(colors: BoardColor[], { key = '', live = false } = {}) {
      const cur = get(), left = new Set(colors.map((c) => c.id)), gone = new Set(cur.colors.flatMap((c) => (left.has(c.id) ? [] : [c.id])))
      const els = gone.size ? unlinked(cur.elements, gone) : cur.elements
      setVars(els, { colors }, key, live)
    },
    /** Changes the named sizes. What follows one gets its new value, and what followed one that is gone keeps its look. */
    setSizes(sizes: BoardSize[], { key = '', live = false } = {}) { setVars(get().elements, { sizes }, key, live) },
    setFonts(fonts: BoardFont[], { key = '', live = false } = {}) { setVars(get().elements, { fonts }, key, live) },
    /** Adds a named size or font and returns its id. */
    addSize(value: number, name = ''): string {
      const id = uid(), { sizes } = get()
      api.setSizes([...sizes, { id, name: freeName(sizes, name || `Size ${sizes.length + 1}`), value }])
      return id
    },
    addFont(font: string | undefined, name = ''): string {
      const id = uid(), { fonts } = get()
      api.setFonts([...fonts, { id, name: freeName(fonts, name || `Font ${fonts.length + 1}`), font }])
      return id
    },
    /** Makes a field of elements follow a named size or font, or with null none. The value stays then. */
    bind(slot: VarSlot, id: string | null, ids = editable()) {
      const { sizes, fonts } = get(), to = id === null ? null : slot === 'font' ? fonts.find((f) => f.id === id) : sizes.find((x) => x.id === id)
      if (to !== undefined) patch(ids, (e) => bound(e, slot, to))
    },
    /** Names the value of a field and makes elements follow it. */
    nameValue(slot: VarSlot, value: number | string | undefined, name = '', ids = editable()): string {
      const { sizes, fonts, elements, groups } = get(), id = uid(), on = new Set(ids), font = slot === 'font', list = font ? fonts : sizes
      const to = { id, name: freeName(list, name || `${font ? 'Font' : 'Size'} ${list.length + 1}`), ...(font ? { font: value as string | undefined } : { value: value as number }) }
      commitLayers(elements.map((e) => (on.has(e.id) ? bound(e, slot, to as BoardSize) : e)), groups, '', font ? { fonts: [...fonts, to] } : { sizes: [...sizes, to as BoardSize] })
      return id
    },
    /** How many elements follow each named colour, size and font, on all pages. */
    uses(): Map<string, number> {
      const { elements, others } = get(), n = new Map<string, number>()
      for (const els of [elements, ...Object.values(others).map((c) => c.elements)]) for (const e of els) for (const id of new Set(linksOf(e))) n.set(id, (n.get(id) ?? 0) + 1)
      return n
    },
    allGroups,
    /** `sizedFrame`, also for an instance whose main component is on another page. */
    sized: (picked: El[]) => (picked.length && picked.every((e) => e.source) ? sizedFrame(withMains(get(), borrowed(get().groups)), picked) : undefined),
    /** Opens a page. That is no change of the board. */
    showPage(id: string) {
      if (id === get().page || !get().others[id]) return
      if (gesture === 'live') settle()
      // A path that is still being drawn belongs to the page it was begun on.
      finishPen(api)
      lastKey = ''
      turn(turnedTo(snapshot(), id))
      write(flags())
    },
    /** Adds an empty page after the others. */
    addPage(name?: string, show = true): string | null {
      const { pages, others, background } = get(), names = new Set(pages.map((p) => p.name)), id = uid()
      if (pages.length >= MAX_PAGES) return null
      let n = pages.length + 1
      while (names.has(`Page ${n}`)) n++
      return putPage({ id, name: (typeof name === 'string' && name.trim()) || `Page ${n}` }, { elements: [], groups: [], background }, pages.at(-1)!.id, { ...others }, show)
    },
    renamePage(id: string, name: string) {
      const { pages } = get(), to = name.trim(), p = pages.find((x) => x.id === id)
      if (to && p && p.name !== to) commitBoard({ ...snapshot(), pages: pages.map((x) => (x === p ? { ...p, name: to } : x)) }, '', [])
    },
    /** Adds a copy of a page after it, and opens that. Main components on it are copied as main components, which the instances next to them follow. */
    duplicatePage(id: string): string | null {
      const { pages, others } = get(), p = pages.find((x) => x.id === id), from = api.pageContent(id)
      if (!p || !from || pages.length >= MAX_PAGES || !hasRoom(from.elements.length)) return null
      const own = new Set(from.groups.map((g) => g.id)), elements = cloneElements(from.elements, 0, 0, from, false, allGroups().filter((g) => !own.has(g.id)))
      return putPage({ id: uid(), name: freeName(pages, p.name) }, { background: from.background, ...tidyGroups(elements, [], minted) }, id, { ...others }, true)
    },
    /** Deletes a page with everything on it. A board always has one. */
    removePage(id: string): boolean {
      const s = snapshot(), i = s.pages.findIndex((p) => p.id === id)
      if (i < 0 || s.pages.length < 2) return false
      const pages = s.pages.filter((p) => p.id !== id), next = id === s.page ? turnedTo(s, (pages[i] ?? pages[i - 1]).id) : s, { [id]: _gone, ...others } = next.others
      commitBoard({ ...next, pages, others }, '', [])
      cameras.delete(id)
      return true
    },
    movePage(id: string, index: number) {
      const { pages } = get(), p = pages.find((x) => x.id === id), rest = pages.filter((x) => x !== p)
      if (!p) return
      const next = rest.toSpliced(Math.max(0, Math.min(rest.length, index)), 0, p)
      if (!sameList(next, pages)) commitBoard({ ...snapshot(), pages: next }, '', [])
    },
    /** Moves elements to another page, to the same place there, on top. Returns the ids of what went, with what is on their frames. */
    moveToPage(page: string, ids = editable()): string[] {
      const s = snapshot(), to = s.others[page], inside = instanceAt(s.groups), all = withFrameContents(s.elements, ids), whole = wholeGroups(s, all)
      // A part of an instance has its place there.
      const gone = new Set(s.elements.flatMap((e) => { const i = all.has(e.id) && inside(e.groupId); return all.has(e.id) && !(i && !whole.has(i.id)) ? [e.id] : [] }))
      if (!to || !gone.size) return []
      const path = groupPaths(s.groups), folders = wholeGroups(s, gone), keep = (id?: string) => path(id).findLast((g) => folders.has(g))
      const items = s.elements.filter((e) => gone.has(e.id)).map((e) => ({ ...e, groupId: keep(e.groupId), frameId: e.frameId && gone.has(e.frameId) ? e.frameId : undefined }))
      const groups = s.groups.filter((g) => folders.has(g.id)).map((g) => ({ ...g, parentId: keep(g.parentId) }))
      const others = { ...s.others, [page]: { ...to, elements: [...to.elements, ...items], groups: [...to.groups, ...groups] } }
      commitBoard({ ...s, elements: s.elements.filter((e) => !gone.has(e.id)), groups: s.groups.filter((g) => !folders.has(g.id)), others }, '', [s.page, page])
      return items.map((e) => e.id)
    },
    pageContent: (id: string): PageContent | undefined => { const c = contentOf(get(), id); return c && plainContent(c) },
    /** The page an element or folder is on. */
    pageOf: (id: string): string | undefined => get().pages.find((p) => { const c = contentOf(get(), p.id)!; return c.elements.some((e) => e.id === id) || c.groups.some((g) => g.id === id) })?.id,
    /** Runs a change on another page. Afterwards everything is as someone left it, even in the middle of a drag. */
    onPage<T>(id: string, fn: () => T): T {
      const s = get(), kept = { before, gesture, base, steps, latest }, shown = cameras.get(id) ?? s.camera
      if (id === s.page || !s.others[id]) return fn()
      before = base = steps = latest = null
      gesture = 'none'
      write({ ...turnedTo(snapshot(), id), camera: shown, selection: [], editing: null, textRange: null, expanded: null, pen: null, marquee: null, guides: [] })
      try { return fn() } finally {
        // Where a page nobody has opened yet is looked at is only settled when `fn` does so.
        if (get().page === id && get().camera !== shown) cameras.set(id, get().camera)
        if (contentOf(get(), s.page)) {
          const { selection, camera, editing, textRange, expanded, pen, marquee, guides } = s
          write({ ...turnedTo(snapshot(), s.page), selection, camera, editing, textRange, expanded, pen, marquee, guides })
          write(pruned(get().elements))
          ;({ before, gesture, steps, latest } = kept)
          base = kept.base && { ...kept.base, colors: get().colors, sizes: get().sizes, fonts: get().fonts, pages: get().pages, others: get().others }
        }
        lastKey = ''
        write(flags())
      }
    },
    /** Adds a named colour and returns its id. */
    addColor(light: string, name = ''): string {
      const id = uid(), { colors } = get()
      api.setColors([...colors, { id, name: freeName(colors, name || `Color ${colors.length + 1}`), light }])
      return id
    },
    /** Drops the redo steps, after undoing something that should leave no trace. */
    forgetRedo() { future = []; write(flags()) },
    /** Puts back what a gesture that is given up started from, with the folders of that time. */
    putBack(elements: El[]) { if (!get().readOnly) write({ elements, groups: base && isLinked(base) ? base.groups : get().groups }) },
    /** What the board would hold with other elements. */
    trial: (elements: El[]) => tidy(elements, get().groups).elements,
    /** Every visible, unlocked element, with complete groups. */
    selectAll() { select(expandGroups(get().elements.filter((e) => !e.locked && !e.hidden).map((e) => e.id))) },
    remove() {
      const gone = withContents(get().elements, editable())
      if (!gone.size || get().readOnly) return
      commit((els) => els.filter((e) => !gone.has(e.id)))
      set({ selection: [], editing: null })
    },
    duplicate(offset = 20) {
      const ids = withContents(get().elements, get().selection), items = get().elements.filter((e) => ids.has(e.id)), arranged = inFlow(get(), ids)
      const copies = cloneElements(items, arranged ? 0 : offset, arranged ? 0 : offset)
      if (copies.length && hasRoom(copies.length)) place(copies, arranged ? () => besideOriginals(get(), items, copies, (id) => minted.get(id)) : undefined)
    },
    nudge(dx: number, dy: number) {
      const ids = withFrameContents(get().elements, editable()), stepped = ids.size && isLinked(get()) ? stepInFlow(get(), ids, dx, dy) : null
      if (stepped) commit(() => stepped)
      else if (ids.size) patch([...ids], (e) => moveWith(e, dx, dy, ids), 'nudge')
    },
    /** Puts the selection in a new folder and returns its id. Completely selected folders are nested in it. `mask` becomes the folder's mask. */
    group(name?: string, more: Partial<Group> = {}, mask?: string): string | null {
      const { elements: els, groups } = get(), ids = new Set(editable())
      if (!ids.size) return null
      const whole = wholeGroups(get(), ids), path = groupPaths(groups), id = uid(), moved = new Set<string>()
      let shared: string[] | undefined
      for (const e of els) {
        if (!ids.has(e.id)) continue
        const p = path(e.groupId), k = p.findIndex((g) => whole.has(g)), outer = k < 0 ? p : p.slice(0, k)
        moved.add(k < 0 ? e.id : p[k])
        shared = shared ? shared.filter((g, i) => g === outer[i]) : outer
      }
      // Buttons pass their click event as the first argument.
      const label = typeof name === 'string' ? name.trim() : ''
      commitLayers(
        els.map((e) => (e.id === mask ? { ...e, groupId: id, mask: true } : moved.has(e.id) ? { ...e, groupId: id } : e)),
        [...groups.map((g) => (moved.has(g.id) ? { ...g, parentId: id } : g)), { ...more, id, name: label || 'Group', parentId: shared?.at(-1) }]
      )
      // Parts of an instance stay where they are.
      return get().groups.some((g) => g.id === id) ? id : null
    },
    /**
     * Dissolves one level: the outermost completely selected folders, or else the folder directly around a selected element.
     * Given a folder, exactly that one goes, and what was in it is selected.
     */
    ungroup(folder?: unknown) {
      // Buttons pass their click event.
      const only = typeof folder === 'string' ? folder : undefined
      if (only) select(groupMembers(only).filter((id) => !get().elements.some((e) => e.id === id && e.locked)))
      const { elements: els, groups } = get(), ids = new Set(editable())
      const whole = wholeGroups(get(), ids), path = groupPaths(groups)
      const gone = new Set(only ? [only] : els.flatMap((e) => (e.groupId && ids.has(e.id) ? [path(e.groupId).find((g) => whole.has(g)) ?? e.groupId] : [])))
      if (!gone.size) return
      const out = (id?: string) => path(id).findLast((g) => !gone.has(g))
      commitLayers(
        // A mask does not go on to cut what else is in the folder around it.
        els.map((e) => (e.groupId && gone.has(e.groupId) ? { ...e, groupId: out(e.groupId), ...(e.mask ? { mask: undefined } : {}) } : e)),
        groups.map((g) => (g.parentId && gone.has(g.parentId) ? { ...g, parentId: out(g.parentId) } : g))
      )
    },
    renameGroup(id: string, name: string) {
      const { elements, groups } = get(), label = name.trim()
      if (label) commitLayers(elements, groups.map((g) => (g.id === id && g.name !== label ? { ...g, name: label } : g)))
    },
    /** Ids of every element in a folder and the folders inside it, from bottom to top. */
    groupMembers,
    /** Locks, unlocks, hides or shows elements and whole folders, given by id, as one step. */
    setFlag(ids: string[], flag: 'locked' | 'hidden', value: boolean) {
      const s = new Set(ids), path = groupPaths(get().groups)
      commit((els) => els.map((e) => (!!e[flag] !== value && (s.has(e.id) || path(e.groupId).some((g) => s.has(g))) ? { ...e, [flag]: value || undefined } : e)))
    },
    /**
     * Moves elements and folders within the layer tree, keeping their order. `before` is the row that ends up directly
     * above them; null means the top of the target folder. Does nothing when the target is gone or inside a moved folder.
     */
    moveInLayers(ids: string[], target: { groupId: string | null; before: string | null }) {
      const { elements: els, groups } = get(), tree = layerTree(els, groups), path = groupPaths(groups)
      const owner = new Map<string, string | undefined>([...els.map((e) => [e.id, e.groupId] as const), ...groups.map((g) => [g.id, g.parentId] as const)])
      const into = target.groupId ?? undefined, given = new Set(ids)
      // Whatever sits in a moved folder comes along with it.
      const moved = new Set(ids.filter((id) => owner.has(id) && !path(owner.get(id)).some((g) => given.has(g))))
      if (!moved.size || (into && !tree.has(into)) || path(into).some((g) => moved.has(g)) || !canHold(groups, into, [...moved])) return

      let above: string | undefined
      if (target.before !== null) {
        // The row above may be the last one inside an open folder; what counts is its ancestor in the target folder.
        const chain = owner.has(target.before) ? [...path(owner.get(target.before)), target.before] : []
        const depth = path(into).length, row = path(into).every((g, i) => g === chain[i]) ? chain[depth] : undefined
        if (!row) return
        const rows = tree.get(into)!
        above = rows.slice(rows.findIndex((n) => n.id === row)).find((n) => !moved.has(n.id))?.id
      }
      const nodes: LayerNode[] = []
      const lift = (folder?: string) => {
        const rows = tree.get(folder)!
        for (const n of rows) if (moved.has(n.id)) nodes.push(n); else if (!n.el) lift(n.id)
        tree.set(folder, rows.filter((n) => !moved.has(n.id)))
      }
      lift()
      const rows = tree.get(into)!, i = above ? rows.findIndex((n) => n.id === above) : rows.length
      tree.set(into, [...rows.slice(0, i), ...nodes, ...rows.slice(i)])
      commitLayers(
        layerElements(tree).map((e) => (moved.has(e.id) && e.groupId !== into ? { ...e, groupId: into } : e)),
        groups.map((g) => (moved.has(g.id) && g.parentId !== into ? { ...g, parentId: into } : g))
      )
    },
    /**
     * Restacks the selection within its own folder. Frames take their contents along, folders are passed as a whole,
     * and contents never drop behind their own frame.
     */
    order(where: 'front' | 'back' | 'forward' | 'backward') {
      const { elements: els, groups } = get(), ids = new Set(editable())
      if (!ids.size) return
      const whole = wholeGroups(get(), ids), path = groupPaths(groups), tree = layerTree(els, groups)
      const moving = new Map<string | undefined, Set<string>>()
      const move = (folder: string | undefined, id: string) => moving.set(folder, (moving.get(folder) ?? new Set()).add(id))
      const byId = new Map(els.map((e) => [e.id, e])), frames = new Map<string | undefined, string[]>()
      for (const e of els) {
        if (!ids.has(e.id)) continue
        const chain = [...path(e.groupId), e.id], k = chain.findIndex((id) => id === e.id || whole.has(id)), folder = chain[k - 1]
        move(folder, chain[k])
        if (e.type === 'frame') frames.set(folder, [...(frames.get(folder) ?? []), e.id])
      }
      // Contents may sit in other folders; the row that holds them moves with the frame.
      for (const [folder, list] of frames)
        for (const id of withContents(els, list)) {
          const row = [...path(byId.get(id)!.groupId), id], at = folder ? row.indexOf(folder) : -1
          if (!folder || at >= 0) move(folder, row[at + 1])
        }
      for (const [folder, set] of moving) {
        const rows = [...tree.get(folder)!], inside = rows.map((n) => (n.el ? [n.el] : layerElements(tree, n.id)))
        const frames = inside.flatMap((list, i) => list.flatMap((f) => (f.type === 'frame' ? [{ f, i }] : [])))
        /** The nearest row underneath that holds this one's frame and is not moving itself. */
        const home = (i: number): LayerNode | undefined => {
          const at = frames.findLast(({ f, i: k }) => k < i && inside[i].some((e) => inFrame(f, e)))
          return at && (set.has(rows[at.i].id) ? home(at.i) : rows[at.i])
        }
        const homes = new Map(rows.map((n, i) => [n, frames.length && set.has(n.id) ? home(i) : undefined]))
        const on = (n: LayerNode) => set.has(n.id), swap = (i: number) => { [rows[i], rows[i + 1]] = [rows[i + 1], rows[i]] }
        let next = rows
        if (where === 'front') next = [...rows.filter((n) => !on(n)), ...rows.filter(on)]
        else if (where === 'back') {
          const above = new Map<LayerNode | undefined, LayerNode[]>()
          for (const n of rows.filter(on)) {
            const list = above.get(homes.get(n))
            if (list) list.push(n)
            else above.set(homes.get(n), [n])
          }
          next = [...(above.get(undefined) ?? []), ...rows.filter((n) => !on(n)).flatMap((n) => [n, ...(above.get(n) ?? [])])]
        } else if (where === 'forward') {
          for (let i = rows.length - 2; i >= 0; i--) if (on(rows[i]) && !on(rows[i + 1])) swap(i)
        } else {
          for (let i = 1; i < rows.length; i++) if (on(rows[i]) && !on(rows[i - 1]) && homes.get(rows[i]) !== rows[i - 1]) swap(i - 1)
        }
        tree.set(folder, next)
      }
      commitLayers(layerElements(tree), groups)
    },
    align(edge: 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom') {
      const list = units(), box = union(list.map((u) => u.box))
      if (!box || list.length < 2) return
      moveUnits(list, (i) => {
        const b = list[i].box
        return {
          x: edge === 'left' ? box.x - b.x : edge === 'right' ? box.x + box.w - b.x - b.w : edge === 'centerX' ? box.x + box.w / 2 - b.x - b.w / 2 : 0,
          y: edge === 'top' ? box.y - b.y : edge === 'bottom' ? box.y + box.h - b.y - b.h : edge === 'centerY' ? box.y + box.h / 2 - b.y - b.h / 2 : 0
        }
      })
    },
    /** Mirrors the selection: 'x' swaps left and right, 'y' top and bottom. */
    flip(axis: 'x' | 'y') { around((els, ids, c) => flip(els, ids, axis, c[axis])) },
    /** Turns the selection clockwise by 90 degrees. */
    turn() { around(quarterTurn) },
    /** Makes everything selected as wide or as high as the largest. */
    match(size: 'w' | 'h') {
      const next = sameSize(units().map((u) => u.items), size)
      if (next.size) commit((els) => els.map((e) => next.get(e.id) ?? e))
    },
    distribute(axis: 'x' | 'y') {
      const size = axis === 'x' ? 'w' : 'h'
      const list = units().sort((p, q) => p.box[axis] - q.box[axis])
      if (list.length < 3) return
      const box = union(list.map((u) => u.box))!
      const gap = (box[size] - list.reduce((s, u) => s + u.box[size], 0)) / (list.length - 1)
      let at = box[axis]
      const moves = list.map((u) => { const d = at - u.box[axis]; at += u.box[size] + gap; return d })
      moveUnits(list, (i) => ({ x: axis === 'x' ? moves[i] : 0, y: axis === 'y' ? moves[i] : 0 }))
    },
    selectIn(box: Box, base: string[]) {
      const masks = masksOf(get().elements, get().groups)
      const hits = get().elements.filter((e) => {
        if (e.locked || e.hidden || masks.ids.has(e.id)) return false
        const seen = masks.cut(e)
        if (!seen || !intersects(seen, box)) return false
        // Frames need full enclosure, otherwise selecting inside one always grabs it.
        return e.type === 'frame' ? encloses(box, bounds(e)) : reaches(e, box)
      })
      select([...base, ...expandGroups(hits.map((e) => e.id))])
    },
    /** Turns drawings into closed freeform paths that can be filled. Returns the ids of those that surround something. */
    closeShape(ids: string[] = editable()): string[] {
      const set = new Set(ids), made = new Map<string, El>(), { style } = get()
      for (const e of get().elements) {
        if (e.type !== 'draw' || e.locked || !set.has(e.id)) continue
        const points = fitClosed(e.points.map(([x, y]) => ({ x: e.x + x * e.w, y: e.y + y * e.h })))
        if (!points) continue
        const { points: _ink, type: _type, ...rest } = e
        made.set(e.id, fitPath<PathEl>({ ...rest, type: 'path', points: [], closed: true, fill: style.fill, dash: 'solid' }, points))
      }
      if (made.size) commit((els) => els.map((e) => made.get(e.id) ?? e))
      return [...made.keys()]
    },
    /** Turns shapes into paths, whose points can be moved and sides bent. Text stays, grouped with its path. Returns the ids of the paths. */
    toPath(ids: string[] = editable()): string[] {
      const set = new Set(ids), { elements, groups } = get(), added: Group[] = []
      const shapes = elements.filter((e) => e.type === 'shape' && !e.locked && !e.source && set.has(e.id)), made = new Set(shapes.map((e) => e.id))
      if (!shapes.length || !hasRoom(shapes.filter((e) => e.type === 'shape' && e.text.trim()).length)) return []
      const next = elements.flatMap((e): El[] => {
        if (e.type !== 'shape' || !made.has(e.id)) return [e]
        const path = shapePath(e), groupId = uid()
        // The text of a mask does not show, and a mask has to stay in its folder.
        if (!e.text.trim() || e.mask) return [path]
        added.push({ id: groupId, name: elementLabel(e), parentId: e.groupId })
        return [{ ...path, groupId }, { ...textOn(e), groupId }]
      })
      commitLayers(next, [...groups, ...added])
      return [...made]
    },
    /** Makes whole paths flow through their points, or straight between them. */
    curvePaths(curved: boolean, ids: string[] = editable()) {
      patch(ids, (e) => (e.type === 'path' ? fitRings(e, pathRings(e).map((r) => { const pts = straightened(r); return curved ? smoothed(pts, e.closed) : pts })) : e))
    },
    /** Turns auto layout on for a frame, or puts the selection into a new frame that has it. Returns the frame's id. */
    autoLayout(): string | null {
      const next = hasRoom(1) && editable().length ? withAutoLayout(get(), editable()) : null
      if (!next) return null
      commitLayers(next.elements, next.groups)
      select([next.id])
      return next.id
    },
    /** Changes the auto layout of frames, or turns it off. */
    setLayout(ids: string[], change: Partial<AutoLayout> | null, key = '') {
      patch(ids, (e) => (e.type === 'frame' && e.layout ? { ...e, layout: change ? { ...e.layout, ...change } : undefined } : e), key)
    },
    /** Makes the selection a component: a whole folder as it is, anything else in a new folder. Returns the folder's id. */
    createComponent(name?: string): string | null {
      const { elements: els, groups } = get(), ids = withFrameContents(els, editable()), path = groupPaths(groups), whole = wholeGroups(get(), ids)
      const picked = els.filter((e) => ids.has(e.id)), folder = path(picked[0]?.groupId).find((g) => whole.has(g) && picked.every((e) => path(e.groupId).includes(g)))
      const inside = instanceAt(groups), label = typeof name === 'string' ? name.trim() : ''
      if (!picked.length || picked.some((e) => { const i = inside(e.groupId); return i && !whole.has(i.id) })) return null
      const found = groups.find((g) => g.id === folder)
      if (found?.component) return null
      if (found && !found.instance) {
        commitLayers(els, groups.map((g) => (g === found ? { ...g, component: true, name: label || g.name } : g)))
        select(groupMembers(found.id).filter((id) => ids.has(id)))
        return found.id
      }
      const { selection } = get(), [first] = picked
      write({ selection: [...ids] })
      const id = api.group(label || found?.name || (first.type === 'frame' || picked.length === 1 ? elementLabel(first) : 'Component'), { component: true })
      if (id) select([...ids]); else write({ selection })
      return id
    },
    /** Makes the selected main components variants of each other. Returns the folder they are in. */
    combineVariants(): string | null {
      const { groups, selection } = get(), mains = mainsOf(get(), selected())
      if (!canCombine(groups, mains)) return null
      const next = combined(get(), mains)
      commitLayers(next.elements, next.groups)
      select(selection)
      return next.id
    },
    /** Makes instances follow another variant of their component. What they have of their own stays where it fits. */
    switchVariant(main: string, ids: string[] = instances().map((g) => g.id)) {
      const { groups } = get(), all = allGroups(), to = all.find((g) => g.id === main)
      const of = groups.filter((g) => ids.includes(g.id) && g.instance && g.instance !== main && variantsOf(all, g.instance).includes(to!)).map((g) => g.id)
      if (!to || !of.length) return
      const { selection } = get(), mains = mainsFor([...groups, { id: '', name: '', instance: main }], Object.values(get().others)), next = withoutMains(switched(withMains(get(), mains), of, to), mains)
      commitLayers(next.elements, next.groups)
      // Parts the other variant does not have are gone, and those only it has belong to the selection.
      const still = instances().map((g) => g.id), now = new Set(get().elements.map((e) => e.id)), kept = selection.filter((id) => now.has(id))
      select([...kept, ...of.filter((id) => still.includes(id) || !kept.length).flatMap(groupMembers).filter((id) => !get().elements.find((e) => e.id === id)!.locked)])
    },
    /** Turns instances into ordinary elements. Instances of other components inside them stay instances. */
    detach(ids: string[] = instances().map((g) => g.id)) {
      const gone = new Set(ids), { elements, groups } = get()
      if (groups.some((g) => g.instance && gone.has(g.id))) commitLayers(elements, groups.map((g) => (g.instance && gone.has(g.id) ? { ...g, instance: undefined } : g)))
    },
    /** Makes selected parts look like the main component again. */
    resetOverrides() { patch(editable(), (e) => (e.overrides ? { ...e, overrides: undefined } : e)) },
    /** Selects and shows the main component of the selection. */
    goToMain() {
      const main = mainOfSelection(), page = main && api.pageOf(main)
      if (!page) return
      api.showPage(page)
      const ids = groupMembers(main)
      select(ids)
      fit(ids)
    },
    copyText(): string | null {
      const ids = withContents(get().elements, get().selection), whole = wholeGroups(get(), ids)
      const keep = (id?: string) => (id && whole.has(id) ? id : undefined)
      const elements = get().elements.filter((e) => ids.has(e.id)).map((e) => ({ ...e, groupId: keep(e.groupId) }))
      const groups = get().groups.filter((g) => whole.has(g.id)).map((g) => ({ ...g, parentId: keep(g.parentId) }))
      const used = new Set(elements.flatMap(linksOf)), [colors, sizes, fonts] = [get().colors, get().sizes, get().fonts].map((l) => (l as { id: string }[]).filter((c) => used.has(c.id)))
      return elements.length ? JSON.stringify({ type: 'canvas-clipboard', board: boardId, groups, ...(colors.length ? { colors } : {}), ...(sizes.length ? { sizes } : {}), ...(fonts.length ? { fonts } : {}), elements }) : null
    },
    /** Pastes copied elements centred on a point. Returns false when the text is not ours. */
    pasteText(text: string, at: Pt): boolean {
      if (!text.startsWith('{"type":"canvas-clipboard"')) return false
      try {
        const data = JSON.parse(text) as { board?: unknown; elements?: unknown; groups?: unknown; colors?: unknown; sizes?: unknown; fonts?: unknown }, read = readContent(data.elements, data.groups)
        const { elements: items, colors } = adopt(read.elements, readColors(data.colors), get().colors), from = { sizes: readSizes(data.sizes), fonts: readFonts(data.fonts) }, { sizes, fonts, elements } = adoptValues(sound(items, from), from, get()), content = { ...read, elements }
        const box = union(items.map(bounds))
        if (!box) return false
        let dx = Math.round(at.x - box.x - box.w / 2), dy = Math.round(at.y - box.y - box.h / 2)
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false
        // Pasting again at the same point steps aside, otherwise the copies would hide each other.
        const spot = (e: El, x = 0, y = 0) => [e.type, e.x + x, e.y + y, e.w, e.h].join()
        const spots = new Set(get().elements.map((e) => spot(e)))
        for (let i = 0; i < spots.size && spots.has(spot(items[0], dx, dy)); i++) { dx += 20; dy += 20 }
        if (hasRoom(items.length)) place(cloneElements(items, dx, dy, content, data.board === boardId), undefined, { colors, sizes, fonts })
        return true
      } catch { return false }
    },
    serialize: () => {
      const { pages, colors, sizes, fonts } = get(), [first, ...rest] = pages.map((p) => ({ ...p, ...api.pageContent(p.id)! }))
      return serializeBoard(first.elements, first.background, first.groups, colors, { sizes, fonts, pages: [first, ...rest] })
    },
    isDirty: () => !isCurrent(saved),
    snapshot,
    /** Whether what others change has to wait, because something is being dragged. `hold` says so for a pointer that rests. */
    busy: () => holding || (gesture === 'live' && Date.now() - steppedAt < 400),
    hold(on: boolean) { holding = on },
    /**
     * Takes in what others changed between two states of the board. That is no undo step, and nothing follows from it here: they
     * have worked that out. Returns `to` with the objects that the board has now, to compare later changes with.
     */
    applyRemote(from: Snap, to: Snap): Snap {
      const d = difference(from, to), was = snapshot()
      if (!d) return sharing(to, was)
      const next = sharing(same(was, from) ? (contentOf(to, was.page) ? turnedTo(to, was.page) : withDelta(was, d)) : withDelta(was, d), was), agreed = sharing(to, next)
      const all = [...past, ...future, ...(before ? [before.step, ...before.past, ...before.future] : [])], now = forgotten + foreign.length
      if (latestForeign && foreign.length && same(latestForeign.to, from) && !all.some((s) => s.at === now)) {
        const both = difference(latestForeign.from, to)
        foreign = [...foreign.slice(0, -1), ...(both ? [both] : [])]
        latestForeign = both && { from: latestForeign.from, to: agreed }
      } else {
        foreign = [...foreign, d]
        latestForeign = { from, to: agreed }
      }
      const oldest = all.reduce((n, s) => Math.min(n, s.at), forgotten + foreign.length)
      foreign = foreign.slice(oldest - forgotten)
      forgotten = oldest
      steps = latest = null
      if (next.page !== was.page) { cameras.delete(was.page); turn(next) }
      else write({ ...next, ...pruned(next.elements), ...keptRange(was.elements, next.elements) })
      if (base) base = snapshot()
      write(flags())
      return agreed
    },
    /** Nothing changes the board from here on, or it can be changed again. What was being dragged goes back. */
    setReadOnly(on: boolean) {
      if (on === get().readOnly) return
      if (on) { if (holding) cancel(); settle(); holding = false; set({ editing: null, pen: null, tool: 'select' }) }
      write({ readOnly: on })
    },
    /** Later edits start a new step, so undo can return to exactly what was saved. */
    markSaved: (s: Snap) => { saved = s; lastKey = ''; write({}) },
    label: elementLabel
  }
  return api
}
