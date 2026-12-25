import type { Board } from '../../canvas/board'
import { groupPaths, type El, type Page } from '../../canvas/model'
import { useDocs, type CanvasDoc, type Doc, type TextDoc } from '../docs'
import { list, text } from './schema'

/** Finding documents, pages, elements and folders, with errors that tell the caller what to do instead. */

export const DOCUMENT = text('Id of an open document, from get_status. Leave out for the active one.')
export const PAGE = text('Id or name of a page of the board. Left out, it is the page the given ids are on, or else the one on screen.')
export const IDS = list('Ids of elements or folders. A folder stands for everything in it.', { type: 'string' }, 1, 10_000)

export function docOf(id?: string): Doc {
  const { docs, active } = useDocs.getState(), d = docs.find((x) => x.id === (id ?? active))
  if (d) return d
  if (!docs.length) throw new Error('No document is open. Use create_document or open_document first.')
  throw new Error(`document: no open document has the id "${id}". Open documents: ${docs.map((x) => `${x.id} (${x.name})`).join(', ')}.`)
}
export function boardOf(id?: string): CanvasDoc {
  const d = docOf(id)
  if (d.kind !== 'canvas') throw new Error(`document: "${d.name}" is not a board. Use read_text and edit_text for it, or pass the id of a board.`)
  return d
}
export function textOf(id?: string): TextDoc {
  const d = docOf(id)
  if (d.kind === 'canvas') throw new Error(`document: "${d.name}" is a board. Pass "element" to work with a Markdown or HTML card on it.`)
  return d
}

/** What every command for a board takes. */
export interface OnBoard { document?: string; page?: string }

const quoted = (ids: string[]) => ids.slice(0, 10).map((id) => `"${id}"`).join(', ')
const labelled = (pages: Page[]) => `${pages.slice(0, 40).map((p) => `${p.name} (${p.id})`).join(', ')}${pages.length > 40 ? ' and more' : ''}`

/** A page by its id, or by a name that only one page has. */
export function pageNamed(board: Board, page: string, field = 'page'): Page {
  const { pages } = board.get(), named = (same: (p: Page) => boolean) => pages.filter(same), want = page.trim().toLowerCase()
  const exact = named((p) => p.id === page), hits = exact.length ? exact : named((p) => p.name.toLowerCase() === want)
  if (hits.length === 1) return hits[0]
  throw new Error(hits.length ? `${field}: ${hits.length} pages are named "${page}". Give the id of one: ${quoted(hits.map((p) => p.id))}.` : `${field}: this board has no page "${page}". It has: ${labelled(pages)}.`)
}
/** The pages of a board in order. */
export const pageList = (board: Board) => board.get().pages.map(({ id, name }) => ({ id, name, elements: board.pageContent(id)!.elements.length, ...(id === board.get().page ? { open: true } : {}) }))
/** The page a command works on: the one given, else the one its ids are on, else the one on screen. */
export function pageFor(board: Board, page?: string, ids: string[] = []): string {
  if (page !== undefined) return pageNamed(board, page).id
  const { page: open, pages, elements, groups } = board.get()
  if (pages.length < 2 || !ids.length) return open
  const here = new Set([...elements, ...groups].map((x) => x.id)), on = new Map<string, string>()
  for (const id of ids) { const p = here.has(id) ? open : board.pageOf(id); if (p && !on.has(p)) on.set(p, id) }
  if (on.size > 1) throw new Error(`These ids are on different pages: ${[...on].map(([p, id]) => `"${id}" on ${labelled(pages.filter((x) => x.id === p))}`).join(', ')}. Work on one page at a time.`)
  return [...on.keys()][0] ?? open
}
/**
 * Runs a part of a command that waits for nothing on its page. The board then has that page open, and afterwards the person
 * sees what they saw before. `away` tells that it is not the page on screen.
 */
export function atPage<T>({ document, page }: OnBoard, ids: string[], fn: (board: Board, away: boolean) => T): T {
  const { board } = boardOf(document), id = pageFor(board, page, ids)
  return id === board.get().page ? fn(board, false) : board.onPage(id, () => fn(board, true))
}
/** Runs something that may open another page, then goes back to the page the person is on, unless it is gone. */
export function staying<T>(board: Board, fn: () => T): T {
  const { page, selection, editing, textRange, expanded, pen } = board.get()
  try { return fn() } finally {
    const now = board.get()
    if (now.page !== page && now.pages.some((p) => p.id === page)) {
      board.showPage(page)
      const live = new Set(board.get().elements.map((e) => e.id))
      board.set({ selection: selection.filter((id) => live.has(id)), editing: editing && live.has(editing.id) ? editing : null, textRange: textRange && live.has(textRange.id) ? textRange : null, expanded: expanded && live.has(expanded) ? expanded : null, pen })
    }
  }
}
/** Refuses what only makes sense for the page the person is looking at. */
export function onScreen(board: Board, away: boolean, field: string) {
  const { pages, page } = board.get()
  if (away) throw new Error(`${field}: page ${labelled(pages.filter((p) => p.id === page))} is not on screen. Use edit_pages with action show first.`)
}
/** Why an id was not found, when it is on another page than the one a command was given. */
function elsewhere(board: Board, ids: string[], field: string) {
  const { pages, page } = board.get(), id = ids.find((x) => board.pageOf(x)), at = (p?: string) => labelled(pages.filter((x) => x.id === p))
  if (id) throw new Error(`${field}: "${id}" is on page ${at(board.pageOf(id))}, not on ${at(page)}.`)
}

