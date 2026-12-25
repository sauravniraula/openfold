import type { Board } from '../../canvas/board'
import { groupPaths, type El } from '../../canvas/model'
import { useDocs, type CanvasDoc, type Doc, type TextDoc } from '../docs'
import { list, text } from './schema'

/** Finding documents, elements and folders by id, with errors that tell the caller what to do instead. */

export const DOCUMENT = text('Id of an open document, from get_status. Leave out for the active one.')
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

export function elementOf(board: Board, id: string, field: string): El {
  const e = board.get().elements.find((x) => x.id === id)
  if (e) return e
  if (board.get().groups.some((g) => g.id === id)) throw new Error(`${field}: "${id}" is a folder, and this needs an element.`)
  throw new Error(`${field}: there is no element with the id "${id}" on this board.`)
}

const quoted = (ids: string[]) => ids.slice(0, 10).map((id) => `"${id}"`).join(', ')

/** Refuses ids that are neither an element nor a folder. */
export function known(board: Board, ids: string[], field = 'ids'): string[] {
  const { elements, groups } = board.get(), all = new Set([...elements.map((e) => e.id), ...groups.map((g) => g.id)])
  const missing = ids.filter((id) => !all.has(id))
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

/** Cuts text without splitting a surrogate pair: half of one cannot be sent as JSON. */
export function cut(s: string, from: number, to: number): string {
  const safe = (i: number) => (i > 0 && i < s.length && /[\uDC00-\uDFFF]/.test(s[i]) && /[\uD800-\uDBFF]/.test(s[i - 1]) ? i - 1 : i)
  return s.slice(safe(from), safe(to))
}
