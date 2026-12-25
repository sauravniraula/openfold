import { APP_NAME } from '../../../shared/api'
import { wholeGroups, type Board } from '../canvas/board'
import { bounds, inFrame, union } from '../canvas/geometry'
import { elementLabel, groupPaths, type El, type FrameEl } from '../canvas/model'
import { typeOf } from './commands/names'
import { toast, useDocs, type CanvasDoc } from './docs'

/** What a person has selected, named so that an AI app can find it: as data for get_status, and as text to paste into a chat. */

/** More than this says less, and would flood a chat. */
const MOST = 100

interface Selected { id: string; type: string; name: string; elements?: number; frame?: string; folder?: string; x: number; y: number; width: number; height: number }

/** Completely selected folders count as one thing. `row` is the folder whose row was clicked, for one that is all there is in another. */
export function selectionOf(board: Board, row?: string): { count: number; items: Selected[]; not_listed?: number } {
  const { elements, groups, selection } = board.get(), chosen = new Set(selection), path = groupPaths(groups), whole = wholeGroups({ elements, groups }, chosen)
  if (row) for (const id of path(row).slice(0, -1)) whole.delete(id)
  const things = new Map<string, El[]>()
  for (const e of elements) {
    if (!chosen.has(e.id)) continue
    const id = path(e.groupId).find((g) => whole.has(g)) ?? e.id, members = things.get(id)
    if (members) members.push(e)
    else things.set(id, [e])
  }
  const frames = elements.filter((e): e is FrameEl => e.type === 'frame'), byId = new Map(groups.map((g) => [g.id, g]))
  const items = [...things].slice(0, MOST).map(([id, members]): Selected => {
    const folder = byId.get(id), first = members.find((e) => e.type !== 'frame') ?? members[0], own = new Set(members.map((e) => e.id)), box = union(members.map(bounds))!
    const frame = frames.findLast((f) => !own.has(f.id) && (first.frameId ? f.id === first.frameId : inFrame(f, first))), parent = byId.get((folder ? folder.parentId : first.groupId) ?? '')
    return {
      id, type: folder ? (folder.instance ? 'component instance' : folder.component ? 'component' : 'folder') : typeOf(first), name: folder?.name ?? elementLabel(first),
      ...(folder ? { elements: members.length } : {}), ...(frame ? { frame: elementLabel(frame) } : {}), ...(parent ? { folder: parent.name } : {}),
      x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.w), height: Math.round(box.h)
    }
  })
  return { count: things.size, items, ...(things.size > MOST ? { not_listed: things.size - MOST } : {}) }
}

/** The page of a board that is on screen. */
export const openPage = (board: Board) => { const { pages, page } = board.get(); return pages.find((p) => p.id === page)! }

/** The selection in words, with everything an AI app needs to look it up through the MCP server. */
export function selectionText(d: CanvasDoc, row?: string): string {
  const { items, not_listed: more } = selectionOf(d.board, row), q = JSON.stringify
  const lines = items.map((s) => `- ${s.type} ${q(s.name)}, id ${s.id}${s.elements ? `, ${s.elements} element${s.elements === 1 ? '' : 's'}` : ''}${s.folder ? `, in folder ${q(s.folder)}` : ''}${s.frame ? `, on frame ${q(s.frame)}` : ''}, at ${s.x}, ${s.y}, ${s.width} x ${s.height}`)
  if (more) lines.push(`- and ${more} more, not listed here`)
  const how = d.path ? 'open_document with the path above, then read_elements with these ids' : `read_elements with document ${q(d.id)} and these ids`
  return `Selected on the page ${q(openPage(d.board).name)} of the ${APP_NAME} board ${q(d.name)} (${d.path ?? 'not saved yet'}):\n${lines.join('\n')}\nTo look at it, use the ${APP_NAME} MCP tools: ${how}.`
}

/** Copies a description of the selection for a chat with an AI app. */
export async function copyForAi(board: Board, row?: string) {
  const d = useDocs.getState().docs.find((x): x is CanvasDoc => x.kind === 'canvas' && x.board === board)
  if (!d || !board.get().selection.length) return
  // Nothing may come before this: web views only allow it right after a click or key.
  try { await navigator.clipboard.writeText(selectionText(d, row)) } catch { return toast('Could not copy. Try again.', true) }
  const on = await window.api.mcpStatus().then((s) => s.enabled, () => true)
  toast(on ? 'Copied. Paste it into a chat with your AI app.' : 'Copied. To let your AI app look it up, switch on the MCP server at the top right.')
}
