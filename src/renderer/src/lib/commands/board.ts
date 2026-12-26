import { MAX_ZOOM, MIN_ZOOM, moveWith, withFrameContents, type Board } from '../../canvas/board'
import { bounds, center, intersects, lineWith, rotate, scaleInto, union } from '../../canvas/geometry'
import { resized, SIDES, SIZE, withSizing } from '../../canvas/layout'
import { masksOf } from '../../canvas/mask'
import { MAX_COLORS, type BoardColor } from '../../canvas/colors'
import { joinName, MAX_SIZE, splitName, type BoardFont, type BoardSize, type Kind } from '../../canvas/values'
import { cropFor, pictureSize } from '../../canvas/images'
import { groupPaths, MAX_ELEMENTS, uid, type Box, type El, type Tool } from '../../canvas/model'
import { refit } from '../../canvas/svg'
import { boardSvg } from '../export'
import { acting, atPage, boardOf, checkGroup, DOCUMENT, editable, elementOf, everywhere, expand, idList, IDS, known, onScreen, PAGE, pageFor, pageList, pageNamed, tracked, type OnBoard } from './context'
import { build, change, checkColor, color, describe, FIELDS, fontFor, load, placed, roundBox, same, SNAP, snapTo, TYPES, type Fields, type Given, type Loaded, type NewElement, type Snap } from './elements'
import { checkFolder, checkPart, checkTransform, describeFolder, LINK_ACTIONS, LINK_HELP, runLink } from './links'
import { SHAPE_OF, typeOf } from './names'
import { choice, command, flag, integer, list, number, object, READS, text, type Command } from './schema'
import { named, namedColor, namedSize, suggest, withVariables } from './variables'

export const REGION = object({ x: number('Left.'), y: number('Top.'), width: number('Width.', 1), height: number('Height.', 1) }, ['x', 'y', 'width', 'height'])
export interface Region { x: number; y: number; width: number; height: number }
const toBox = (v: Region): Box => ({ x: v.x, y: v.y, w: v.width, h: v.height })

/** Used until the board has been on screen, for example while the app runs hidden. */
const DEFAULT_VIEWPORT = { w: 1280, h: 800 }

/** Gives a board that was never on screen a size to work with, so the camera means something. */
async function withViewport(board: Board) {
  if (board.get().viewport.w && board.get().viewport.h) return
  board.set({ viewport: DEFAULT_VIEWPORT })
  // The canvas centres a board once, when it first has a size. Let that happen before moving the camera.
  await new Promise((done) => setTimeout(done))
}

const TOOLS: Record<string, Tool> = {
  select: 'select', hand: 'hand', frame: 'frame', ...SHAPE_OF, 'round-rect': 'round-rect',
  line: 'line', arrow: 'arrow', curve: 'curve', elbow: 'elbow', pen: 'pen', drawing: 'draw', eraser: 'eraser', text: 'text', sticky: 'sticky'
}
const toolName = (tool: Tool) => Object.keys(TOOLS).find((k) => TOOLS[k] === tool)

/** The variables of a board by kind, as a client sees them. */
function variables(board: Board, kind?: Kind) {
  const { colors, sizes, fonts } = board.get(), uses = board.uses(), used = (v: { id: string }) => ({ uses: uses.get(v.id) ?? 0 })
  return {
    ...(kind === undefined || kind === 'color' ? { colors: colors.map((c) => ({ name: c.name, light: c.light, ...(c.dark ? { dark: c.dark } : {}), ...used(c) })) } : {}),
    ...(kind === undefined || kind === 'size' ? { sizes: sizes.map((v) => ({ name: v.name, value: v.value, ...used(v) })) } : {}),
    ...(kind === undefined || kind === 'font' ? { fonts: fonts.map((v) => ({ name: v.name, font: v.font ?? '', ...used(v) })) } : {})
  }
}

const boardState = (a: OnBoard, ids: string[] = []) => ({ ...atPage(a, ids, (board) => pageState(a.document, board)), pages: pageList(boardOf(a.document).board) })
function pageState(id: string | undefined, board: Board) {
  const { id: document, name } = boardOf(id), s = board.get(), path = groupPaths(s.groups)
  const types: Record<string, number> = {}, sizes = new Map<string, number>()
  for (const e of s.elements) {
    types[typeOf(e)] = (types[typeOf(e)] ?? 0) + 1
    for (const g of path(e.groupId)) sizes.set(g, (sizes.get(g) ?? 0) + 1)
  }
  const box = union(s.elements.filter((e) => !e.hidden).map(bounds)), seen = s.viewport.w ? board.viewBox() : null
  return {
    document, name, page: s.page, elements: s.elements.length, types, content_bounds: box && roundBox(box),
    folders: s.groups.slice(0, 500).map((g) => ({ id: g.id, name: g.name, ...(g.parentId ? { parent: g.parentId } : {}), ...describeFolder(g), elements: sizes.get(g.id) ?? 0 })),
    ...(s.groups.length > 500 ? { folders_not_listed: s.groups.length - 500 } : {}),
    ...variables(board),
    selection: idList(s.selection), background: s.background,
    view: { ...(seen ? roundBox(seen) : {}), zoom: s.camera.z, never_shown: !seen || undefined }, open_card: s.expanded,
    tool: toolName(s.tool), snap_to_objects: s.snapObjects, snap_to_grid: s.snapGrid, pen_curved: s.penCurved,
    style: { fill: s.style.fill, stroke: s.style.stroke, stroke_width: s.style.strokeWidth, dash: s.style.dash, opacity: s.style.opacity },
    can_undo: s.canUndo, can_redo: s.canRedo
  }
}

