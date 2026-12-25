import { ArrowBigRight, ArrowUpRight, Circle, Cloud, Cylinder, Diamond, Heart, Hexagon, MessageSquare, Octagon, Parallelogram, Pentagon, PenTool, Slash, Spline, Square, Squircle, Star, Triangle, TriangleRight } from 'lucide-react'
import type { ShapeKind } from './model'

type Icon = React.ComponentType<{ size?: number; className?: string }>
/** For what Lucide has no icon, drawn on the same grid with the same pen. */
const drawn = (d: string): Icon => ({ size = 24, className = '' }) => (
  <svg className={`lucide ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>
)

/** Used by the toolbar and the layer list, so an element looks the same in both. */
export const SHAPE_ICONS: Record<ShapeKind | 'round-rect', Icon> = {
  rect: Square, 'round-rect': Squircle, ellipse: Circle, diamond: Diamond, triangle: Triangle, 'right-triangle': TriangleRight, star: Star, pentagon: Pentagon, hexagon: Hexagon, octagon: Octagon,
  parallelogram: Parallelogram, trapezoid: drawn('M7 5h10l4 14H3Z'), cylinder: Cylinder, cloud: Cloud, 'speech-bubble': MessageSquare, heart: Heart,
  cross: drawn('M9 3h6v6h6v6h-6v6H9v-6H3V9h6Z'), 'block-arrow': ArrowBigRight
}
/** A shape that shows what is within it. */
export const MASK_ICON = drawn('M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10ZM3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3')
export const LINE_ICONS = { line: Slash, arrow: ArrowUpRight, curve: Spline, elbow: drawn('M4 6h8v12h8'), path: PenTool }
