import { create } from 'zustand'
import { boardPicture } from '../lib/export'
import { useFonts } from '../lib/fonts'
import type { Board, BoardState } from './board'
import { bounds, inFrame, inkReach, intersects, union } from './geometry'
import { movedBy, shiftOf } from './layout'
import { masksOf, type Masks } from './mask'
import type { Box, El, FrameEl, Group, Pt } from './model'
import { backdropBlur, effectReach } from './svg'

/**
 * Pictures of whole frames, shown instead of their elements while a large board is seen from far. Drawing thousands of
 * tiny elements again takes the web view longer than a frame, and a few pictures take it no time. They are made by the
 * exporter from the same markup as the screen, away from the page, while nothing happens on the board.
 *
 * Whatever cannot look the same in a picture stays live, and so does a frame from the moment something on it changes.
 *
 * Letters in a picture are a little thinner than those of the web view. Where they are too small to read nobody can tell.
 * A little closer, pictures only stand in while the view moves far, and the elements come back when nothing moves.
 */

/** With fewer elements the board is quick enough as it is. */
const MANY = 500
/** Pixels of a picture for each pixel of the board. */
const SCALES = [0.25, 0.5], FINEST = 0.5
/** How much finer than the screen a picture is that stays. */
const FINER = 2
/** Bytes of all pictures together. They are packed; the web view unpacks only those it draws. */
const MAX_BYTES = 64 << 20
/** How long nothing may have happened before a picture is made, in milliseconds. Nobody waits for one while zoomed in. */
const QUIET = 300, QUIET_NEAR = 3000
/** Elements come back in steps of about this many, and there is time to move on between them, in milliseconds. */
const STEP = 1000, PAUSE = 50

interface Picture { img: HTMLImageElement; bytes: number }
interface Unit {
  /** The page it is on. */
  page: string
  frame: FrameEl
  /** Everything on the frame, itself included, as it was drawn, and where that is in the list of elements. */
  els: El[]
  at: number[]
  /** What they can take up on the board. */
  reach: Box
  /** Where the pictures belong, once there is one. */
  box: Box | null
  pictures: Map<number, Picture>
  /** Making a picture of it did not work. */
  failed: boolean
  /** Its pictures were dropped to make room. */
  trimmed: boolean
  /** What masks do to each element. */
  cuts: string[]
}
export interface Shown { id: string; img: HTMLImageElement; box: Box; z: number }
export interface View { pictures: Shown[]; hides(i: number): boolean }

/** How a board is shown: with pictures of a scale, with pictures standing in until the elements are there, or without any. */
export type Look = number | 'stand-in'
export function lookAt(zoom: number, ratio = window.devicePixelRatio || 1): Look {
  return SCALES.find((s) => s >= zoom * ratio * FINER) ?? (zoom * ratio <= FINEST ? 'stand-in' : 0)
}

/** How far text can run out of its element. A generous guess, because measuring every text takes long. */
function spill(e: El): number {
  if (e.type === 'frame') return 20 + Math.max(0, (e.name?.length ?? 0) * 12 - e.w)
  if (!('text' in e) || !e.text) return 0
  const size = e.fontSize * Math.max(1, e.lineHeight ?? 1.35), lines = e.text.split('\n').length + (e.text.length * e.fontSize) / Math.max(e.fontSize, e.w - 24)
  return e.fontSize + (e.type === 'text' ? 0 : Math.max(0, lines * size - e.h))
}
/** A box that is sure to hold all that is drawn of an element. */
const reachOf = (e: El): Box => {
  const by = inkReach(e) + effectReach(e) + spill(e) + (e.type === 'line' ? 7 + e.strokeWidth * 3 : 0), b = bounds(e)
  return { x: b.x - by, y: b.y - by, w: b.w + by * 2, h: b.h + by * 2 }
}
/** What masks do to an element, for comparing. */
const cutOf = (e: El, m: Masks) => (m.ids.has(e.id) ? '-' : '') + m.over(e).map((x) => x.id).join()
const plain = (e: El) => e.type !== 'doc' && !e.blend && !backdropBlur(e)

