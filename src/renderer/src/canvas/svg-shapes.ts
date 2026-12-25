import { combine, ringPoints } from './boolean'
import { pathSegs, segsBox } from './curves'
import { bounds, boxFromPoints, center, cornerReaches, corners, fitRings, intersects, lineWith, mapPath, MITER } from './geometry'
import { BLENDS, CAPS, JOINS, MAX_ELEMENTS, MAX_PATH_POINTS, MAX_SUBPATH_POINTS, MAX_SUBPATHS, uid, type Blend, type Box, type Dash, type El, type Gradient, type LineEl, type PathEl, type PathPt, type Pt, type ShapeEl } from './model'
import { boxSegs, outlineSegs } from './outline'

/**
 * Turns the elements of an SVG file into elements of a board. It works on plain data that `svg-import.ts` reads, so nothing
 * in the file can run or load anything. What a board has no equivalent for is left out or simplified, and named in `missing`.
 */

/** An element of an SVG file. Names have no namespace prefix. */
export interface Tag { name: string; attrs: Map<string, string>; children: Tag[]; parent?: Tag; text: string }
/** Any CSS colour as #rrggbb with its opacity, or null when it is not one. */
export type ReadColor = (color: string) => { hex: string; alpha: number } | null
export interface Converted { elements: El[]; missing: string[] }

/** `[a, b, c, d, e, f]` as in SVG. */
export type Matrix = [number, number, number, number, number, number]
const SAME: Matrix = [1, 0, 0, 1, 0, 0]
/** First `n`, then `m`. */
export const times = (m: Matrix, n: Matrix): Matrix => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]
export const shift = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y]
export const stretch = (x: number, y: number): Matrix => [x, 0, 0, y, 0, 0]
/** Quarter turns are exact, so that upright things stay upright. */
export const turn = (deg: number): Matrix => { const t = (deg * Math.PI) / 180, [c, s] = [Math.cos(t), Math.sin(t)].map((v) => (Math.abs(v) < 1e-15 ? 0 : v)); return [c, s, -s, c, 0, 0] }
const at = (m: Matrix, p: Pt): Pt => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] })
const area = (m: Matrix) => m[0] * m[3] - m[1] * m[2]
function inverse(m: Matrix): Matrix | null {
  const d = area(m)
  return d && Number.isFinite(1 / d) ? [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d] : null
}

const NUMBER = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?'
const numbers = (v = '') => (v.match(new RegExp(NUMBER, 'gi')) ?? []).map(Number)
const UNITS: Record<string, number> = { '': 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, em: 16, rem: 16, ex: 8 }
const LENGTH = new RegExp(`^(${NUMBER})\\s*(%|[a-z]*)$`, 'i')
/** A length in pixels. A percentage is of `whole`. */
function length<T>(v: string | undefined, whole: number, or: T): number | T {
  const m = LENGTH.exec(v?.trim() ?? ''), k = m && (m[2] === '%' ? whole / 100 : UNITS[m[2].toLowerCase()])
  return m && k !== undefined && k !== null && Number.isFinite(Number(m[1]) * k) ? Number(m[1]) * k : or
}
/** A number or percentage from 0 to 1. */
const share = (v: string | undefined, or: number) => Math.max(0, Math.min(1, length(v, 1, or)))

/** A `transform`, as an attribute or in CSS, or null for one that is not understood. */
export function readTransform(v = ''): Matrix | null {
  if (!v.trim() || v.trim() === 'none') return SAME
  let m = SAME, rest = v.trim()
  while (rest) {
    const f = /^([a-z]+)\s*\(([^()]*)\)[\s,]*/i.exec(rest)
    if (!f) return null
    rest = rest.slice(f[0].length)
    const all = f[2].trim().split(/[\s,]+/), [p, q = NaN, r = NaN] = all.map((s) => length(s, NaN, NaN))
    const angle = (s = '') => { const a = new RegExp(`^(${NUMBER})(deg|rad|turn|grad)?$`, 'i').exec(s); return a ? Number(a[1]) * ({ rad: 180 / Math.PI, turn: 360, grad: 0.9 }[(a[2] ?? '').toLowerCase()] ?? 1) : NaN }
    const slope = (s?: string) => Math.tan((angle(s) * Math.PI) / 180), or = (n: number, d: number) => (all.length > 1 ? n : d)
    const kinds: Record<string, () => Matrix> = {
      matrix: () => all.map(Number) as Matrix, translate: () => shift(p, or(q, 0)), translatex: () => shift(p, 0), translatey: () => shift(0, p),
      scale: () => stretch(p, or(q, p)), scalex: () => stretch(p, 1), scaley: () => stretch(1, p),
      rotate: () => (all.length > 1 ? times(times(shift(q, r), turn(angle(all[0]))), shift(-q, -r)) : turn(angle(all[0]))),
      skewx: () => [1, 0, slope(all[0]), 1, 0, 0], skewy: () => [1, slope(all[0]), 0, 1, 0, 0]
    }, next = Object.hasOwn(kinds, f[1].toLowerCase()) ? kinds[f[1].toLowerCase()]() : null
    if (!next || next.length !== 6 || !next.every(Number.isFinite)) return null
    m = times(m, next)
  }
  return m
}

/** One outline of a path. */
export interface Ring { pts: PathPt[]; closed: boolean }
const alike = (p: Pt, q: Pt) => p.x === q.x && p.y === q.y
const mirror = (p: Pt, c: Pt): Pt => ({ x: 2 * c.x - p.x, y: 2 * c.y - p.y })

