import type { Board, Style } from '../../canvas/board'
import { flip } from '../../canvas/arrange'
import { makeDoc } from '../../canvas/CanvasView'
import { ANCHORS, bendPoint, bendTo, bindPoint, bounds, boxFromPoints, center, fitRings, lineWith, pathRings, resolveBindings, withRoute } from '../../canvas/geometry'
import { BLENDS, BOLD, CAPS, EFFECTS, FRAME_LINE, isBold, JOINS, MAX_LINE, MAX_LINES, MAX_PATH_POINTS, MAX_SPACING, MAX_STROKE, MAX_STROKES, MAX_SUBPATH_POINTS, MAX_SUBPATHS, MIN_LINE, MIN_SPACING, readFont, REGULAR, SHAPES, uid, weightOf, type Blend, type Corners, type Effect, type Gradient, type Stroke, type Bind, type Box, type Cap, type Dash, type DrawEl, type El, type Join, type LineEl, type PathEl, type PathPt, type Pt, type ShapeEl, type ShapeKind, type TextEl } from '../../canvas/model'
import { hasCorners, textArea } from '../../canvas/outline'
import { penStyle, togglePoint } from '../../canvas/pen'
import { GRID, snapMove } from '../../canvas/snap'
import { fitText, LINE_HEIGHT, refit, REFLOWS, restyle, TEXT_PAD, textBox } from '../../canvas/svg'
import { colored, type BoardColor, type Refs } from '../../canvas/colors'
import { cropFor, fitOf, onPicture, type Fit } from '../../canvas/images'
import { MAX_SPANS, pieces, shiftSpans, type Span } from '../../canvas/text'
import { base64 } from '../export'
import { knownFont, useFonts } from '../fonts'
import { cut } from './context'
import { describeLinks, LINK_FIELDS, putLinks, type LinkFields } from './links'
import { absolutePath, choice, flag, integer, list, number, object, text, type Schema } from './schema'

/** Translates between board elements and the flat, named fields a client reads and writes. */

export const SHAPE_OF: Record<string, ShapeKind> = Object.fromEntries(SHAPES.map((s) => [s === 'rect' ? 'rectangle' : s, s]))
const NAME_OF = Object.fromEntries(Object.entries(SHAPE_OF).map(([name, shape]) => [shape, name]))
export const TYPES = [...Object.keys(SHAPE_OF), 'sticky', 'text', 'frame', 'drawing', 'path', 'line', 'arrow', 'image', 'markdown', 'html']

export function typeOf(e: El): string {
  if (e.type === 'shape') return NAME_OF[e.shape]
  if (e.type === 'draw') return 'drawing'
  if (e.type === 'doc') return e.kind
  if (e.type === 'line') return e.startArrow || e.endArrow ? 'arrow' : 'line'
  return e.type
}

const SIDES: Record<string, [number, number]> = { top: ANCHORS[0], right: ANCHORS[1], bottom: ANCHORS[2], left: ANCHORS[3] }
export interface End { x?: number; y?: number; element?: string; side?: string }
/** A point of a drawing, `[x, y, pressure?]`, or of a path: a corner `[x, y]`, or an object when the line curves there. */
type Point = number[] | { x: number; y: number; in?: Pt; out?: Pt; smooth?: boolean }
type Route = 'straight' | 'curve' | 'elbow'
interface TextRun { text: string; font_weight?: number; text_color?: string; ref?: string; underline?: boolean; strikethrough?: boolean }
export interface Fields extends LinkFields {
  clip_content?: boolean; image_fit?: Fit; crop?: { x: number; y: number; width: number; height: number }; theme?: 'light' | 'dark' | 'inherit'; /** Which named colours were given, once `withColors` has looked them up. */ refs?: Refs
  name?: string; x?: number; y?: number; width?: number; height?: number; rotation?: number; opacity?: number; locked?: boolean; hidden?: boolean
  text?: string; text_runs?: TextRun[]; font_size?: number; text_color?: string; text_align?: 'left' | 'center' | 'right'; bold?: boolean; font_weight?: number; line_height?: number; letter_spacing?: number; max_lines?: number; font?: string
  fill?: string; hide_title?: boolean; stroke?: string; stroke_width?: number; stroke_widths?: number[]; strokes?: { color: string; ref?: string; width: number; dash?: 'solid' | 'dashed' | 'dotted'; align?: 'inside' | 'center' | 'outside' }[]; dash?: Dash; cap?: Cap; join?: Join; radius?: number; corner_radii?: number[]; stroke_align?: 'inside' | 'center' | 'outside'
  gradient?: { type?: Gradient['type']; angle?: number; stops: { at: number; color: string; ref?: string }[] }; blend?: Blend
  effects?: { type: string; x?: number; y?: number; blur?: number; spread?: number; color?: string; ref?: string; opacity?: number }[]; flip?: 'none' | 'horizontal' | 'vertical' | 'both'
  points?: Point[]; subpaths?: Point[][]; closed?: boolean; from?: End; to?: End; arrows?: 'none' | 'start' | 'end' | 'both'; route?: Route; bend?: Pt
  content?: string; src?: string; path?: string
}
export interface NewElement extends Fields { type: string; ref?: string }

export const color = (description: string) => text(description, { pattern: '^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|(rgb|hsl)a?\\([-0-9.,%/ ]+\\)|\\$.{1,200})$' })
const end = (which: string) => object({
  element: text('Id (or ref) of the element to attach to. The connector then follows it. Not a line, arrow or drawing.'),
  side: choice('Side of that element. Left out, the closest sides are chosen now.', Object.keys(SIDES)),
  x: number('For a loose end.'), y: number('For a loose end.')
}, [], `Where a line or arrow ${which}: {element, side?} or {x, y}.`)

const spot = (description: string) => object({ x: number('Right.'), y: number('Down.') }, ['x', 'y'], description)
const POINT: Schema = {
  type: ['array', 'object'], description: 'A point.', items: number('Coordinate'), minItems: 2, maxItems: 3,
  properties: {
    x: number('Right.'), y: number('Down.'), in: spot('Control point of the cubic curve that arrives here, in board units.'), out: spot('Control point of the cubic curve that leaves here, in board units.'),
    smooth: flag('Instead of in and out: choose them so the line passes this point without a kink.')
  },
  required: ['x', 'y'], additionalProperties: false
}
/** Paths and drawings that are straight lines have a box this thin. */
const SMALLEST = 0.01
/** The least a line can have, or nothing of it would show. The same as in the inspector. */
const THINNEST = 0.5

