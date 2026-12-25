import type { Board } from './board'
import { combine, ringArea, ringPoints, ringsOf, TOO_MUCH, type BooleanOp, type Rings } from './boolean'
import { ANCHORS, bindPoint, center, distToSegment, fitRings, outlines, rotate } from './geometry'
import { MAX_ELEMENTS, MAX_PATH_POINTS, MAX_SUBPATH_POINTS, MAX_SUBPATHS, uid, type Bind, type El, type LineEl, type PathEl, type ShapeEl, type TextEl } from './model'
import { shapePath } from './pen'
import { textBox, textHeight } from './svg'

/** Making one path out of several shapes. The geometry is in boolean.ts. */
export type Combine = BooleanOp | 'flatten'
type Area = ShapeEl | PathEl

const isArea = (e: El): e is Area => e.type === 'shape' || (e.type === 'path' && e.closed)
/** The shapes among selected elements, bottom to top, or none when anything else is selected with them. Parts of an instance keep the outline of the main component. */
export function areasIn(selected: El[]): Area[] {
  const free = selected.filter((e) => !e.locked && !e.hidden)
  return free.every((e) => isArea(e) && !e.source) ? (free as Area[]) : []
}
/** Whether flattening would change anything: several become one, a shape a path, and rounded corners points. */
export const canFlatten = (areas: Area[]) => areas.length > 1 || (areas.length === 1 && (areas[0].type === 'shape' || !!areas[0].radius))

/** Whether the menu should offer it. For a single shape without rounded corners, editing its points does the same. */
export const offersFlatten = (areas: Area[]) => areas.length > 1 || (areas.length === 1 && !!(areas[0].radius || ('radii' in areas[0] && areas[0].radii)))

/** The text of a shape as an element of its own, in the same place. */
export function textOn(e: ShapeEl): TextEl {
  const { text, fontSize, color, align, weight, lineHeight, letterSpacing, maxLines, spans, font, rotation, opacity, hidden, groupId, refs } = e, t = textBox(e), h = textHeight(text, t.w, e)
  const c = rotate({ x: e.x + t.x + t.w / 2, y: e.y + t.y + h / 2 }, center(e), rotation)
  return { id: uid(), type: 'text', text, fontSize, color, align, weight, lineHeight, letterSpacing, maxLines, spans, font, rotation, opacity, hidden, groupId, refs: refs?.color ? { color: refs.color } : undefined, x: c.x - t.w / 2, y: c.y - h / 2, w: t.w, h }
}

/** The lowest shape as an empty path in the same box, with its paint. */
function carrier(e: Area): PathEl {
  if (e.type === 'path') return { ...e, radius: undefined }
  const { radius: _radius, ...path } = shapePath(e), g = path.gradient, turn = g && (e.flipX ? -g.angle : g.angle), angle = turn && (e.flipY ? 180 - turn : turn)
  // A path cannot be mirrored as a whole, so its gradient is.
  return { ...path, x: e.x, y: e.y, w: e.w, h: e.h, ...(g && (e.flipX || e.flipY) ? { gradient: { ...g, angle: angle! % 360 } } : {}) }
}

/** All outlines side by side, each going the same way round, so that none cuts a hole into another. */
function sideBySide(areas: Area[], covers: Rings[]): Rings {
  if (areas.length === 1) return covers[0].filter((r) => r.length > 1)
  // Shapes never cross themselves; paths may, and then part of them runs backwards.
  return covers.flatMap((rings, i) => (areas[i].type === 'path' || ringArea(rings[0]) < 0 ? combine('union', [rings]) : rings)).filter((r) => r.length > 1).sort((p, q) => Math.abs(ringArea(q)) - Math.abs(ringArea(p)))
}

/** Hangs a connector on the new path: in the same place if the outline still passes there, else on the closest side. */
function rebind(b: Bind, was: El, to: PathEl): Bind {
  const p = bindPoint(was, b), q = rotate(p, center(to), -to.rotation), at = { x: q.x - to.x, y: q.y - to.y }
  if (outlines(to).some((r) => r.some((s, i) => i > 0 && distToSegment(at, r[i - 1], s) < 0.5))) return { id: to.id, nx: at.x / to.w, ny: at.y / to.h }
  const side = ANCHORS.map(([nx, ny]) => { const s = bindPoint(to, { id: to.id, nx, ny }); return { nx, ny, d: Math.hypot(s.x - p.x, s.y - p.y) } }).reduce((best, s) => (s.d < best.d ? s : best))
  return { id: to.id, nx: side.nx, ny: side.ny }
}

/**
 * Turns the selected shapes into one path, which takes the place, paint and effects of the lowest. Words on them stay as
 * text elements. One undo step. Throws, without changing anything, when there is nothing to combine or nothing left.
 */
export function combineSelected(board: Board, op: Combine): { id: string; texts: string[] } {
  const areas = areasIn(board.selected()), [low, ...others] = areas
  if (op === 'flatten' ? !low : !others.length) throw new Error(op === 'flatten' ? 'Select a shape or closed path to flatten.' : 'Select two or more shapes or closed paths, and nothing else.')
  if (op === 'flatten' && !canFlatten(areas)) throw new Error('This already is a plain path.')
  const covers = areas.map((e) => ringsOf(e, low)), rings = op === 'flatten' ? sideBySide(areas, covers) : combine(op, covers)
  if (!rings.length) throw new Error('Nothing would be left of these shapes.')
  const [first, ...more] = rings
  if (first.length > MAX_PATH_POINTS || more.length > MAX_SUBPATHS || more.some((r) => r.length > MAX_PATH_POINTS) || more.reduce((sum, r) => sum + r.length, 0) > MAX_SUBPATH_POINTS) throw new Error(TOO_MUCH)
  const path = fitRings(carrier(low), rings.map(ringPoints), true)

  const gone = new Map(areas.map((e): [string, El] => [e.id, e])), texts = new Map(areas.flatMap((e): [string, TextEl][] => (e.type === 'shape' && e.text.trim() && !e.mask ? [[e.id, textOn(e)]] : [])))
  const { elements } = board.get()
  if (elements.length - areas.length + 1 + texts.size > MAX_ELEMENTS) throw new Error(`A board can hold ${MAX_ELEMENTS} elements.`)
  const hung = (b?: Bind) => (b && b.id !== low.id && gone.has(b.id) ? rebind(b, gone.get(b.id)!, path) : b)
  board.commit((els) => els.flatMap((e): El[] => {
    if (gone.has(e.id)) { const t = texts.get(e.id); return [...(e.id === low.id ? [path] : []), ...(t ? [t] : [])] }
    return e.type === 'line' && [e.aBind, e.bBind].some((b) => b && gone.has(b.id)) ? [{ ...e, aBind: hung(e.aBind), bBind: hung(e.bBind) } satisfies LineEl] : [e]
  }))
  const made = [...texts.values()].map((t) => t.id)
  board.set({ selection: [low.id, ...made], editing: null })
  return { id: low.id, texts: made }
}