/** An elliptical arc as cubic curves: two control points and an end each. */
function arc(a: Pt, rx: number, ry: number, tilt: number, large: boolean, sweep: boolean, b: Pt): [Pt, Pt, Pt][] {
  rx = Math.abs(rx); ry = Math.abs(ry)
  if (!rx || !ry) return [[a, b, b]]
  const t = (tilt * Math.PI) / 180, cos = Math.cos(t), sin = Math.sin(t), dx = (a.x - b.x) / 2, dy = (a.y - b.y) / 2, x = cos * dx + sin * dy, y = cos * dy - sin * dx
  // Radii that are too small to reach the end grow until they do.
  const grow = Math.max(1, Math.hypot(x / rx, y / ry))
  rx *= grow; ry *= grow
  const lo = (x / rx) ** 2 + (y / ry) ** 2, k = Math.sqrt(Math.max(0, 1 / lo - 1)) * (large === sweep ? -1 : 1), ux = (k * rx * y) / ry, uy = (-k * ry * x) / rx
  const cx = cos * ux - sin * uy + (a.x + b.x) / 2, cy = sin * ux + cos * uy + (a.y + b.y) / 2
  const from = Math.atan2((y - uy) / ry, (x - ux) / rx)
  let by = Math.atan2((-y - uy) / ry, (-x - ux) / rx) - from
  if (sweep && by < 0) by += Math.PI * 2
  if (!sweep && by > 0) by -= Math.PI * 2
  const n = Math.max(1, Math.ceil(Math.abs(by) / (Math.PI / 2) - 1e-6)), step = by / n, reach = (4 / 3) * Math.tan(step / 4)
  const on = (px: number, py: number): Pt => ({ x: cx + cos * px * rx - sin * py * ry, y: cy + sin * px * rx + cos * py * ry })
  return Array.from({ length: n }, (_, i): [Pt, Pt, Pt] => {
    const p = from + i * step, q = p + step
    return [on(Math.cos(p) - reach * Math.sin(p), Math.sin(p) + reach * Math.cos(p)), on(Math.cos(q) + reach * Math.sin(q), Math.sin(q) - reach * Math.cos(q)), i === n - 1 ? b : on(Math.cos(q), Math.sin(q))]
  })
}

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }
/** Path data as outlines. Like a browser, it keeps what comes before a mistake; `broken` tells that there was one. */
export function readPath(d: string): { rings: Ring[]; broken: boolean } {
  d = d.trim()
  const rings: Ring[] = [], number = new RegExp(`[\\s,]*(${NUMBER})`, 'iy'), flag = /[\s,]*([01])/y, letter = /[\s,]*([a-z])/iy
  let i = 0, now: Pt = { x: 0, y: 0 }, start = now, ring: Ring | null = null, moved = false, cubic: Pt | null = null, quad: Pt | null = null
  const take = (re: RegExp) => { re.lastIndex = i; const m = re.exec(d); if (m) i = re.lastIndex; return m?.[1] }
  const more = () => { number.lastIndex = i; return number.test(d) }
  const open = () => { if (!ring) rings.push((ring = { pts: [{ ...start }], closed: false })); return ring }
  const go = (p: Pt, c1: Pt = now, c2: Pt = p) => {
    const { pts } = open(), last = pts.at(-1)!, straight = alike(c1, now) && alike(c2, p)
    now = p
    // A single line without length still is a dot when its ends are round.
    if (straight && alike(last, p) && pts.length > 1) return
    if (!alike(c1, last)) last.out = c1
    pts.push({ ...p, ...(alike(c2, p) ? {} : { in: c2 }) })
  }
  const step = (op: string, v: number[]) => {
    const o = op > 'Z' ? now : { x: 0, y: 0 }, p = (k: number): Pt => ({ x: o.x + v[k], y: o.y + v[k + 1] }), was = { cubic, quad }
    cubic = quad = null
    switch (op.toUpperCase()) {
      case 'M': start = now = p(0); ring = null; moved = true; break
      case 'L': go(p(0)); break
      case 'H': go({ x: o.x + v[0], y: now.y }); break
      case 'V': go({ x: now.x, y: o.y + v[0] }); break
      case 'C': cubic = p(2); go(p(4), p(0), cubic); break
      case 'S': { const c = was.cubic ? mirror(was.cubic, now) : now; cubic = p(0); go(p(2), c, cubic); break }
      case 'Q': case 'T': {
        const q = op.toUpperCase() === 'Q' ? p(0) : was.quad ? mirror(was.quad, now) : now, to = p(op.toUpperCase() === 'Q' ? 2 : 0), third = (e: Pt): Pt => ({ x: e.x + ((q.x - e.x) * 2) / 3, y: e.y + ((q.y - e.y) * 2) / 3 })
        quad = q
        go(to, third(now), third(to))
        break
      }
      case 'A': { const to = p(5); if (!alike(now, to)) for (const [c1, c2, b] of arc(now, v[0], v[1], v[2], !!v[3], !!v[4], to)) go(b, c1, c2); break }
      case 'Z': {
        const r = open(), first = r.pts[0], last = r.pts.at(-1)!
        // Coming back to the start before closing would leave two points on each other.
        if (r.pts.length > 1 && alike(first, last)) { r.pts.pop(); if (last.in) first.in = last.in }
        r.closed = r.pts.length > 1
        if (!r.closed) r.pts.push({ x: first.x, y: first.y })
        now = start; ring = null
      }
    }
  }
  while (i < d.length) {
    let op = take(letter)
    const count = ARGS[op?.toUpperCase() ?? '']
    if (!op || count === undefined || (!moved && op.toUpperCase() !== 'M')) return { rings, broken: true }
    do {
      const v = Array.from({ length: count }, (_, k) => Number(take(count === 7 && (k === 3 || k === 4) ? flag : number) ?? NaN))
      if (!v.every(Number.isFinite)) return { rings, broken: true }
      step(op, v)
      // Further pairs after a move are lines.
      if (op === 'M') op = 'L'
      if (op === 'm') op = 'l'
    } while (count && more())
  }
  return { rings, broken: false }
}