export const FIELDS: Record<string, Schema> = {
  name: text('Name in the layer list. Title of a card or frame. Empty goes back to the automatic name, except for cards, which need one.'),
  x: number('Left edge, before rotation.'), y: number('Top edge, before rotation. Down is positive.'),
  width: number('Width.', SMALLEST), height: number('Height. Ignored for text, which is always measured.', SMALLEST),
  rotation: number('Degrees clockwise around the centre.'), opacity: number('0 to 1.', 0, 1),
  locked: flag('Locked elements cannot be changed or selected by clicking.'), hidden: flag('Hidden elements are not drawn or exported.'),
  text: text('Text of a shape, sticky or text element. It wraps to the width.'),
  text_runs: list('The text in parts, of which some look different, such as a bold word or a link: [{text: "Read "}, {text: "more", underline: true, text_color: "#2f5bea"}]. Used instead of text. Whatever a part does not set is that of the element.', object({
    text: text('Words of this part, with the spaces around them.'), font_weight: number('Weight.', 1, 1000), text_color: color('Color.'), underline: flag('A line under it.'), strikethrough: flag('A line through it.')
  }, ['text']), 1, MAX_SPANS),
  font_size: number('Text size.', 1, 2000), text_color: color('Text color, such as "#1f2430".'),
  text_align: choice('Text alignment.', ['left', 'center', 'right']), bold: flag('Bold text, the same as font_weight 600. false is 400.'),
  font_weight: number('Weight of the text: 400 regular, 500 medium, 600 bold, up to 1000. Counts over bold. A font without this weight shows its closest one.', 1, 1000),
  line_height: number('Distance of the lines as a multiple of font_size. 1.35 when new.', MIN_LINE, MAX_LINE),
  letter_spacing: number('Space added between characters as a share of font_size, such as -0.02 for tight headings. 0 when new.', MIN_SPACING, MAX_SPACING), max_lines: integer('Shows only this many lines of the text and ends the last one in "…". The element keeps all of its text. 0 shows every line, as when new.', 0, MAX_LINES), font: text('Font family of the text, such as "Georgia". list_fonts has the names, change_fonts adds more. Empty for the usual font.'),
  fill: color('Fill color of a shape, path, sticky or frame, such as "#dbe7ff". Shapes and paths also accept "none". A path only shows it while closed.'), hide_title: flag('Leaves out the name that is shown above a frame, on the board and in exports.'),
  stroke: color('Color of an outline, line, path or drawing.'), stroke_width: number('In board units. 0 removes the outline of a shape, closed path or frame; anything else is at least 0.5.', 0, 1000),
  dash: choice('Line style of shapes, paths, lines and arrows.', ['solid', 'dashed', 'dotted']),
  cap: choice('Ends of a line, arrow or open path, and of its dashes: butt stops at the end, square goes on by half the stroke width. Until set, ends are round and dashes butt, and read_elements leaves it out.', CAPS),
  join: choice('Corners of a path or elbow line. Until set they are round, and read_elements leaves it out.', JOINS), radius: number('Corner radius in board units, of a rectangle, frame, image, path or any shape with straight sides. A rectangle has 6 when new; use 24 for a rounded one like in the toolbar.', 0),
  corner_radii: list('A radius for each corner of a rectangle, frame or image: top left, top right, bottom right, bottom left. Setting radius makes them equal again.', number('Radius.', 0), 4, 4),
  stroke_align: choice('Which side of its outline the stroke of a shape, closed path or frame is on. center when new.', ['inside', 'center', 'outside']),
  stroke_widths: list('A stroke width for each side of a rectangle or frame: top, right, bottom, left. [0, 0, 1, 0] is a divider at the bottom. Setting stroke_width makes them equal again.', number('Width.', 0, MAX_STROKE), 4, 4),
  strokes: list('More strokes on the outline of a shape, closed path or frame, replacing all there are. Each lies beneath stroke and those before it, so it shows where it is wider, such as a focus ring around a border. An empty list removes them.', object({
    color: color('Color.'), width: number('Width.', 0, MAX_STROKE), dash: choice('solid when left out.', ['solid', 'dashed', 'dotted']), align: choice('center when left out.', ['inside', 'center', 'outside'])
  }, ['color', 'width']), 0, MAX_STROKES),
  gradient: object({
    type: choice('linear when left out.', ['linear', 'radial']), angle: number('For linear, as in CSS: 0 goes up, 90 to the right, 180 (default) down.'),
    stops: list('Colors along the gradient.', object({ at: number('From 0 to 1.', 0, 1), color: color('Color.') }, ['at', 'color']), 2, 16)
  }, ['stops'], 'Fills a shape, closed path or frame instead of fill. Setting fill removes it.'),
  effects: list('Shadows and blurs, replacing all there are. An empty list removes them. Not for cards.', object({
    type: choice('background_blur blurs what is behind the element, so its fill should be translucent, such as "#ffffff66".', EFFECTS.map((t) => t.replace('-', '_'))),
    x: number('Shadow offset to the right.'), y: number('Shadow offset down.'), blur: number('Blur radius.', 0, 500), spread: number('Grows a shadow, or shrinks it when negative.', -500, 500),
    color: color('Shadow color.'), opacity: number('Shadow opacity, 0.25 when left out.', 0, 1)
  }, ['type']), 0, 8),
  blend: choice('How the element mixes with the elements beneath it.', [...BLENDS]),
  flip: choice('Mirrors the drawing of a shape or image inside its box: horizontal swaps left and right. Text in it stays readable. No effect where a shape is symmetric. To mirror several elements together, use arrange_elements.', ['none', 'horizontal', 'vertical', 'both']),
  points: list('In board units, before rotation. For a drawing: the freehand stroke, as [x, y] or [x, y, pressure 0-1]. For a path: at least 2 points, each a corner [x, y], or {x, y, in, out} where the line curves. Replaces all points; x, y, width and height, when given too, then move and scale the result.', POINT, 1, 10_000),
  subpaths: list('More outlines of a path, such as holes and separate parts, each a list of points as in points. A hole must run the other way round than the outline around it. Replaces all; an empty list removes them. When only points is given, they stay.', list('Points of one outline.', POINT, 2, MAX_PATH_POINTS), 0, MAX_SUBPATHS),
  closed: flag('Whether a path returns to its first point, which lets it have a fill. To close a drawing, use arrange_elements with close_shape.'),
  from: end('starts'), to: end('ends'), arrows: choice('Arrowheads of a line or arrow.', ['none', 'start', 'end', 'both']),
  route: choice('How a line or arrow gets to its end. elbow uses horizontal and vertical pieces that go around the elements it is attached to.', ['straight', 'curve', 'elbow']),
  bend: spot('Point that the middle of a curved line passes through, in board units. It keeps its place relative to the ends when they move. Turns a line without route into a curve.'),
  content: text('Source of a markdown or html card.'),
  src: text('Image as a data URL, such as "data:image/png;base64,...".', { pattern: '^data:image/[a-zA-Z0-9.+-]+[;,]' }),
  path: absolutePath('File to copy in: an image, or the content of a markdown or html card.'),
  clip_content: flag('Whether a frame shows what is on it only inside its outline.'),
  image_fit: choice('How a picture lies in its box. stretch (when new) ignores its proportions. fill keeps them and cuts off what sticks out, fit keeps them and leaves space. crop shows one part; without crop it starts with the same as fill, and read_elements then gives you the numbers to change.', ['stretch', 'fill', 'fit', 'crop']),
  crop: object({ x: number('Left.', 0, 1), y: number('Top.', 0, 1), width: number('Width.', 0.001, 1), height: number('Height.', 0.001, 1) }, ['x', 'y', 'width', 'height'], 'The part of a picture that fills its box, as shares of the size of the picture from 0 to 1. The stored picture stays whole. Keep width and height in the same ratio to move or zoom without distorting.'),
  theme: choice('Which values board colors have on a frame: light, dark, or inherit (when new) for those of the frame around it.', ['light', 'dark', 'inherit']),
  ...LINK_FIELDS
}

