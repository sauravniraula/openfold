import { ALL_SLOTS, freeName, lit, MAX_COLORS, shaded, type BoardColor, type Refs } from './colors'
import { readLayout, readOverrides, type AutoLayout, type Override } from './links'
import { fitPath, lineWith, pathPoints, resolveBindings } from './geometry'
import { onPicture } from './images'
import { MAX_SPANS, paintSpans, type Span } from './text'
import { MAX_SIZE, sound, type BoardFont, type BoardSize } from './values'

export type ShapeKind =
  | 'rect' | 'ellipse' | 'diamond' | 'triangle' | 'star' | 'right-triangle' | 'pentagon' | 'hexagon' | 'octagon' | 'parallelogram' | 'trapezoid'
  | 'cylinder' | 'cloud' | 'speech-bubble' | 'heart' | 'cross' | 'block-arrow'
export type Dash = 'solid' | 'dashed' | 'dotted'
export const CAPS = ['butt', 'round', 'square'] as const, JOINS = ['miter', 'round', 'bevel'] as const
export type Cap = (typeof CAPS)[number]
export type Join = (typeof JOINS)[number]
export interface Pt { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }

/** A point of a freeform path, with the control points of the curves before and after it. Without them it is a corner. */
export interface PathPt extends Pt { in?: Pt; out?: Pt }

/** An endpoint glued to a normalized position (0..1) inside another element. */
export interface Bind { id: string; nx: number; ny: number }

/** Lengths are in board units. A blur is as wide as in other design tools: twice the standard deviation. */
export interface Shadow { type: 'drop-shadow' | 'inner-shadow'; x: number; y: number; blur: number; spread: number; color: string; opacity: number; /** The named colour this is. See colors.ts. */ ref?: string }
export interface Blur { type: 'layer-blur' | 'background-blur'; blur: number }
export type Effect = Shadow | Blur
export const EFFECTS = ['drop-shadow', 'inner-shadow', 'layer-blur', 'background-blur'] as const
export const BLENDS = ['normal', 'darken', 'multiply', 'color-burn', 'lighten', 'screen', 'color-dodge', 'overlay', 'soft-light', 'hard-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'] as const
export type Blend = (typeof BLENDS)[number]
/** `angle` is that of CSS: 0 points up, 90 to the right. `at` goes from 0 to 1. */
export interface Gradient { type: 'linear' | 'radial'; angle: number; stops: { at: number; color: string; ref?: string }[] }
/** Top left, top right, bottom right, bottom left. */
export type Corners = [number, number, number, number]
/** Rounded corners of a box. `radii` is there when they differ. */
interface Rounded { radius?: number; radii?: Corners }

interface Base extends Box {
  id: string
  name?: string
  /** Degrees, clockwise, around the centre of the box. */
  rotation: number
  opacity: number
  /** From the bottom up. */
  effects?: Effect[]
  /** How it mixes with what is beneath. Normal when absent. */
  blend?: Blend
  locked?: boolean
  hidden?: boolean
  groupId?: string
  /** Shows what is above it in its folder only inside its outline, and is not drawn itself. See mask.ts. */
  mask?: boolean
  /** The auto layout frame that arranges this element. */
  frameId?: string
  /** Which named colours, sizes and fonts its fields follow. See colors.ts and values.ts. */
  refs?: Refs
  /** Takes the free space of that frame, along or across its direction, instead of having a size of its own. */
  fillWidth?: boolean
  fillHeight?: boolean
  /** In an instance of a component: the element this one copies, and which fields are its own. */
  source?: string
  overrides?: Override[]
}
/** Another stroke on the same outline. */
export interface Stroke { color: string; /** The named colour this is. */ ref?: string; width: number; dash: Dash; align?: 'inside' | 'outside' }
/** Top, right, bottom, left. */
export type Sides = [number, number, number, number]
interface Paint {
  fill: string; stroke: string; strokeWidth: number; dash: Dash
  /** Replaces the fill. */
  gradient?: Gradient
  /** Which side of a closed outline the stroke is on. Centred on it when absent. */
  strokeAlign?: 'inside' | 'outside'
  /** More strokes beneath the first one, from the top down. Only on closed outlines. */
  strokes?: Stroke[]
}
/** Boxes can have a stroke of another width on each side. `strokeWidth` is the widest then, for versions that do not know this. */
interface Sided { strokeWidths?: Sides }
/** How a line ends and turns. Without them corners are round, and so are ends, except those of dashes. */
interface Ends { cap?: Cap; join?: Join }
/** The drawing is mirrored inside its box. Text in it never is. */
interface Flip { flipX?: boolean; flipY?: boolean }
export interface TextStyle {
  text: string; fontSize: number; color: string; align: 'left' | 'center' | 'right'
  /** From 1 to 1000. 400 when absent. */
  weight?: number
  /** Distance of the lines as a multiple of the font size. 1.35 when absent. */
  lineHeight?: number
  /** Space added after each character as a share of the font size, or taken away when negative. */
  letterSpacing?: number
  /** Shows only this many lines and ends the last one in "…". `text` keeps all of it. */
  maxLines?: number
  /** Parts with a weight, colour or line of their own. */
  spans?: Span[]
  /** A font family. Without one, the font of the interface is used. */
  font?: string
}
export const REGULAR = 400, BOLD = 600
export const weightOf = (e: { weight?: number }): number => e.weight ?? REGULAR
export const isBold = (e: { weight?: number }): boolean => weightOf(e) >= BOLD

