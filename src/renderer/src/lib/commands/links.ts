import type { Board } from '../../canvas/board'
import { canHold, instanceAt, sizedFrame } from '../../canvas/components'
import { FILL, withSizing } from '../../canvas/layout'
import { ALIGNS, DIRECTIONS, DISTRIBUTIONS, MAX_SPACE, NEW_LAYOUT, SIZINGS, type AutoLayout, type Override } from '../../canvas/links'
import type { El, Group } from '../../canvas/model'
import { variantName, variantsOf } from '../../canvas/variants'
import { acting, idList, tracked } from './context'
import { choice, flag, number, object, text, type Schema } from './schema'

/** Auto layout and components in the fields and actions a client uses. */

export interface LayoutFields extends Partial<Omit<AutoLayout, 'padding'>> { padding?: number | number[] }
export interface LinkFields { layout?: LayoutFields | null; in_frame?: string; fill_width?: boolean; fill_height?: boolean }

const settings = object({
  direction: choice('Which way the children follow each other. vertical when new.', DIRECTIONS), gap: number('Space between children, 10 when new.', 0, MAX_SPACE),
  padding: { type: ['number', 'array'], description: 'Space inside the edges, 16 when new: one number, or [top, right, bottom, left].', minimum: 0, maximum: MAX_SPACE, items: number('Padding.', 0, MAX_SPACE), minItems: 4, maxItems: 4 },
  align: choice('Placement across the direction.', ALIGNS), distribute: choice('Placement along the direction. space-between ignores gap and spreads the children over the frame.', DISTRIBUTIONS),
  width: choice('hug makes the frame as wide as its content. fixed keeps its width. Giving the frame a width sets fixed.', SIZINGS), height: choice('The same for the height.', SIZINGS)
})
export const LINK_FIELDS: Record<string, Schema> = {
  layout: { ...settings, type: ['object', 'null'], description: 'Auto layout of a frame: it arranges its children in a row or column, in layer order from bottom to top, and again after every change. Settings you leave out stay as they are. What is on the frame becomes its children. Elements join when created on or moved onto it, take the place they were moved to, and leave when moved off it. null turns it off.' },
  in_frame: text('Id (or ref) of a frame with layout to put the element in, after its other children. It needs no x and y then. To change the order, use edit_layers with move.'),
  fill_width: flag('For an element in a frame with layout: it is as wide as the frame has room, or shares what is left of a row with the others that fill it. No effect along a row that hugs its content. Text wraps to it. Giving the element a width, or false, ends it. Not for curved lines and elements turned differently from the frame.'),
  fill_height: flag('The same for the height. Not for text, whose height is always measured.')
}

const FIELD_NAMES: Partial<Record<Override, string>> = { fontSize: 'font_size', color: 'text_color', align: 'text_align', weight: 'font_weight', lineHeight: 'line_height', letterSpacing: 'letter_spacing', spans: 'text_runs', fit: 'image_fit', clip: 'clip_content', strokeWidth: 'stroke_width', strokeAlign: 'stroke_align', strokeWidths: 'stroke_widths', radii: 'corner_radii', startArrow: 'arrows', endArrow: 'arrows', title: 'name', maxLines: 'max_lines', hideTitle: 'hide_title', w: 'width', h: 'height' }