const COMMON = ['name', 'opacity', 'blend', 'locked', 'hidden'], FILLS = ['fill_width', 'fill_height'], BOX = ['x', 'y', 'width', 'height', 'rotation', 'in_frame', ...FILLS]
const TEXT = ['text', 'text_runs', 'font_size', 'text_color', 'text_align', 'bold', 'font_weight', 'line_height', 'letter_spacing', 'max_lines', 'font'], PAINT = ['stroke', 'stroke_width']
const SHAPE = [...BOX, ...TEXT, 'fill', 'gradient', ...PAINT, 'stroke_align', 'strokes', 'dash', 'flip', 'effects'], LINE = ['from', 'to', 'arrows', 'route', 'bend', ...PAINT, 'dash', 'cap', 'join', 'effects', ...FILLS], CARD = [...BOX, 'content', 'path']
const ACCEPTS: Record<string, string[]> = {
  ...Object.fromEntries(Object.keys(SHAPE_OF).map((name) => [name, hasCorners(SHAPE_OF[name]) ? [...SHAPE, 'radius'] : SHAPE])), rectangle: [...SHAPE, 'stroke_widths', 'radius', 'corner_radii'],
  sticky: [...BOX, ...TEXT, 'fill', 'effects'], text: [...BOX.filter((k) => k !== 'fill_height'), ...TEXT, 'effects'], frame: [...BOX, 'layout', 'hide_title', 'theme', 'clip_content', 'fill', 'gradient', ...PAINT, 'stroke_align', 'stroke_widths', 'strokes', 'dash', 'radius', 'corner_radii', 'effects'], drawing: [...BOX, 'points', ...PAINT, 'effects'],
  path: [...BOX, 'points', 'subpaths', 'closed', 'fill', 'gradient', ...PAINT, 'stroke_align', 'strokes', 'dash', 'cap', 'join', 'radius', 'effects'], line: LINE, arrow: LINE, image: [...BOX, 'src', 'path', 'image_fit', 'crop', 'flip', 'radius', 'corner_radii', 'effects'], markdown: CARD, html: CARD
}

const at2 = (at: string, field: string) => (at ? `${at}.${field}` : field)
/** Refuses fields the type does not have, and colors the screen and the exporter would not both understand. */
export function checkFields(type: string, f: Fields, at: string) {
  for (const k of Object.keys(f)) {
    if (k === 'type' || k === 'ref' || k === 'refs' || k === 'ids' || COMMON.includes(k) || ACCEPTS[type].includes(k)) continue
    const hint = LINE === ACCEPTS[type] && BOX.includes(k) ? ' Use from and to, or transform_elements.' : type === 'drawing' && k === 'closed' ? ' Use arrange_elements with close_shape to turn it into a closed path.' : ''
    throw new Error(`${at2(at, k)} does not apply to type ${type}.${hint} It accepts: ${[...COMMON, ...ACCEPTS[type]].join(', ')}.`)
  }
  // Names of board colors are looked up by `withColors`.
  const checkColor = (v: string, at: string, none?: boolean) => { if (!v.startsWith('$')) checkPlain(v, at, none) }
  for (const k of ['fill', 'stroke', 'text_color'] as const) if (f[k] !== undefined) checkColor(f[k], at2(at, k), k === 'fill' && (type in SHAPE_OF || type === 'path'))
  f.text_runs?.forEach((s, i) => { if (s.text_color !== undefined) checkColor(s.text_color, `${at2(at, 'text_runs')}[${i}].text_color`) })
  f.gradient?.stops.forEach((s, i) => checkColor(s.color, `${at2(at, 'gradient')}.stops[${i}].color`))
  f.strokes?.forEach((s, i) => checkColor(s.color, `${at2(at, 'strokes')}[${i}].color`))
  f.effects?.forEach((e, i) => { if (e.color !== undefined) checkColor(e.color, `${at2(at, 'effects')}[${i}].color`) })
  if (f.crop && f.image_fit && f.image_fit !== 'crop') throw new Error(`${at2(at, 'crop')} needs image_fit "crop", not "${f.image_fit}".`)
  if (f.crop && (f.crop.x + f.crop.width > 1.0001 || f.crop.y + f.crop.height > 1.0001)) throw new Error(`${at2(at, 'crop')} reaches past the picture: x + width and y + height are at most 1.`)
  if (f.src !== undefined && f.path !== undefined) throw new Error(`${at}: give either src or path, not both.`)
  if (f.content !== undefined && f.path !== undefined) throw new Error(`${at}: give either content or path, not both.`)
  const path = type === 'path', corner = (p: Point) => !Array.isArray(p) && !p.in && !p.out
  const lists = [...(f.points ? [{ points: f.points, name: 'points' }] : []), ...(f.subpaths ?? []).map((points, i) => ({ points, name: `subpaths[${i}]` }))]
  for (const { points, name } of lists) points.forEach((p, i) => {
    const here = at2(at, `${name}[${i}]`)
    if (!Array.isArray(p)) {
      if (!path) throw new Error(`${here} must be [x, y] or [x, y, pressure] for type ${type}. Only a path has points with in and out.`)
      if (p.smooth && !corner(p)) throw new Error(`${here}: give either smooth, or in and out, not both.`)
    } else if (p.length > 2) {
      if (path) throw new Error(`${here} must be [x, y] or {x, y, in, out} for type path, which has no pressure.`)
      if (p[2] < 0 || p[2] > 1) throw new Error(`${here}[2] is the pressure and must be from 0 to 1, not ${p[2]}.`)
    }
  })
  if ((f.subpaths ?? []).reduce((sum, r) => sum + r.length, 0) > MAX_SUBPATH_POINTS) throw new Error(`${at2(at, 'subpaths')} can have ${MAX_SUBPATH_POINTS} points in all.`)
  if (!path || !f.points) return
  if (f.points.length < 2 || f.points.length > MAX_PATH_POINTS) throw new Error(`${at2(at, 'points')} must have 2 to ${MAX_PATH_POINTS} items for type path, not ${f.points.length}.`)
  const { w, h } = boxFromPoints(f.points.flatMap((p) => (Array.isArray(p) ? [{ x: p[0], y: p[1] }] : [p, ...(p.in ? [p.in] : []), ...(p.out ? [p.out] : [])])))
  if (!w && !h) throw new Error(`${at2(at, 'points')} are all at the same place, so nothing would show.`)
}
const checkPlain = (v: string, at: string, none?: boolean) => checkColor(v, at, none)
export function checkColor(v: string, at: string, none = false) {
  if (none && v === 'none') return
  if (/^(inherit|initial|unset|revert|currentcolor)$/i.test(v) || !CSS.supports('color', v)) throw new Error(`${at} is "${v}", which is not a color. Use a form like "#2f5bea"${none ? ', or "none"' : ''}.`)
}