/** The frames of a board that a picture can stand for. Those on another frame belong to that one. */
export function unitsOf(elements: El[], masks: Masks, page = ''): Unit[] {
  const frames: { frame: FrameEl; at: number[] }[] = [], home = new Map<string, (typeof frames)[number]>()
  elements.forEach((e, i) => {
    if (e.hidden) return
    let on = e.frameId ? home.get(e.frameId) : frames.find(({ frame }) => inFrame(frame, e))
    if (on) on.at.push(i)
    else if (e.type === 'frame') frames.push((on = { frame: e, at: [i] }))
    if (on && e.type === 'frame') home.set(e.id, on)
  })
  const units: Unit[] = []
  for (const { frame, at } of frames) {
    const els = at.map((i) => elements[i]), own = new Set(els), from = at[0], to = at.at(-1)!, reach = union(els.map(reachOf))!
    // A mask from elsewhere can change without anything here changing.
    if (!els.every((e) => plain(e) && masks.over(e).every((m) => own.has(m)))) continue
    let clear = true
    for (let i = from; i <= to && clear; i++) clear = own.has(elements[i]) || !!elements[i].hidden || !intersects(reachOf(elements[i]), reach)
    if (clear) units.push({ page, frame, els, at, reach, box: null, pictures: new Map(), failed: false, trimmed: false, cuts: els.map((e) => cutOf(e, masks)) })
  }
  return units
}

/** How far a list of elements was moved as a whole, or null when anything else is different. */
function movedAs(was: El[], now: El[]): Pt | null {
  if (was.length !== now.length) return null
  if (was.every((e, i) => e === now[i])) return { x: 0, y: 0 }
  const by = shiftOf(was[0], now[0])
  return was.every((e, i) => movedBy(e, now[i], by)) ? by : null
}