/** A family name that is safe to put into CSS and SVG, or none. */
export function readFont(v: unknown): string | undefined {
  // eslint-disable-next-line no-control-regex
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f"'\\,;{}<>]/g, '').trim().slice(0, 100) || undefined : undefined
}

export interface ShapeEl extends Base, Paint, Sided, TextStyle, Flip { type: 'shape'; shape: ShapeKind; radius: number; radii?: Corners }
export interface StickyEl extends Base, TextStyle { type: 'sticky'; fill: string }
export interface TextEl extends Base, TextStyle { type: 'text' }
export interface FrameEl extends Base, Paint, Sided, Rounded { type: 'frame'; layout?: AutoLayout; /** Which values named colours have on it. That of the frame around it when absent. */ theme?: 'light' | 'dark'; /** Shows what is on it only inside its outline. See mask.ts. */ clip?: true; /** Leaves out the title above it. */ hideTitle?: boolean }
/** The outline of a new frame. Files of version 0.3 and older do not have one, because it could not be changed. */
export const FRAME_LINE = { stroke: '#c9ced8', strokeWidth: 1, dash: 'solid' } as const
/** Points are relative to x/y and normalized to the box, so resizing just scales them. */
export interface DrawEl extends Base { type: 'draw'; points: [number, number, number][]; stroke: string; strokeWidth: number }
export interface LineEl extends Base, Ends {
  type: 'line'; a: Pt; b: Pt; aBind?: Bind; bBind?: Bind
  stroke: string; strokeWidth: number; dash: Dash; startArrow: boolean; endArrow: boolean
  /** Straight when absent. */
  route?: 'curve' | 'elbow'
  /**
   * Where the middle of a curve is, measured from the middle between the ends in units of their distance:
   * `x` towards the end, `y` to the right of that direction. This way it survives anything that happens to the ends.
   */
  bend?: Pt
  /** Corners of an elbow. Always worked out from the ends and what they are glued to, never read from files. */
  via?: Pt[]
}
/** Points are normalized to the box like those of a drawing. The box is the exact extent of the curves; control points may lie outside. */
export interface PathEl extends Base, Paint, Ends {
  type: 'path'; points: PathPt[]; closed: boolean; /** Rounds the corners between straight pieces. */ radius?: number
  /** More outlines, such as holes and separate parts, in the same space as `points`. A hole runs the other way round than what is around it. */
  subpaths?: PathPt[][]
}
export interface ImageEl extends Base, Flip, Rounded {
  type: 'image'; src: string
  /** Keeps the proportions of the picture, filling the box or fitting into it. It is stretched when absent. */
  fit?: 'fill' | 'fit'
  /** The part of the picture that fills the box, as shares of its size. See images.ts. */
  crop?: Box
}
export interface DocEl extends Base { type: 'doc'; kind: 'markdown' | 'html'; title: string; content: string }

export type El = ShapeEl | StickyEl | TextEl | FrameEl | DrawEl | LineEl | PathEl | ImageEl | DocEl
export type Tool = 'select' | 'hand' | ShapeKind | 'round-rect' | 'line' | 'arrow' | 'curve' | 'elbow' | 'pen' | 'draw' | 'eraser' | 'text' | 'sticky' | 'frame'

export const DOC_HEADER = 32
const SHAPE_NAMES: Record<ShapeKind, string> = {
  rect: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond', triangle: 'Triangle', star: 'Star', 'right-triangle': 'Right triangle', pentagon: 'Pentagon', hexagon: 'Hexagon', octagon: 'Octagon',
  parallelogram: 'Parallelogram', trapezoid: 'Trapezoid', cylinder: 'Cylinder', cloud: 'Cloud', 'speech-bubble': 'Speech bubble', heart: 'Heart', cross: 'Cross', 'block-arrow': 'Block arrow'
}
export const SHAPES = Object.keys(SHAPE_NAMES) as ShapeKind[]
/** `crypto.randomUUID` is missing outside secure contexts, which custom app schemes may not count as. */
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('')

/** A layer folder. Elements join one through `groupId`, folders nest through `parentId`. */
export interface Group {
  id: string; name: string; parentId?: string
  /** A main component. */
  component?: true
  /** The main components in this folder are variants of each other. See variants.ts. */
  variants?: true
  /** The main component this folder is an instance of. */
  instance?: string
  /** For folders inside an instance: the one they copy. */
  source?: string
}

export interface Page { id: string; name: string }
export interface PageContent { elements: El[]; groups: Group[]; background: string }
export const MAX_PAGES = 200
/** The page of a board that never had more than one, which files do not mention. */
export const FIRST_PAGE: Page = { id: 'page-1', name: 'Page 1' }

/**
 * The first page is where the only one was before there were pages, and the others follow in `pages`. Versions that do not know
 * pages would drop them when saving, so a board with several has a version that they refuse to open.
 */