const ARRANGE: Record<string, (b: Board) => void> = {
  align_left: (b) => b.align('left'), align_center_x: (b) => b.align('centerX'), align_right: (b) => b.align('right'),
  align_top: (b) => b.align('top'), align_center_y: (b) => b.align('centerY'), align_bottom: (b) => b.align('bottom'),
  distribute_x: (b) => b.distribute('x'), distribute_y: (b) => b.distribute('y'),
  flip_horizontal: (b) => b.flip('x'), flip_vertical: (b) => b.flip('y'), rotate_90: (b) => b.turn(),
  same_width: (b) => b.match('w'), same_height: (b) => b.match('h'), close_shape: (b) => { b.closeShape() },
  shape_to_path: (b) => { b.toPath() }, curve_path: (b) => b.curvePaths(true), straighten_path: (b) => b.curvePaths(false),
  bring_to_front: (b) => b.order('front'), bring_forward: (b) => b.order('forward'), send_backward: (b) => b.order('backward'), send_to_back: (b) => b.order('back')
}

type Variable = BoardColor | BoardSize | BoardFont
/** Where a board keeps each kind of variable, what a new one needs, and all it has. */
const KINDS: Record<Kind, ['colors' | 'sizes' | 'fonts', 'light' | 'value' | 'font', string[]]> = { color: ['colors', 'light', ['light', 'dark']], size: ['sizes', 'value', ['value']], font: ['fonts', 'font', ['font']] }

/** Space left beside existing content when an element has no position. */
const GAP = 40

