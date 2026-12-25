import { areasIn, combineSelected, type Combine } from '../../canvas/combine'
import { bounds, union } from '../../canvas/geometry'
import { masksOf, maskSelected, unmask } from '../../canvas/mask'
import { groupPaths } from '../../canvas/model'
import { addSvg, canConvert, convertImages, type Added } from '../../canvas/svg-import'
import { acting, atPage, DOCUMENT, editable, elementOf, idList, IDS, PAGE, type OnBoard } from './context'
import { checkColor, color, placed, roundBox } from './elements'
import { choice, command, number, object, text, type Command } from './schema'

interface Args extends OnBoard { ids: string[]; action: Combine | 'mask' | 'unmask' }

interface SvgArgs extends OnBoard { svg?: string; image?: string; x?: number; y?: number; width?: number; height?: number; name?: string; color?: string }

/** Making one shape of several, SVG into shapes, and showing elements only inside another. */
export const shapeCommands: Command[] = [
  command<Args>('combine_elements', 'Combines closed shapes and paths into one path, or masks elements with a shape, in one undo step. Combining keeps the id, look, folder and stacking place of the lowest element, and curves stay curves. The other shapes go; words on them stay as text elements, and connectors stay attached. The result can have holes and separate parts, which read_elements returns as subpaths.',
    object({
      document: DOCUMENT, page: PAGE, ids: { ...IDS, description: `${IDS.description} In any order: the stacking on the board decides which one is lowest.` },
      action: choice('union: one outline around all. subtract: cut the upper ones out of the lowest. intersect: only what all share. exclude: what an odd number of them cover. flatten: one path with the outlines of all, or a single shape as a path with its rounded corners as points. mask: show the others only inside the outline of the lowest, which must be a shape, closed path or image and is no longer drawn itself; they get a folder unless they have one to themselves, and everything later put above the mask in that folder is masked too. unmask: ids of masks, or of folders with masks in them, to show everything again.', ['union', 'subtract', 'intersect', 'exclude', 'flatten', 'mask', 'unmask'])
    }, ['ids', 'action']),
    ({ ids: given, action, ...where }) => atPage(where, given, (board) => {
      const ids = editable(board, given), els = () => board.get().elements, one = (id: string) => els().find((e) => e.id === id)!
      if (action === 'unmask') {
        const masks = ids.filter((id) => one(id).mask)
        if (!masks.length) throw new Error('ids: none of these is a mask. read_elements names the masks of an element in masked_by.')
        unmask(board, masks)
        return { unmasked: idList(masks) }
      }
      if (action === 'mask') {
        const mask = acting(board, ids, () => { try { return maskSelected(board) } catch { throw new Error('ids: mask needs two or more visible elements, the lowest of them a shape, closed path or image that is not a mask yet.') } })
        const { elements, groups } = board.get(), masks = masksOf(elements, groups), folder = one(mask).groupId!
        return { mask, folder, name: groups.find((g) => g.id === folder)!.name, masked: idList(elements.filter((e) => groupPaths(groups)(e.groupId).includes(folder) && masks.over(e).some((m) => m.id === mask)).map((e) => e.id)) }
      }
      const areas = areasIn(ids.map(one)), least = action === 'flatten' ? 1 : 2
      if (areas.length < least) throw new Error(`ids: ${action} needs ${least} or more visible shapes or closed paths, and nothing else.`)
      return acting(board, ids, () => {
        const { id, texts } = combineSelected(board, action), e = one(id)
        return { created: placed(e), outlines: e.type === 'path' ? 1 + (e.subpaths?.length ?? 0) : 1, removed: idList(areas.map((a) => a.id).filter((a) => a !== id)), ...(texts.length ? { texts: texts.map((t) => placed(one(t))) } : {}) }
      })
    })),

  command<SvgArgs>('add_svg', 'Turns SVG into ordinary elements in a new folder, in one undo step, so that every part can be recolored and edited: give svg to add markup, or image to replace an SVG image on the board. Paths, basic shapes, groups, use, transforms, style sheets, strokes, and gradients become paths, shapes and lines. not_converted names what a board has no equivalent for, such as filters, patterns and text; it was left out or simplified. To keep an SVG exactly as it is, add it as an image with create_elements.',
    object({
      document: DOCUMENT, page: PAGE, svg: text('SVG markup, from <svg to </svg>.', { minLength: 1 }), image: text('Id of an SVG image. The shapes take its place, size, folder and rotation. Connectors attached to it stay where they are, with a loose end.'),
      x: number('Left edge of the picture, with y. Without both it goes to the right of everything else.'), y: number('Top edge of the picture.'),
      width: number('Width of the picture. Giving only width or only height keeps its proportions. Without both it has the size the SVG asks for, up to 800.', 0.01), height: number('Height of the picture.', 0.01),
      name: text('Name of the folder. The title in the SVG when left out.'), color: color('What currentColor in the SVG stands for, which most icons use. Black when left out.')
    }),
    ({ svg, image, x, y, width, height, name, color: ink, ...where }) => atPage(where, image !== undefined ? [image] : [], (board) => {
      const { selection, editing, elements } = board.get()
      if ((svg === undefined) === (image === undefined)) throw new Error('Give either svg or image.')
      if ((x === undefined) !== (y === undefined)) throw new Error('Give both x and y, or neither to have the picture placed for you.')
      if (ink !== undefined) checkColor(ink, 'color')
      let made: Added, missing: string[]
      if (image !== undefined) {
        if ([x, y, width, height, name, ink].some((v) => v !== undefined)) throw new Error('image: the shapes keep the place, size and name of the image. Leave out x, y, width, height, name and color.')
        const e = elementOf(board, image, 'image')
        editable(board, [image], 'image')
        if (!canConvert(e)) throw new Error(`image: "${image}" is not an SVG image that can be converted. An image of another kind, one used as a mask, and one inside an instance stay as they are.`)
        ;({ made: [made], missing } = convertImages(board, [image]))
      } else {
        const taken = union(elements.filter((e) => !e.hidden).map(bounds))
        made = addSvg(board, svg!, { corner: x !== undefined ? { x, y: y! } : { x: taken ? Math.ceil(taken.x + taken.w) + 40 : 0, y: Math.round(taken?.y ?? 0) }, width, height, name, ink })
        missing = made.missing
      }
      // What the person has selected stays as it was.
      const ids = new Set(made.elements.map((e) => e.id)), live = board.get().elements.filter((e) => ids.has(e.id)), left = new Set(board.get().elements.map((e) => e.id))
      board.set({ selection: selection.filter((id) => left.has(id)), editing: editing && left.has(editing.id) ? editing : null })
      const parent = board.get().groups.find((g) => g.id === made.folder)?.parentId
      return { folder: made.folder, ...(parent ? { in_folder: parent } : {}), bounds: roundBox(union(live.map(bounds))!), count: live.length, created: live.slice(0, 200).map(placed), ...(live.length > 200 ? { not_listed: live.length - 200 } : {}), ...(missing.length ? { not_converted: missing } : {}) }
    }))
]
