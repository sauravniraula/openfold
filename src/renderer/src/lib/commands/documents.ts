import { isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { EditorView } from 'codemirror'
import { kindFromName, type DocKind, type ExportFormat } from '../../../../shared/api'
import { canEdit } from '../../../../shared/cloud'
import type { Board } from '../../canvas/board'
import { parseBoard, serializeBoard, type DocEl } from '../../canvas/model'
import { activate, closeDoc, newDoc, openFile, saveDoc, setText, useDocs, type Doc, setAutoSave } from '../docs'
import { base64, exportBoard, exportText } from '../export'
import { isLive, sent } from '../live'
import { setTheme, THEMES, useTheme, type Theme } from '../theme'
import { openPage, selectionOf } from '../selection'
import { useWorkspace } from '../workspace'
import { boardPicture, pageParts, REGION, type Region } from './board'
import { atPage, cut, docOf, DOCUMENT, elementOf, IDS, PAGE, pageList, staying, textOf, type OnBoard } from './context'
import { panels } from './files'
import { absolutePath, choice, command, flag, integer, list, object, READS, text, type Command } from './schema'

const EXTENSION: Record<DocKind, string> = { canvas: 'board', markdown: 'md', html: 'html' }
const KIND_NAME: Record<DocKind, string> = { canvas: 'board', markdown: 'markdown', html: 'html' }
const VIEWS: Record<string, string> = { editor: 'Editor', split: 'Split', preview: 'Preview' }

const section = (id: string) => document.querySelector<HTMLElement>(`section[data-doc="${id}"]`)
const viewButton = (id: string, view: string) => section(id)?.querySelector<HTMLElement>(`.document-bar button[aria-label="${VIEWS[view]}"]`)

/** The mounted code editor of a text tab. It owns that document's undo history. */
async function editorOf(id: string): Promise<EditorView | null> {
  const until = Date.now() + 1000
  for (;;) {
    const dom = section(id)?.querySelector<HTMLElement>('.cm-editor'), view = dom && EditorView.findFromDOM(dom)
    if (view || Date.now() > until) return view ?? null
    // A tab that was just created is drawn a moment later. Timers also run while the window is hidden, frames do not.
    await new Promise((done) => setTimeout(done, 10))
  }
}

/** Changes a text tab through its editor as one undo step, touching only what differs so the person's cursor stays put. */
async function write(id: string, fn: (now: string) => string): Promise<string> {
  const view = await editorOf(id), now = view ? view.state.doc.toString() : textOf(id).text, next = fn(now)
  if (next === now) return next
  if (!view) { setText(id, next); return next }
  const most = Math.min(now.length, next.length)
  let from = 0, tail = 0
  while (from < most && now[from] === next[from]) from++
  while (tail < most - from && now.at(-1 - tail) === next.at(-1 - tail)) tail++
  view.dispatch({ changes: { from, to: now.length - tail, insert: next.slice(from, next.length - tail) }, annotations: isolateHistory.of('full') })
  return next
}

function cardOf(board: Board, id: string): DocEl {
  const e = elementOf(board, id, 'element')
  if (e.type !== 'doc') throw new Error(`element: "${id}" is not a markdown or html card. Use update_elements to change its text.`)
  return e
}
/** Refuses what only boards have. */
function onlyBoards(a: object, ...keys: string[]) {
  for (const k of keys) if ((a as Record<string, unknown>)[k] !== undefined) throw new Error(`${k} only applies to boards.`)
}

function summary(d: Doc) {
  return {
    id: d.id, name: d.name, kind: KIND_NAME[d.kind], path: d.path, unsaved: d.dirty, active: d.id === useDocs.getState().active,
    ...(d.kind === 'canvas' ? { elements: pageList(d.board).reduce((n, p) => n + p.elements, 0), pages: d.board.get().pages.length, page: openPage(d.board) } : { characters: d.text.length })
  }
}

/** What the person has selected on the board in front of them, if anything. */
function picked() {
  const { docs, active } = useDocs.getState(), d = docs.find((x) => x.id === active)
  return d?.kind === 'canvas' && d.board.get().selection.length ? { selection: { document: d.id, page: openPage(d.board), ...selectionOf(d.board) } } : {}
}

function checkFree(path: string, kind: DocKind, own?: string) {
  if (kindFromName(path) !== kind) throw new Error(`path must end in .${EXTENSION[kind]} for this kind of document.`)
  const other = useDocs.getState().docs.find((d) => d.path === path && d.id !== own)
  if (other) throw new Error(`path: this file is open in another tab (${other.id}).`)
}
/** The text document that a command without an element is for. */
const sourceOf = (a: OnBoard) => { const d = textOf(a.document); onlyBoards(a, 'page'); return d }
const lines = (s: string) => s.replace(/\r\n?/g, '\n')
/** The interface reports failures as a notice; a caller needs them as an error. */
const failure = (or: string) => new Error(useDocs.getState().toast?.error ? useDocs.getState().toast!.text : or)
const added = () => { const { docs, active } = useDocs.getState(); return docs.find((d) => d.id === active)! }

async function open(path: string) {
  const file = await window.api.mcpOpenPath(path), before = useDocs.getState().docs.find((d) => d.path === file.path)
  openFile(file)
  const d = useDocs.getState().docs.find((x) => x.path === file.path)
  if (!d) throw failure(`Could not open ${file.name}`)
  // A clean tab whose file changed on disk is replaced by a fresh one.
  return { ...summary(d), ...(before ? (before.id === d.id ? { already_open: true } : { reloaded: true }) : {}) }
}

/** Saves to a path without any of the questions the interface would ask. */
async function store(d: Doc, path: string, overwrite = false) {
  const own = path === d.path
  let problem: unknown
  const saved = await saveDoc(d.id, !own, async ({ content, version }) => {
    try {
      if (own && !overwrite && version) {
        // A file that is gone is simply written again.
        const now = await window.api.mcpOpenPath(path).catch(() => null)
        if (now?.version && now.version !== version && now.content !== content) throw new Error(`"${d.name}" was changed by another program since it was opened. Pass overwrite: true to replace those changes, or another path to keep both.`)
      }
      return await window.api.mcpWritePath(path, content, own || overwrite)
    } catch (e) { problem = e; return null }
  })
  if (problem) throw problem
  if (!saved) throw failure('Could not save.')
}

/** Shrinks a PNG to a longest side, optionally cutting out a region given in page pixels. */
async function fitPicture(png: Uint8Array, pageWidth: number, maxSize: number, region?: Region): Promise<string> {
  const img = new Image(), url = URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' }))
  try {
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('The page could not be drawn.')); img.src = url })
    const k = img.naturalWidth / pageWidth
    const cut = region ? { x: region.x * k, y: region.y * k, w: region.width * k, h: region.height * k } : { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight }
    const scale = Math.min(1, maxSize / Math.max(cut.w, cut.h))
    if (scale === 1 && !region) return base64(png)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(cut.w * scale)); canvas.height = Math.max(1, Math.round(cut.h * scale))
    canvas.getContext('2d')!.drawImage(img, -cut.x * scale, -cut.y * scale, img.naturalWidth * scale, img.naturalHeight * scale)
    return canvas.toDataURL('image/png').split(',')[1]
  } finally { URL.revokeObjectURL(url) }
}