/** Looks up a color given as "$Name". */
export function namedColor(colors: BoardColor[], v: string, at: string): { color: string; ref?: string } {
  if (!v.startsWith('$')) return { color: v }
  const c = colors.find((c) => c.name.toLowerCase() === v.slice(1).trim().toLowerCase())
  if (!c) throw new Error(`${at}: this board has no color named "${v.slice(1)}". ${colors.length ? `It has: ${colors.slice(0, 40).map((c) => c.name).join(', ')}.` : 'change_colors adds one.'}`)
  return { color: c.light, ref: c.id }
}
/** Replaces "$Name" by the color with that name, wherever a color can be. */
export function withColors<F extends Fields>(colors: BoardColor[], f: F, at: string): F {
  const n: Fields = { ...f }, refs: Refs = {}, find = (v: string, field: string) => namedColor(colors, v, at2(at, field))
  for (const [k, slot] of [['fill', 'fill'], ['stroke', 'stroke'], ['text_color', 'color']] as const) {
    const v = f[k]
    if (v === undefined) continue
    const { color, ref } = find(v, k)
    n[k] = color
    if (ref) refs[slot] = ref
  }
  const each = <T extends { color?: string }>(list: T[], field: string) => list.map((x, i) => (x.color === undefined ? x : { ...x, ...find(x.color, `${field}[${i}].color`) }))
  if (f.gradient) n.gradient = { ...f.gradient, stops: each(f.gradient.stops, 'gradient.stops') }
  if (f.effects) n.effects = each(f.effects, 'effects')
  if (f.strokes) n.strokes = each(f.strokes, 'strokes')
  if (f.text_runs) n.text_runs = f.text_runs.map((x, i) => { if (x.text_color === undefined) return x; const { color, ref } = find(x.text_color, `text_runs[${i}].text_color`); return { ...x, text_color: color, ref } })
  return { ...n, refs } as F
}

type Find = (id: string) => El | undefined

/** Joins the closest pair of the allowed positions. An end that is not given stays as it is. */
function connect(line: LineEl, from: End | undefined, to: End | undefined, at: string, find: Find): LineEl {
  const options = (v: End, field: string): { point: Pt; bind?: Bind }[] => {
    if (v.element === undefined) {
      if (v.side !== undefined) throw new Error(`${at2(at, field)}.side needs "element" as well.`)
      if (v.x === undefined || v.y === undefined) throw new Error(`${at2(at, field)} needs either element, or both x and y.`)
      return [{ point: { x: v.x, y: v.y } }]
    }
    const target = find(v.element)
    if (!target) throw new Error(`${at2(at, field)}.element: there is no element with the id or ref "${v.element}".`)
    if (target.type === 'line' || target.type === 'draw') throw new Error(`${at2(at, field)}.element: connectors cannot attach to a ${typeOf(target)}.`)
    return (v.side ? [SIDES[v.side]] : ANCHORS).map(([nx, ny]) => ({ bind: { id: target.id, nx, ny }, point: bindPoint(target, { id: target.id, nx, ny }) }))
  }
  const starts = from ? options(from, 'from') : [{ point: line.a, bind: line.aBind }]
  const ends = to ? options(to, 'to') : [{ point: line.b, bind: line.bBind }]
  let best: LineEl | null = null, least = Infinity
  for (const a of starts) for (const b of ends) {
    const d = Math.hypot(a.point.x - b.point.x, a.point.y - b.point.y)
    if (d > 0 && d < least) { least = d; best = { ...lineWith(line, a.point, b.point), aBind: a.bind, bBind: b.bind } }
  }
  if (!best) throw new Error(`${at}: from and to are the same point.`)
  return best
}

/** A line with its ends, and the corners of an elbow, where its targets have them now. */
function settled(l: LineEl, find: Find): LineEl {
  const targets = [l.aBind, l.bBind].map((b) => b && find(b.id)).filter((t) => t !== undefined)
  return resolveBindings([...targets, l]).at(-1) as LineEl
}
/** Rounded coordinates from `describe` count as the same place, so writing back what was read changes nothing. */
const near = (p?: Pt, q?: Pt) => (p && q ? Math.abs(p.x - q.x) < 0.006 && Math.abs(p.y - q.y) < 0.006 : !p === !q)