/** Applies the fields to a changed copy of an element. */
export function putLinks(n: Record<string, unknown>, e: El, f: LinkFields & { width?: number; height?: number }, at: string, find: (id: string) => El | undefined) {
  if (f.layout === null) n.layout = undefined
  else if (f.layout) {
    const { padding, ...rest } = f.layout, now = e.type === 'frame' ? e.layout : undefined
    // A new element has no size of its own yet, so its frame hugs unless a size is given. One on the board keeps its size.
    const sizing = (k: 'width' | 'height') => (f[k] !== undefined || find(e.id) ? 'fixed' : 'hug')
    n.layout = {
      ...(now ?? { ...NEW_LAYOUT, width: sizing('width'), height: sizing('height') }), ...(f.width !== undefined ? { width: 'fixed' } : {}), ...(f.height !== undefined ? { height: 'fixed' } : {}), ...rest,
      ...(padding !== undefined ? { padding: typeof padding === 'number' ? [padding, padding, padding, padding] : padding } : {})
    }
  }
  if (f.in_frame !== undefined) {
    const frame = find(f.in_frame), field = at ? `${at}.in_frame` : 'in_frame'
    if (!frame) throw new Error(`${field}: there is no element with the id or ref "${f.in_frame}".`)
    if (frame.type !== 'frame' || !frame.layout) throw new Error(`${field}: "${f.in_frame}" is not a frame with layout. Set its layout first, or place the element with x and y.`)
    if (frame.source) throw new Error(`${field}: "${f.in_frame}" is part of an instance, which only has what its main component has.`)
    if (frame.id !== e.frameId) Object.assign(n, { frameId: frame.id, groupId: frame.groupId })
  }
  for (const [k, side] of [['fill_width', 'w'], ['fill_height', 'h']] as const) {
    // A new element can still land on a frame.
    if (f[k] && !n.frameId && find(e.id)) throw new Error(`${at ? `${at}.` : ''}${k}: "${e.id}" is not in a frame with layout. Put it in one with in_frame.`)
    if (f[k]) Object.assign(n, withSizing(n as unknown as El, side, 'fill'))
    else if (n[FILL[side]] && (f[k] === false || n[side] !== e[side])) Object.assign(n, withSizing(n as unknown as El, side, 'fixed'))
  }
}

export const describeLinks = (e: El) => ({
  in_frame: e.frameId, fill_width: e.fillWidth, fill_height: e.fillHeight, layout: e.type === 'frame' ? e.layout : undefined, copy_of: e.source,
  overrides: e.overrides && [...new Set(e.overrides.map((k) => FIELD_NAMES[k] ?? k))]
})
export const describeFolder = (g: Group) => ({ ...(g.component ? { component: true } : {}), ...(g.variants ? { variants: true } : {}), ...(g.instance ? { instance_of: g.instance } : {}) })

const SIZES = ['width', 'height', 'fill_width', 'fill_height'], FIXED = ['x', 'y', ...SIZES, 'rotation', 'points', 'closed', 'from', 'to', 'route', 'bend', 'flip', 'layout', 'in_frame']
const HOW = 'Change the main component, move the whole instance with transform_elements, or use arrange_elements with detach_instance.'
const OWN_SIZE = 'Only an instance of a component that is one frame with layout can have a width and height of its own, one instance at a time.'
/** Refuses fields that a part of an instance takes from its main component. */
export function checkPart(board: Board, e: El, f: object, at: string) {
  const fixed = e.source ? Object.keys(f).filter((k) => FIXED.includes(k)) : []
  if (!fixed.length) return
  const k = sizedFrame(board.get(), [e]) ? fixed.find((k) => !SIZES.includes(k)) : fixed[0]
  if (k) throw new Error(`${at}.${k}: "${e.id}" is part of an instance, whose place, size and outline follow the main component. ${SIZES.includes(k) ? `${OWN_SIZE} ` : ''}${HOW}`)
}
/** Refuses to turn instances, to scale those that cannot have a size of their own, and to move only some of their parts. */
export function checkTransform(board: Board, ids: string[], a: { width?: number; height?: number; rotate_by?: number }) {
  const { elements, groups } = board.get(), on = new Set(ids), instance = instanceAt(groups), parts = elements.filter((e) => e.source)
  const touched = new Set(parts.flatMap((e) => (on.has(e.id) ? [instance(e.groupId)?.id] : [])))
  if (!touched.size) return
  const sizes = a.width !== undefined || a.height !== undefined
  if (a.rotate_by || (sizes && !sizedFrame(board.get(), elements.filter((e) => on.has(e.id))))) throw new Error(`ids: an instance has the size and angle of its main component. ${sizes ? `${OWN_SIZE} ` : ''}${HOW}`)
  if (parts.some((e) => !on.has(e.id) && !e.locked && touched.has(instance(e.groupId)?.id))) throw new Error(`ids: this is only a part of an instance. Give the id of the instance, which is a folder. ${HOW}`)
}
/** Refuses to put something into an instance, or a component into itself. */
export function checkFolder(board: Board, ids: string[], folder: string | null) {
  const { groups } = board.get()
  if (!folder || canHold(groups, folder, ids)) return
  throw new Error(instanceAt(groups)(folder) ? `folder: "${folder}" is or is in an instance, which only has what its main component has.` : `folder: "${folder}" belongs to a component, and the moved folders have an instance of it. A component cannot contain itself.`)
}