export interface BoardFile {
  type: 'canvas-board'; version: 1 | 2; elements: El[]; background: string; groups?: Group[]; colors?: BoardColor[]; sizes?: BoardSize[]; fonts?: BoardFont[]
  page?: Page; pages?: (Page & { elements: El[]; background: string; groups?: Group[] })[]
}
/** What a board has besides its first page and its colours. */
export interface More { sizes?: BoardSize[]; fonts?: BoardFont[]; /** All pages in order. The content of the first is not looked at. */ pages?: (Page & PageContent)[] }

/** Versions up to 0.3 only know bold text, so it is still written for them. The weight counts where there is one. */
function withBold(e: El): El {
  const bold = 'text' in e && isBold(e), over = e.overrides?.includes('weight')
  return bold || over ? ({ ...e, ...(bold ? { bold } : {}), ...(over ? { overrides: [...e.overrides!, 'bold'] } : {}) } as El) : e
}
/** A frame whose outline was never changed is written without one, as it always was. */
function withoutLine(e: El): El {
  if (e.type !== 'frame' || e.stroke !== FRAME_LINE.stroke || e.strokeWidth !== FRAME_LINE.strokeWidth || e.dash !== FRAME_LINE.dash) return e
  const { stroke: _stroke, strokeWidth: _width, dash: _dash, ...rest } = e
  return rest as El
}
/** One element per line, so that files stay small and tools that compare lines still show what changed. */
const rows = (list: unknown[], row: (item: never) => string) => (list.length ? `[\n${list.map((x) => row(x as never)).join(',\n')}\n]` : '[]')
const fields = (o: object): string => `{\n${Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [`${JSON.stringify(k)}: ${Array.isArray(v) ? rows(v, k === 'pages' ? fields : (x) => JSON.stringify(x)) : JSON.stringify(v)}`])).join(',\n')}\n}`
export function serializeBoard(elements: El[], background: string, groups: Group[] = [], colors: BoardColor[] = [], { sizes = [], fonts = [], pages: [first, ...rest] = [] }: More = {}) {
  const layers = (c: Pick<PageContent, 'elements' | 'groups'>) => ({ ...(c.groups.length ? { groups: c.groups } : {}), elements: c.elements.map((e) => withBold(withoutLine(e))) })
  return fields({
    type: 'canvas-board', version: rest.length ? 2 : 1, background, ...(colors.length ? { colors } : {}), ...(sizes.length ? { sizes } : {}), ...(fonts.length ? { fonts } : {}),
    ...(first && (rest.length || first.id !== FIRST_PAGE.id || first.name !== FIRST_PAGE.name) ? { page: { id: first.id, name: first.name } } : {}),
    ...layers({ elements, groups }), ...(rest.length ? { pages: rest.map((p) => ({ id: p.id, name: p.name, background: p.background, ...layers(p) })) } : {})
  } satisfies BoardFile)
}

/** Only for the latest folders: undo keeps many versions of them. */
let latest: { groups: Group[]; path: (id?: string) => string[] } | null = null
/** Folder ids from the outermost to the given one. Repeated lookups return the same array. */
export function groupPaths(groups: Group[]): (id?: string) => string[] {
  if (latest?.groups === groups) return latest.path
  const parents = new Map(groups.map((g) => [g.id, g.parentId])), known = new Map<string, string[]>(), none: string[] = []
  const path = (id?: string): string[] => {
    if (!id) return none
    let p = known.get(id)
    if (!p) known.set(id, (p = [...path(parents.get(id)), id]))
    return p
  }
  latest = { groups, path }
  return path
}

/** A row in the layer tree: an element, or a folder when `el` is missing. */
export interface LayerNode { id: string; el?: El }
/** Rows of each folder from bottom to top; `undefined` holds the top level. */
export type LayerTree = Map<string | undefined, LayerNode[]>

export function layerTree(els: El[], groups: Group[]): LayerTree {
  const path = groupPaths(groups), tree: LayerTree = new Map([[undefined, []]])
  for (const el of els) {
    const p = path(el.groupId)
    p.forEach((id, i) => { if (!tree.has(id)) { tree.set(id, []); tree.get(p[i - 1])!.push({ id }) } })
    tree.get(el.groupId)!.push({ id: el.id, el })
  }
  return tree
}
export const layerElements = (tree: LayerTree, folder?: string): El[] => (tree.get(folder) ?? []).flatMap((n) => (n.el ? [n.el] : layerElements(tree, n.id)))

/**
 * Keeps folders and stacking in step: members of a folder sit next to each other in `elements`, empty folders go,
 * and ids without a folder get one (from `known` when it was made for copies). Returns the same arrays when all is well.
 */
