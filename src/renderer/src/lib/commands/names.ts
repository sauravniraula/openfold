import { SHAPES, type El, type ShapeKind } from '../../canvas/model'

/** What a client calls the kinds of elements. */

export const SHAPE_OF: Record<string, ShapeKind> = Object.fromEntries(SHAPES.map((s) => [s === 'rect' ? 'rectangle' : s, s]))
const NAME_OF = Object.fromEntries(Object.entries(SHAPE_OF).map(([name, shape]) => [shape, name]))

export function typeOf(e: El): string {
  if (e.type === 'shape') return NAME_OF[e.shape]
  if (e.type === 'draw') return 'drawing'
  if (e.type === 'doc') return e.kind
  if (e.type === 'line') return e.startArrow || e.endArrow ? 'arrow' : 'line'
  return e.type
}