const INHERITED = ['color', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-opacity', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'visibility', 'paint-order', 'marker-start', 'marker-mid', 'marker-end'] as const
const OWN = ['opacity', 'display', 'transform', 'transform-origin', 'clip-path', 'mask', 'filter', 'mix-blend-mode', 'overflow', 'stop-color', 'stop-opacity'] as const
type Prop = (typeof INHERITED)[number] | (typeof OWN)[number]
type Style = Partial<Record<Prop, string>>
const PROPS = new Set<string>([...INHERITED, ...OWN]), COLORS = new Set<string>(['color', 'fill', 'stroke', 'stop-color'])

/** The last part of a selector is what it is about; `child` parts must be directly inside the one before. */
interface Compound { tag?: string; id: string[]; classes: string[]; child: boolean }
interface Rule { parts: Compound[]; weight: number; order: number; set: [string, string][] }
const declarations = (css: string) => css.split(';').flatMap((s): [string, string][] => { const i = s.indexOf(':'), k = s.slice(0, i).trim().toLowerCase(); return i > 0 && PROPS.has(k) ? [[k, s.slice(i + 1).split('!')[0].trim()]] : [] })
const classesOf = (t: Tag) => (t.attrs.get('class') ?? '').split(/\s+/).filter(Boolean)
function fits(rule: Rule, tag: Tag): boolean {
  const own = (c: Compound, t: Tag) => (!c.tag || c.tag === t.name) && c.id.every((id) => id === t.attrs.get('id')) && (!c.classes.length || c.classes.every((k) => classesOf(t).includes(k)))
  const up = (i: number, t: Tag | undefined): boolean => {
    if (!t || !own(rule.parts[i], t)) return false
    if (!i) return true
    if (rule.parts[i].child) return up(i - 1, t.parent)
    for (let p = t.parent; p; p = p.parent) if (up(i - 1, p)) return true
    return false
  }
  return up(rule.parts.length - 1, tag)
}

/** The rules of all style sheets, by the id, class or name that their last part asks for. */
function readRules(css: string, miss: (what: string) => void): Map<string, Rule[]> {
  const rules = new Map<string, Rule[]>()
  let text = '', order = 0
  for (let i = 0; i < css.length;) {
    const a = css.indexOf('/*', i), b = a < 0 ? -1 : css.indexOf('*/', a + 2)
    text += css.slice(i, a < 0 ? undefined : a)
    if (b < 0) break
    i = b + 2
  }
  for (let i = 0; i < text.length;) {
    const open = text.indexOf('{', i)
    if (open < 0) break
    // Whatever ends in a semicolon before it, such as an import, is not part of the selector.
    const head = text.slice(i, open).split(';').at(-1)!.trim()
    if (head.startsWith('@')) {
      let depth = 1
      for (i = open + 1; i < text.length && depth; i++) depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0
      if (!/^@font-face/i.test(head)) miss(head.startsWith('@keyframes') ? 'animations' : 'some CSS rules')
      continue
    }
    const close = text.indexOf('}', open), set = declarations(text.slice(open + 1, close < 0 ? undefined : close))
    i = close < 0 ? text.length : close + 1
    if (set.length) for (const selector of head.split(',')) {
      const words = selector.length > 500 ? [] : selector.replaceAll('>', ' > ').trim().split(/\s+/), parts: Compound[] = []
      const known = words.length > 0 && words.every((w, k) => {
        if (w === '>') return k > 0 && k < words.length - 1 && words[k + 1] !== '>'
        const m = /^(\*|[a-z][\w-]*)?((?:[#.][\w-]+)*)$/i.exec(w), marks = m?.[2].match(/[#.][\w-]+/g) ?? []
        if (m && w) parts.push({ tag: m[1] === '*' ? undefined : m[1], id: marks.filter((s) => s[0] === '#').map((s) => s.slice(1)), classes: marks.filter((s) => s[0] === '.').map((s) => s.slice(1)), child: words[k - 1] === '>' })
        return !!m && !!w
      })
      if (!known) { miss('some CSS rules'); continue }
      const last = parts.at(-1)!, key = last.id.length ? `#${last.id[0]}` : last.classes.length ? `.${last.classes[0]}` : (last.tag ?? '*')
      const rule = { parts, set, order: order++, weight: parts.reduce((n, p) => n + p.id.length * 1e6 + p.classes.length * 1e3 + (p.tag ? 1 : 0), 0) }, list = rules.get(key)
      if (list) list.push(rule); else rules.set(key, [rule])
    }
  }
  return rules
}

/** The size an SVG has by itself, and whether it says so. */
export function svgSize(root: Tag): { w: number; h: number; known: boolean } {
  const box = viewBox(root), own = (k: string) => { const v = root.attrs.get(k); const n = v?.includes('%') ? 0 : length(v, 0, 0); return n > 0 ? n : undefined }
  const w = own('width'), h = own('height')
  if (w && h) return { w, h, known: true }
  if (!box) return { w: w ?? 300, h: h ?? 150, known: false }
  return { w: w ?? (h ? (h * box.w) / box.h : box.w), h: h ?? (w ? (w * box.h) / box.w : box.h), known: true }
}
function viewBox(tag: Tag): Box | null {
  const [x, y, w, h] = numbers(tag.attrs.get('viewBox'))
  return w > 0 && h > 0 ? { x, y, w, h } : null
}
/** From the units inside an `svg` or `symbol` to those around it. */
function fitView(tag: Tag, w: number, h: number): Matrix {
  const box = viewBox(tag)
  if (!box) return SAME
  const how = tag.attrs.get('preserveAspectRatio') ?? '', place = /x(Min|Mid|Max)Y(Min|Mid|Max)/.exec(how), part = (s = 'Mid') => ({ Min: 0, Mid: 0.5, Max: 1 })[s]!
  let x = w / box.w, y = h / box.h
  if (!/^\s*none/.test(how)) x = y = /slice/.test(how) ? Math.max(x, y) : Math.min(x, y)
  return times(shift((w - box.w * x) * part(place?.[1]), (h - box.h * y) * part(place?.[2])), times(stretch(x, y), shift(-box.x, -box.y)))
}

interface Stop { at: number; hex: string; alpha: number }
interface Solid { hex: string; alpha: number }
type Paint = Solid | { gradient: Tag; style: Style }
/** What is drawn, before its transform. A rectangle or ellipse can stay one; `rings` are the outlines of anything. */
interface Drawing { rings: Ring[]; round?: 'rect' | 'ellipse'; radius?: number; line?: true }
interface Scene { m: Matrix; style: Style; opacity: number; blend?: Blend; view: { w: number; h: number }; depth: number }

/** Never drawn where they are, only where something refers to them. */
const DEFINITIONS = new Set(['defs', 'title', 'desc', 'metadata', 'style', 'linearGradient', 'radialGradient', 'clipPath', 'mask', 'filter', 'marker', 'pattern', 'view', 'script'])
const NOT_DRAWN = new Map([['image', 'pictures'], ['foreignObject', 'embedded HTML']])
const saysSomething = (t: Tag): boolean => !!t.text.trim() || t.children.some(saysSomething)
/** `use` can multiply a few lines into millions of shapes, so the work is counted as it is done. */
const MAX_TAGS = 200_000, MAX_DEPTH = 200, MAX_DATA = 20_000_000, MAX_STOPS = 16
/** Milliseconds for sorting out which parts of paths are holes. */
const PATIENCE = 3000
const TOO_MUCH = 'This SVG is too detailed to turn into shapes.'
const OVERLAP = 'transparency across overlapping shapes'

const hex2 = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')
const withAlpha = ({ hex, alpha }: Solid) => (alpha < 1 ? hex + hex2(alpha * 255) : hex)
const round = (v: number, by = 1e4) => Math.round(v * by) / by

/** The part of a gradient from `a` to `b` as one that runs from 0 to 1. */
function windowOf(stops: Stop[], a: number, b: number): Stop[] {
  const at = (t: number): Stop => {
    const i = stops.findIndex((s) => s.at >= t), q = stops[i] ?? stops.at(-1)!, p = i > 0 ? stops[i - 1] : q, k = q.at > p.at ? (t - p.at) / (q.at - p.at) : 0
    const part = (n: number) => { const [u, v] = [p, q].map((s) => parseInt(s.hex.slice(n, n + 2), 16)); return hex2(u + (v - u) * k) }
    return { at: t, hex: `#${part(1)}${part(3)}${part(5)}`, alpha: p.alpha + (q.alpha - p.alpha) * k }
  }
  const inside = stops.filter((s) => s.at >= a && s.at <= b)
  // Before its first color and after its last, a gradient goes on by itself.
  const all = [...(stops[0].at < a ? [at(a)] : []), ...inside, ...(stops.at(-1)!.at > b ? [at(b)] : [])]
  return (all.length ? all : [at(a)]).map((s) => ({ ...s, at: round((s.at - a) / (b - a)) }))
}

/** `place` puts the picture, which has the size of `svgSize`, on the board. `ink` is what `currentColor` stands for. */
export function convertSvg(root: Tag, readColor: ReadColor, place: Matrix = SAME, ink = '#000000'): Converted {
  const out: El[] = [], missing = new Set<string>(), miss = (what: string) => { missing.add(what) }
  const ids = new Map<string, Tag>(), css: string[] = []
  for (const all = [root]; all.length;) {
    const t = all.pop()!, id = t.attrs.get('id')
    if (id && !ids.has(id)) ids.set(id, t)
    if (t.name === 'style') css.push(t.text)
    if (t.name === 'script') miss('scripts')
    // Backwards, so that they come off the end in the order of the file.
    for (let i = t.children.length; i--;) all.push(t.children[i])
  }
  const rules = readRules(css.join('\n'), miss), colors = new Map<string, Solid | null>(), using = new Set<Tag>()
  let tags = 0, data = 0, spent = 0

  const colorOf = (v: string) => { if (!colors.has(v)) colors.set(v, readColor(v)); return colors.get(v)! }
  const target = (v: string | undefined): Tag | undefined => {
    const id = /^#(.+)$/.exec(v?.trim() ?? '')?.[1]
    if (!id && v?.trim()) miss('linked files')
    return id ? ids.get(id) : undefined
  }
  const link = (v = ''): { tag?: Tag; rest: string } | null => {
    const m = /^url\(\s*["']?([^"')]*)["']?\s*\)(.*)$/i.exec(v.trim())
    return m && { tag: target(m[1]), rest: m[2].trim() }
  }
  const isPaint = (v: string) => /^(none|inherit|currentcolor|transparent|context-(fill|stroke)|url\(.*)$/i.test(v) || !!colorOf(v)

  function styleOf(tag: Tag, parent: Style): Style {
    const own: Record<string, string> = {}
    const put = (k: string, v: string) => {
      // As in a browser, a value that makes no sense leaves the one before it.
      if (!v || (COLORS.has(k) && !isPaint(v))) { if (v && !own[k]) miss(v.includes('var(') ? 'CSS variables' : 'some colors'); return }
      own[k] = v
    }
    for (const [k, v] of tag.attrs) if (PROPS.has(k)) put(k, v.trim())
    const found = [`#${tag.attrs.get('id')}`, ...classesOf(tag).map((c) => `.${c}`), tag.name, '*'].flatMap((k) => rules.get(k) ?? []).filter((r) => fits(r, tag))
    for (const r of found.sort((a, b) => a.weight - b.weight || a.order - b.order)) for (const [k, v] of r.set) put(k, v)
    for (const [k, v] of declarations(tag.attrs.get('style') ?? '')) put(k, v)
    const style: Style = {}
    for (const k of INHERITED) style[k] = own[k] === undefined || own[k] === 'inherit' ? parent[k] : own[k]
    for (const k of OWN) style[k] = own[k]
    return style
  }

  const solid = (v: string, style: Style): Solid => (/^currentcolor$/i.test(v) ? (style.color && !/^currentcolor$/i.test(style.color) ? colorOf(style.color) : null) ?? colorOf(ink) : colorOf(v)) ?? { hex: '#000000', alpha: 1 }
  function paintOf(v: string, style: Style): Paint | null {
    if (/^(none|transparent|context-.*)$/i.test(v)) return null
    const to = link(v)
    if (!to) return solid(v, style)
    if (to.tag && /Gradient$/.test(to.tag.name)) return { gradient: to.tag, style }
    if (to.tag?.name === 'pattern') miss('patterns')
    return to.rest && isPaint(to.rest) && !link(to.rest) ? paintOf(to.rest, style) : null
  }

  /** The gradient's own and inherited attributes, and its colors. */
  function readGradient(tag: Tag, style: Style): { get: (k: string) => string | undefined; stops: Stop[] } {
    const chain: Tag[] = []
    for (let t: Tag | undefined = tag; t && !chain.includes(t); t = t.attrs.has('href') ? target(t.attrs.get('href')) : undefined) chain.push(t)
    const holder = chain.find((t) => t.children.some((c) => c.name === 'stop')), stops: Stop[] = []
    for (const c of holder?.children ?? []) if (c.name === 'stop') {
      const own = styleOf(c, { color: style.color }), { hex, alpha } = solid(own['stop-color'] ?? '#000000', own)
      stops.push({ at: Math.max(stops.at(-1)?.at ?? 0, share(c.attrs.get('offset'), 0)), hex, alpha: alpha * share(own['stop-opacity'], 1) })
    }
    return { get: (k) => chain.find((t) => t.attrs.has(k))?.attrs.get(k), stops }
  }

  /** Fills an element. `m` leads from the drawing to the board and `box` is around the drawing, both as gradients see them. */
  function filled<E extends ShapeEl | PathEl>(e: E, paint: Paint, m: Matrix, box: Box, view: Scene['view'], fade: number): E {
    const flat = (s: Solid): E => ({ ...e, fill: withAlpha({ hex: s.hex, alpha: s.alpha * fade }) })
    if ('hex' in paint) return flat(paint)
    const { get, stops } = readGradient(paint.gradient, paint.style), last = stops.at(-1), own = get('gradientUnits') !== 'userSpaceOnUse'
    if (!last || (own && (!box.w || !box.h))) return e
    if (stops.length === 1) return flat(last)
    const extra = readTransform(get('gradientTransform'))
    if (!extra) miss('some transforms')
    // From the gradient to the box of the element, before its rotation.
    const c = center(e), local = times(shift(-e.x, -e.y), times(times(shift(c.x, c.y), turn(-e.rotation)), shift(-c.x, -c.y)))
    const to = times(times(times(local, m), own ? [box.w, 0, 0, box.h, box.x, box.y] : SAME), extra ?? SAME), back = inverse(to)
    const x = (k: string, or: string) => length(get(k) ?? or, own ? 1 : view.w, 0), y = (k: string, or: string) => length(get(k) ?? or, own ? 1 : view.h, 0)
    let seen: Stop[], gradient: Pick<Gradient, 'type' | 'angle'>
    if (paint.gradient.name === 'linearGradient') {
      const p = { x: x('x1', '0%'), y: y('y1', '0%') }, d = { x: x('x2', '100%') - p.x, y: y('y2', '0%') - p.y }, len = d.x * d.x + d.y * d.y
      if (!len || !back) return flat(last)
      // How far along the gradient a point is changes evenly in any direction, whatever the transform. The board's angle is that of the steepest one.
      const t = (px: number, py: number) => { const q = at(back, { x: px, y: py }); return ((q.x - p.x) * d.x + (q.y - p.y) * d.y) / len }
      const o = t(0, 0), g = { x: t(1, 0) - o, y: t(0, 1) - o }, steep = Math.hypot(g.x, g.y), sin = g.x / steep, cos = -g.y / steep
      if (!steep || !Number.isFinite(steep)) return flat(last)
      const mid = t(e.w / 2, e.h / 2), half = (steep * (Math.abs(e.w * sin) + Math.abs(e.h * cos))) / 2
      seen = windowOf(stops, mid - half, mid + half)
      gradient = { type: 'linear', angle: round((Math.atan2(sin, cos) * 180) / Math.PI + 360, 1e3) % 360 }
    } else {
      const r = length(get('r') ?? '50%', own ? 1 : Math.hypot(view.w, view.h) / Math.SQRT2, 0), c = { x: x('cx', '50%'), y: y('cy', '50%') }, f = { x: x('fx', String(c.x)), y: y('fy', String(c.y)) }
      if (!(r > 0) || !back) return flat(last)
      // Measured from the middle of the box in halves of its size, the board's circle is always the one with radius 1.
      const unit = times(times(stretch(2 / e.w, 2 / e.h), shift(-e.w / 2, -e.h / 2)), to), mid = at(unit, c), size = r * Math.sqrt(Math.abs(area(unit)))
      const near = (v: number) => Math.abs(v) < 0.02 * Math.max(1, size), [p, q] = [[unit[0], unit[1]], [unit[2], unit[3]]].map(([u, v]) => ({ x: u * r, y: v * r }))
      if (!near(mid.x) || !near(mid.y) || !near(Math.hypot(p.x, p.y) - size) || !near(Math.hypot(q.x, q.y) - size) || Math.abs(p.x * q.x + p.y * q.y) > 0.02 * size * size || Math.hypot(f.x - c.x, f.y - c.y) > 0.02 * r) miss('radial gradients away from the middle')
      if (!(size > 0) || !Number.isFinite(size)) return flat(last)
      seen = windowOf(stops, 0, 1 / size)
      gradient = { type: 'radial', angle: 180 }
    }
    if (/^(reflect|repeat)$/.test(get('spreadMethod') ?? '')) miss('repeating gradients')
    if (seen.every((s) => s.hex === seen[0].hex && s.alpha === seen[0].alpha)) return flat(seen[0])
    if (seen.length > MAX_STOPS) { miss(`gradients with more than ${MAX_STOPS} colors`); seen = Array.from({ length: MAX_STOPS }, (_, i) => seen[Math.round((i * (seen.length - 1)) / (MAX_STOPS - 1))]) }
    const colors = seen.map((s) => ({ at: s.at, color: withAlpha({ hex: s.hex, alpha: s.alpha * fade }) }))
    return { ...e, fill: colors[0].color, gradient: { ...gradient, stops: colors } }
  }

  /** Outlines whose crossings count as holes, as a board draws them: holes run the other way round. `same` when only that changed. */
  function evenOdd(rings: PathPt[][]): { rings: PathPt[][]; same: boolean } {
    const from = Date.now()
    try {
      if (spent > PATIENCE) throw new Error(TOO_MUCH)
      const made = combine('evenodd', [rings.map((r) => pathSegs(r, true))]).map(ringPoints), places = new Set(rings.flat().map((p) => `${p.x},${p.y}`))
      if (!made.length) return { rings, same: true }
      return { rings: made, same: made.length === rings.length && made.flat().length === rings.flat().length && made.flat().every((p) => places.has(`${p.x},${p.y}`)) }
    } catch { miss('holes of very detailed paths'); return { rings, same: true } } finally { spent += Date.now() - from }
  }

  function draw(d: Drawing, scene: Scene) {
    const { m, style, view } = scene, scale = Math.sqrt(Math.abs(area(m)))
    if (!d.rings.length || !scale || !m.every(Number.isFinite)) return
    if ((data += d.rings.reduce((n, r) => n + r.pts.length, 0)) > MAX_DATA) throw new Error(TOO_MUCH)
    const solidRings = d.rings.filter((r) => r.pts.length > 2 || r.pts.some((p) => p.in || p.out))
    let fill = solidRings.length ? paintOf(style.fill ?? '#000000', style) : null, stroke = paintOf(style.stroke ?? 'none', style)
    const width = Math.max(0, length(style['stroke-width'], Math.hypot(view.w, view.h) / Math.SQRT2, 1)) * scale
    if (width < 1e-4) stroke = null
    let line: Solid = { hex: '#1f2430', alpha: 1 }
    if (stroke) {
      if ('hex' in stroke) line = stroke
      else { const { stops } = readGradient(stroke.gradient, stroke.style); miss('gradient strokes'); if (stops[0]) line = stops[0]; else stroke = null }
    }
    const inks = { fill: share(style['fill-opacity'], 1) * (fill && 'hex' in fill ? fill.alpha : 1), stroke: share(style['stroke-opacity'], 1) * line.alpha }
    if (fill && 'hex' in fill) fill = { hex: fill.hex, alpha: 1 }
    if (!inks.fill) fill = null
    if (!inks.stroke) stroke = null
    if (!fill && !stroke) return

    const box = segsBox(d.rings.flatMap((r) => pathSegs(r.pts, r.closed))), cap = CAPS.find((c) => c === style['stroke-linecap']) ?? 'butt', join = JOINS.find((j) => j === style['stroke-linejoin']) ?? 'miter'
    const long = Math.hypot(m[0], m[1]), high = Math.hypot(m[2], m[3]), square = Math.abs(m[0] * m[2] + m[1] * m[3]) <= 1e-4 * long * high, even = square && Math.abs(long - high) <= 1e-3 * scale
    let dash: Dash = 'solid'
    if (stroke) {
      if (!even) miss('strokes stretched by a transform')
      const parts = numbers(style['stroke-dasharray']), sum = parts.reduce((s, v) => s + v, 0)
      if (sum > 0 && parts.every((v) => v >= 0)) { dash = parts[0] * scale + (cap === 'butt' ? 0 : width) > width * 1.5 ? 'dashed' : 'dotted'; miss('exact dash lengths') }
      const limit = length(style['stroke-miterlimit'], 1, MITER)
      if (join === 'miter' && limit !== MITER && d.rings.some((r) => cornerReaches(pathSegs(r.pts, r.closed), r.closed).some((v) => v > Math.min(limit, MITER) && v <= Math.max(limit, MITER)))) miss('miter limits')
    }
    const base = { id: uid(), x: 0, y: 0, w: 0, h: 0, rotation: 0, ...(scene.blend ? { blend: scene.blend } : {}) }, none = { stroke: '#1f2430', strokeWidth: 0, dash: 'solid' as const }
    // One paint can be faded with the element, which leaves it a plain color. Two that differ need it in their colors.
    const both = !!fill && !!stroke, fadeAll = (one: number) => scene.opacity * one
    const look = (faded: boolean) => ({ stroke: withAlpha({ hex: line.hex, alpha: faded ? inks.stroke : 1 }), strokeWidth: round(width), dash })
    const put = (e: El) => {
      const b = bounds(e)
      if (![b.x, b.y, b.w, b.h].every((v) => Math.abs(v) < 1e9)) return miss('shapes that are too far away')
      if (out.push(e) > MAX_ELEMENTS) throw new Error(TOO_MUCH)
    }

    if (d.line) {
      const [a, b] = d.rings[0].pts.map((p) => at(m, p))
      return put(lineWith({ ...base, type: 'line', a, b, ...look(false), cap, join, startArrow: false, endArrow: false, opacity: fadeAll(inks.stroke) } satisfies LineEl, a, alike(a, b) ? { x: b.x + 0.01, y: b.y } : b))
    }
    // The outline of a shape always has round corners, and the ends of its dashes cannot be chosen.
    const plain = !stroke || (even && (d.round === 'ellipse' || join === 'round' || !!d.radius) && (dash === 'solid' || cap === (dash === 'dashed' ? 'butt' : 'round')))
    if (d.round && square && plain && (!d.radius || even)) {
      const c = at(m, center(box)), tilt = ((((Math.atan2(m[1], m[0]) * 180) / Math.PI) % 180) + 180) % 180, near = (deg: number) => Math.abs(tilt - deg) < 1e-3
      let w = box.w * long, h = box.h * high, rotation = near(0) || near(180) ? 0 : tilt
      if (near(90)) { [w, h] = [h, w]; rotation = 0 }
      if (d.round === 'ellipse' && Math.abs(w - h) < 1e-6 * w) rotation = 0
      const e: ShapeEl = { ...base, type: 'shape', shape: d.round, x: c.x - w / 2, y: c.y - h / 2, w, h, rotation, fill: 'none', ...(stroke ? look(both) : none), radius: round((d.radius ?? 0) * scale), text: '', fontSize: 16, color: '#1f2430', align: 'center', opacity: fadeAll(both ? 1 : fill ? inks.fill : inks.stroke) }
      return put(fill ? filled(e, fill, m, box, view, both ? inks.fill : 1) : e)
    }

    const placed = (rings: Ring[]) => rings.map((r) => mapPath(r.pts, (p) => at(m, p)))
    const path = (rings: PathPt[][], closed: boolean, more: Partial<PathEl>) => {
      const [first, ...others] = rings
      if (!first) return
      if (first.length > MAX_PATH_POINTS || others.length > MAX_SUBPATHS || others.some((r) => r.length > MAX_PATH_POINTS) || others.reduce((n, r) => n + r.length, 0) > MAX_SUBPATH_POINTS) return miss('paths with too many points')
      const e = fitRings<PathEl>({ ...base, id: uid(), type: 'path', points: [], closed, fill: 'none', ...none, opacity: 1, ...more }, rings, closed)
      put(fill && more.fill ? filled({ ...e, fill: 'none' }, fill, m, box, view, more.strokeWidth ? inks.fill : 1) : e)
    }
    const whole = placed(solidRings), inner = fill && /evenodd/i.test(style['fill-rule'] ?? '') ? evenOdd(whole) : { rings: whole, same: true }, ends = { ...(dash === 'solid' ? {} : { cap }), join }
    const strokeFirst = /^\s*(stroke|markers\s+stroke)/i.test(style['paint-order'] ?? '')
    if (fill && (!stroke || (inner.same && !strokeFirst && solidRings.length === d.rings.length && d.rings.every((r) => r.closed)))) return path(inner.rings, true, { fill: 'filled', opacity: fadeAll(both ? 1 : inks.fill), ...(stroke ? { ...look(true), ...ends } : {}) })
    // A board fills only closed paths, and closes all outlines of a path or none.
    const parts = [
      () => { if (fill) path(inner.rings, true, { fill: 'filled', opacity: fadeAll(inks.fill) }) },
      () => path(placed(d.rings.filter((r) => r.closed)), true, { ...look(false), ...ends, opacity: fadeAll(inks.stroke) }),
      () => path(placed(d.rings.filter((r) => !r.closed)).map((r) => (r.length === 2 && alike(r[0], r[1]) && !r[0].out && !r[1].in ? [r[0], { x: r[1].x + 0.01, y: r[1].y }] : r)), false, { ...look(false), cap, join, opacity: fadeAll(inks.stroke) })
    ]
    if (both && scene.opacity < 1) miss(OVERLAP)
    for (const run of strokeFirst ? [parts[1], parts[2], parts[0]] : parts) run()
  }

  /** The outline of a basic shape. */
  function drawingOf(tag: Tag, view: Scene['view']): Drawing | null {
    const x = (k: string, or = 0) => length(tag.attrs.get(k), view.w, or), y = (k: string, or = 0) => length(tag.attrs.get(k), view.h, or), one = (pts: PathPt[], closed: boolean): Ring[] => [{ pts, closed }]
    switch (tag.name) {
      case 'path': {
        const d = tag.attrs.get('d') ?? ''
        if ((data += d.length) > MAX_DATA) throw new Error(TOO_MUCH)
        const { rings, broken } = readPath(d)
        if (broken) miss('damaged path data')
        return { rings }
      }
      case 'rect': {
        const w = x('width'), h = y('height'), o = shift(x('x'), y('y')), rx = Math.max(0, x('rx', y('ry', 0))), ry = Math.max(0, y('ry', x('rx', 0)))
        if (!(w > 0) || !(h > 0)) return null
        const r = { x: Math.min(rx, w / 2), y: Math.min(ry, h / 2) }, oval = r.x > 0 && r.y > 0 ? r.y / r.x : 1, corner = r.x > 0 && r.y > 0 ? r.x : 0
        const pts = mapPath(ringPoints(boxSegs(w, h / oval, [corner, corner, corner, corner])), (p) => at(o, { x: p.x, y: p.y * oval }))
        return { rings: one(pts, true), ...(Math.abs(oval - 1) < 1e-6 ? { round: 'rect', radius: corner } : {}) }
      }
      case 'circle': case 'ellipse': {
        const r = Math.max(0, length(tag.attrs.get('r'), Math.hypot(view.w, view.h) / Math.SQRT2, 0)), rx = tag.name === 'circle' ? r : x('rx', y('ry', 0)), ry = tag.name === 'circle' ? r : y('ry', x('rx', 0))
        return rx > 0 && ry > 0 ? { rings: one(mapPath(ringPoints(outlineSegs('ellipse', rx * 2, ry * 2)), (p) => ({ x: x('cx') - rx + p.x, y: y('cy') - ry + p.y })), true), round: 'ellipse' } : null
      }
      case 'line': return { rings: one([{ x: x('x1'), y: y('y1') }, { x: x('x2'), y: y('y2') }], false), line: true }
      case 'polyline': case 'polygon': {
        const v = numbers(tag.attrs.get('points')), pts = Array.from({ length: v.length >> 1 }, (_, i): PathPt => ({ x: v[i * 2], y: v[i * 2 + 1] })), closed = tag.name === 'polygon'
        if (closed && pts.length > 2 && alike(pts[0], pts.at(-1)!)) pts.pop()
        return pts.length > 1 ? { rings: one(pts, closed) } : null
      }
    }
    return null
  }

  /** What an area cuts away. All that is outside goes; something that only reaches over the edge stays whole. */
  function clip(from: number, m: Matrix, area: Box) {
    const b = boxFromPoints(corners(area).map((p) => at(m, p))), spare = 0.01 * Math.max(b.w, b.h)
    for (let i = out.length - 1; i >= from; i--) {
      const e = bounds(out[i])
      if (!intersects(e, b)) out.splice(i, 1)
      else if (e.x < b.x - spare || e.y < b.y - spare || e.x + e.w > b.x + b.w + spare || e.y + e.h > b.y + b.h + spare) miss('clipping')
    }
  }
  function clipBy(from: number, tag: Tag | undefined, m: Matrix, view: Scene['view']) {
    if (!tag || out.length === from) return
    const [only, more] = tag.children.filter((c) => c.name !== 'title' && c.name !== 'desc'), box = only?.name === 'rect' && !more ? drawingOf(only, view) : null
    // Design tools clip whole drawings to their own edge. That needs nothing, as long as nothing sticks out.
    if (!box || box.round !== 'rect' || box.radius || tag.attrs.get('clipPathUnits') === 'objectBoundingBox') return miss('clipping')
    clip(from, times(times(m, readTransform(tag.attrs.get('transform')) ?? SAME), readTransform(only.attrs.get('transform')) ?? SAME), segsBox(pathSegs(box.rings[0].pts, true)))
  }

  function visit(tag: Tag, parent: Scene, frame?: { w?: number; h?: number }) {
    if (DEFINITIONS.has(tag.name) || (tag.name === 'symbol' && !frame)) return
    if (++tags > MAX_TAGS) throw new Error(TOO_MUCH)
    if (parent.depth > MAX_DEPTH) throw new Error('This SVG is nested too deeply.')
    const style = styleOf(tag, parent.style), from = out.length
    if (style.display === 'none') return
    if (tag.children.some((c) => /^(animate|set$)/.test(c.name))) miss('animations')
    let own = readTransform(style.transform)
    if (!own) { miss('some transforms'); own = SAME }
    if (own !== SAME && style['transform-origin']) {
      const o = style['transform-origin'].split(/\s+/).map((v) => (v.includes('%') ? NaN : length(v, 0, NaN)))
      if (o.length < 2 || o.some(Number.isNaN)) miss('some transforms')
      else own = times(times(shift(o[0], o[1]), own), shift(-o[0], -o[1]))
    }
    const opacity = share(style.opacity, 1), blend = BLENDS.find((b) => b === style['mix-blend-mode'] && b !== 'normal')
    if (!opacity) return
    const scene: Scene = { ...parent, m: times(parent.m, own), style, opacity: parent.opacity * opacity, blend: blend ?? parent.blend, depth: parent.depth + 1 }, { view } = scene
    const inside = (s: Scene) => { for (const c of tag.children) visit(c, s) }
    const x = (k: string, or = 0) => length(tag.attrs.get(k), view.w, or), y = (k: string, or = 0) => length(tag.attrs.get(k), view.h, or)
    let container = true
    switch (tag.name) {
      case 'g': case 'a': inside(scene); break
      case 'switch': { const c = tag.children.find((c) => c.name !== 'foreignObject' && !c.attrs.get('requiredExtensions')); if (c) visit(c, scene); break }
      case 'svg': case 'symbol': {
        const w = frame?.w ?? x('width', view.w), h = frame?.h ?? y('height', view.h), place = times(scene.m, tag.name === 'svg' && parent.depth ? shift(x('x'), y('y')) : SAME), box = viewBox(tag)
        if (!(w > 0) || !(h > 0)) return
        inside({ ...scene, m: times(place, fitView(tag, w, h)), view: box ? { w: box.w, h: box.h } : { w, h } })
        // The edge of a picture that does not say how large it is means nothing.
        if ((parent.depth || svgSize(root).known) && !/^(visible|auto)$/.test(style.overflow ?? '')) clip(from, place, { x: 0, y: 0, w, h })
        break
      }
      case 'use': {
        const to = target(tag.attrs.get('href'))
        // Something that shows itself would never end.
        if (!to || using.has(to)) return
        using.add(to)
        visit(to, { ...scene, m: times(scene.m, shift(x('x'), y('y'))) }, { w: length(tag.attrs.get('width'), view.w, undefined), h: length(tag.attrs.get('height'), view.h, undefined) })
        using.delete(to)
        break
      }
      case 'text': if (style.visibility !== 'hidden' && saysSomething(tag)) miss(tag.children.some((c) => c.name === 'textPath') ? 'text on a path' : 'text'); return
      default: {
        if (style.visibility === 'hidden' || style.visibility === 'collapse') return
        if (NOT_DRAWN.has(tag.name)) miss(NOT_DRAWN.get(tag.name)!)
        const d = drawingOf(tag, view)
        if (!d) return
        container = false
        if (!d.round && [style['marker-start'], style['marker-mid'], style['marker-end']].some((v) => v && v !== 'none')) miss('markers')
        draw(d, scene)
      }
    }
    if (out.length === from) return
    if (style.filter && style.filter !== 'none') miss('filters')
    if (style.mask && style.mask !== 'none') miss('masks')
    if (style['clip-path'] && style['clip-path'] !== 'none') clipBy(from, link(style['clip-path'])?.tag, scene.m, view)
    if (container && (opacity < 1 || blend) && overlap(out.slice(from, from + 300))) miss(opacity < 1 ? OVERLAP : 'blending of groups')
  }

  const { w, h } = svgSize(root)
  visit(root, { m: place, style: {}, opacity: 1, view: { w, h }, depth: 0 }, { w, h })
  return { elements: out, missing: [...missing] }
}

/** Whether any two of these lie over each other. Faded one by one, they show through where the whole would not. */
export const overlap = (els: El[]): boolean => { const all = els.map(bounds); return all.some((a, i) => all.some((b, k) => k > i && intersects(a, b))) }
