import { withFrameContents } from './board'
import { instanceAt } from './components'
import { follow, type How } from './follow'
import { bounds, inFrame, intersects, translate, union } from './geometry'
import { EPS, isAuto, isGlued, shiftOf } from './layout'
import { alike, type Layers } from './links'
import { groupPaths, tidyGroups, type El, type Pt } from './model'

/** How an element takes part in a step: it is only looked at, it may change, or what is on it may change as well. */
const READ = 0, MAY = 1, DEEP = 2
type Level = typeof READ | typeof MAY | typeof DEEP
const NONE: ReadonlySet<string> = new Set()

/** Whether two versions of an element belong together with the same others. A step that changes that is not one for here. */
const sameTies = (a: El, b: El) => a.id === b.id && a.type === b.type && a.groupId === b.groupId && a.frameId === b.frameId && a.source === b.source && alike(a.overrides, b.overrides) && a.mask === b.mask &&
  a.locked === b.locked && a.hidden === b.hidden && a.fillWidth === b.fillWidth && a.fillHeight === b.fillHeight && (a.type !== 'frame' || b.type !== 'frame' || (alike(a.layout, b.layout) && a.theme === b.theme))
const put = <T>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]) }

/**
 * `follow` for the steps of a drag, where all of them start from the same board. It goes through the whole board, which on a
 * large one takes longer than a frame. A step returned here gives it only the elements that can have to do with what
 * changed, and puts the result back in its place. What is dragged as a whole, with everything it is linked to, needs nothing at all:
 * then the step is returned as it is.
 * Null when the outcome does not fit in: elements come or go, or change places with others. Then it takes the whole board.
 */
