import { areasIn, combineSelected, type Combine } from '../../canvas/combine'
import { masksOf, maskSelected, unmask } from '../../canvas/mask'
import { groupPaths } from '../../canvas/model'
import { acting, boardOf, DOCUMENT, editable, idList, IDS } from './context'
import { placed } from './elements'
import { choice, command, object, type Command } from './schema'

interface Args { document?: string; ids: string[]; action: Combine | 'mask' | 'unmask' }

/** Making one shape of several, and showing elements only inside another. */
export const shapeCommands: Command[] = [
  command<Args>('combine_elements', 'Combines closed shapes and paths into one path, or masks elements with a shape, in one undo step. Combining keeps the id, look, folder and stacking place of the lowest element, and curves stay curves. The other shapes go; words on them stay as text elements, and connectors stay attached. The result can have holes and separate parts, which read_elements returns as subpaths.',
    object({
      document: DOCUMENT, ids: { ...IDS, description: `${IDS.description} In any order: the stacking on the board decides which one is lowest.` },
      action: choice('union: one outline around all. subtract: cut the upper ones out of the lowest. intersect: only what all share. exclude: what an odd number of them cover. flatten: one path with the outlines of all, or a single shape as a path with its rounded corners as points. mask: show the others only inside the outline of the lowest, which must be a shape, closed path or image and is no longer drawn itself; they get a folder unless they have one to themselves, and everything later put above the mask in that folder is masked too. unmask: ids of masks, or of folders with masks in them, to show everything again.', ['union', 'subtract', 'intersect', 'exclude', 'flatten', 'mask', 'unmask'])
    }, ['ids', 'action']),
    ({ document, ids: given, action }) => {
      const { board } = boardOf(document), ids = editable(board, given), els = () => board.get().elements, one = (id: string) => els().find((e) => e.id === id)!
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
    })
]