function reroute(line: LineEl, f: Fields, at: string, find: Find): LineEl {
  if (!f.from && !f.to && !f.route && !f.bend) return line
  let l = settled(line, find)
  if (f.from || f.to) l = connect(l, f.from, f.to, at, find)
  const now = l.route ?? 'straight', route = f.route ?? (f.bend ? 'curve' : now)
  if (f.bend && route !== 'curve') throw new Error(`${at2(at, 'bend')} needs route "curve", not "${route}".`)
  if (route !== now) l = withRoute(l, route)
  if (f.bend && !near(f.bend, bendPoint(l))) l = lineWith({ ...l, bend: bendTo(l.a, l.b, f.bend) }, l.a, l.b)
  return settled(l, find)
}

function pathFrom(points: Point[], closed: boolean): PathPt[] {
  const corners = points.map((p): PathPt => (Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.x, y: p.y }))
  return points.map((p, i) => (Array.isArray(p) ? corners[i] : p.smooth ? togglePoint(corners, i, closed)[i] : { ...corners[i], ...(p.in ? { in: p.in } : {}), ...(p.out ? { out: p.out } : {}) }))
}
function reshape(e: PathEl, f: Fields): PathEl {
  const closed = f.closed ?? e.closed, was = pathRings(e), now = [f.points ? pathFrom(f.points, closed) : was[0], ...(f.subpaths ? f.subpaths.map((r) => pathFrom(r, closed)) : was.slice(1))]
  const alike = (pts: PathPt[], was: PathPt[]) => pts.length === was.length && pts.every((p, i) => near(p, was[i]) && near(p.in, was[i].in) && near(p.out, was[i].out))
  return closed === e.closed && now.length === was.length && now.every((r, i) => alike(r, was[i])) ? e : fitRings(e, now, closed)
}

const sameStroke = (e: DrawEl, pts: number[][]) =>
  pts.length === e.points.length && e.points.every(([x, y, p], i) => near({ x: e.x + x * e.w, y: e.y + y * e.h }, { x: pts[i][0], y: pts[i][1] }) && Math.abs(p - (pts[i][2] ?? 0.5)) < 0.006)

const faceOf = (e: TextEl) => Object.fromEntries(REFLOWS.map((k) => [k, e[k]])) as Partial<TextEl>
/** Refits an element to its new words as the interface does, but keeps every number the caller gave. */
function reword<E extends Extract<El, { text: string }>>(e: E, next: E, f: Fields): E {
  const restyled = REFLOWS.some((k) => next[k] !== e[k])
  let n = next
  if (n.type === 'text') {
    if (f.width === undefined) {
      const words = n.text !== e.text, old = { ...n, text: e.text, ...faceOf(e as TextEl) } as TextEl, look = { ...faceOf(n), ...(words ? { spans: e.spans } : {}) }
      const styled = restyled ? restyle(old, look) : old
      n = (words ? fitText(styled, { ...styled, text: n.text, spans: n.spans }) : styled) as E & TextEl
    }
    n = refit(n) as typeof n
  } else if (f.height === undefined && (restyled || n.text !== e.text)) n = fitText(e, n)
  return { ...n, ...(f.x !== undefined ? { x: next.x } : {}), ...(f.y !== undefined ? { y: next.y } : {}) }
}

/** A font that is not here would show as another one without anyone noticing. Keeping what an element has is always fine. */
function fontFor(name: string, at: string): string | undefined {
  const font = readFont(name)
  if (!font || !useFonts.getState().system.length) return font
  const known = knownFont(font)
  if (!known) throw new Error(`${at2(at, 'font')}: "${font}" is not available. list_fonts has the names, and change_fonts can add one from Google Fonts or a file.`)
  return known
}

