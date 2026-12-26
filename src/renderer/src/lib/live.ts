import { create } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { DocKind } from '../../../shared/api'
import { canEdit, type Peer } from '../../../shared/cloud'
import type { Board } from '../canvas/board'
import type { Snap } from '../canvas/remote'
import type { Splice } from './merge'
import type { Room } from './room'

/**
 * Documents that several people have open at once, which only the web app has. This is the part that is always there: who is in
 * which document, and whether it is connected. What connects them comes with room.ts, and Yjs with it, when a document is joined.
 */

/** `connecting` is only the first time. The last four do not try again by themselves. */
export type LiveState = 'connecting' | 'live' | 'offline' | 'signed-out' | 'forbidden' | 'too-large' | 'broken'
export interface LiveDoc {
  state: LiveState
  canEdit: boolean
  /** Whether edits have not reached the server. */
  unsent: boolean
  /** The others, each once however often they have it open. */
  people: Peer[]
}
/** By the id of the tab. */
export const useLive = create<Record<string, LiveDoc>>(() => ({}))

/** What someone else is doing in a document, for each window they have it open in. */
export interface Other {
  client: number
  user: Peer
  /** Page of a board, and where the pointer is on it. */
  page?: string
  pointer?: { x: number; y: number }
  selection: string[]
  /** What is selected in a text. */
  caret?: { anchor: number; head: number }
}

/** What a room needs of the tab it is for. */
export interface Host {
  kind: DocKind
  path(): string | null
  board?: Board
  text(): string
  /** Shows a text with what others changed. `steps` are their changes one after the other, each with places as they were before it. */
  show(text: string, steps?: Splice[][]): void
  dirty(on: boolean): void
  version(v: string): void
  readOnly(on: boolean): void
  say(text: string, error?: boolean): void
  /** The file is gone, for everyone. */
  gone(): void
  /** The document has no room, so it is saved like any other. */
  alone(): void
}

const othersStore = () => createStore<Other[]>(() => [])
/** `opened` is what the tab showed at first: whatever is different later was changed here. */
interface Session { host: Host; opened: Snap | string; room: Room | null; others: ReturnType<typeof othersStore>; tries: number }
const sessions = new Map<string, Session>()
const { getState: get, setState: set } = useLive

function tell(id: string, p: Partial<LiveDoc>) {
  const was = get()[id], s = sessions.get(id)
  if (!was || !s || Object.entries(p).every(([k, v]) => was[k as keyof LiveDoc] === v)) return
  set({ [id]: { ...was, ...p } })
  if (p.unsent !== undefined && p.unsent !== was.unsent) s.host.dirty(p.unsent)
  if (p.canEdit !== undefined && p.canEdit !== was.canEdit) s.host.readOnly(!p.canEdit)
}

/** Joins the room of a document that was just opened. `opened` is what its file holds, when the tab has more already. Nothing happens in the desktop app. */
export function join(id: string, host: Host, opened: Snap | string = host.board ? host.board.snapshot() : host.text()) {
  const { web } = window.api
  if (!web || !host.path()) return
  leave(id)
  const s: Session = { host, opened, room: null, others: othersStore(), tries: 0 }, edit = canEdit(web.workspace.role)
  sessions.set(id, s)
  set({ [id]: { state: 'connecting', canEdit: edit, unsent: false, people: [] } })
  if (!edit) host.readOnly(true)
  if (typeof opened === 'string' && opened !== host.text()) tell(id, { unsent: true })
  void enter(id, s)
}
async function enter(id: string, s: Session) {
  const here = () => sessions.get(id) === s
  try {
    const [{ openRoom }, at] = await Promise.all([import('./room'), window.api.web!.live(s.host.path()!)])
    if (!here()) return
    if (!at) { leave(id); return s.host.alone() }
    s.room = openRoom(at, s.host, s.opened, { tell: (p) => { if (here()) tell(id, p) }, others: (all) => s.others.setState(all, true) })
  } catch {
    if (!here()) return
    tell(id, { state: 'offline' })
    const again = () => { clearTimeout(timer); window.removeEventListener('online', again); if (here()) void enter(id, s) }, timer = setTimeout(again, waitFor(s.tries++))
    window.addEventListener('online', again)
  }
}
export function leave(id: string) {
  const s = sessions.get(id)
  if (!s) return
  s.room?.leave()
  sessions.delete(id)
  const { [id]: was, ...rest } = get()
  set(rest, true)
  if (!was.canEdit) s.host.readOnly(false)
}
/** Longer after each try, and not the same for everyone, or all come back at once after an interruption. */
export const waitFor = (tries: number) => Math.min(30_000, 500 * 2 ** tries) * (0.5 + Math.random() / 2)

/** Something was changed in the tab. */
export function changed(id: string) {
  const s = sessions.get(id)
  if (s?.room) s.room.changed()
  else if (get()[id]?.canEdit) tell(id, { unsent: true })
}
export const isLive = (id: string) => sessions.has(id)
/** Whether edits have not reached the server, for the question when the page closes. */
export const unsent = (): boolean => Object.values(get()).some((d) => d.unsent)
/** Waits for edits that are on their way. False when they did not arrive in time. */
export async function sent(id: string, within = 3000): Promise<boolean> {
  sessions.get(id)?.room?.hurry()
  const { unsent, state } = get()[id] ?? {}
  if (!unsent) return true
  if (state !== 'live' && state !== 'connecting') return false
  return new Promise((done) => {
    const end = (ok: boolean) => { clearTimeout(timer); off(); done(ok) }, timer = setTimeout(() => end(false), within)
    const off = useLive.subscribe((s) => { if (!s[id]?.unsent) end(true) })
  })
}

const roomOf = (of: Board | string) => (typeof of === 'string' ? sessions.get(of) : [...sessions.values()].find((s) => s.host.board === of))
/** What the others do in a document, or nothing when nobody else can be in it. */
export const othersIn = (of: Board | string) => roomOf(of)?.others ?? null
/** Shows the others where one's own pointer is on a board. */
export const pointAt = (board: Board, at: { x: number; y: number } | null) => roomOf(board)?.room?.point(at)
/** Shows the others what is selected in a text. Null when nothing is. */
export const caretAt = (id: string, caret: Other['caret'] | null) => roomOf(id)?.room?.caret(caret)

/** People are told apart by one of eight colours, the same one everywhere. See presence.css. */
export function colorOf(user: string): number {
  let n = 0
  for (let i = 0; i < user.length; i++) n = (n * 31 + user.charCodeAt(i)) >>> 0
  return (n % 8) + 1
}
export const initials = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean), first = (w?: string) => (w ? [...w][0].toUpperCase() : '')
  return first(words[0]) + (words.length > 1 ? first(words.at(-1)) : '') || '?'
}
