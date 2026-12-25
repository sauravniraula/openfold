import { plainColor } from '../lib/dom-svg'
import type { Board } from './board'
import { bounds, center, corners, rotate, union } from './geometry'
import { pictureBox } from './images'
import type { Layers } from './links'
import { MAX_ELEMENTS, readContent, uid, type Box, type El, type ImageEl, type Pt } from './model'
import { convertSvg, overlap, shift, stretch, svgSize, times, turn, type Matrix, type Tag } from './svg-shapes'

/** Reads SVG that nobody checked and puts it on a board as shapes. The conversion itself is in svg-shapes.ts. */

/** More characters than this take too long to read. */
const MAX_SVG = 10_000_000
/** Large pictures arrive at this size, like images. */
const LARGEST = 800

/** What comes before the first element: where it ends, and the document type in it. */
function prolog(text: string): { end: number; doctype: string } {
  let i = 0, doctype = ''
  const past = (mark: string, from: number) => { const k = text.indexOf(mark, from); return k < 0 ? text.length : k + mark.length }
  for (;;) {
    while (i < text.length && /[\s\ufeff]/.test(text[i])) i++
    if (text.startsWith('<?', i)) i = past('?>', i)
    else if (text.startsWith('<!--', i)) i = past('-->', i)
    else if (/^<!doctype/i.test(text.slice(i, i + 9))) {
      const inner = text.indexOf('[', i), close = text.indexOf('>', i), end = inner >= 0 && inner < close ? past('>', past(']', inner)) : past('>', i)
      doctype = text.slice(i, end)
      i = end
    } else return { end: i, doctype }
  }
}
/** Whether text is SVG markup and nothing else. */
export function isSvg(text: string): boolean {
  const { end } = prolog(text)
  return /^<(?:svg:)?svg[\s/>]/i.test(text.slice(end, end + 9)) && text.trimEnd().endsWith('>')
}

const DAMAGED = 'This SVG is damaged and cannot be read.'
/**
 * Reads markup as plain data. A document made by `DOMParser` belongs to no window, so it runs no scripts and loads nothing.
 * Its document type is left out all the same: it can name other files, and entities that multiply without end.
 */