/** Applies checked fields to an element. Text keeps its measured height. */
export function change(e: El, f: Fields, at: string, find: Find): El {
  const type = typeOf(e)
  checkFields(type, f, at)
  const n: Record<string, unknown> = { ...e }
  const put = (key: string, v: unknown) => { if (v !== undefined) n[key] = v }
  if (f.name !== undefined) {
    const name = f.name.trim()
    if (!name && e.type === 'doc') throw new Error(`${at2(at, 'name')} must not be empty for a card.`)
    n[e.type === 'doc' ? 'title' : 'name'] = name || undefined
  }
  put('opacity', f.opacity)
  if (f.locked !== undefined) n.locked = f.locked || undefined
  if (f.hidden !== undefined) n.hidden = f.hidden || undefined
  const weight = f.font_weight ?? (f.bold === undefined ? undefined : f.bold ? BOLD : REGULAR)
  if (weight !== undefined) n.weight = Math.round(weight) === REGULAR ? undefined : Math.round(weight)
  if (f.line_height !== undefined) n.lineHeight = f.line_height === LINE_HEIGHT ? undefined : f.line_height
  if (f.letter_spacing !== undefined) n.letterSpacing = f.letter_spacing || undefined
  if (f.max_lines !== undefined) n.maxLines = f.max_lines || undefined
  if (f.hide_title !== undefined) n.hideTitle = f.hide_title || undefined
  if (f.font !== undefined) n.font = fontFor(f.font, at)
  put('fill', f.fill); put('stroke', f.stroke); put('dash', f.dash); put('cap', f.cap); put('join', f.join); put('radius', f.radius)
  for (const [k, given] of [['fill', f.fill], ['stroke', f.stroke], ['color', f.text_color]] as const) if (given !== undefined) n.refs = colored(n as unknown as El, k, given, f.refs?.[k]).refs
  if (f.clip_content !== undefined) n.clip = f.clip_content || undefined
  if (f.image_fit && f.image_fit !== 'crop') Object.assign(n, { fit: f.image_fit === 'stretch' ? undefined : f.image_fit, crop: undefined })
  if (f.crop) Object.assign(n, { fit: undefined, crop: onPicture({ x: f.crop.x, y: f.crop.y, w: f.crop.width, h: f.crop.height }) })
  if (f.theme) n.theme = f.theme === 'inherit' ? undefined : f.theme
  if (f.radius !== undefined && n.radii) n.radii = undefined
  if (f.corner_radii) n.radii = f.corner_radii as Corners
  if (f.stroke_align) n.strokeAlign = f.stroke_align === 'center' ? undefined : f.stroke_align
  if (f.gradient) n.gradient = { type: f.gradient.type ?? 'linear', angle: f.gradient.angle ?? 180, stops: f.gradient.stops.toSorted((a, b) => a.at - b.at) }
  else if (f.fill !== undefined && n.gradient) n.gradient = undefined
  if (f.stroke_width !== undefined && n.strokeWidths) n.strokeWidths = undefined
  if (f.strokes) n.strokes = f.strokes.length ? f.strokes.map((s): Stroke => ({ color: s.color, ...(s.ref ? { ref: s.ref } : {}), width: s.width, dash: s.dash ?? 'solid', align: s.align === 'inside' || s.align === 'outside' ? s.align : undefined })) : undefined
  if (f.blend) n.blend = f.blend === 'normal' ? undefined : f.blend
  if (f.effects) n.effects = f.effects.length ? f.effects.map((v): Effect => {
    const type = v.type.replace('_', '-') as Effect['type'], blur = v.blur ?? (type === 'background-blur' ? 16 : 8)
    return type === 'layer-blur' || type === 'background-blur' ? { type, blur } : { type, x: v.x ?? 0, y: v.y ?? 4, blur, spread: v.spread ?? 0, color: v.color ?? '#000000', opacity: v.opacity ?? 0.25, ...(v.ref ? { ref: v.ref } : {}) }
  }) : undefined
  const words = f.text_runs ? f.text_runs.map((r) => r.text).join('') : f.text
  if (f.text_runs) {
    let at = 0
    const spans = f.text_runs.flatMap((r): Span[] => {
      const from = at, look = { ...(r.font_weight ? { weight: Math.round(r.font_weight) } : {}), ...(r.text_color ? { color: r.text_color, ...(r.ref ? { ref: r.ref } : {}) } : {}), ...(r.underline ? { underline: true as const } : {}), ...(r.strikethrough ? { strike: true as const } : {}) }
      return (at += r.text.length) > from && Object.keys(look).length ? [{ from, to: at, ...look }] : []
    })
    n.spans = spans.length ? spans : undefined
  } else if (f.text !== undefined && 'text' in e && e.spans) n.spans = shiftSpans(e.spans, e.text, f.text)
  put('text', words); put('fontSize', f.font_size); put('color', f.text_color); put('align', f.text_align)
  put('content', f.content); put('src', f.src)
  if (f.stroke_width !== undefined) n.strokeWidth = e.type === 'shape' || e.type === 'frame' || (e.type === 'path' && (f.closed ?? e.closed)) ? f.stroke_width : Math.max(THINNEST, f.stroke_width)
  if (f.stroke_widths) Object.assign(n, { strokeWidths: f.stroke_widths, strokeWidth: Math.max(...f.stroke_widths) })
  if (e.type === 'path') { const { x, y, w, h, points, subpaths, closed } = reshape(e, f); Object.assign(n, { x, y, w, h, points, closed, ...(subpaths || e.subpaths ? { subpaths } : {}) }) }
  else if (f.points && !(e.type === 'draw' && sameStroke(e, f.points as number[][]))) {
    const all = f.points as number[][], b = boxFromPoints(all.map(([x, y]) => ({ x, y }))), w = Math.max(b.w, 0.01), h = Math.max(b.h, 0.01)
    Object.assign(n, { x: b.x, y: b.y, w, h, points: all.map(([x, y, p = 0.5]) => [(x - b.x) / w, (y - b.y) / h, p]) })
  }
  // Numbers are read rounded. Writing one back must not move anything by the part that was lost.
  const measure = (key: string, v: unknown) => { if (v !== undefined && r(n[key] as number) !== v) n[key] = v }
  measure('x', f.x); measure('y', f.y); measure('w', f.width); measure('h', f.height)
  if (f.rotation !== undefined) measure('rotation', ((f.rotation % 360) + 360) % 360)
  putLinks(n, e, f, at, find)
  if (f.arrows) { n.startArrow = f.arrows === 'start' || f.arrows === 'both'; n.endArrow = f.arrows === 'end' || f.arrows === 'both' }
  let next = n as unknown as El
  if (f.flip !== undefined) for (const [axis, key, way] of [['x', 'flipX', 'horizontal'], ['y', 'flipY', 'vertical']] as const) {
    // Asking the board's own flip leaves out the axes on which a shape is symmetric.
    if (!!n[key] !== (f.flip === way || f.flip === 'both')) n[key] = (flip([{ ...next, rotation: 0 } as El], new Set([e.id]), axis, center(next)[axis])[0] as ShapeEl)[key]
  }
  if (next.type === 'text' && words !== undefined && !next.text.trim()) throw new Error(`${at2(at, 'text')} must not be empty, because nothing would show. Use delete_elements to remove a text.`)
  if (next.type === 'line') next = reroute(next, f, at, find)
  else if ('text' in next && 'text' in e && (REFLOWS.some((k) => (next as TextEl)[k] !== (e as TextEl)[k]) || [words, f.width, f.height].some((v) => v !== undefined))) next = reword(e, next as typeof e, f)
  return same(e, next) ? e : next
}
/** An unchanged element must keep its identity, or it would cost an undo step that does nothing. */
export const same = (a: El, b: El) => {
  const p = a as unknown as Record<string, unknown>, q = b as unknown as Record<string, unknown>
  return [...new Set([...Object.keys(p), ...Object.keys(q)])].every((k) => p[k] === q[k] || (typeof p[k] === 'object' && JSON.stringify(p[k]) === JSON.stringify(q[k])))
}

/** The least height at which the text fits where the element shows it, padding included. Null for elements whose size does not depend on text. */
function textRoom(e: El): number | null {
  if ((e.type !== 'shape' && e.type !== 'sticky') || !e.text) return null
  const need = Math.ceil(textBox(e).height) + TEXT_PAD * 2
  let h = need
  // The lid of a cylinder and the tail of a speech bubble take their share of any height that is added.
  if (e.type === 'shape') for (let short; (short = need - textArea(e.shape, e.w, h).h) > 0.01;) h = Math.ceil(h + short)
  return h
}
/**
 * How much higher a new shape gets than its text area needs, because its outline is narrow towards some corners.
 * Roughly one over the share of that area where the outline is at least 60% as wide. Where `textArea` already leaves those parts out, it is 1.
 */
const SPARE: Record<ShapeKind, number> = {
  rect: 1, ellipse: 1.4, diamond: 2, triangle: 2, star: 2.5, 'right-triangle': 1, pentagon: 1.3, hexagon: 1.25, octagon: 1.25, parallelogram: 1, trapezoid: 1,
  cylinder: 1, cloud: 1.4, 'speech-bubble': 1, heart: 1.4, cross: 3, 'block-arrow': 2
}

export interface Loaded { src?: string; size?: { w: number; h: number }; content?: string; name?: string }

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp' }