const ACTIONS: Record<string, (b: Board, ids: string[], variant?: string) => object> = {
  auto_layout: (b) => {
    const frame = b.autoLayout()
    if (!frame) throw new Error('ids: parts of an instance cannot be put into a frame.')
    return { frame }
  },
  remove_auto_layout: (b, ids) => {
    const frames = b.get().elements.filter((e) => e.type === 'frame' && e.layout && ids.includes(e.id)).map((e) => e.id)
    if (!frames.length) throw new Error('ids: remove_auto_layout needs at least one frame with layout.')
    b.setLayout(frames, null)
    return {}
  },
  create_component: (b) => {
    const component = b.createComponent()
    if (!component) throw new Error('ids: this is a main component already, or only a part of an instance.')
    return { component }
  },
  combine_variants: (b) => {
    const folder = b.combineVariants()
    if (!folder) throw new Error('ids: combine_variants needs at least two main components that are not variants of each other yet, and nothing else.')
    return { folder }
  },
  switch_variant: (b, _ids, variant) => {
    if (variant === undefined) throw new Error('variant is required for action switch_variant.')
    const { groups } = b.get(), instances = b.instances()
    if (!instances.length) throw new Error('ids: switch_variant needs an instance.')
    // Looked up for all of them first, so that nothing changes when one does not have it.
    const to = instances.map((g) => {
      const all = variantsOf(groups, g.instance!), is = (name: string) => name.toLowerCase() === variant.trim().toLowerCase()
      const found = all.find((v) => v.id === variant) ?? all.find((v) => is(variantName(groups, v))) ?? all.find((v) => is(v.name))
      if (!found) throw new Error(all.length ? `variant: "${variant}" is not a variant of "${g.name}". It has: ${all.map((v) => variantName(groups, v)).join(', ')}.` : `ids: the main component of "${g.name}" has no variants. combine_variants makes some.`)
      return [found.id, g.id]
    })
    for (const main of new Set(to.map(([m]) => m))) b.switchVariant(main, to.filter(([m]) => m === main).map(([, id]) => id))
    return {}
  },
  detach_instance: (b) => {
    const gone = b.instances().map((g) => g.id)
    if (!gone.length) throw new Error('ids: detach_instance needs an instance.')
    b.detach(gone)
    return { detached: gone }
  },
  reset_overrides: (b) => {
    if (!b.instances().length) throw new Error('ids: reset_overrides needs an instance or parts of one.')
    b.resetOverrides()
    return {}
  }
}
export const LINK_ACTIONS = Object.keys(ACTIONS)
export const LINK_HELP = 'auto_layout turns on layout for a single frame, which keeps its size, or puts the elements into a new frame that hugs them; it returns the frame. remove_auto_layout leaves the children where they are. create_component makes a main component, which is a folder, and returns its id; copies of it made with duplicate_elements are instances. combine_variants makes main components, such as the states of a button, variants of each other in one folder, named after what their names have before a slash; switch_variant makes instances follow another one, named in variant, and keeps their overrides where they fit. When all of it is in one frame with layout, an instance can have its own width and height, in which its parts are arranged again: set them on the instance with transform_elements, or fill_width and fill_height on its frame. detach_instance turns instances into ordinary elements, reset_overrides makes them, or the given parts, look like the main component again, with its size.'
export function runLink(board: Board, ids: string[], action: string, variant?: string) {
  const before = board.get()
  let out = {}
  const { changed, added } = tracked(board, () => { out = acting(board, ids, () => ACTIONS[action](board, ids, variant)) })
  return { done: board.get().elements !== before.elements || board.get().groups !== before.groups, ...out, changed: idList([...changed, ...added.map((e) => e.id)]) }
}