const OVERWRITE = flag('Replace a file that already exists. Without it, an existing file is an error.')
const ELEMENT = text('Id of a markdown or html card, when the document is a board.')

const ABOUT = 'For a board, page is the one on screen; get_board lists them all. selection is what the person has selected on the board in front, which is what they mean by "this"; its ids work in read_elements and every other command. Call this first. Documents are boards (.board, a drawing canvas without edges), markdown (.md) or html (.html).'

export const documentCommands: Command[] = [
  command('get_status', 'Lists the open documents (tabs) with their ids, kind, path and unsaved state, the library (the folder the person keeps documents in), which panels show, the theme, and whether auto save is on. ' + ABOUT,
    object({}), async () => {
      const { web } = window.api, { docs, autoSave } = useDocs.getState()
      return { documents: docs.map(summary), library: useWorkspace.getState().root, panels: panels(), theme: useTheme.getState().theme, ...(web ? { read_only: !canEdit(web.workspace.role) } : { auto_save: autoSave }), ...picked() }
    }, { ...READS, web: { description: 'Lists the documents that are open in the browser tab of the person with their ids, kind, path and unsaved state, the library (the workspace of the person; every path starts with its path), which panels show, and the theme. read_only is true when the person can only view the workspace. A document that has a path saves itself, and unsaved is true until its latest changes have arrived. ' + ABOUT } }),

  command<{ theme: Theme }>('set_theme', 'Sets the look of the interface. It does not change documents.',
    object({ theme: choice('system follows the device.', THEMES) }, ['theme']), async (a) => { setTheme(a.theme); return { theme: a.theme } }),

  command<{ on: boolean }>('set_auto_save', 'Turns auto save on or off. When on, documents that have a file are saved about a second after a change. It never overwrites what another program changed in the file.',
    object({ on: flag('Whether documents save themselves.') }, ['on']), async (a) => { setAutoSave(a.on); return { auto_save: a.on } }, { web: false }),

  command('show_window', 'Brings the Openpleat window to the front, opening it if the app runs hidden in the background. Nothing else needs the window to be visible; use this when the person should look at something.',
    object({}), async () => { await window.api.showWindow(); return { shown: true } }, { web: false }),

  command<{ kind: string; text?: string; path?: string; overwrite?: boolean }>('create_document', 'Creates a document in a new tab and makes it active. With a path it is saved there right away; without one it stays unsaved. Use a path inside the library (see get_status) unless the person wants it elsewhere. Returns its id.',
    object({ kind: choice('Kind of document.', ['board', 'markdown', 'html']), text: text('Full text of a markdown or html document. Fill a board with create_elements.'), path: absolutePath('File to create, ending in .board, .md or .html.'), overwrite: OVERWRITE }, ['kind']),
    async (a) => {
      const kind: DocKind = a.kind === 'board' ? 'canvas' : (a.kind as DocKind)
      if (kind === 'canvas' && a.text !== undefined) throw new Error('text does not apply to a board. Create it, then use create_elements.')
      if (a.path === undefined) {
        if (a.overwrite !== undefined) throw new Error('overwrite needs a path.')
        newDoc(kind)
        const { id } = added()
        if (a.text !== undefined) { const next = lines(a.text); await write(id, () => next) }
        return summary(docOf(id))
      }
      checkFree(a.path, kind)
      return open((await window.api.mcpWritePath(a.path, kind === 'canvas' ? serializeBoard([], parseBoard('').background) : (a.text ?? ''), a.overwrite ?? false)).path)
    }, { web: { description: 'Creates a document in a new tab and makes it active. Give a path inside the library (see get_status): the document is then kept in the workspace, where others can open it, and saves itself from there on. Without one it is only in this browser tab until save_document gives it a path. Returns its id.' } }),

  command<{ path: string }>('open_document', 'Opens a .board, .md or .html file in a tab and makes it active. If it is already open, switches to that tab and keeps its unsaved changes; without any, it shows what is in the file now.',
    object({ path: absolutePath('File to open.') }, ['path']), (a) => open(a.path), { look: true }),

  command<{ document: string; view?: string }>('show_document', 'Switches to an open tab. For markdown and html, and for a board with a card open in the large editor (open_card in set_board), view also chooses what the editor shows. Commands work on background tabs too, so this is only needed for the person.',
    object({ document: { ...DOCUMENT, description: 'Id of an open document, from get_status.' }, view: choice('Source editor, both side by side, or the rendered page.', Object.keys(VIEWS)) }, ['document']),
    async (a) => {
      const d = docOf(a.document)
      if (a.view !== undefined) {
        if (d.kind === 'canvas' && !d.board.get().expanded) throw new Error('view: a board only has views while a card is open. Use set_board with open_card first.')
        await editorOf(d.id)
        const button = viewButton(d.id, a.view)
        if (!button) throw new Error('view: this tab is not ready yet. Try again.')
        button.click()
      }
      activate(d.id)
      return { ...summary(docOf(d.id)), ...(a.view ? { view: a.view } : {}) }
    }, { look: true }),

  command<{ document?: string; unsaved?: 'save' | 'discard' }>('close_document', 'Closes a tab. If it has unsaved changes you must say what happens to them; discard loses them for good.',
    object({ document: DOCUMENT, unsaved: choice('What to do with unsaved changes.', ['save', 'discard']) }),
    async (a) => {
      const { id } = docOf(a.document)
      // What was changed a moment ago is on its way and needs no question.
      if (isLive(id)) await sent(id)
      const d = docOf(id)
      if (d.dirty) {
        if (!a.unsaved) throw new Error(`"${d.name}" has unsaved changes. Pass unsaved: "save" or "discard".`)
        if (a.unsaved === 'save') {
          if (!d.path) throw new Error(`"${d.name}" was never saved. Use save_document with a path first, or pass unsaved: "discard".`)
          await store(d, d.path)
          // Someone may have kept typing while the file was written.
          if (docOf(d.id).dirty) throw new Error(`"${d.name}" changed while it was being saved, so it is still open.`)
        }
      }
      await closeDoc(d.id, true)
      return { closed: d.id, active: useDocs.getState().active }
    }, { keeps: true }),

  command<OnBoard & { element?: string; offset?: number; limit?: number }>('read_text', 'Reads the source of a markdown or html document, or of a card on a board. Long text comes in parts.',
    object({ document: DOCUMENT, page: PAGE, element: ELEMENT, offset: integer('Characters to skip; use next_offset from the last part.', 0, 1e9), limit: integer('Most characters to return, default 50000.', 100, 200_000) }),
    (a) => {
      const { element } = a, s = element !== undefined ? atPage(a, [element], (board) => cardOf(board, element)).content : sourceOf(a).text
      const part = cut(s, a.offset ?? 0, (a.offset ?? 0) + (a.limit ?? 50_000)), start = cut(s, 0, a.offset ?? 0).length
      return { text: part, total_characters: s.length, next_offset: start + part.length < s.length ? start + part.length : null }
    }, READS),

  command<OnBoard & { element?: string; text?: string; edits?: { old: string; new: string; all?: boolean }[] }>('edit_text', 'Changes the source of a markdown or html document, or of a card on a board, in one undo step. Pass text to replace everything, or edits for targeted changes. If any edit fails, nothing changes.',
    object({
      document: DOCUMENT, page: PAGE, element: ELEMENT, text: text('The complete new source.'),
      edits: list('Replacements, applied in order.', object({ old: text('Exact text to find, including line breaks. Must occur exactly once unless all is true.'), new: text('Replacement. Empty deletes.'), all: flag('Replace every occurrence.') }, ['old', 'new']))
    }),
    async (a) => {
      if ((a.text === undefined) === (a.edits === undefined)) throw new Error('Give either text or edits.')
      const apply = (now: string) => a.text !== undefined ? lines(a.text) : a.edits!.reduce((s, e, i) => {
        const old = lines(e.old), at = `edits[${i}].old`
        if (!old) throw new Error(`${at} must not be empty.`)
        const parts = s.split(old)
        if (parts.length === 1) throw new Error(`${at} was not found${i ? ' after the edits before it' : ''}. It must match the source exactly; check it with read_text.`)
        if (parts.length > 2 && !e.all) throw new Error(`${at} occurs ${parts.length - 1} times. Include more of the text around it, or set all to true.`)
        return parts.join(lines(e.new))
      }, now)
      const { element } = a
      if (element === undefined) {
        const { id, text: before } = sourceOf(a), next = await write(id, apply)
        return { document: id, changed: next !== before, characters: next.length }
      }
      return atPage(a, [element], (board) => {
        const card = cardOf(board, element), next = apply(lines(card.content))
        if (next !== card.content) board.patch([card.id], (e) => ({ ...(e as DocEl), content: next }))
        return { element: card.id, changed: next !== card.content, characters: next.length }
      })
    }),

  command<{ document?: string; path?: string; overwrite?: boolean }>('save_document', 'Saves a document to its file. With a path, saves it there and keeps working on that file (save as). A document that was never saved needs a path. If another program changed the file meanwhile, that is an error unless you overwrite.',
    object({ document: DOCUMENT, path: absolutePath('New file, ending in .board, .md or .html to match the document.'), overwrite: OVERWRITE }),
    async (a) => {
      const d = docOf(a.document), { path } = a
      if (path === undefined || path === d.path) {
        if (!d.path) throw new Error(`path is required, because "${d.name}" was never saved.`)
        await store(d, d.path, a.overwrite)
      } else {
        checkFree(path, d.kind, d.id)
        await store(d, path, a.overwrite)
      }
      return summary(docOf(d.id))
    }, { keeps: true, web: { description: 'Makes sure that a document is saved. One that has a path saves itself while it is edited, so this only waits until all of it has arrived, and is an error when it does not. With another path, saves it there and keeps working on that file (save as). A document that was never saved needs a path.' } }),

  command<OnBoard & { path: string; overwrite?: boolean; ids?: string[] }>('export_document', 'Writes a document as PDF, PNG, SVG or a self-contained HTML page, chosen by the ending of the path. Of a board it is one page. Cards on it stay live in HTML. Hidden elements are left out.',
    object({ document: DOCUMENT, page: PAGE, path: absolutePath('File to write, ending in .pdf, .png, .svg or .html.'), overwrite: OVERWRITE, ids: { ...IDS, description: 'For a board: export only these elements or folders. A frame brings what is on it.' } }, ['path']),
    async (a) => {
      const d = docOf(a.document), format = a.path.toLowerCase().split('.').pop() as ExportFormat
      if (!['pdf', 'png', 'svg', 'html'].includes(format)) throw new Error('path must end in .pdf, .png, .svg or .html.')
      const title = kindFromName(d.name) ? d.name.replace(/\.[^.]+$/, '') : d.name
      let data: Uint8Array | string
      if (d.kind === 'canvas') {
        const { els, background, masks } = pageParts(a, a.ids)
        data = await exportBoard(format, els, background, title, masks)
      } else {
        onlyBoards(a, 'ids', 'page')
        data = await exportText(format, d.kind, d.text, d.path, await baseOf(d), title)
      }
      return { path: (await window.api.mcpWritePath(a.path, data, a.overwrite ?? false)).path, format }
    }, { keeps: true }),

  command<OnBoard & { ids?: string[]; region?: Region; max_size?: number }>('take_picture', 'Returns a PNG image of a document so you can check your work. A page of a board is drawn from its elements, cropped to them plus a margin of 32 units, or to the region you give; selection and tools are not shown.',
    object({
      document: DOCUMENT, page: PAGE, ids: { ...IDS, description: 'For a board: draw only these elements or folders. A frame brings what is on it.' },
      region: { ...REGION, description: 'Part to draw: board units for a board, pixels from the top left for a page (840 wide for markdown, 1280 for html).' },
      max_size: integer('Longest side of the image in pixels, default 1600.', 64, 4096)
    }),
    async (a) => {
      const d = docOf(a.document), max = a.max_size ?? 1600
      if (d.kind === 'canvas') return { image: base64(await boardPicture(a, a.ids, a.region, max)) }
      onlyBoards(a, 'ids', 'page')
      const png = await exportText('png', d.kind, d.text, d.path, await baseOf(d)) as Uint8Array
      return { image: await fitPicture(png, d.kind === 'markdown' ? 840 : 1280, max, a.region) }
    }, READS),

  command<{ document?: string; action: 'undo' | 'redo'; steps?: number }>('undo_redo', 'Undoes or redoes changes to a document, including the person’s own. Every command that changes a document is one step. The steps of a board are those of all its pages, and changed_pages in the reply are the ids of those that look different now.',
    object({ document: DOCUMENT, action: choice('Direction.', ['undo', 'redo']), steps: integer('How many steps, default 1.', 1, 200) }, ['action']),
    async (a) => {
      const d = docOf(a.document), back = a.action === 'undo', steps = a.steps ?? 1
      let done = 0
      if (d.kind === 'canvas') {
        const { board } = d, { pen } = board.get()
        // While someone draws with the pen, undo would take back their last point instead.
        if (pen) board.set({ pen: null })
        const content = () => new Map(board.get().pages.map((p) => [p.id, board.pageContent(p.id)!])), old = content()
        // Undo opens the page of the change, which must not take the person away from theirs.
        staying(board, () => { for (; done < steps && (back ? board.get().canUndo : board.get().canRedo); done++) board[a.action]() })
        const changed = [...content()].flatMap(([id, c]) => { const was = old.get(id); return was && was.background === c.background && was.groups === c.groups && was.elements.length === c.elements.length && was.elements.every((e, i) => e === c.elements[i]) ? [] : [id] })
        if (pen) board.set({ pen })
        return { steps_done: done, changed_pages: changed, can_undo: board.get().canUndo, can_redo: board.get().canRedo }
      }
      const view = await editorOf(d.id)
      if (!view) throw new Error('The editor of this document is not ready yet. Try again.')
      while (done < steps && (back ? undo : redo)(view)) done++
      return { steps_done: done, can_undo: undoDepth(view.state) > 0, can_redo: redoDepth(view.state) > 0 }
    })
]

/** Address that relative images in a saved document load from. */
const baseOf = async (d: Doc) => (d.path ? window.api.setPreview(`${d.id}-md`, '', d.path) : null)