export function tidyGroups(elements: El[], groups: Group[], known?: Map<string, Group>): { elements: El[]; groups: Group[] } {
  if (!groups.length && !elements.some((e) => e.groupId)) return { elements, groups }
  const byId = new Map(groups.map((g) => [g.id, g])), used = new Set<string>(), made: Group[] = []
  for (const e of elements)
    for (let id = e.groupId; id && !used.has(id);) {
      used.add(id)
      let g = byId.get(id)
      if (!g) made.push((g = known?.get(id) ?? { id, name: 'Group' }))
      id = g.parentId
    }
  if (made.length || used.size < groups.length) groups = [...groups.filter((g) => used.has(g.id)), ...made]

  const path = groupPaths(groups), left = new Set<string>()
  let prev = path(), split = false
  for (const e of elements) {
    const p = path(e.groupId)
    if (p === prev) continue
    let k = 0
    while (k < prev.length && prev[k] === p[k]) k++
    for (const id of prev.slice(k)) left.add(id)
    if (p.slice(k).some((id) => left.has(id))) { split = true; break }
    prev = p
  }
  if (!split) return { elements, groups }

  // A split folder gathers at its highest member. One holding a frame gathers at the frame, which must stay beneath its contents.
  const at = new Map<string, number>(), framed = new Set<string>()
  elements.forEach((e, i) => {
    at.set(e.id, i)
    for (const id of path(e.groupId)) {
      if (!framed.has(id)) at.set(id, i)
      if (e.type === 'frame') framed.add(id)
    }
  })
  const tree = layerTree(elements, groups)
  for (const rows of tree.values()) rows.sort((a, b) => at.get(a.id)! - at.get(b.id)!)
  return { elements: layerElements(tree), groups }
}

const BACKGROUND = '#f6f7f9'
/** More than this freezes the renderer, so such files are refused instead of opened. */
export const MAX_ELEMENTS = 50_000
const MAX_STROKE_POINTS = 50_000
export const MAX_PATH_POINTS = 5_000
/** For the further outlines of a path, and the points of all of them together. */
export const MAX_SUBPATHS = 2_000, MAX_SUBPATH_POINTS = 20_000
/** Coordinates of lines and paths stay within this, so that no calculation with them overflows. */
const FAR = 1e12

