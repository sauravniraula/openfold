import { showPanel, usePanels, visible } from '../panels'
import { createEntry, moveEntry, renameEntry, setLibrary, toggleSidebar, trashEntry, useWorkspace } from '../workspace'
import { absolutePath, choice, command, flag, integer, object, text, type Command } from './schema'

const NEEDS: Record<string, ('name' | 'to')[]> = { create_file: ['name'], create_folder: ['name'], rename: ['name'], move: ['to'], trash: [], reveal: [] }

function root() {
  const open = useWorkspace.getState().root
  if (!open) throw new Error('The library is not available. The person can see why in the sidebar.')
  return open
}

/** The panels that are on screen. */
export const panels = () => ({ files: !useWorkspace.getState().collapsed, ...visible(usePanels.getState()) })

export const fileCommands: Command[] = [
  command<{ files?: boolean; layers?: boolean; properties?: boolean }>('set_panels', 'Shows or folds the panels around the documents: the files of the library, and the layers and properties beside a board. In a small window only one of layers and properties fits. Returns what shows.',
    object({ files: flag('The library on the left.'), layers: flag('The layers of a board.'), properties: flag('The properties of a board.') }),
    async (a) => {
      if (a.files !== undefined && a.files === useWorkspace.getState().collapsed) toggleSidebar()
      for (const k of ['layers', 'properties'] as const) if (a[k] !== undefined) showPanel(k, a[k]!)
      return panels()
    }),

  command<{ path?: string; move_files: boolean }>('set_library', 'Changes the folder the library is in, for everything the person makes from now on. Do this only when the person asked for it. Nothing is ever replaced: moving fails when the new folder has something of the same name.',
    object({ path: absolutePath('The new folder, which is made when it is missing. Leave out for the default folder of the app.'), move_files: flag('Whether the files move along. Otherwise they stay in the old folder, and the library shows what is in the new one.') }, ['move_files']),
    async (a) => ({ library: await setLibrary(a.path ?? null, a.move_files) })),

  command<{ path?: string; offset?: number; limit?: number }>('list_folder', 'Lists the files and folders directly inside the library, the one folder the person keeps documents in, or inside a folder of it. kind is folder, markdown, html, canvas (a board) or other.',
    object({ path: absolutePath('Folder inside the library. Leave out for the library itself.'), offset: integer('Entries to skip; use next_offset from the last page.', 0, 1e9), limit: integer('Page size, default 200.', 1, 1000) }),
    async (a) => {
      const path = a.path ?? root().path, offset = a.offset ?? 0, limit = a.limit ?? 200
      // The system promises no order, and pages must not overlap.
      const all = (await window.api.listDir(path)).sort((p, q) => Number(q.kind === 'folder') - Number(p.kind === 'folder') || (p.name < q.name ? -1 : 1))
      return { path, total: all.length, entries: all.slice(offset, offset + limit), next_offset: offset + limit < all.length ? offset + limit : null }
    }, true),

  command<{ action: string; path: string; name?: string; to?: string }>('change_files', 'Creates, renames, moves, trashes or reveals one file or folder in the library. create_file and create_folder make "name" inside the folder "path"; a new document also opens in a tab. Never replaces an existing file. trash uses the system trash; a tab with unsaved changes stays open without a file. Open tabs follow a renamed or moved file. reveal shows the file to the person in Finder or the file manager and changes nothing. undo_redo does not cover files.',
    object({
      action: choice('What to do.', Object.keys(NEEDS)), path: absolutePath('File or folder to change, or the folder to create in.'),
      name: text('Name with its ending, such as "plan.md" or "map.board", for create_file, create_folder and rename.', { minLength: 1 }), to: absolutePath('Folder to move into.')
    }, ['action', 'path']),
    async (a) => {
      root()
      const needs = NEEDS[a.action]
      for (const k of ['name', 'to'] as const) if ((a[k] !== undefined) !== needs.includes(k)) throw new Error(needs.includes(k) ? `${k} is required for action ${a.action}.` : `${k} does not apply to action ${a.action}.`)
      switch (a.action) {
        case 'create_file': case 'create_folder': return { entry: await createEntry(a.path, a.name!, a.action === 'create_folder') }
        case 'rename': return { entry: await renameEntry(a.path, a.name!) }
        case 'move': return { entry: await moveEntry(a.path, a.to!) }
        case 'reveal': await window.api.revealEntry(a.path); return { revealed: a.path }
        default: await trashEntry(a.path); return { trashed: a.path }
      }
    })
]