/** Fetches what an element needs from disk, before anything on the board changes. */
export async function load(type: string, f: Fields, at: string): Promise<Loaded> {
  checkFields(type, f, at)
  if (type === 'image') {
    let src = f.src
    if (f.path !== undefined) {
      const mime = IMAGE_TYPES[f.path.toLowerCase().split('.').pop()!]
      if (!mime) throw new Error(`${at2(at, 'path')} must be a ${Object.keys(IMAGE_TYPES).join(', ')} file.`)
      src = `data:${mime};base64,${base64(await window.api.mcpReadFile(f.path))}`
    }
    if (src === undefined) return {}
    // `decode` can wait for a repaint that never comes while the window is hidden; loading does not.
    const img = new Image()
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error(`${at2(at, f.path === undefined ? 'src' : 'path')} is not an image this app can read.`)); img.src = src })
    return { src, size: { w: img.naturalWidth || 300, h: img.naturalHeight || 300 } }
  }
  if (f.path === undefined) return {}
  const file = await window.api.mcpOpenPath(f.path)
  if (file.kind !== type) throw new Error(`${at2(at, 'path')} must be a file of kind ${type}, not ${file.kind}.`)
  return { content: file.content, name: file.name }
}

/** A new element with the same defaults as the toolbar, then the given fields. */
export function build(f: NewElement, got: Loaded, style: Style, at: string, find: Find): El {
  const base = { id: uid(), x: 0, y: 0, w: 0, h: 0, rotation: 0, opacity: 1 }
  const words = { text: '', fontSize: 16, color: '#1f2430' }
  const need = (k: 'text' | 'points' | 'from' | 'to') => { if (f[k] === undefined && !(k === 'text' && f.text_runs)) throw new Error(`${at2(at, k)} is required for type ${f.type}.`) }
  if ((f.x === undefined) !== (f.y === undefined)) throw new Error(`${at}: give both x and y, or neither to have the element placed for you.`)
  const { path: _, ...given } = f
  const fields: Fields = { ...given, ...(got.src ? { src: got.src } : {}), ...(got.content !== undefined ? { content: got.content } : {}) }
  let el: El
  switch (f.type) {
    case 'sticky': el = { ...base, ...words, type: 'sticky', fill: '#ffe58a', align: 'left', w: 180, h: 180 }; break
    case 'text': need('text'); el = { ...base, ...words, type: 'text', fontSize: 20, align: 'left' }; break
    case 'frame': el = { ...base, type: 'frame', fill: '#ffffff', ...FRAME_LINE, w: 640, h: 420 }; break
    case 'path': need('points'); el = { ...base, ...penStyle(style), type: 'path', points: [], closed: false }; break
    case 'drawing': need('points'); el = { ...base, type: 'draw', points: [], stroke: style.stroke, strokeWidth: Math.max(1, style.strokeWidth) * 1.5, opacity: style.opacity }; break
    case 'line': case 'arrow':
      need('from'); need('to')
      el = { ...base, type: 'line', a: base, b: base, stroke: style.stroke, strokeWidth: style.strokeWidth || 2, dash: style.dash, opacity: style.opacity, startArrow: false, endArrow: f.type === 'arrow' }
      break
    case 'image': {
      if (!got.size) throw new Error(`${at} needs src or path for type image.`)
      const { w, h } = got.size, k = f.width ? f.width / w : f.height ? f.height / h : Math.min(1, 800 / Math.max(w, h))
      el = { ...base, type: 'image', src: '', w: Math.max(1, w * k), h: Math.max(1, h * k) }
      break
    }
    case 'markdown': case 'html': el = makeDoc(f.type, base, got.name); break
    default: el = { ...base, ...style, ...words, type: 'shape', shape: SHAPE_OF[f.type], radius: f.type === 'rectangle' ? 6 : 0, align: 'center', w: 140, h: 100 }
  }
  el = change(el, fields, at, find)
  if (el.type === 'image' && f.image_fit === 'crop' && !f.crop && got.size) el = { ...el, crop: cropFor(el, got.size) }
  const room = f.height === undefined ? textRoom(el) : null
  return room ? { ...el, h: Math.max(el.h, Math.ceil(room * (el.type === 'shape' ? SPARE[el.shape] : 1))) } : el
}

const r = (v: number) => Math.round(v * 100) / 100, share = (v: number) => Math.round(v * 1e5) / 1e5
export const roundBox = (b: Box) => ({ x: r(b.x), y: r(b.y), width: r(b.w), height: r(b.h) })

/** Where an element ended up, and whether its text still fits, which a caller without a screen cannot see. */
export function placed(e: El) {
  const room = textRoom(e)
  return { id: e.id, type: typeOf(e), ...roundBox(e), ...(room && room > e.h + 1 ? { text_needs_height: room } : {}) }
}

const PREVIEW = 160, FULL = 20_000, MANY = 500
const clip = (s: string, max: number) => (s.length > max ? `${cut(s, 0, max)}…` : s)