export function createPictures(board: Board) {
  /** Goes up when there is something new to show. */
  const store = create<{ version: number }>(() => ({ version: 0 }))
  /** While pictures stand in: the frames whose elements are there, those shown as pictures, and the part of the board drawn last. */
  const awake = new Set<Unit>()
  let waiting: Unit[] = [], drawn: Box | null = null
  /** Those of pages that are not open, the latest last. Their pictures are there again at once when someone comes back. */
  let away: Unit[] = [], shownPage = ''
  let units: Unit[] = [], elements: El[] = [], groups: Group[] = [], unitAt: (Unit | undefined)[] = []
  let timer: ReturnType<typeof setTimeout> | undefined, busy = false, on = false, last = 0, fresh = false, made = 0, fonts = useFonts.getState().version
  const release = (u: Unit) => { u.pictures.forEach((p) => URL.revokeObjectURL(p.img.src)); u.pictures.clear() }

  /** Sorts the board into units again, keeping the pictures of those that look as before. */
  function assign(now: El[], folders: Group[]) {
    const { page, pages } = board.get()
    if (page !== shownPage) {
      const kept = new Set(pages.map((p) => p.id)), left = [...away, ...units.filter((u) => u.pictures.size)], back = left.filter((u) => u.page === page)
      left.forEach((u) => { if (!kept.has(u.page)) release(u) })
      away = left.filter((u) => u.page !== page && kept.has(u.page))
      units = back
      shownPage = page
    }
    const old = new Map(units.map((u) => [u.frame.id, u]))
    units = now.length > MANY ? unitsOf(now, masksOf(now, folders), page) : []
    ;[elements, groups, unitAt] = [now, folders, new Array(now.length)]
    for (const u of units) {
      const o = old.get(u.frame.id), by = o && u.cuts.every((c, i) => c === o.cuts[i]) && movedAs(o.els, u.els)
      if (o && by) {
        u.box = o.box && translateBox(o.box, by)
        u.pictures = o.pictures
        u.failed = o.failed
        u.trimmed = o.trimmed
        old.delete(u.frame.id)
      }
      for (const i of u.at) unitAt[i] = u
    }
    old.forEach(release)
    awake.clear()
    waiting = []
  }

  /**
   * What to show of a board. `area` is the part of it that is drawn, `there` tells whether an element was drawn until now, and
   * `live` is one that must not be in a picture, because it is being edited.
   */
  function view(now: El[], folders: Group[], look: Look, area: Box, there: (id: string) => boolean, live?: string): View | null {
    waiting = []
    // The view moved far. Elements that stay would all be drawn again with every one that comes, so none does.
    const far = !!drawn && !(['x', 'y', 'w', 'h'] as const).every((k) => drawn![k] === area[k])
    drawn = area
    if (look !== 'stand-in' || far) awake.clear()
    if (!look || now.length <= MANY) return null
    const scale = look === 'stand-in' ? FINEST : look
    if (now.length !== elements.length || folders !== groups || now.some((e, i) => e.id !== elements[i].id)) assign(now, folders)
    const touched = new Map<Unit, number>(), changed: number[] = []
    if (now !== elements) now.forEach((e, i) => {
      if (e === elements[i]) return
      changed.push(i)
      const u = unitAt[i]
      if (u) touched.set(u, (touched.get(u) ?? 0) + 1)
    })
    const shown = new Set<Unit>(), pictures: Shown[] = [], masks = masksOf(now, folders), was = masksOf(elements, groups)
    for (const u of units) {
      const p = u.pictures.get(scale)
      if (!p || !u.box || (live && u.els.some((e) => e.id === live))) continue
      if (now !== elements && masks !== was && u.at.some((i, k) => cutOf(now[i], masks) !== u.cuts[k])) continue
      let box = u.box, moved = false
      if (touched.has(u)) {
        // A frame that is moved with all that is on it takes its picture along.
        const by = touched.get(u) === u.els.length ? movedAs(u.els, u.at.map((i) => now[i])) : null
        if (!by) continue
        box = translateBox(box, by)
        moved = !!(by.x || by.y)
      }
      // Something that came to lie between its elements would be drawn above or beneath all of them.
      const from = u.at[0], to = u.at.at(-1)!
      const between = (i: number) => i > from && i < to && unitAt[i] !== u && !now[i].hidden && intersects(reachOf(now[i]), box)
      if (moved ? now.some((_, i) => between(i)) : changed.some(between)) continue
      if (look === 'stand-in') {
        if (awake.has(u) || (!far && u.at.some((i) => there(now[i].id)))) { awake.add(u); continue }
        waiting.push(u)
      }
      shown.add(u)
      pictures.push({ id: u.frame.id, img: p.img, box, z: from + 1 })
    }
    if (waiting.length) plan()
    return pictures.length ? { pictures, hides: (i) => { const u = unitAt[i]; return !!u && shown.has(u) } } : null
  }

  const near = (u: Unit, { camera: c, viewport: v }: BoardState) => Math.hypot(u.reach.x + u.reach.w / 2 - c.x - v.w / c.z / 2, u.reach.y + u.reach.h / 2 - c.y - v.h / c.z / 2)
  const bytes = (of: Unit[]) => of.reduce((n, u) => { u.pictures.forEach((p) => { n += p.bytes }); return n }, 0)
  /** The picture that is needed most: for the present zoom before others, and from the middle of the view outwards. */
  function next(): { unit: Unit; scale: number } | null {
    const s = board.get(), look = lookAt(s.camera.z), first = look === 'stand-in' ? FINEST : look
    // With little room left, what is further away than all that has a picture would be dropped right after it was made.
    const reach = bytes(units) > MAX_BYTES * 0.75 ? Math.max(...units.map((u) => (u.pictures.size ? near(u, s) : 0))) : Infinity
    for (const scale of first ? [first, ...SCALES.filter((x) => x !== first)] : SCALES) {
      const open = units.filter((u) => !u.failed && !u.trimmed && !u.pictures.has(scale) && near(u, s) <= reach)
      if (open.length) return { unit: open.reduce((a, b) => (near(b, s) < near(a, s) ? b : a)), scale }
    }
    return null
  }
  /** Drops pictures of other pages, and then of what is furthest away, until the rest fits. */
  function trim() {
    let over = bytes(units) + bytes(away) - MAX_BYTES
    while (over > 0 && away.length) { const u = away.shift()!; over -= bytes([u]); release(u) }
    if (over <= 0) return
    const s = board.get()
    for (const u of units.filter((u) => u.pictures.size).sort((a, b) => near(b, s) - near(a, s))) {
      if (over <= 0) break
      u.pictures.forEach((p) => { over -= p.bytes })
      release(u)
      // Making it again now would only push out another one.
      u.trimmed = true
    }
  }

  async function make({ unit, scale }: { unit: Unit; scale: number }) {
    const { svg, box } = await boardPicture(unit.els, 'transparent', undefined, undefined, masksOf(elements, groups))
    const data = await window.api.svgToPng(svg, scale), url = URL.createObjectURL(new Blob([data.slice()], { type: 'image/png' })), img = new Image()
    img.src = url
    try { await img.decode() } catch (e) { URL.revokeObjectURL(url); throw e }
    // It may have changed meanwhile, or the board may be gone.
    if (!units.includes(unit)) return URL.revokeObjectURL(url)
    unit.box = box
    unit.pictures.set(scale, { img, bytes: data.length })
    fresh = true
    trim()
  }
  const renew = () => store.setState(({ version }) => ({ version: version + 1 }))
  async function work() {
    timer = undefined
    if (busy || !on) return
    const s = board.get(), wait = last + (lookAt(s.camera.z) ? QUIET : QUIET_NEAR) - performance.now()
    if (wait > 0) return plan(wait)
    const { camera: c, viewport: v } = s, seen = { x: c.x, y: c.y, w: v.w / c.z, h: v.h / c.z }
    const back = waiting.filter((u) => intersects(u.reach, seen)).sort((a, b) => near(a, s) - near(b, s))
    if (back.length) {
      for (let n = 0, i = 0; i < back.length && n < STEP; i++) { awake.add(back[i]); n += back[i].els.length }
      waiting = waiting.filter((u) => !awake.has(u))
      renew()
      return plan(PAUSE)
    }
    if (s.elements !== elements || s.groups !== groups) assign(s.elements, s.groups)
    const job = next()
    // All at once, because each time the elements that are no longer needed are taken off the page.
    if (fresh && job?.scale !== made) {
      fresh = false
      renew()
    }
    if (!job) return
    busy = true
    made = job.scale
    try { await make(job) } catch { job.unit.failed = true }
    busy = false
    plan(0)
  }
  function plan(after = QUIET) { if (on && !busy) timer ??= setTimeout(() => void work(), after) }

  /** Forgets everything, for example because letters look different now. */
  function clear() {
    units.forEach(release)
    away.forEach(release)
    ;[units, away, elements, unitAt, waiting] = [[], [], [], [], []]
    awake.clear()
    drawn = null
  }
  /** Makes pictures until the function it returns is called. Those there are stay. */
  function open() {
    on = true
    const letters = () => { const { version } = useFonts.getState(); if (version !== fonts) { fonts = version; clear(); renew(); plan() } }
    const off = [useFonts.subscribe(letters), board.store.subscribe((s, was) => {
      if (s.camera === was.camera && s.elements === was.elements && s.groups === was.groups && s.viewport === was.viewport) return
      last = performance.now()
      // Others may be the furthest away now.
      if (s.camera !== was.camera) for (const u of units) u.trimmed = false
      if (s.elements.length > MANY || units.length) plan()
    })]
    letters()
    plan()
    return () => {
      on = false
      clearTimeout(timer)
      timer = undefined
      off.forEach((f) => f())
    }
  }
  return { store, view, open, clear }
}

function translateBox(b: Box, by: Pt): Box { return { ...b, x: b.x + by.x, y: b.y + by.y } }
