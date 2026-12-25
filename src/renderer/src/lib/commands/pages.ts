import { MAX_PAGES } from '../../canvas/model'
import { boardOf, DOCUMENT, editable, idList, IDS, pageFor, pageList, pageNamed, staying } from './context'
import { choice, command, integer, object, text, type Command } from './schema'

/** What each action needs besides `page`, and what else it takes. */
const USES: Record<string, { needs: string[]; takes?: string[] }> = {
  add: { needs: [], takes: ['name'] }, rename: { needs: ['page', 'name'] }, duplicate: { needs: ['page'], takes: ['name'] }, delete: { needs: ['page'] },
  move: { needs: ['page', 'position'] }, show: { needs: ['page'] }, move_elements: { needs: ['page', 'ids'] }
}

export const pageCommands: Command[] = [
  command<{ document?: string; action: string; page?: string; name?: string; position?: number; ids?: string[] }>(
    'edit_pages', 'Changes the pages of a board, each a canvas of its own; variables and components are shared by all of them. Each action is one undo step, except show, which changes nothing in the document. Returns the pages in order. The person keeps looking at the page they are on: only show, and deleting that page, open another. Other commands work on any page through their page field, so show is only needed for the person.',
    object({
      document: DOCUMENT,
      action: choice('add: a new empty page after the others. rename. duplicate: a copy with everything on it, right after the page. delete: the page and everything on it; a board keeps at least one. move: to another position in the list. show: open it on screen. move_elements: take ids from their page to this one, to the same coordinates, on top; frames bring their contents.', Object.keys(USES)),
      page: text('Id or name of the page to change, or for move_elements the one to move to. Needed for all actions but add.'), name: text('New name, for add, rename and duplicate.', { minLength: 1 }),
      position: integer('For move: place in the list, 1 is first.', 1, MAX_PAGES), ids: { ...IDS, description: `For move_elements. ${IDS.description}` }
    }, ['action']),
    (a) => {
      const { board } = boardOf(a.document), { needs, takes = [] } = USES[a.action]
      for (const k of ['page', 'name', 'position', 'ids'] as const) {
        if (a[k] === undefined && needs.includes(k)) throw new Error(`${k} is required for action ${a.action}.`)
        if (a[k] !== undefined && ![...needs, ...takes].includes(k)) throw new Error(`${k} does not apply to action ${a.action}.`)
      }
      const id = a.page === undefined ? '' : pageNamed(board, a.page).id, { pages } = board.get(), done = (page: string, more: object = {}) => ({ page, ...more, pages: pageList(board) })
      const full = () => { if (pages.length >= MAX_PAGES) throw new Error(`A board can have ${MAX_PAGES} pages.`) }
      switch (a.action) {
        case 'add': full(); return done(board.addPage(a.name, false)!)
        case 'rename': board.renamePage(id, a.name!); return done(id)
        case 'duplicate': {
          full()
          const copy = staying(board, () => {
            const made = board.duplicatePage(id), start = board.point()
            if (!made) throw new Error('page: the copy would be more than a board can hold.')
            if (a.name !== undefined) { board.renamePage(made, a.name); board.squash(start) }
            return made
          })
          return done(copy)
        }
        case 'delete':
          if (pages.length < 2) throw new Error('page: this is the only page of the board, which has to have one.')
          board.removePage(id)
          return { deleted: id, pages: pageList(board) }
        case 'move': board.movePage(id, a.position! - 1); return done(id)
        case 'show': board.showPage(id); return done(id)
        default: {
          const from = pageFor(board, undefined, a.ids)
          if (from === id) throw new Error('ids: these are on that page already.')
          const moved = board.onPage(from, () => board.moveToPage(id, editable(board, a.ids!)))
          if (!moved.length) throw new Error('ids: parts of an instance cannot leave it. Give the id of the instance, which is a folder.')
          return done(id, { moved: idList(moved) })
        }
      }
    })
]