export const boardCommands: Command[] = [
  command<OnBoard>('get_board', 'Overview of a board: its pages, its variables (named colors, sizes and fonts, with how many elements use each), active tool, snapping and default style, and of one page the element counts by type, content bounds, folders (layer groups, which can nest), selection, camera and background. Start here, then use read_elements.',
    object({ document: DOCUMENT, page: PAGE }), (a) => boardState(a), READS),

  command<OnBoard & { ids?: string[]; types?: string[]; search?: string; folder?: string; region?: Region; visible_only?: boolean; detail?: string; offset?: number; limit?: number }>(
    'read_elements', 'Lists the elements of one page of a board from the bottom of the stack to the top. Filters combine. Coordinates are board units: x grows right, y grows down, and there are no edges. Fields have the same names as in create_elements; z is the stacking position. A frame holds whatever has its centre on it, and one with layout the elements whose in_frame names it. An instance of a component is a folder; copy_of is the element of the main component that a part follows, overrides are the fields it has of its own.',
    object({
      document: DOCUMENT, page: PAGE, ids: { ...IDS, description: `${IDS.description} Only these.` }, types: list('Only these types.', choice('Type', TYPES)),
      search: text('Only elements whose text, name or card content contains this, ignoring case.', { minLength: 1 }), folder: text('Only what is in this folder, at any depth.'),
      region: { ...REGION, description: 'Only elements touching this rectangle.' }, visible_only: flag('Leave out hidden elements.'),
      detail: choice('summary (default) gives position, text and connections. full adds all styling, points, small images and longer card content, and gives "$Name" for what follows a variable; long strokes and paths only have all their points when read alone.', ['summary', 'full']),
      offset: integer('Matches to skip; use next_offset from the last reply.', 0, 1e9), limit: integer('Most elements to return, default 100.', 1, 500)
    }),
    (a) => atPage(a, [...(a.ids ?? []), ...(a.folder !== undefined ? [a.folder] : [])], (board) => {
      const offset = a.offset ?? 0, limit = a.limit ?? 100, full = a.detail === 'full'
      const only = a.ids && new Set(expand(board, a.ids))
      if (a.folder !== undefined) checkGroup(board, a.folder)
      const inside = a.folder !== undefined ? new Set(board.groupMembers(a.folder)) : null
      const find = a.search?.toLowerCase(), region = a.region && toBox(a.region)
      const all = board.get().elements, matches: [El, number][] = [], masks = masksOf(all, board.get().groups)
      all.forEach((e, z) => {
        if ((only && !only.has(e.id)) || (inside && !inside.has(e.id)) || (a.types && !a.types.includes(typeOf(e))) || (a.visible_only && e.hidden)) return
        if (region && !intersects(bounds(e), region)) return
        if (find && ![e.name, 'text' in e && e.text, e.type === 'doc' && e.title, e.type === 'doc' && e.content].some((s) => s && s.toLowerCase().includes(find))) return
        matches.push([e, z])
      })
      const elements = matches.slice(offset, offset + limit).map(([e, z]) => ({
        ...describe(e, z, full, matches.length === 1, board.get()),
        ...(masks.over(e).some((m) => m.mask) ? { masked_by: masks.over(e).flatMap((m) => (m.mask ? [m.id] : [])) } : {}),
        ...(full && e.type === 'frame' ? { contents: idList([...withFrameContents(all, [e.id])].filter((id) => id !== e.id)) } : {})
      }))
      return { page: board.get().page, total: matches.length, elements, next_offset: offset + limit < matches.length ? offset + limit : null }
    }), READS),

  command<OnBoard & { elements: Given<NewElement>[]; snap?: Snap }>(
    'create_elements', 'Adds up to 1000 elements in one undo step and returns their ids, sizes and positions in the same order. Later elements stack above earlier ones; frames go beneath what they surround. Only type is required, plus: text for text, points for drawing and path, from and to for line and arrow, src or path for image. Besides the shapes, path draws any outline of straight and curved pieces, and route makes a line or arrow curved or an elbow connector. Without x and y an element is placed to the right of everything else. Shapes and stickies without a height grow to fit their text; text is always measured; an image keeps its proportions if you give one dimension. Unset styling uses the board default style. A color, size or font can also be "$Name", a variable of the board, and then follows it.',
    object({
      document: DOCUMENT, page: PAGE, snap: SNAP,
      elements: list('Elements to add, bottom to top.', object({ type: choice('Kind of element. markdown and html are live document cards.', TYPES), ref: text('A name of your choice that from and to in this call can use as the element id.', { minLength: 1 }), ...FIELDS }, ['type']))
    }, ['elements']),
    async (a) => {
      boardOf(a.document)
      const at = (i: number) => `elements[${i}]`, refs = new Map<string, number>()
      a.elements.forEach((f, i) => {
        if (f.ref === undefined) return
        if (refs.has(f.ref)) throw new Error(`${at(i)}.ref: "${f.ref}" is used twice.`)
        refs.set(f.ref, i)
      })
      const got = await Promise.all(a.elements.map((f, i) => load(f.type, f, at(i))))
      // Files take time to read, so the board is looked up again only now. Nothing below waits.
      const near = a.elements.flatMap((f) => [f.in_frame, f.from?.element, f.to?.element]).filter((id): id is string => id !== undefined && !refs.has(id))
      return atPage(a, near, (board) => {
        const { elements: old, style } = board.get(), fields = a.elements.map((f, i) => withVariables<NewElement>(board.get(), f, at(i))), total = pageList(board).reduce((n, p) => n + p.elements, 0)
        if (total + a.elements.length > MAX_ELEMENTS) throw new Error(`elements: a board can hold ${MAX_ELEMENTS} elements and this one has ${total}.`)

        const made: (El | undefined)[] = a.elements.map(() => undefined), wire = (f: { type: string }) => f.type === 'line' || f.type === 'arrow'
        const find = (id: string) => (refs.has(id) ? made[refs.get(id)!] : (old.find((e) => e.id === id) ?? made.find((e) => e?.id === id)))
        const making = new Set<number>()
        const make = (i: number) => {
          if (making.has(i)) return
          making.add(i)
          // The frame an element goes into may be further on in the list.
          const host = refs.get(a.elements[i].in_frame ?? '')
          if (host !== undefined) make(host)
          made[i] = build(fields[i], got[i], style, at(i), find)
        }
        a.elements.forEach((f, i) => { if (!wire(f)) make(i) })

        const loose = a.elements.map((_, i) => i).filter((i) => !wire(a.elements[i]) && a.elements[i].x === undefined && !a.elements[i].points && !a.elements[i].in_frame)
        const fixed = new Set(loose), taken = union([...old.filter((e) => !e.hidden), ...made.filter((e, i): e is El => !!e && !fixed.has(i) && !a.elements[i].in_frame)].map(bounds))
        let x = taken ? Math.ceil(taken.x + taken.w) + GAP : 0
        for (const i of loose) {
          const e = made[i]!, b = bounds(e)
          made[i] = { ...e, x: x + e.x - b.x, y: Math.round(taken?.y ?? 0) + e.y - b.y } as El
          x += Math.ceil(b.w) + GAP
        }
        // Connectors come last, because the closest sides depend on where everything is.
        a.elements.forEach((f, i) => { if (wire(f)) make(i) })
        let items = made as El[]
        let snapped: unknown
        if (a.snap) {
          const solid = items.filter((e) => e.type !== 'line'), s = snapTo(board, union((solid.length ? solid : items).map(bounds))!, new Set(), a.snap)
          const shift = (p: { x: number; y: number }) => ({ x: p.x + s.dx, y: p.y + s.dy })
          // Attached ends follow their element when the board takes them in.
          items = items.map((e) => (e.type === 'line' ? lineWith(e, e.aBind ? e.a : shift(e.a), e.bBind ? e.b : shift(e.b)) : { ...e, ...shift(e) }))
          snapped = s.report
        }
        board.add(items, { select: false })
        const now = new Map(board.get().elements.map((e) => [e.id, e]))
        return { created: items.map((e, i) => ({ ...(a.elements[i].ref !== undefined ? { ref: a.elements[i].ref } : {}), ...placed(now.get(e.id)!) })), ...(snapped ? { snapped } : {}) }
      })
    }),

  command<OnBoard & { updates: (Given & { ids: string[] })[] }>(
    'update_elements', 'Sets fields on existing elements in one undo step: position, size, rotation, mirroring, text, styling, connector ends and route, points and closing of a path, card content, name, locked, hidden. Each update applies its fields to all of its ids. A color, size or font can also be "$Name", a variable of the board, and then follows it until the field gets a plain value. Fields you leave out stay as they are, except that a shape or sticky without a new height grows when its new text needs room. x and y on a frame move only the frame; use transform_elements to take its contents along. Use edit_text to change part of a card.',
    object({ document: DOCUMENT, page: PAGE, updates: list('Changes, applied in order.', object({ ids: list('Element ids (not folders).', { type: 'string' }, 1, 10_000), ...FIELDS }, ['ids'])) }, ['updates']),
    async (a) => {
      const at = (i: number) => `updates[${i}]`, all = a.updates.flatMap((u) => u.ids)
      const got = await Promise.all(atPage(a, all, (board) => a.updates.map((u, i): Loaded | Promise<Loaded> => {
        const { ids, ...f } = u
        if (!Object.keys(f).length) throw new Error(`${at(i)} has no fields to change besides ids.`)
        return u.path === undefined && u.src === undefined ? {} : load(typeOf(elementOf(board, ids[0], `${at(i)}.ids`)), f, at(i))
      })))
      // A crop starts from the proportions of the picture, which take time to read.
      const wanted = new Set(a.updates.flatMap((u) => (u.image_fit === 'crop' && !u.crop ? u.ids : []))), sizes = new Map(await Promise.all(atPage(a, all, (board) => board.get().elements
        .flatMap((e) => (e.type === 'image' && !e.crop && wanted.has(e.id) ? [pictureSize(e.src).then((size) => [e.id, size] as const)] : [])))))
      return atPage(a, all, (board) => {
        const next = new Map(board.get().elements.map((e) => [e.id, e]))
        a.updates.forEach(({ ids, path: _path, ...f }, i) => {
          const fields: Fields = { ...withVariables(board.get(), f, at(i)), ...(got[i].src ? { src: got[i].src } : {}), ...(got[i].content !== undefined ? { content: got[i].content } : {}) }
          for (const id of ids) {
            const e = next.get(id) ?? elementOf(board, id, `${at(i)}.ids`)
            if (e.locked && f.locked !== false && Object.keys(f).some((k) => !['name', 'locked', 'hidden'].includes(k))) throw new Error(`${at(i)}.ids: "${id}" is locked. Set locked to false in the same update to change it.`)
            checkPart(board, e, fields, at(i))
            let n = change(e, fields, at(i), (x) => next.get(x))
            const size = f.image_fit === 'crop' && !f.crop ? (got[i].size ?? sizes.get(id)) : undefined
            if (size && n.type === 'image' && !n.crop) n = { ...n, fit: undefined, crop: cropFor(n, size) }
            if (!same(e, n)) next.set(id, n)
          }
        })
        const { changed } = tracked(board, () => board.commit((els) => els.map((e) => next.get(e.id) ?? e)))
        const live = new Map(board.get().elements.map((e) => [e.id, e]))
        return { changed: changed.slice(0, 500).map((id) => placed(live.get(id)!)), count: changed.length }
      })
    }),

  command<OnBoard & { ids: string[]; dx?: number; dy?: number; x?: number; y?: number; width?: number; height?: number; rotate_by?: number; snap?: Snap }>(
    'transform_elements', 'Moves, resizes and rotates elements together as one block, in one undo step. Moving or rotating a frame takes its contents along (resizing it does not), and attached connectors follow. A connector moved without the elements it is attached to comes loose. x, y, width and height describe the rectangle around the whole block.',
    object({
      document: DOCUMENT, page: PAGE, ids: IDS, dx: number('Move right by this much.'), dy: number('Move down by this much.'), x: number('Move so the left edge is here.'), y: number('Move so the top edge is here.'),
      width: number('New width. Give only width or only height to keep proportions, which also scales the font size of text elements. An instance only changes the side you give, and its parts keep their font size.', 1), height: number('New height.', 1),
      rotate_by: number('Degrees clockwise around the centre of the block.'), snap: SNAP
    }, ['ids']),
    (a) => atPage(a, a.ids, (board) => {
      const ids = editable(board, a.ids), core = new Set(ids), els = board.get().elements
      if (a.x !== undefined && a.dx !== undefined) throw new Error('x: give either x or dx, not both.')
      if (a.y !== undefined && a.dy !== undefined) throw new Error('y: give either y or dy, not both.')
      if ([a.dx, a.dy, a.x, a.y, a.width, a.height, a.rotate_by, a.snap].every((v) => v === undefined)) throw new Error('Give at least one of dx, dy, x, y, width, height, rotate_by or snap.')
      checkTransform(board, ids, a)
      const next = new Map(els.map((e) => [e.id, e])), block = () => ids.map((id) => next.get(id)!)
      const edit = (fn: (e: El) => El) => { for (const id of ids) next.set(id, fn(next.get(id)!)) }

      const own = a.width !== undefined || a.height !== undefined ? board.sized(block()) : undefined
      if (own) {
        // Its parts are arranged in the new size. A side that is not given goes on following the content or the main component.
        const n = resized(own, a.width ?? own.w, a.height ?? own.h)
        next.set(own.id, SIDES.reduce<El>((e, k) => (a[SIZE[k]] === undefined ? e : withSizing(e, k, 'fixed')), n))
      } else if (a.width !== undefined || a.height !== undefined) {
        const [one, more] = block(), box: Box = more || one.type === 'line' ? union(block().map(bounds))! : { x: one.x, y: one.y, w: one.w, h: one.h }
        if ((a.width === undefined && !box.h) || (a.height === undefined && !box.w)) throw new Error('The block is a flat line in that direction and cannot be scaled in proportion.')
        const kx = a.width !== undefined ? a.width / (box.w || 1) : a.height! / box.h, even = a.width === undefined || a.height === undefined
        const to = { x: box.x, y: box.y, w: a.width ?? box.w * kx, h: a.height ?? box.h * kx }
        edit((e) => {
          const n = scaleInto(e, box, to)
          return refit(even && n.type === 'text' ? { ...n, fontSize: Math.max(1, Math.round(n.fontSize * kx * 10) / 10) } : n)
        })
      }
      const moving = withFrameContents(els, ids)
      if (a.rotate_by) {
        const [one, more] = block(), c = center(more ? union(block().map(bounds))! : one), deg = a.rotate_by
        const turn = (e: El): El => {
          if (e.type === 'line') return lineWith(e, rotate(e.a, c, deg), rotate(e.b, c, deg))
          const p = rotate(center(e), c, deg)
          return { ...e, x: p.x - e.w / 2, y: p.y - e.h / 2, rotation: (((e.rotation + deg) % 360) + 360) % 360 }
        }
        for (const id of moving) next.set(id, turn(next.get(id)!))
      }
      const box = union(block().map(bounds))!
      let dx = a.dx ?? (a.x !== undefined ? a.x - box.x : 0), dy = a.dy ?? (a.y !== undefined ? a.y - box.y : 0), snapped: unknown
      if (a.snap) {
        const s = snapTo(board, { ...box, x: box.x + dx, y: box.y + dy }, moving, a.snap)
        dx += s.dx; dy += s.dy; snapped = s.report
      }
      for (const id of moving) next.set(id, moveWith(next.get(id)!, dx, dy, moving))

      const { changed } = tracked(board, () => board.commit((all) => all.map((e) => { const n = next.get(e.id)!; return same(e, n) ? e : n })))
      return { changed: idList(changed), bounds: roundBox(union(board.get().elements.filter((e) => core.has(e.id)).map(bounds))!), ...(snapped ? { snapped } : {}) }
    })),

  command<OnBoard & { ids: string[]; action: string; variant?: string }>(
    'arrange_elements', 'Aligns, evenly spaces, mirrors, turns, matches the size of, or restacks elements in one undo step. A folder, or a frame with its contents, counts as one item. Aligning and matching sizes need 2 items, distributing needs 3. Restacking happens within each folder.',
    object({ document: DOCUMENT, page: PAGE, ids: IDS, action: choice('align_center_x puts centres on one vertical line, align_center_y on one horizontal line. distribute_x makes horizontal gaps equal. flip_horizontal swaps left and right of the whole block, flip_vertical top and bottom; text stays readable. rotate_90 turns the block clockwise. ' + LINK_HELP + ' same_width and same_height match the largest item. close_shape turns drawings into closed paths that can be filled, keeping their ids. shape_to_path turns shapes into paths, keeping their ids, so that update_elements can bend their sides through points; text on a shape becomes a text element grouped with it. curve_path makes paths flow smoothly through their points, straighten_path makes them straight between them.', [...Object.keys(ARRANGE), ...LINK_ACTIONS]), variant: text('For switch_variant: name or id of the variant, such as "Hover".') }, ['ids', 'action']),
    (a) => atPage(a, a.ids, (board) => {
      const ids = editable(board, a.ids), before = board.get().elements
      if (a.variant !== undefined && a.action !== 'switch_variant') throw new Error(`variant does not apply to action ${a.action}.`)
      if (LINK_ACTIONS.includes(a.action)) return runLink(board, ids, a.action, a.variant)
      const close = a.action === 'close_shape', inks = close ? before.filter((e) => e.type === 'draw' && ids.includes(e.id)).map((e) => e.id) : []
      if (close && !inks.length) throw new Error('ids: close_shape needs at least one drawing.')
      const needs = a.action === 'shape_to_path' ? 'shape' : a.action === 'curve_path' || a.action === 'straighten_path' ? 'path' : null
      if (needs && !before.some((e) => e.type === needs && ids.includes(e.id))) throw new Error(`ids: ${a.action} needs at least one ${needs}.`)
      const { changed } = tracked(board, () => acting(board, ids, () => ARRANGE[a.action](board)))
      const done = changed.length > 0 || board.get().elements !== before
      if (close) {
        const now = new Map(board.get().elements.map((e) => [e.id, e])), open = inks.filter((id) => now.get(id)?.type === 'draw')
        return { done, closed: idList(inks.filter((id) => !open.includes(id))), ...(open.length ? { not_closed: idList(open), note: 'A stroke that surrounds nothing, such as a straight line, stays a drawing.' } : {}) }
      }
      const report = /^(align|distribute)/.test(a.action) ? { moved: idList(changed) } : /^(flip|rotate|same|shape_to|curve|straighten)/.test(a.action) ? { changed: idList(changed) } : {}
      return { done, ...report, ...(done ? {} : { note: 'Nothing changed: the items are already arranged this way, or there are too few of them.' }) }
    })),

  command<OnBoard & { ids: string[]; dx?: number; dy?: number; to_document?: string; to_page?: string }>(
    'duplicate_elements', 'Copies elements and folders, on the same page, to another page or to another open board, in one undo step. Frames bring their contents, and connectors between copied elements stay attached to the copies. Copies go on top. A copy of a main component or of an instance is an instance, which follows the main component; on another board it becomes ordinary elements, or with its main component a component of its own.',
    object({
      document: DOCUMENT, page: PAGE, ids: IDS, dx: integer('Distance right from the original. Left out, it is 20 on the same page and 0 on another.', -1e9, 1e9), dy: integer('Distance down from the original, like dx.', -1e9, 1e9),
      to_document: text('Id of the board to copy to. Defaults to the same board.'), to_page: text('Id or name of the page to copy to. Left out, it is the same page, or on another board the one on screen.')
    }, ['ids']),
    (a) => {
      const { board } = boardOf(a.document), target = a.to_document === undefined ? board : boardOf(a.to_document).board
      const source = pageFor(board, a.page, a.ids), to = a.to_page !== undefined ? pageNamed(target, a.to_page, 'to_page').id : target === board ? source : target.get().page
      const copied = atPage({ ...a, page: source }, [], () => acting(board, expand(board, a.ids), () => board.copyText())!)
      const from = (JSON.parse(copied) as { elements: El[] }).elements
      if (pageList(target).reduce((n, p) => n + p.elements, 0) + from.length > MAX_ELEMENTS) throw new Error(`ids: a board can hold ${MAX_ELEMENTS} elements, and the copies would not fit.`)
      const c = center(union(from.map(bounds))!), gap = target === board && to === source ? 20 : 0
      return atPage({ document: a.to_document ?? a.document, page: to }, [], () => {
        let pasted = false
        const { added } = tracked(target, () => acting(target, target.get().selection, () => { pasted = target.pasteText(copied, { x: c.x + (a.dx ?? gap), y: c.y + (a.dy ?? gap) }) }))
        if (!pasted || added.length !== from.length) throw new Error('ids: these elements could not be copied.')
        return { page: to, count: added.length, created: added.slice(0, 500).map((e, i) => ({ from: from[i].id, ...placed(e) })) }
      })
    }),

  command<OnBoard & { ids: string[] }>('delete_elements', 'Deletes elements and folders in one undo step. Deleting a frame also deletes the unlocked elements on it. Connectors attached to a deleted element stay, with a loose end. Deleting a main component leaves its instances as ordinary elements; a deleted part of an instance is hidden instead.',
    object({ document: DOCUMENT, page: PAGE, ids: IDS }, ['ids']),
    (a) => atPage(a, a.ids, (board) => {
      const ids = editable(board, a.ids)
      return { deleted: idList(tracked(board, () => acting(board, ids, board.remove)).removed) }
    })),

  command<OnBoard & { action: string; ids?: string[]; name?: string; folder?: string | null; below?: string }>(
    'edit_layers', 'Changes the layer tree in one undo step. group: put ids in a new folder (folders in ids are nested in it). ungroup: dissolve one level, keeping the contents: either exactly the given folder, or for ids the outermost folders they completely fill, else the folder directly around them. rename: name one id; an empty name gives an element its automatic one back. move: put ids in folder and/or directly beneath the row "below". lock, unlock, hide, show: apply to elements or whole folders. Folders cannot be empty; one that loses its last element disappears.',
    object({
      document: DOCUMENT, page: PAGE, action: choice('What to do.', ['group', 'ungroup', 'rename', 'move', 'lock', 'unlock', 'hide', 'show']), ids: IDS, name: text('New name, for group and rename.'),
      folder: { type: ['string', 'null'], description: 'For ungroup: the folder to dissolve. For move: the folder to move into; null is the top level.' },
      below: text('For move: id of the element or folder that ends up directly above the moved ones. Left out, they go to the top of the folder.')
    }, ['action']),
    (a) => atPage(a, [...(a.ids ?? []), a.folder, a.below].filter((id) => typeof id === 'string'), (board) => {
      const { groups, elements } = board.get(), path = groupPaths(groups)
      const accepts: Record<string, string[]> = { group: ['ids', 'name'], ungroup: ['folder', 'ids'], rename: ['ids', 'name'], move: ['ids', 'folder', 'below'] }
      const allowed = accepts[a.action] ?? ['ids']
      for (const k of ['ids', 'name', 'folder', 'below'] as const) {
        if (a[k] !== undefined && !allowed.includes(k)) throw new Error(`${k} does not apply to action ${a.action}, which uses ${allowed.join(', ')}.`)
        if (a[k] === undefined && allowed.includes(k) && ((k === 'ids' && a.action !== 'ungroup') || a.action === 'rename')) throw new Error(`${k} is required for action ${a.action}.`)
      }
      const ids = known(board, a.ids ?? [])
      const folderOf = (id: string) => (groups.find((g) => g.id === id)?.parentId ?? elements.find((e) => e.id === id)?.groupId) ?? null
      if (typeof a.folder === 'string') checkGroup(board, a.folder)
      switch (a.action) {
        case 'group': {
          const inside = editable(board, ids)
          const folder = acting(board, inside, () => board.group(a.name))
          if (!folder) throw new Error('ids: the parts of an instance keep the folders of the main component.')
          return { folder, elements: inside.length }
        }
        case 'ungroup': {
          if ((a.folder === undefined) === (a.ids === undefined)) throw new Error('Give either folder or ids for action ungroup.')
          if (a.folder === null) throw new Error('folder must be the id of the folder to dissolve.')
          const folder = a.folder, inside = editable(board, folder === undefined ? ids : [folder], folder === undefined ? 'ids' : 'folder')
          acting(board, inside, () => board.ungroup(folder))
          const left = new Set(board.get().groups.map((g) => g.id)), gone = new Set(groups.filter((g) => !left.has(g.id)).map((g) => g.id))
          if (!gone.size) throw new Error('ids: none of these are in a folder.')
          // What now stands where the folders were.
          const rows = new Set(elements.flatMap((e) => { const p = [...path(e.groupId), e.id], i = p.findLastIndex((g) => gone.has(g)); return i < 0 ? [] : [p[i + 1]] }))
          return { dissolved: [...gone], ungrouped: idList([...rows]) }
        }
        case 'rename': {
          if (ids.length !== 1) throw new Error('ids must have exactly one id for action rename.')
          if (groups.some((g) => g.id === ids[0])) {
            if (!a.name!.trim()) throw new Error('name must not be empty for a folder.')
            board.renameGroup(ids[0], a.name!)
          }
          else board.commit((els) => els.map((e) => (e.id === ids[0] ? change(e, { name: a.name }, '', () => undefined) : e)))
          return { renamed: ids[0], name: a.name!.trim() }
        }
        case 'move': {
          if (a.folder === undefined && a.below === undefined) throw new Error('Give folder, below, or both for action move.')
          if (a.below !== undefined) known(board, [a.below], 'below')
          const folder = a.folder !== undefined ? a.folder : folderOf(a.below!)
          if (a.below !== undefined && folderOf(a.below) !== folder) throw new Error(`below: "${a.below}" is not directly inside ${folder ? `folder "${folder}"` : 'the top level'}.`)
          const loop = path(folder ?? undefined).find((g) => ids.includes(g))
          if (loop) throw new Error(`folder: "${loop}" cannot be moved into itself or a folder inside it.`)
          checkFolder(board, ids, folder)
          board.moveInLayers(ids, { groupId: folder, before: a.below ?? null })
          return { moved: ids.length, folder }
        }
        default:
          board.setFlag(ids, a.action === 'lock' || a.action === 'unlock' ? 'locked' : 'hidden', a.action === 'lock' || a.action === 'hide')
          return { changed: idList(expand(board, ids)) }
      }
    })),

  command<{ document?: string; kind: Kind; set?: { name: string; new_name?: string; light?: string; dark?: string | null; value?: number; font?: string }[]; remove?: string[] }>(
    'change_variables', 'Adds, changes and removes the variables of a board, which are named colors, sizes and fonts, in one undo step. Fields of elements follow one given as "$Name": colors wherever there is a color, sizes in width, height, radius, stroke_width, font_size, gap and padding, fonts in font. Changing it here changes everything that follows it, on every page. To stop following, give the field a plain value. get_board lists the variables and how many elements use each.',
    object({
      document: DOCUMENT, kind: choice('Which kind to change.', Object.keys(KINDS)),
      set: list('Variables to add, or to change when there is one with the name.', object({
        name: text('Name, such as "Accent", or "Accent / Hover" for Hover in the group Accent. Case does not matter.', { minLength: 1 }), new_name: text('Renames it. Another group moves it there.', { minLength: 1 }),
        light: color('Value of a color, needed for a new one.'), dark: { type: ['string', 'null'], description: 'Value of a color on frames whose theme is dark. null uses the light one there too.' },
        value: number('Value of a size, needed for a new one.', 0, MAX_SIZE), font: text('Font family of a font, needed for a new one. list_fonts has the names. Empty for the usual font.')
      }, ['name']), 1, MAX_COLORS),
      remove: list('Names of variables to remove. What follows one keeps the value it has.', { type: 'string' }, 1, MAX_COLORS)
    }, ['kind']),
    (a) => {
      const { board } = boardOf(a.document), [key, needed, fields] = KINDS[a.kind], before: Variable[] = board.get()[key]
      if (!a.set && !a.remove) throw new Error('Give set, remove, or both.')
      let next = before
      const plain = (v: string, at: string) => { if (v.startsWith('$')) throw new Error(`${at} must be a plain color.`); checkColor(v, at); return v }
      const tidy = (name: string, at: string) => { const s = splitName(name), all = joinName(s.group, s.name); if (!s.name) throw new Error(`${at} must not be empty.`); return all }
      for (const [i, name] of (a.remove ?? []).entries()) {
        const v = named(next, name)
        if (!v) throw new Error(`remove[${i}]: there is no ${a.kind} named "${name}". ${suggest(next, name)}`)
        next = next.filter((x) => x !== v)
      }
      for (const [i, s] of (a.set ?? []).entries()) {
        const at = `set[${i}]`, v = named(next, s.name), taken = s.new_name !== undefined && named(next, s.new_name)
        const other = (['light', 'dark', 'value', 'font'] as const).find((k) => s[k] !== undefined && !fields.includes(k))
        if (other) throw new Error(`${at}.${other} does not apply to kind ${a.kind}, which has ${fields.join(' and ')}.`)
        if (taken && taken !== v) throw new Error(`${at}.new_name: there already is a ${a.kind} named "${taken.name}".`)
        if (!v && s[needed] === undefined) throw new Error(`${at}.${needed} is required for the new ${a.kind} "${s.name}".`)
        const values = {
          ...(s.light !== undefined ? { light: plain(s.light, `${at}.light`) } : {}), ...(s.dark !== undefined ? { dark: s.dark === null ? undefined : plain(s.dark, `${at}.dark`) } : {}),
          ...(s.value !== undefined ? { value: s.value } : {}), ...(s.font !== undefined ? { font: fontFor(s.font, `${at}.font`) } : {}), ...(s.new_name !== undefined ? { name: tidy(s.new_name, `${at}.new_name`) } : {})
        }
        next = v ? next.map((x) => (x === v ? { ...x, ...values } : x)) : [...next, { id: uid(), name: tidy(s.name, `${at}.name`), ...values } as Variable]
      }
      if (next.length > MAX_COLORS) throw new Error(`A board can have ${MAX_COLORS} variables of a kind.`)
      const changed = JSON.stringify(next) === JSON.stringify(before) ? 0 : everywhere(board, () => {
        if (a.kind === 'color') board.setColors(next as BoardColor[])
        else if (a.kind === 'size') board.setSizes(next as BoardSize[])
        else board.setFonts(next as BoardFont[])
      })
      return { changed, ...variables(board, a.kind) }
    }),

  command<OnBoard & { ids: string[] }>('select_elements', 'Sets what is selected on screen, for example to point something out to the person. Other commands never need a selection. An empty list clears it. The page must be on screen.',
    object({ document: DOCUMENT, page: PAGE, ids: { ...IDS, minItems: 0 } }, ['ids']),
    (a) => atPage(a, a.ids, (board, away) => { onScreen(board, away, 'ids'); board.select(expand(board, a.ids)); return { selection: idList(board.get().selection) } }), { look: true }),

  command<OnBoard & { background?: string; camera?: { x?: number; y?: number; zoom?: number }; fit?: string[]; tool?: string; snap_to_objects?: boolean; snap_to_grid?: boolean; pen_curved?: boolean; style?: { fill?: string; stroke?: string; stroke_width?: number | string; dash?: 'solid' | 'dashed' | 'dotted'; opacity?: number }; open_card?: string | null }>(
    'set_board', 'Changes a board’s background, what the person sees of it, and their drawing settings. Only the background is part of the document and can be undone. On a page that is not on screen, camera and fit are kept for when it is shown. Returns the same as get_board.',
    object({
      document: DOCUMENT, page: PAGE, background: color('Background color, such as "#f6f7f9".'),
      camera: object({ x: number('Board x at the centre of the view.'), y: number('Board y at the centre of the view.'), zoom: number('1 is 100%.', MIN_ZOOM, MAX_ZOOM) }, [], 'Where to look. Parts you leave out stay the same.'),
      fit: { ...IDS, minItems: 0, description: 'Zoom to show these elements or folders. An empty list shows the whole page.' },
      tool: choice('Active tool. drawing is the freehand pencil, pen draws paths point by point, round-rect is a rectangle with a large corner radius. New elements get the style below.', Object.keys(TOOLS)), snap_to_objects: flag('Snap to other elements while dragging.'), snap_to_grid: flag('Snap to the 20 unit grid while dragging.'), pen_curved: flag('Whether the pen draws one flowing curve through the points a person clicks, instead of straight pieces.'),
      style: object({ fill: FIELDS.fill, stroke: FIELDS.stroke, stroke_width: FIELDS.stroke_width, dash: FIELDS.dash, opacity: FIELDS.opacity }, [], 'Default style of new shapes, paths, lines and drawings.'),
      open_card: { type: ['string', 'null'], description: 'Id of a markdown or html card to open in the large editor, or null to close it.' }
    }),
    async (a) => {
      if (a.camera && a.fit) throw new Error('camera: give either camera or fit, not both.')
      const near = [...(a.fit ?? []), ...(a.open_card ? [a.open_card] : [])]
      if (a.camera || a.fit) await withViewport(boardOf(a.document).board)
      const { board } = boardOf(a.document)
      // The background and the defaults are plain values, so a name stands for the value it has now.
      const { colors, sizes } = board.get(), plain = (v: string | undefined, at: string) => (v === undefined ? undefined : namedColor(colors, v, at).color)
      const background = plain(a.background, 'background'), fill = plain(a.style?.fill, 'style.fill'), stroke = plain(a.style?.stroke, 'style.stroke')
      const strokeWidth = a.style?.stroke_width === undefined ? undefined : namedSize(sizes, a.style.stroke_width, 'style.stroke_width').value
      if (background !== undefined) checkColor(background, 'background')
      if (fill !== undefined) checkColor(fill, 'style.fill', true)
      if (stroke !== undefined) checkColor(stroke, 'style.stroke')

      const page = atPage(a, near, (board, away) => {
        const shown = a.fit?.length ? expand(board, a.fit, 'fit').filter((id) => !board.get().elements.find((e) => e.id === id)!.hidden) : undefined
        if (shown && !shown.length) throw new Error('fit: these elements are all hidden.')
        if (a.open_card !== undefined) onScreen(board, away, 'open_card')
        if (typeof a.open_card === 'string' && elementOf(board, a.open_card, 'open_card').type !== 'doc') throw new Error(`open_card: "${a.open_card}" is not a markdown or html card.`)
        if (background !== undefined && background !== board.get().background) { board.commit((e) => e); board.set({ background }) }
        if (a.open_card !== undefined) board.set({ expanded: a.open_card, editing: null })
        if (a.fit) board.fit(shown)
        else if (a.camera) {
          const c = center(board.viewBox()), { viewport: v, camera } = board.get(), z = a.camera.zoom ?? camera.z
          board.setCamera({ x: (a.camera.x ?? c.x) - v.w / 2 / z, y: (a.camera.y ?? c.y) - v.h / 2 / z, z })
        }
        return board.get().page
      })
      if (a.style) {
        const { dash, opacity } = a.style
        board.set({ style: { ...board.get().style, ...(fill !== undefined ? { fill } : {}), ...(stroke !== undefined ? { stroke } : {}), ...(strokeWidth !== undefined ? { strokeWidth } : {}), ...(dash ? { dash } : {}), ...(opacity !== undefined ? { opacity } : {}) } })
      }
      if (a.tool) board.set({ tool: TOOLS[a.tool], editing: null })
      if (a.snap_to_objects !== undefined) board.set({ snapObjects: a.snap_to_objects })
      if (a.snap_to_grid !== undefined) board.set({ snapGrid: a.snap_to_grid })
      if (a.pen_curved !== undefined) board.set({ penCurved: a.pen_curved })
      return boardState({ ...a, page })
    })
]

/** What a picture or a file of a page is made of, picked before anything waits. */
export function pageParts(a: OnBoard, ids?: string[], region?: Region) {
  return atPage(a, ids ?? [], (board) => {
    const { elements, groups, background } = board.get(), only = ids && withFrameContents(elements, expand(board, ids)), box = region && toBox(region)
    const els = elements.filter((e) => !e.hidden && (!only || only.has(e.id)) && (!box || intersects(bounds(e), box)))
    if (!els.length && !box) throw new Error(ids ? 'ids: these elements are all hidden.' : 'This page has nothing visible to draw.')
    return { els, background, box, masks: masksOf(elements, groups) }
  })
}
/** Draws a page without the screen, so it works while the window is hidden. */
export async function boardPicture(a: OnBoard, ids: string[] | undefined, region: Region | undefined, maxSize: number): Promise<Uint8Array> {
  const { els, background, box, masks } = pageParts(a, ids, region), svg = await boardSvg(els, background, box, undefined, masks)
  const [, w, h] = /<svg [^>]*?width="([\d.]+)" height="([\d.]+)"/.exec(svg)!
  return window.api.svgToPng(svg, Math.min(2, maxSize / Math.max(Number(w), Number(h))))
}