/** An element in the fields that create and update accept. The summary leaves out styling and long content; an element read `alone` has every point. */
export function describe(e: El, z: number, full: boolean, alone = false, colors: BoardColor[] = []): Record<string, unknown> {
  const name = (color: string, ref?: string) => { const c = ref && colors.find((c) => c.id === ref); return c ? `$${c.name}` : color }
  const named = <T extends { color: string; ref?: string }>({ ref, ...x }: T) => ({ ...x, color: name(x.color, ref) })
  const point = (p: Pt, b?: Bind) => {
    const side = b && Object.keys(SIDES).find((k) => SIDES[k][0] === b.nx && SIDES[k][1] === b.ny)
    return { ...(b ? { element: b.id, ...(side ? { side } : {}) } : {}), x: r(p.x), y: r(p.y) }
  }
  const out: Record<string, unknown> = { ...placed(e), z, name: e.type === 'doc' ? e.title : e.name, folder: e.groupId, rotation: e.rotation ? r(e.rotation) : undefined, locked: e.locked, hidden: e.hidden, mask: e.mask, ...describeLinks(e) }
  if ('text' in e && e.text) out.text = full ? e.text : clip(e.text, PREVIEW)
  if ('text' in e && e.spans && full) {
    out.text_runs = pieces(e.text, e.spans).map(({ from, to, look: l }) => ({ text: e.text.slice(from, to), ...(l.weight ? { font_weight: l.weight } : {}), ...(l.color ? { text_color: name(l.color, l.ref) } : {}), ...(l.underline ? { underline: true } : {}), ...(l.strike ? { strikethrough: true } : {}) }))
  }
  if (e.type === 'line') Object.assign(out, { from: point(e.a, e.aBind), to: point(e.b, e.bBind), arrows: e.startArrow ? (e.endArrow ? 'both' : 'start') : e.endArrow ? 'end' : 'none', ...(e.route || full ? { route: e.route ?? 'straight' } : {}), ...(e.route === 'curve' ? { bend: point(bendPoint(e)) } : {}) })
  if (e.type === 'path') out.closed = e.closed
  if (e.type === 'doc') Object.assign(out, { content: clip(e.content, full ? FULL : PREVIEW), content_characters: e.content.length })
  if (full) {
    out.opacity = e.opacity
    if ('fontSize' in e) Object.assign(out, { font_size: e.fontSize, text_color: name(e.color, e.refs?.color), text_align: e.align, bold: isBold(e), font_weight: weightOf(e), line_height: e.lineHeight ?? LINE_HEIGHT, letter_spacing: e.letterSpacing ?? 0, ...(e.maxLines ? { max_lines: e.maxLines } : {}), ...(e.font ? { font: e.font } : {}) })
    if (e.type === 'frame') Object.assign(out, { theme: e.theme, clip_content: e.clip, hide_title: e.hideTitle })
    if (e.type === 'image') Object.assign(out, { image_fit: fitOf(e), crop: e.crop && { x: share(e.crop.x), y: share(e.crop.y), width: share(e.crop.w), height: share(e.crop.h) } })
    if ('fill' in e) out.fill = name(e.fill, e.refs?.fill)
    if ('stroke' in e) Object.assign(out, { stroke: name(e.stroke, e.refs?.stroke), stroke_width: e.strokeWidth })
    if ('dash' in e) out.dash = e.dash
    if (e.type === 'path' || e.type === 'line') Object.assign(out, { cap: e.cap, join: e.join })
    if ('radii' in e && e.radii) out.corner_radii = e.radii
    else if (typeOf(e) === 'rectangle' || ('radius' in e && e.radius)) out.radius = (e as ShapeEl).radius
    if ('gradient' in e) out.gradient = e.gradient && { ...e.gradient, stops: e.gradient.stops.map(named) }
    if (e.type === 'shape' || e.type === 'frame' || (e.type === 'path' && e.closed)) {
      out.stroke_align = e.strokeAlign ?? 'center'
      out.strokes = e.strokes?.map((s) => ({ ...named(s), align: s.align ?? 'center' }))
      if ('strokeWidths' in e) out.stroke_widths = e.strokeWidths
    }
    out.effects = e.effects?.map((v) => ({ ...('color' in v ? named(v) : v), type: v.type.replace('-', '_') }))
    out.blend = e.blend
    if (e.type === 'shape' || e.type === 'image') out.flip = e.flipX ? (e.flipY ? 'both' : 'horizontal') : e.flipY ? 'vertical' : 'none'
    if (e.type === 'path') {
      // Leaving out points would change a path, so a long one comes whole or not at all.
      const total = [e.points, ...(e.subpaths ?? [])].reduce((sum, r) => sum + r.length, 0)
      if (alone || total <= MANY) {
        const [points, ...more] = pathRings(e).map((r) => r.map((p) => ({ ...point(p), ...(p.in ? { in: point(p.in) } : {}), ...(p.out ? { out: point(p.out) } : {}) })))
        Object.assign(out, { points, ...(more.length ? { subpaths: more } : {}) })
      } else out.points_total = total
    }
    if (e.type === 'draw') {
      // Whole strokes can hold tens of thousands of points; a thinned one still shows the path.
      const step = Math.ceil(e.points.length / (alone ? 10_000 : MANY))
      out.points = e.points.filter((_, i) => i % step === 0).map(([x, y, p]) => [r(e.x + x * e.w), r(e.y + y * e.h), r(p)])
      if (step > 1) out.points_total = e.points.length
    }
    if (e.type === 'image') Object.assign(out, { ...(e.src.length <= FULL ? { src: e.src } : {}), image_type: /^data:([^;,]+)/.exec(e.src)?.[1], image_bytes: Math.round((e.src.length - e.src.indexOf(',')) * 0.75) })
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined))
}

export interface Snap { to: 'objects' | 'grid' | 'both'; distance?: number }
export const SNAP = object({
  to: choice('objects: edges, centres and equal gaps of nearby elements. grid: multiples of 20.', ['objects', 'grid', 'both']),
  distance: number('Furthest to move to reach another element. Default 8.', 0, 200)
}, ['to'], 'Nudge the result into alignment, as when dragging. Everything placed or moved by the call keeps its arrangement. The reply says what it snapped to.')

/** People only snap to what is on screen; this is the same idea for a caller without one. */
const NEARBY = 1000

/** Finds the nudge for a box and names the elements it lines up with. */
export function snapTo(board: Board, box: Box, moving: Set<string>, snap: Snap) {
  const others = board.get().elements.filter((e) => !e.hidden && e.type !== 'line' && !moving.has(e.id)).map((e) => ({ id: e.id, box: bounds(e) }))
    .filter(({ box: b }) => b.x < box.x + box.w + NEARBY && b.x + b.w > box.x - NEARBY && b.y < box.y + box.h + NEARBY && b.y + b.h > box.y - NEARBY)
  const s = snapMove(box, others.map((o) => o.box), { threshold: snap.distance ?? 8, objects: snap.to !== 'grid', grid: snap.to !== 'objects' })
  const near = (p: number, q: number) => Math.abs(p - q) < 0.01
  const to: Record<string, unknown>[] = s.guides.map((g) => {
    if (g.type === 'gap') return { axis: g.axis, kind: 'equal gap', size: r(g.to - g.from), from: r(g.from), to: r(g.to) }
    const lo = (b: Box) => b[g.axis], size = (b: Box) => (g.axis === 'x' ? b.w : b.h)
    return { axis: g.axis, kind: 'aligned', at: r(g.at), elements: others.filter(({ box: b }) => [0, 0.5, 1].some((k) => near(lo(b) + size(b) * k, g.at))).map((o) => o.id).slice(0, 10) }
  })
  if (snap.to !== 'objects') for (const axis of ['x', 'y'] as const) {
    const v = box[axis] + (axis === 'x' ? s.dx : s.dy)
    if (!s.guides.some((g) => g.axis === axis) && near(v, Math.round(v / GRID) * GRID)) to.push({ axis, kind: 'grid', at: r(v) })
  }
  return { dx: s.dx, dy: s.dy, report: { moved_by: { x: r(s.dx), y: r(s.dy) }, to } }
}