export function stepsFrom({ elements: was, groups }: Layers) {
  const path = groupPaths(groups), byId = new Map(groups.map((g) => [g.id, g])), at = new Map(was.map((e, i) => [e.id, i])), inside = instanceAt(groups)
  /** By position in the list: what is in each folder, the children of each frame, the lines glued to each element, and the frames something can be dropped on. */
  const members = new Map<string, number[]>(), kids = new Map<string, number[]>(), lines = new Map<string, number[]>(), frames: number[] = []
  const copies = new Map<string, string[]>()
  was.forEach((e, i) => {
    for (const g of path(e.groupId)) put(members, g, i)
    if (e.frameId) put(kids, e.frameId, i)
    if (e.type === 'line') for (const b of [e.aBind, e.bBind]) if (b) put(lines, b.id, i)
    if (e.type === 'frame' && !e.hidden && !inside(e.groupId)) frames.push(i)
  })
  for (const g of groups) if (g.instance) put(copies, g.instance, g.id)
  /** Frames that take in what is dropped on them. */
  const takes = new Set(frames.filter((i) => isAuto(was[i]) || path(was[i].groupId).some((g) => byId.get(g)!.component)))

  /** What there is to know about dragging some elements, wherever they go. */
  function dragOf(held: ReadonlySet<string>) {
    const known = new Map<string, boolean>(), own = [...held].flatMap((id) => at.get(id) ?? [])
    const whole = (g: string) => { let w = known.get(g); if (w === undefined) known.set(g, (w = members.get(g)!.every((i) => held.has(was[i].id)))); return w }
    /** What is dragged away from something it is linked to, and what is dragged together with all of its component or instance. */
    const loose = new Set<number>(), copied = new Set<number>()
    /** One member of each folder that stays, or else what cannot be dragged of a folder that is. That tells whether a folder is dragged as a whole. */
    const stay = new Set<number>(), mates = new Set<number>()
    let leaves = false
    for (const i of own) {
      const e = was[i], p = path(e.groupId), parts = p.filter((g) => byId.get(g)!.instance || copies.has(g))
      if (parts.length) (parts.every(whole) ? copied : loose).add(i)
      if (e.frameId) {
        const frame = was[at.get(e.frameId)!], around = path(frame.groupId), stays = !held.has(frame.id)
        if (stays) leaves = true
        if (stays || p.some((g) => !around.includes(g) && !whole(g))) loose.add(i)
      }
      if (isAuto(e) && kids.get(e.id)?.some((k) => !held.has(was[k].id))) loose.add(i)
      for (const k of lines.get(e.id) ?? []) {
        const l = was[k]
        if (l.type === 'line' && ![l, l.aBind, l.bBind].every((x) => !x || held.has(x.id))) loose.add(k)
      }
    }
    for (const g of new Set(own.flatMap((i) => path(was[i].groupId)))) {
      if (whole(g)) continue
      const rest = members.get(g)!.filter((i) => !held.has(was[i].id)), one = rest.find((i) => !was[i].locked && !isGlued(was[i]))
      if (one === undefined) for (const i of rest) mates.add(i)
      else stay.add(one)
    }
    // Something that lies on a frame without being its child becomes one when the two are dragged.
    const mixed = own.some((i) => takes.has(i))
    return { held, own, loose, copied, stay, mates, leaves, mixed, along: null as { by: Pt; els: Map<number, El> } | null, settled: copied.size || mixed ? 'open' : 'yes' as 'open' | 'yes' | 'no' }
  }
  let drag: ReturnType<typeof dragOf> | null = null

  /** Everything that has a say in what becomes of some elements, or that they have a say in. */
  function linked(els: El[], start: Iterable<readonly [number, Level]>): number[] {
    const level = new Map<number, Level>(), queue: number[] = [], asked = new Map<string, Level>(), copied = new Set<string>()
    const take = (i: number | undefined, l: Level) => { if (i !== undefined && (level.get(i) ?? -1) < l) { level.set(i, l); queue.push(i) } }
    const all = (folder: string, l: Level) => { if ((asked.get(folder) ?? -1) < l) { asked.set(folder, l); members.get(folder)?.forEach((i) => take(i, l)) } }
    for (const [i, l] of start) take(i, l)
    for (const i of queue) {
      const e = els[i], l = level.get(i)!, p = path(e.groupId), may = l > READ ? MAY : READ
      for (const g of p) {
        const { instance } = byId.get(g)!
        // An instance is made from its main component, and all of its parts together.
        if (instance) { all(instance, READ); if (may) all(g, MAY) }
        if (may && copies.has(g) && !copied.has(g)) { copied.add(g); all(g, READ); for (const c of copies.get(g)!) all(c, MAY) }
      }
      if (e.frameId) {
        const f = at.get(e.frameId), around = path(f === undefined ? undefined : els[f].groupId)
        take(f, may)
        // A folder can be arranged as one.
        for (const g of p) if (!around.includes(g)) all(g, may)
      }
      if (isAuto(e)) kids.get(e.id)?.forEach((k) => take(k, may))
      // Whatever is on a frame that gets another place goes with it.
      if (e.type === 'frame' && (l === DEEP || (may && e.frameId))) for (let k = i + 1; k < els.length; k++) if (!els[k].locked && inFrame(e, els[k])) take(k, DEEP)
      if (e.type === 'line') for (const b of [e.aBind, e.bBind]) if (b) take(at.get(b.id), READ)
      if (may) lines.get(e.id)?.forEach((k) => take(k, READ))
    }
    return [...level.keys()].sort((a, b) => a - b)
  }

  return function step(next: El[], how: How): El[] | null {
    if (next.length !== was.length) return null
    const changed: number[] = []
    for (let i = 0; i < next.length; i++) {
      if (next[i] === was[i]) continue
      if (!sameTies(was[i], next[i])) return null
      changed.push(i)
    }
    if (!changed.length) return next

    const held = how.held ?? NONE, start = new Map<number, Level>(), by = shiftOf(was[changed[0]], next[changed[0]])
    const together = changed.every((i) => { const a = was[i], b = next[i], d = shiftOf(a, b); return held.has(a.id) && a.rotation === b.rotation && Math.abs(a.w - b.w) < EPS && Math.abs(a.h - b.h) < EPS && Math.abs(d.x - by.x) < EPS && Math.abs(d.y - by.y) < EPS })
    if (drag?.held !== held) drag = dragOf(held)
    for (const i of together ? drag.loose : changed) start.set(i, MAY)
    // What is dragged as a whole can still change when it is moved, as an instance that is behind its main component. The first
    // step shows how. That moves along, and once a second step came to the same, the others need not look again.
    const check = together && drag.settled !== 'yes'
    if (check) for (const i of drag.copied) start.set(i, MAY)
    // Something held can also land on a frame that takes it in. Which one it lands on depends on every frame there.
    let lands = false, under: number[] = []
    if (held.size) {
      const box = union([...changed, ...drag.mates].map((i) => bounds(next[i])))!
      under = frames.filter((i) => !held.has(was[i].id) && intersects(bounds(next[i]), box))
      if (!drag.leaves && !under.some((i) => takes.has(i))) under = []
      lands = !together || drag.leaves || under.length > 0 || (check && drag.mixed)
      if (lands) {
        for (const i of under) start.set(i, DEEP)
        // Without any frame, nothing would leave a hidden one either.
        if (!under.length && frames.length) start.set(frames[0], READ)
        for (const i of drag.own) start.set(i, was[i].type === 'frame' ? DEEP : MAY)
        for (const i of [...drag.stay, ...drag.mates]) if (!start.has(i)) start.set(i, READ)
      }
    }
    const moved = together && drag.along ? [...next] : next
    if (together && drag.along) for (const [i, e] of drag.along.els) moved[i] = held.has(e.id) ? translate(e, by.x - drag.along.by.x, by.y - drag.along.by.y) : e
    const all = check ? next : moved
    if (!start.size) return all

    const list = linked(next, start)
    // On a small board it makes no difference, and close to everything is no less work than everything.
    if (!check && list.length > Math.max(500, was.length / 2)) return null
    const used = new Set(list.flatMap((i) => path(was[i].groupId))), some = groups.filter((g) => used.has(g.id)), ids = new Set(list.map((i) => was[i].id))
    const out = follow({ elements: list.map((i) => was[i]), groups: some }, { elements: list.map((i) => next[i]), groups: some }, { ...how, now: how.now?.filter((e) => ids.has(e.id)), movers: lands ? undefined : NONE })
    if (out.elements.length !== list.length || out.groups.length !== some.length || out.groups.some((g) => byId.get(g.id) !== g)) return null
    // Elements can change places while nothing lies between them that was left out: within a run of neighbours.
    const run = new Map<string, number>(), joined = new Set<string>()
    const merged = [...all]
    let shuffled = false
    if (lands) for (const i of drag.own) { const e = was[i]; if (e.frameId) joined.add(e.frameId); if (isAuto(e)) joined.add(e.id) }
    list.forEach((i, k) => run.set(was[i].id, k && list[k - 1] === i - 1 ? run.get(was[i - 1].id)! : i))
    for (let k = 0; k < list.length; k++) {
      const e = out.elements[k], old = was[at.get(e.id)!]
      if (e.groupId !== old.groupId || run.get(e.id) !== run.get(was[list[k]].id)) return null
      if (e.frameId && (e.frameId !== old.frameId || old !== was[list[k]])) joined.add(e.frameId)
      if (old !== was[list[k]]) shuffled = true
      merged[list[k]] = e === next[list[k]] ? all[list[k]] : e
    }
    // The children of a frame are put right above it, with what is on them.
    const placed = new Set<string>()
    for (const f of joined) for (const id of withFrameContents(out.elements, [f, ...out.elements.flatMap((e) => (e.frameId === f ? [e.id] : []))])) { if (run.get(id) !== run.get(f)) return null; placed.add(id) }
    // Anywhere else, or in the middle of a folder, the place can depend on something that was left out.
    if (shuffled && (!drag.own.every((i) => placed.has(was[i].id)) || tidyGroups(merged, groups).elements !== merged)) return null
    if (check && drag.settled === 'open' && !under.length && !drag.leaves && !shuffled && list.every((i) => sameTies(merged[i], next[i]))) {
      const odd = list.filter((i) => !drag!.loose.has(i) && !alike(merged[i], next[i]))
      if (!odd.length) drag.settled = 'yes'
      else if (!drag.along) drag.along = { by, els: new Map(odd.map((i) => [i, merged[i]])) }
      else if (Math.hypot(by.x - drag.along.by.x, by.y - drag.along.by.y) > 0.01) drag.settled = list.every((i) => drag!.loose.has(i) || alike(merged[i], moved[i])) ? 'yes' : 'no'
    }
    return merged
  }
}