export function elementOf(board: Board, id: string, field: string): El {
  const e = board.get().elements.find((x) => x.id === id)
  if (e) return e
  if (board.get().groups.some((g) => g.id === id)) throw new Error(`${field}: "${id}" is a folder, and this needs an element.`)
  elsewhere(board, [id], field)
  throw new Error(`${field}: there is no element with the id "${id}" on this board.`)
}
export function checkGroup(board: Board, id: string, field = 'folder') {
  if (board.get().groups.some((g) => g.id === id)) return
  elsewhere(board, [id], field)
  throw new Error(`${field}: there is no folder with the id "${id}" on this board.`)
}

/** Refuses ids that are neither an element nor a folder. */
export function known(board: Board, ids: string[], field = 'ids'): string[] {
  const { elements, groups } = board.get(), all = new Set([...elements.map((e) => e.id), ...groups.map((g) => g.id)])
  const missing = ids.filter((id) => !all.has(id))
  if (missing.length) elsewhere(board, missing, field)
  if (missing.length) throw new Error(`${field}: nothing on this board has the id ${quoted(missing)}.`)
  return ids
}

/** Element ids behind a list of element and folder ids, bottom to top. */
export function expand(board: Board, ids: string[], field = 'ids'): string[] {
  const s = new Set(known(board, ids, field)), path = groupPaths(board.get().groups)
  return board.get().elements.filter((e) => s.has(e.id) || path(e.groupId).some((g) => s.has(g))).map((e) => e.id)
}

/** Like `expand`, for changes: naming a locked element is an error, locked members of a folder stay as they are. */
export function editable(board: Board, ids: string[], field = 'ids'): string[] {
  const all = expand(board, ids, field), locked = new Set(board.get().elements.filter((e) => e.locked).map((e) => e.id))
  const stuck = ids.filter((id) => locked.has(id))
  if (stuck.length) throw new Error(`${field}: ${quoted(stuck)} locked. Unlock with edit_layers first.`)
  const out = all.filter((id) => !locked.has(id))
  if (!out.length) throw new Error(`${field}: everything in ${quoted(ids)} is locked. Unlock with edit_layers first.`)
  return out
}

/** Runs a board function that works on the selection, then gives the person their own selection back. */
export function acting<T>(board: Board, ids: string[], fn: () => T): T {
  const { selection, editing } = board.get()
  board.select(ids)
  try { return fn() } finally {
    const live = new Set(board.get().elements.map((e) => e.id))
    board.set({ selection: selection.filter((id) => live.has(id)), editing: editing && live.has(editing.id) ? editing : null })
  }
}

/** Long lists are cut, so one call cannot flood the caller. */
export const idList = (ids: string[]) => ({ count: ids.length, ids: ids.slice(0, 500), ...(ids.length > 500 ? { not_listed: ids.length - 500 } : {}) })

/** Runs a change and reports which elements are different, new or gone. */
export function tracked(board: Board, fn: () => void) {
  const old = new Map(board.get().elements.map((e) => [e.id, e]))
  fn()
  const now = board.get().elements, live = new Set(now.map((e) => e.id))
  return {
    changed: now.filter((e) => old.has(e.id) && old.get(e.id) !== e).map((e) => e.id),
    added: now.filter((e) => !old.has(e.id)),
    removed: [...old.keys()].filter((id) => !live.has(id))
  }
}

/** Runs a change of the whole board and counts the elements on all pages that are different. */
export function everywhere(board: Board, fn: () => void): number {
  const all = () => board.get().pages.flatMap((p) => board.pageContent(p.id)!.elements), old = new Set(all())
  fn()
  return all().filter((e) => !old.has(e)).length
}

/** Cuts text without splitting a surrogate pair: half of one cannot be sent as JSON. */
export function cut(s: string, from: number, to: number): string {
  const safe = (i: number) => (i > 0 && i < s.length && /[\uDC00-\uDFFF]/.test(s[i]) && /[\uD800-\uDBFF]/.test(s[i - 1]) ? i - 1 : i)
  return s.slice(safe(from), safe(to))
}