type Raw = Record<string, unknown>
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const isPt = (v: unknown): v is Pt => isObj(v) && isNum(v.x) && isNum(v.y)
const oneOf = <T extends string>(v: unknown, all: readonly T[], or: T): T => (all.includes(v as T) ? (v as T) : or)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const atLeast = (v: unknown, min: number, or: number) => (isNum(v) ? Math.max(min, v) : or)
const near = (p: Pt, limit = FAR): Pt => ({ x: Math.max(-limit, Math.min(limit, p.x)), y: Math.max(-limit, Math.min(limit, p.y)) })
// Colours reach SVG and CSS, so references to other resources are not accepted.
const color = (v: unknown, or: string) => (typeof v === 'string' && /^[#\w(),.%\s/-]{1,100}$/.test(v) && !/url/i.test(v) ? v : or)
const strokeOf = (e: Raw) => ({ stroke: color(e.stroke, '#1f2430'), strokeWidth: atLeast(e.strokeWidth, 0, 2) })
const flipOf = (e: Raw) => ({ flipX: e.flipX === true || undefined, flipY: e.flipY === true || undefined })
const dashOf = (e: Raw) => oneOf<Dash>(e.dash, ['solid', 'dashed', 'dotted'], 'solid')
const endsOf = (e: Raw) => ({ cap: CAPS.find((c) => c === e.cap), join: JOINS.find((j) => j === e.join) })
const between = (v: unknown, min: number, max: number, or: number) => (isNum(v) ? Math.max(min, Math.min(max, v)) : or)
/** Links to named colours, sizes and fonts. Whether they hold is checked with the lists of those. */
const refOf = (v: Raw) => (typeof v.ref === 'string' && v.ref ? { ref: v.ref } : {})
function refsOf(v: unknown): Refs | undefined {
  const all = isObj(v) ? ALL_SLOTS.flatMap((k) => (typeof v[k] === 'string' && v[k] ? [[k, v[k]]] : [])) : []
  return all.length ? Object.fromEntries(all) : undefined
}
export function readColors(v: unknown): BoardColor[] {
  const all: BoardColor[] = []
  for (const c of Array.isArray(v) ? v.slice(0, MAX_COLORS) : []) {
    if (!isObj(c) || !str(c.id) || all.some((x) => x.id === c.id) || !color(c.light, '')) continue
    all.push({ id: c.id as string, name: freeName(all, str(c.name)), light: color(c.light, ''), dark: color(c.dark, '') || undefined })
  }
  return all
}
function readNamed<T extends { id: string; name: string }>(v: unknown, or: string, read: (x: Raw) => Omit<T, 'id' | 'name'> | null): T[] {
  const all: T[] = []
  for (const x of Array.isArray(v) ? v.slice(0, MAX_COLORS) : []) {
    const more = isObj(x) && str(x.id) && !all.some((o) => o.id === x.id) ? read(x) : null
    if (more) all.push({ id: (x as Raw).id, name: freeName(all, str((x as Raw).name) || or), ...more } as T)
  }
  return all
}
export const readSizes = (v: unknown) => readNamed<BoardSize>(v, 'Size', (x) => (isNum(x.value) ? { value: between(x.value, 0, MAX_SIZE, 0) } : null))
export const readFonts = (v: unknown) => readNamed<BoardFont>(v, 'Font', (x) => ({ font: readFont(x.font) }))
/** Enough for any design; more would only stall drawing. */
const MAX_EFFECTS = 8, MAX_BLUR = 500, MAX_STOPS = 16
function effectsOf(v: unknown): Effect[] | undefined {
  const all = (Array.isArray(v) ? v : []).flatMap((e: unknown): Effect[] => {
    if (!isObj(e) || !EFFECTS.includes(e.type as Effect['type'])) return []
    const blur = between(e.blur, 0, MAX_BLUR, 0)
    if (e.type === 'layer-blur' || e.type === 'background-blur') return [{ type: e.type, blur }]
    return [{ type: e.type as Shadow['type'], x: between(e.x, -1e4, 1e4, 0), y: between(e.y, -1e4, 1e4, 0), blur, spread: between(e.spread, -MAX_BLUR, MAX_BLUR, 0), color: color(e.color, '#000000'), opacity: between(e.opacity, 0, 1, 0.25), ...refOf(e) }]
  })
  return all.length ? all.slice(0, MAX_EFFECTS) : undefined
}
function gradientOf(v: unknown): Gradient | undefined {
  if (!isObj(v) || !Array.isArray(v.stops)) return undefined
  const stops = v.stops.filter(isObj).slice(0, MAX_STOPS).map((s) => ({ at: between(s.at, 0, 1, 0), color: color(s.color, '#000000'), ...refOf(s) })).sort((a, b) => a.at - b.at)
  return stops.length < 2 ? undefined : { type: oneOf<Gradient['type']>(v.type, ['linear', 'radial'], 'linear'), angle: between(v.angle, -360, 360, 180), stops }
}
const alignOf = (v: unknown): 'inside' | 'outside' | undefined => (v === 'inside' || v === 'outside' ? v : undefined)
export const MAX_STROKES = 8, MAX_STROKE = 1000
function strokesOf(v: unknown): Stroke[] | undefined {
  const all = (Array.isArray(v) ? v : []).filter(isObj).slice(0, MAX_STROKES).map((s): Stroke => ({ color: color(s.color, '#1f2430'), width: between(s.width, 0, MAX_STROKE, 1), dash: dashOf(s), align: alignOf(s.align), ...refOf(s) }))
  return all.length ? all : undefined
}
const paintOf = (e: Raw) => ({ gradient: gradientOf(e.gradient), strokeAlign: alignOf(e.strokeAlign), strokes: strokesOf(e.strokes) })
const sidesOf = (e: Raw) => (Array.isArray(e.strokeWidths) && e.strokeWidths.length === 4 && e.strokeWidths.every(isNum) ? (e.strokeWidths.map((w: number) => between(w, 0, MAX_STROKE, 0)) as Sides) : undefined)
function cropOf(e: Raw): Pick<ImageEl, 'fit' | 'crop'> {
  const c = e.crop
  if (isObj(c) && [c.x, c.y, c.w, c.h].every(isNum) && (c.w as number) > 0 && (c.h as number) > 0) return { crop: onPicture(c as unknown as Box) }
  return { fit: e.fit === 'fill' || e.fit === 'fit' ? e.fit : undefined }
}
const radiusOf = (e: Raw) => (isNum(e.radius) && e.radius > 0 ? e.radius : undefined)
const radiiOf = (e: Raw) => (Array.isArray(e.radii) && e.radii.length === 4 && e.radii.every(isNum) ? (e.radii.map((r: number) => Math.max(0, r)) as Corners) : undefined)
/** Files of version 0.3 and older have `bold` instead of a weight. */
function weightFrom(e: Raw): number | undefined {
  const w = isNum(e.weight) ? Math.round(between(e.weight, 1, 1000, REGULAR)) : e.bold === true ? BOLD : REGULAR
  return w === REGULAR ? undefined : w
}
function spansOf(v: unknown, text: string): Span[] | undefined {
  let out: Span[] | undefined
  // Half a character cannot have a look of its own.
  const at = (n: unknown) => { const i = Math.round(between(n, 0, text.length, 0)); return /[\udc00-\udfff]/.test(text[i] ?? '') ? i - 1 : i }
  for (const s of Array.isArray(v) ? v.slice(0, MAX_SPANS) : [])
    if (isObj(s)) out = paintSpans(text, out, at(s.from), at(s.to), { ...(isNum(s.weight) ? { weight: Math.round(between(s.weight, 1, 1000, REGULAR)) } : {}), ...(s.color ? { color: color(s.color, ''), ...refOf(s) } : {}), ...(s.underline === true ? { underline: true } : {}), ...(s.strike === true ? { strike: true } : {}) })
  return out
}
export const MIN_LINE = 0.5, MAX_LINE = 10, MIN_SPACING = -1, MAX_SPACING = 10, MAX_LINES = 1000
const textOf = (e: Raw, align: TextStyle['align']) => ({
  text: str(e.text), fontSize: isNum(e.fontSize) && e.fontSize > 0 ? e.fontSize : 16, color: color(e.color, '#1f2430'),
  align: oneOf<TextStyle['align']>(e.align, ['left', 'center', 'right'], align), font: readFont(e.font), spans: spansOf(e.spans, str(e.text)),
  weight: weightFrom(e), lineHeight: isNum(e.lineHeight) ? between(e.lineHeight, MIN_LINE, MAX_LINE, 1) : undefined,
  letterSpacing: (isNum(e.letterSpacing) && between(e.letterSpacing, MIN_SPACING, MAX_SPACING, 0)) || undefined,
  maxLines: isNum(e.maxLines) && e.maxLines >= 1 ? Math.min(MAX_LINES, Math.round(e.maxLines)) : undefined
})
const bindOf = (v: unknown): Bind | undefined =>
  isObj(v) && typeof v.id === 'string' && isNum(v.nx) && isNum(v.ny) ? { id: v.id, nx: v.nx, ny: v.ny } : undefined

const TYPE_FIELDS = new Set([
  'shape', 'radius', 'fill', 'stroke', 'strokeWidth', 'dash', 'text', 'fontSize', 'color', 'align', 'bold', 'weight', 'lineHeight', 'letterSpacing', 'spans', 'font', 'points',
  'a', 'b', 'aBind', 'bBind', 'startArrow', 'endArrow', 'route', 'bend', 'via', 'closed', 'src', 'kind', 'title', 'content', 'flipX', 'flipY',
  'radii', 'gradient', 'strokeAlign', 'strokeWidths', 'strokes', 'subpaths', 'mask', 'layout', 'theme', 'clip', 'fit', 'crop', 'cap', 'join', 'maxLines', 'hideTitle'
])

/**
 * Checks one element from a file. Returns null when its position or content is unusable.
 * Damaged styling falls back to defaults, so a bad colour never costs someone their board.
 */
function readElement(e: unknown): El | null {
  if (!isObj(e) || typeof e.id !== 'string' || ![e.x, e.y, e.w, e.h, e.rotation].every(isNum) || (e.w as number) < 0 || (e.h as number) < 0) return null
  // Unknown fields are kept, so saving does not strip data this version does not understand.
  // Fields of other types are not: the app tells types apart by them, and here they are unchecked.
  const rest = Object.fromEntries(Object.entries(e).filter(([k]) => !TYPE_FIELDS.has(k)))
  const base = {
    ...rest, name: str(e.name) || undefined, groupId: str(e.groupId) || undefined,
    frameId: str(e.frameId) || undefined, refs: refsOf(e.refs), source: str(e.source) || undefined, overrides: readOverrides(e.overrides),
    fillWidth: e.fillWidth === true || undefined, fillHeight: e.fillHeight === true || undefined,
    effects: effectsOf(e.effects), blend: e.blend === 'normal' ? undefined : BLENDS.find((b) => b === e.blend),
    opacity: Math.min(1, atLeast(e.opacity, 0, 1)), locked: e.locked === true || undefined, hidden: e.hidden === true || undefined,
    // It belongs to a folder. Without one it would do nothing, and come to life when put into some folder later.
    mask: (e.mask === true && !!str(e.groupId)) || undefined
  } as unknown as Base
  // Turning by an absurd number overflows; the rest of the division is the same angle.
  if (Math.abs(base.rotation) > 1e6) base.rotation %= 360
  switch (e.type) {
    case 'shape':
      return { ...base, type: 'shape', shape: oneOf(e.shape, SHAPES, 'rect'), fill: color(e.fill, '#ffffff'), ...strokeOf(e), dash: dashOf(e), radius: atLeast(e.radius, 0, 0), radii: radiiOf(e), ...paintOf(e), ...(e.shape === 'rect' ? { strokeWidths: sidesOf(e) } : {}), ...textOf(e, 'center'), ...flipOf(e) }
    case 'sticky': return { ...base, type: 'sticky', fill: color(e.fill, '#ffe58a'), ...textOf(e, 'left') }
    case 'text': return { ...base, type: 'text', ...textOf(e, 'left') }
    case 'frame': return { ...base, type: 'frame', fill: color(e.fill, '#ffffff'), stroke: color(e.stroke, FRAME_LINE.stroke), strokeWidth: atLeast(e.strokeWidth, 0, FRAME_LINE.strokeWidth), dash: dashOf(e), ...paintOf(e), strokeWidths: sidesOf(e), radius: radiusOf(e), radii: radiiOf(e), layout: readLayout(e.layout), theme: e.theme === 'light' || e.theme === 'dark' ? e.theme : undefined, clip: e.clip === true || undefined, hideTitle: e.hideTitle === true || undefined }
    case 'draw': {
      const all: unknown = e.points
      if (!Array.isArray(all) || !all.length || !all.every((p) => Array.isArray(p) && isNum(p[0]) && isNum(p[1]))) return null
      const step = Math.ceil(all.length / MAX_STROKE_POINTS)
      const points = all.filter((_, i) => i % step === 0).map((p): [number, number, number] => [p[0], p[1], isNum(p[2]) ? p[2] : 0.5])
      return { ...base, type: 'draw', points, ...strokeOf(e) }
    }
    case 'line': {
      if (!isPt(e.a) || !isPt(e.b)) return null
      const line: LineEl = { ...base, type: 'line', a: e.a, b: e.b, aBind: bindOf(e.aBind), bBind: bindOf(e.bBind), ...strokeOf(e), dash: dashOf(e), ...endsOf(e), startArrow: e.startArrow === true, endArrow: e.endArrow === true }
      if (e.route === 'curve') Object.assign(line, { route: 'curve', bend: isPt(e.bend) ? near(e.bend, 1e4) : undefined })
      if (e.route === 'elbow') line.route = 'elbow'
      return lineWith(line, near(line.a), near(line.b))
    }
    case 'path': {
      const all: unknown = e.points
      if (!Array.isArray(all) || all.length < 2 || !all.every(isPt)) return null
      const step = Math.ceil(all.length / MAX_PATH_POINTS), handle = (v: unknown) => (isPt(v) ? near(v, 1e6) : undefined)
      const read = (p: PathPt): PathPt => {
        const a = handle(p.in), b = handle(p.out)
        return { ...near(p, 1e6), ...(a ? { in: a } : {}), ...(b ? { out: b } : {}) }
      }
      const points = all.filter((_, i) => i % step === 0).map(read)
      let room = MAX_SUBPATH_POINTS
      // A damaged outline is left out, the rest of the path is still worth having.
      const more = (Array.isArray(e.subpaths) ? e.subpaths.slice(0, MAX_SUBPATHS) : []).filter((r: unknown): r is PathPt[] => Array.isArray(r) && r.length > 1 && r.length <= MAX_PATH_POINTS && r.every(isPt) && (room -= r.length) >= 0)
      const path: PathEl = { ...base, ...near(base), w: Math.max(0.01, Math.min(FAR, base.w)), h: Math.max(0.01, Math.min(FAR, base.h)), type: 'path', points, subpaths: more.length ? more.map((r) => r.map(read)) : undefined, closed: e.closed === true, fill: color(e.fill, 'none'), ...strokeOf(e), dash: dashOf(e), ...endsOf(e), radius: radiusOf(e), ...paintOf(e) }
      // Hit testing and snapping rely on the box, so one that does not fit its curves is measured again.
      const fit = fitPath(path, pathPoints(path)), off = (p: number, q: number, size: number) => Math.abs(p - q) > Math.max(0.02, size * 1e-3)
      return off(fit.x, path.x, path.w) || off(fit.y, path.y, path.h) || off(fit.w, path.w, path.w) || off(fit.h, path.h, path.h) ? fit : path
    }
    case 'image': return typeof e.src === 'string' ? { ...base, type: 'image', src: e.src, ...cropOf(e), radius: radiusOf(e), radii: radiiOf(e), ...flipOf(e) } : null
    case 'doc':
      return typeof e.content === 'string' && (e.kind === 'markdown' || e.kind === 'html') ? { ...base, type: 'doc', kind: e.kind, title: str(e.title), content: e.content } : null
    default: return null
  }
}

/** Deeper folders are merged into their parent, so a hostile file cannot exhaust the stack. */
const MAX_DEPTH = 100

/** Reads folders and settles every element into one: missing folders are added, parent cycles cut, ids kept apart from element ids. */
function readGroups(list: unknown, els: El[], used = new Set<string>()): { elements: El[]; groups: Group[] } {
  const byId = new Map<string, Group>()
  for (const g of Array.isArray(list) ? list : [])
    if (isObj(g) && str(g.id) && !byId.has(g.id as string)) byId.set(g.id as string, { ...g, id: g.id as string, name: str(g.name).trim() || 'Group', parentId: str(g.parentId) || undefined, component: g.component === true || undefined, variants: g.variants === true || undefined, instance: str(g.instance) || undefined, source: str(g.source) || undefined })
  for (const { groupId: id } of els) if (id && !byId.has(id)) byId.set(id, { id, name: 'Group' })
  for (const g of byId.values()) if (g.parentId && !byId.has(g.parentId)) g.parentId = undefined

  const depth = new Map<string, number>(), home = new Map<string, string>()
  for (const start of byId.values()) {
    const chain: Group[] = [], seen = new Set<string>()
    let g: Group | undefined = start
    while (g && !depth.has(g.id) && !seen.has(g.id)) { chain.push(g); seen.add(g.id); g = g.parentId ? byId.get(g.parentId) : undefined }
    if (g && !depth.has(g.id)) chain.at(-1)!.parentId = undefined
    for (const c of chain.reverse()) {
      const d = c.parentId ? depth.get(c.parentId)! + 1 : 0
      depth.set(c.id, d)
      home.set(c.id, d < MAX_DEPTH ? c.id : home.get(c.parentId!)!)
    }
  }

  // The layer panel addresses elements and folders by id alone, so they must not share one.
  const taken = new Set([...used, ...els.map((e) => e.id)]), renamed = new Map([...byId.keys()].map((id) => [id, taken.has(id) ? uid() : id]))
  const settle = (id: string) => renamed.get(home.get(id)!), link = (id?: string) => id && (renamed.get(id) ?? id)
  return tidyGroups(
    els.map((e) => (e.groupId && settle(e.groupId) !== e.groupId ? { ...e, groupId: settle(e.groupId) } : e)),
    [...byId.values()].map((g) => ({ ...g, id: renamed.get(g.id)!, parentId: g.parentId && settle(g.parentId), instance: link(g.instance), source: link(g.source) }))
  )
}

/** Validates the elements and folders of a file or the clipboard. */
export const readContent = (elements: unknown, groups: unknown, used?: Set<string>) => {
  const before = new Set(used)
  return readGroups(groups, readElements(elements, used), before)
}

/** Unique safe ids, and connectors that point at real targets. */
function readElements(list: unknown, used = new Set<string>()): El[] {
  if (!Array.isArray(list)) throw new Error('This is not a Canvas board file.')
  if (list.length > MAX_ELEMENTS) throw new Error(`This board has ${list.length} elements. This app can open up to ${MAX_ELEMENTS}.`)
  // Connectors refer to ids as written in the file; the first element with an id owns it.
  const byFileId = new Map<string, El>()
  const els = list.map((raw, i) => {
    const e = readElement(raw)
    if (!e) throw new Error(`This board file contains a damaged element (number ${i + 1}).`)
    // Ids become part of preview addresses, which only allow these characters.
    const next = /^[a-z0-9-]{1,64}$/.test(e.id) && !used.has(e.id) ? e : { ...e, id: uid() }
    used.add(next.id)
    if (!byFileId.has(e.id)) byFileId.set(e.id, next)
    return next
  })
  const target = (b?: Bind): Bind | undefined => {
    const t = b && byFileId.get(b.id)
    return t && t.type !== 'line' && t.type !== 'draw' ? { ...b, id: t.id } : undefined
  }
  // What a part copies need not be in here: the clipboard can hold an instance without its main component.
  const linked = els.map((e) => (e.frameId || e.source ? { ...e, frameId: e.frameId && byFileId.get(e.frameId)?.id, source: e.source && (byFileId.get(e.source)?.id ?? e.source) } : e))
  return resolveBindings(linked.map((e) => (e.type === 'line' ? { ...e, aBind: target(e.aBind), bBind: target(e.bBind) } : e)))
}

export interface ReadBoard extends PageContent { colors: BoardColor[]; sizes: BoardSize[]; fonts: BoardFont[]; pages: (Page & PageContent)[] }
/** Reads a board file. What it returns besides `pages` is the content of the first one. */
export function parseBoard(text: string): ReadBoard {
  // Trimming also removes a byte order mark, which JSON.parse rejects.
  const json = text.trim()
  if (!json) { const empty = { elements: [], groups: [], background: BACKGROUND }; return { ...empty, colors: [], sizes: [], fonts: [], pages: [{ ...FIRST_PAGE, ...empty }] } }
  let data: unknown
  try { data = JSON.parse(json) } catch { throw new Error('This board file is damaged or incomplete.') }
  if (!isObj(data) || data.type !== 'canvas-board' || !Array.isArray(data.elements)) throw new Error('This is not a Canvas board file.')
  if (data.version !== 1 && data.version !== 2) throw new Error(`This board uses format version ${data.version}, which this app cannot read.`)
  const colors = readColors(data.colors), sizes = readSizes(data.sizes), fonts = readFonts(data.fonts)
  // Ids are those of the whole board: elements move from page to page, and instances follow a component on another one.
  const used = new Set<string>(), ids = new Set<string>(), pages: ReadBoard['pages'] = []
  let count = 0
  for (const [i, p] of [{ ...data, ...(isObj(data.page) ? { id: data.page.id, name: data.page.name } : FIRST_PAGE) }, ...(Array.isArray(data.pages) ? data.pages.filter(isObj) : [])].slice(0, MAX_PAGES).entries()) {
    const page = p as Raw, { elements, groups } = readContent(page.elements, page.groups, used), wanted = str(page.id)
    for (const g of groups) used.add(g.id)
    if ((count += elements.length) > MAX_ELEMENTS) throw new Error(`This board has more than ${MAX_ELEMENTS} elements. This app can open up to ${MAX_ELEMENTS}.`)
    const id = /^[a-z0-9-]{1,64}$/.test(wanted) && !ids.has(wanted) ? wanted : uid()
    ids.add(id)
    pages.push({ id, name: str(page.name).trim() || `Page ${i + 1}`, elements: shaded(lit(sound(elements, { sizes, fonts }), colors), colors), groups, background: color(page.background, BACKGROUND) })
  }
  const [{ elements, groups, background }] = pages
  return { elements, groups, background, colors, sizes, fonts, pages }
}

export function elementLabel(e: El): string {
  if (e.name) return e.name
  if (e.type === 'doc') return e.title
  if ('text' in e && e.text.trim()) return e.text.trim().split('\n')[0].slice(0, 32)
  if (e.type === 'shape') return SHAPE_NAMES[e.shape]
  if (e.type === 'line') {
    const arrow = e.endArrow || e.startArrow
    return e.route === 'curve' ? (arrow ? 'Curved arrow' : 'Curve') : e.route === 'elbow' ? (arrow ? 'Elbow arrow' : 'Elbow line') : arrow ? 'Arrow' : 'Line'
  }
  return { sticky: 'Sticky note', text: 'Text', frame: 'Frame', draw: 'Drawing', path: 'Path', image: 'Image' }[e.type]
}