export function readSvg(text: string): Tag {
  if (text.length > MAX_SVG) throw new Error('This SVG is too large to turn into shapes.')
  const { end, doctype } = prolog(text), words = new Map([...doctype.matchAll(/<!ENTITY\s+([\w.-]+)\s+(?:"([^"'<&%]*)"|'([^"'<&%]*)')\s*>/g)].map((m) => [m[1], m[2] ?? m[3]]))
  let body = text.slice(end)
  if (words.size) {
    // Some design tools write the addresses of their namespaces this way.
    let room = MAX_SVG
    body = body.replace(/&([\w.-]+);/g, (all, name: string) => { const word = words.get(name); if (word === undefined) return all; if ((room -= word.length) < 0) throw new Error(DAMAGED); return word })
  }
  const parser = new DOMParser(), xml = parser.parseFromString(body, 'image/svg+xml')
  let root: Element | null = xml.documentElement
  // Copied out of a page, it can lack what a file needs, such as namespaces. HTML is read without them.
  if (root?.localName !== 'svg' || xml.getElementsByTagName('parsererror').length) root = parser.parseFromString(body, 'text/html').querySelector('svg')
  if (!root) throw new Error(DAMAGED)

  const tagOf = (e: Element, parent?: Tag): Tag => {
    const attrs = new Map<string, string>()
    // An address without a namespace counts over the older `xlink:href`.
    for (const a of e.attributes) if (!a.name.includes(':')) attrs.set(a.name, a.value); else if (a.localName === 'href' || a.name === 'xlink:href') { if (!e.hasAttribute('href')) attrs.set('href', a.value) }
    return { name: e.localName, attrs, children: [], parent, text: [...e.childNodes].map((n) => (n.nodeType === 3 || n.nodeType === 4 ? n.nodeValue : '')).join('') }
  }
  const top = tagOf(root)
  for (const all: [Element, Tag][] = [[root, top]]; all.length;) {
    const [e, tag] = all.pop()!
    // What drawing programs keep for themselves has a prefix.
    for (const c of e.children) if (!c.prefix || c.prefix === 'svg') { const t = tagOf(c, tag); tag.children.push(t); all.push([c, t]) }
  }
  return top
}

/** The board and its exports only know plain colors, so every other form is worked out here. */
function readColor(v: string): { hex: string; alpha: number } | null {
  if (v.length > 100 || !CSS.supports('color', v)) return null
  const c = plainColor(v)
  return /^#[0-9a-f]{6}$/.test(c.hex) ? c : null
}

/** `filters, masks and text` */
export const named = (list: string[]) => (list.length < 2 ? list.join() : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`)
function none(missing: string[]): never {
  throw new Error(missing.length ? `Nothing in this SVG can become shapes. It has ${named(missing)}.` : 'This SVG has nothing in it to show.')
}

/** Shapes in a new folder. They go through the same checks as a file. */
function folderOf(els: El[], name: string, more: { parentId?: string; frameId?: string } = {}): Layers & { id: string } {
  const id = uid(), { elements, groups } = readContent(els.map((e) => ({ ...e, groupId: id })), [{ id, name }])
  return { id, elements: more.frameId ? elements.map((e) => ({ ...e, frameId: more.frameId })) : elements, groups: groups.map((g) => ({ ...g, parentId: more.parentId })) }
}
const titleOf = (root: Tag) => (root.children.find((c) => c.name === 'title')?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 100)
const FULL = `A board can hold ${MAX_ELEMENTS} elements, and these shapes would not fit.`

export interface Placing {
  /** Where the middle goes, or the top left corner. */
  center?: Pt; corner?: Pt
  /** One of them keeps the proportions. */
  width?: number; height?: number
  name?: string
  /** What `currentColor` stands for. Black when left out, as in an image. */
  ink?: string
}
export interface Added { folder: string; elements: El[]; missing: string[] }

/** Adds SVG markup as shapes in a folder, in one undo step. Throws, without changing anything, when there is nothing to add. */
export function addSvg(board: Board, text: string, to: Placing): Added {
  const root = readSvg(text), size = svgSize(root)
  let box: Box = { x: 0, y: 0, w: size.w, h: size.h }
  if (!size.known) {
    const first = convertSvg(root, readColor)
    box = union(first.elements.map(bounds)) ?? none(first.missing)
  }
  const w = Math.max(box.w, 0.01), h = Math.max(box.h, 0.01), k = to.width ? to.width / w : to.height ? to.height / h : Math.min(1, LARGEST / Math.max(w, h))
  const x = to.width && to.height ? to.width / w : k, y = to.width && to.height ? to.height / h : k, c = to.center ?? { x: 0, y: 0 }
  const p = to.corner ?? { x: Math.round(c.x - (box.w * x) / 2), y: Math.round(c.y - (box.h * y) / 2) }
  const { elements, missing } = convertSvg(root, readColor, times(shift(p.x, p.y), times(stretch(x, y), shift(-box.x, -box.y))), to.ink)
  if (!elements.length) none(missing)
  const made = folderOf(elements, to.name?.trim() || titleOf(root) || 'SVG')
  if (!board.insert([made])) throw new Error(FULL)
  return { folder: made.id, elements: made.elements, missing }
}

const SVG_URL = /^data:image\/svg\+xml(?:;[^,]*)?,/i
/** Whether an element is an SVG image that can become shapes. Parts of an instance follow the main component, and a mask is one outline. */
export const canConvert = (e: El): e is ImageEl => e.type === 'image' && !e.source && !e.mask && SVG_URL.test(e.src.slice(0, 200))

function markupOf(src: string): string {
  const head = SVG_URL.exec(src)![0], data = src.slice(head.length)
  try {
    const text = decodeURIComponent(data.replace(/%(?![0-9a-f]{2})/gi, '%25'))
    return /;\s*base64\s*,$/i.test(head) ? new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0))) : text
  } catch { throw new Error(DAMAGED) }
}

/** Puts shapes in the place of SVG images, each in a folder, in one undo step. Connectors to an image keep their place but come loose. */
export function convertImages(board: Board, ids: string[]): { made: (Added & { from: string })[]; missing: string[] } {
  const only = new Set(ids), images = board.get().elements.filter((e): e is ImageEl => only.has(e.id) && canConvert(e) && !e.locked)
  if (!images.length) throw new Error('Select an SVG image to turn into shapes.')
  const missing = new Set<string>(), parts = images.map((e) => {
    const root = readSvg(markupOf(e.src)), size = svgSize(root), at = pictureBox(e, size), c = center(e)
    const place = [shift(c.x, c.y), turn(e.rotation), stretch(e.flipX ? -1 : 1, e.flipY ? -1 : 1), shift(at.x - e.w / 2, at.y - e.h / 2), stretch(at.w / size.w, at.h / size.h)].reduce<Matrix>((m, n) => times(m, n), [1, 0, 0, 1, 0, 0])
    const got = convertSvg(root, readColor, place)
    if (!got.elements.length) none(got.missing)
    for (const m of got.missing) missing.add(m)
    const one = got.elements.length === 1
    if ((e.crop || e.fit === 'fill') && got.elements.some((s) => corners(s).map((p) => rotate(p, c, -e.rotation)).some((p) => p.x < e.x - 0.5 || p.y < e.y - 0.5 || p.x > e.x + e.w + 0.5 || p.y > e.y + e.h + 0.5))) missing.add('cropping of the image')
    if (e.radius || e.radii) missing.add('rounded corners of the image')
    if (e.effects && !one) missing.add('effects of the image')
    if (e.opacity < 1 && !one && overlap(got.elements.slice(0, 300))) missing.add('transparency across overlapping shapes')
    const els = got.elements.map((s): El => ({ ...s, opacity: s.opacity * e.opacity, blend: e.blend ?? s.blend, hidden: e.hidden, ...(one ? { effects: e.effects } : {}) }))
    return { ...folderOf(els, e.name ?? (titleOf(root) || 'SVG'), { parentId: e.groupId, frameId: e.frameId }), instead: e.id }
  })
  if (!board.insert(parts)) throw new Error(FULL)
  return { made: parts.map((p) => ({ folder: p.id, elements: p.elements, missing: [], from: p.instead })), missing: [...missing] }
}
