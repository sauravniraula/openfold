import type { El, Group } from './model'

/** What auto layout and components add to a board file, and how it is read from files nobody checked. */

export interface Layers { elements: El[]; groups: Group[] }

export const DIRECTIONS = ['horizontal', 'vertical'] as const
export const ALIGNS = ['start', 'center', 'end'] as const
export const DISTRIBUTIONS = ['start', 'center', 'end', 'space-between'] as const
export const SIZINGS = ['fixed', 'hug'] as const

/** How a frame arranges its children. They are the elements whose `frameId` names it, in stacking order. */
export interface AutoLayout {
  direction: (typeof DIRECTIONS)[number]
  gap: number
  /** Top, right, bottom, left. */
  padding: [number, number, number, number]
  /** Across the direction. */
  align: (typeof ALIGNS)[number]
  /** Along the direction. `space-between` replaces the gap by whatever fills the frame. */
  distribute: (typeof DISTRIBUTIONS)[number]
  width: (typeof SIZINGS)[number]
  height: (typeof SIZINGS)[number]
}
/** Larger gaps and paddings are of no use, and could add up to numbers a file cannot store. */
export const MAX_SPACE = 10_000
export const NEW_LAYOUT: AutoLayout = { direction: 'vertical', gap: 10, padding: [16, 16, 16, 16], align: 'start', distribute: 'start', width: 'hug', height: 'hug' }

const oneOf = <T extends string>(v: unknown, all: readonly T[], or: T): T => (all.includes(v as T) ? (v as T) : or)
const space = (v: unknown, or: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(MAX_SPACE, v)) : or)

export function readLayout(v: unknown): AutoLayout | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const o = v as Record<string, unknown>, pad = Array.isArray(o.padding) && o.padding.length === 4 ? o.padding : Array(4).fill(o.padding)
  return {
    direction: oneOf(o.direction, DIRECTIONS, 'vertical'), gap: space(o.gap, 0), padding: pad.map((p) => space(p, 0)) as AutoLayout['padding'],
    align: oneOf(o.align, ALIGNS, 'start'), distribute: oneOf(o.distribute, DISTRIBUTIONS, 'start'), width: oneOf(o.width, SIZINGS, 'fixed'), height: oneOf(o.height, SIZINGS, 'fixed')
  }
}

/**
 * What a part of an instance can have of its own: how it looks and what it says. Its place, size and outline always follow the
 * main component, except that an auto layout frame that holds all of the component can have a size of its own.
 */
export const OVERRIDABLE = [
  'name', 'opacity', 'effects', 'blend', 'hidden', 'text', 'spans', 'fontSize', 'color', 'align', 'weight', 'lineHeight', 'letterSpacing', 'font', 'fill', 'gradient', 'stroke', 'strokeWidth', 'strokeWidths', 'strokeAlign', 'dash', 'cap', 'join', 'strokes',
  'radius', 'radii', 'startArrow', 'endArrow', 'title', 'content', 'src', 'fit', 'crop', 'theme', 'clip', 'maxLines', 'hideTitle', 'w', 'h'
] as const
export type Override = (typeof OVERRIDABLE)[number]
export function readOverrides(v: unknown): Override[] | undefined {
  const all = Array.isArray(v) ? OVERRIDABLE.filter((k) => v.includes(k) || (k === 'weight' && v.includes('bold'))) : []
  return all.length ? all : undefined
}

/** Whether a board uses any of this. Everything else can then be skipped. */
export const isLinked = ({ elements, groups }: Layers) =>
  groups.some((g) => g.component || g.instance) || elements.some((e) => e.frameId || (e.type === 'frame' && e.layout))

/** Equal by value. Numbers may differ by what rounding leaves, and a field that is undefined counts as missing. */
export function alike(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false
  const p = a as Record<string, unknown>, q = b as Record<string, unknown>
  for (const k in p) if (!alike(p[k], q[k])) return false
  for (const k in q) if (!(k in p) && q[k] !== undefined) return false
  return true
}
