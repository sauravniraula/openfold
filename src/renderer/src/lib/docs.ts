import { create } from 'zustand'
import { kindFromName, type Api, type DocKind, type ExportFormat, type OpenedFile } from '../../../shared/api'
import { createBoard, withFrameContents, type Board } from '../canvas/board'
import type { Snap } from '../canvas/remote'
import { masksOf } from '../canvas/mask'
import { uid } from '../canvas/model'
import { finishPen } from '../canvas/pen'
import { exportBoard, exportText } from './export'
import { changed, isLive, join, leave, sent, useLive } from './live'
import type { Splice } from './merge'
import { loadRecent, noteRecent } from './recent'

interface Common { id: string; name: string; path: string | null; dirty: boolean; /** What was on disk when this was opened or saved. */ version?: string }
export interface TextDoc extends Common { kind: 'markdown' | 'html'; text: string; saved: string; /** Line ending of the file. `text` always uses \n, as the code editor does. */ eol: string; /** How others changed the text, and what it was before that. */ others?: { was: string; steps: Splice[][] } }
export interface CanvasDoc extends Common { kind: 'canvas'; board: Board }
export type Doc = TextDoc | CanvasDoc

interface State { docs: Doc[]; active: string | null; toast: { text: string; error?: boolean } | null; busy: string | null; autoSave: boolean }
export const useDocs = create<State>(() => ({ docs: [], active: null, toast: null, busy: null, autoSave: localStorage.getItem('auto-save') !== 'off' }))
const { getState: get, setState: set } = useDocs

const patch = (id: string, p: Partial<TextDoc> | Partial<CanvasDoc>) =>
  set((s) => ({ docs: s.docs.map((d) => (d.id === id ? ({ ...d, ...p } as Doc) : d)) }))

let anyDirty = false
useDocs.subscribe((s, was) => {
  // A tab that is closed, or whose file is gone, leaves the room it was in.
  if (s.docs !== was.docs) for (const { id } of was.docs) if (isLive(id) && !s.docs.find((d) => d.id === id)?.path) leaveRoom(id)
  const now = s.docs.some((d) => d.dirty)
  if (now !== anyDirty) window.api.setDirty((anyDirty = now))
})

let timer: ReturnType<typeof setTimeout>
export function toast(text: string, error = false) {
  clearTimeout(timer)
  set({ toast: { text, error } })
  timer = setTimeout(() => set({ toast: null }), error ? 7000 : 3500)
}
/** Failures arrive as errors from the page and as plain strings from the Rust core. */
const fail = (what: string, e: unknown) => toast(`${what}: ${e instanceof Error ? e.message : String(e)}`, true)

/** Names and first contents of new documents. */
export const UNTITLED: Record<DocKind, string> = { canvas: 'Untitled canvas', markdown: 'Untitled note', html: 'Untitled page' }
export const STARTER: Record<DocKind, string> = {
  canvas: '',
  markdown: '# Untitled\n\nStart writing.\n',
  html: '<!doctype html>\n<html>\n<head>\n<style>\n  body { font-family: system-ui; padding: 32px; }\n</style>\n</head>\n<body>\n  <h1>Hello</h1>\n</body>\n</html>\n'
}

/** On the web, a document with a file is edited together with others, and the room it is in saves it. `saved` is what the file holds, when more was changed since. */
function joinRoom(id: string, saved?: Snap | string) {
  const d = find(id)
  if (!d) return
  const board = d.kind === 'canvas' ? d.board : undefined, say = (text: string, error = false) => toast(`${find(id)?.name ?? d.name}: ${text}`, error)
  join(id, {
    kind: d.kind, board, say, path: () => find(id)?.path ?? null,
    text: () => { const x = find(id); return x && x.kind !== 'canvas' ? x.text : '' }, show: (text, steps) => { const x = find(id); if (x && x.kind !== 'canvas') patch(id, { text, others: steps && { was: x.text, steps } }) },
    dirty: (dirty) => patch(id, { dirty }), version: (version) => patch(id, { version }), readOnly: (on) => board?.setReadOnly(on),
    // Whoever deleted it here hears about it sooner, and closes the tab without a message.
    gone: () => void setTimeout(() => { const path = isLive(id) && find(id)?.path; if (!path) return; const { dirty } = find(id)!; detach(path); say(dirty ? 'The file no longer exists. Your latest changes are still in this tab.' : 'The file no longer exists.', true) }, 1000),
    alone: () => { const x = find(id); if (x) { patch(id, { dirty: x.kind === 'canvas' ? x.board.isDirty() : x.text !== x.saved }); saveSoon(id) } }
  }, saved)
}
function leaveRoom(id: string) {
  const d = find(id)
  leave(id)
  // Edits that did not arrive are unsaved for good, whatever else was saved.
  if (d?.dirty && d.kind === 'canvas') d.board.markSaved({ ...d.board.snapshot(), colors: [...d.board.get().colors] })
}

function addDoc(kind: DocKind, name: string, path: string | null, content: string, version?: string, replaces?: string) {
  const common = { id: `doc-${uid()}`, name, path, version, dirty: false }
  let doc: Doc
  if (kind === 'canvas') {
    const board = createBoard(content)
    doc = { ...common, kind, board }
    board.store.subscribe((s, was) => {
      const d = get().docs.find((x) => x.id === common.id), live = isLive(common.id), dirty = live ? d?.dirty : board.isDirty()
      if (d && d.dirty !== dirty) patch(common.id, { dirty })
      if (s.elements !== was.elements || s.groups !== was.groups || s.background !== was.background || s.colors !== was.colors || s.sizes !== was.sizes || s.fonts !== was.fonts || s.pages !== was.pages || (s.page === was.page && s.others !== was.others)) { if (live) changed(common.id); else saveSoon(common.id) }
    })
  } else {
    const text = content.replace(/\r\n?/g, '\n')
    doc = { ...common, kind, text, saved: text, eol: content.includes('\r\n') ? '\r\n' : '\n' }
  }
  set((s) => ({ docs: replaces ? s.docs.map((d) => (d.id === replaces ? doc : d)) : [...s.docs, doc], active: doc.id }))
  joinRoom(doc.id)
}

/** A tab without a file. `createDoc` in workspace.ts makes one in the library. */
export function newDoc(kind: DocKind) {
  const names = new Set(get().docs.map((d) => d.name))
  const stem = UNTITLED[kind]
  let name = stem
  for (let i = 2; names.has(name); i++) name = `${stem} ${i}`
  addDoc(kind, name, null, STARTER[kind])
}

export function openFile(f: OpenedFile) {
  void noteRecent(f.path)
  const existing = get().docs.find((d) => d.path === f.path)
  // Opening a file again shows what is on disk now, unless that would drop unsaved changes.
  if (existing && (isLive(existing.id) || existing.dirty || !f.version || f.version === existing.version)) return set({ active: existing.id })
  try { addDoc(f.kind, f.name, f.path, f.content, f.version, existing?.id) } catch (e) { fail(`Could not open ${f.name}`, e) }
}

export async function openRecent(path: string) {
  try {
    const f = await window.api.openRecent(path)
    if (f) openFile(f)
    else void loadRecent()
  } catch (e) { fail('Could not open the file', e) }
}
export const openDialog = async () => (await window.api.openDialog()).forEach(openFile)
export async function openDropped(files: File[]) {
  for (const f of files) {
    try { const o = await window.api.openDropped(f); if (o) openFile(o) } catch (e) { fail(`Could not open ${f.name}`, e) }
  }
}

/** Someone who may only read a document sees what others change, and nothing else changes it. */
const mayEdit = (id: string) => useLive.getState()[id]?.canEdit !== false
export const setText = (id: string, text: string) => {
  const d = get().docs.find((x) => x.id === id)
  if (!d || d.kind === 'canvas' || d.text === text || !mayEdit(id)) return
  if (isLive(id)) { patch(id, { text }); changed(id) } else { patch(id, { text, dirty: text !== d.saved }); saveSoon(id) }
}
export const activate = (id: string) => set({ active: id })
export const activeDoc = () => get().docs.find((d) => d.id === get().active)

/** A path still being drawn with the pen is part of the work, so it is finished before the document is saved, closed or exported. */
const settlePen = (id?: string | null) => { const d = get().docs.find((x) => x.id === id); if (d?.kind === 'canvas') finishPen(d.board) }


const inside = (d: Doc, path: string) => !!d.path && (d.path === path || d.path.startsWith(path + (path.startsWith('/') ? '/' : '\\')))
/** Tabs follow a file or folder that was renamed or moved. */
export function relocate(oldPath: string, newPath: string) {
  for (const d of get().docs) if (inside(d, oldPath)) {
    const path = newPath + d.path!.slice(oldPath.length)
    patch(d.id, { path, name: path.split(path.startsWith('/') ? '/' : '\\').pop()! })
  }
}
const rereading = new Set<string>()
/** Something else changed files in these folders, such as the sync. Tabs without unsaved edits then show what their file holds now. */
export function reread(dirs: string[]) {
  for (const { id, path } of get().docs) if (path && dirs.includes(path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))))) void rereadDoc(id)
}
async function rereadDoc(id: string) {
  const d = find(id), idle = (x?: Doc) => !!x?.path && !!x.version && !x.dirty && !isLive(id) && !saving.has(id)
  if (!d || !idle(d) || rereading.has(id)) return
  rereading.add(id)
  try {
    const f = await window.api.openPath(d.path!), now = find(id)
    if (!now || !idle(now) || now.path !== d.path || now.version !== d.version || f.version === now.version) return
    if (now.kind === 'canvas') {
      // As with changes of other people on the web: the view, the selection and the steps to undo stay.
      const { board } = now
      board.applyRemote(board.snapshot(), createBoard(f.content).snapshot())
      board.markSaved(board.snapshot())
      patch(id, { version: f.version, dirty: false })
    } else {
      const text = f.content.replace(/\r\n?/g, '\n')
      patch(id, { text, saved: text, eol: f.content.includes('\r\n') ? '\r\n' : '\n', version: f.version })
    }
  } catch { /* Gone, or not readable right now. Saving will say so. */ } finally { rereading.delete(id) }
}
/** The file or folder went to the trash. Tabs with unsaved edits stay open without a file, the others close. */
export function detach(path: string) {
  set((s) => {
    const docs = s.docs.filter((d) => d.dirty || !inside(d, path)).map((d) => (inside(d, path) ? { ...d, path: null } : d))
    const i = s.docs.findIndex((d) => d.id === s.active)
    return { docs, active: docs.some((d) => d.id === s.active) ? s.active : (docs[Math.min(i, docs.length - 1)]?.id ?? null) }
  })
}

const find = (id: string) => get().docs.find((d) => d.id === id)
const saving = new Map<string, { run: Promise<boolean>; auto: boolean }>()

/**
 * Saves one document at a time: a second request waits, then only writes if something is still unsaved.
 * A document without a file goes into the library, `as` asks for a place, and `store` is for callers that know the path.
 */
export async function saveDoc(id: string, as = false, store: Api['save'] = window.api.save, auto = false): Promise<boolean> {
  if (!auto) settlePen(id)
  if (isLive(id) && !as) {
    // There is no file to write: all of it is on the way already.
    if (await sent(id)) return true
    toast(`${find(id)?.name}: ${useLive.getState()[id]?.canEdit ? 'Your latest changes have not been saved yet. That happens as soon as there is a connection.' : 'Your latest changes cannot be saved here. Save a copy to keep them.'}`, true)
    return false
  }
  for (let running = saving.get(id); running; running = saving.get(id)) {
    // Cancelling the dialog answers every save that was waiting for it. Auto save has none, so its failure answers nothing.
    if (!(await running.run) && !running.auto) return false
    if (!as && !find(id)?.dirty) return true
  }
  const run = write(id, as, store, auto).finally(() => saving.delete(id))
  saving.set(id, { run, auto })
  return run
}

/** Why auto save last left a document alone. Said once, not after every change. */
const refused = new Map<string, string>()
const soon = new Map<string, { timer: ReturnType<typeof setTimeout>; first: number }>()
/** Without a file there is nowhere to save unasked: such a tab has no library, or its file went to the trash. */
const savesItself = (d?: Doc) => !!d?.dirty && !!d.path && get().autoSave && !isLive(d.id)
async function saveNow(id: string) {
  clearTimeout(soon.get(id)?.timer)
  soon.delete(id)
  if (savesItself(find(id))) await saveDoc(id, false, undefined, true)
}
/** Saves once nothing has changed for a second, and every ten seconds while changes go on. */
function saveSoon(id: string) {
  if (!get().autoSave) return
  const now = Date.now(), first = soon.get(id)?.first ?? now
  clearTimeout(soon.get(id)?.timer)
  soon.set(id, { first, timer: setTimeout(() => void saveNow(id), Math.min(1000, Math.max(0, first + 10_000 - now))) })
}
const saveAllNow = () => get().docs.forEach((d) => void saveNow(d.id))
// Whoever leaves the window may be about to use the file elsewhere.
window.addEventListener('blur', saveAllNow)

export function setAutoSave(on: boolean) {
  localStorage.setItem('auto-save', on ? 'on' : 'off')
  set({ autoSave: on })
  window.api.setAutoSave(on)
  if (on) saveAllNow()
  else { soon.forEach((s) => clearTimeout(s.timer)); soon.clear() }
}

async function write(id: string, as: boolean, store: Api['save'], auto: boolean): Promise<boolean> {
  const d = find(id)
  if (!d) return false
  const snap = d.kind === 'canvas' ? d.board.snapshot() : null
  const content = d.kind === 'canvas' ? d.board.serialize() : d.text.replaceAll('\n', d.eol)
  const taken = get().docs.flatMap((x) => (x.id !== id && x.path ? [x.path] : []))
  try {
    const r = await store({ path: as ? null : d.path, name: d.name, kind: d.kind, content, version: d.version, taken, choose: as, quiet: auto })
    if (!r) return false
    // A copy is another file, with a room of its own.
    leave(id)
    patch(id, { path: r.path, name: r.name, version: r.version })
    refused.delete(id)
    if (!auto) void noteRecent(r.path)
    // Edits made while the file was being written stay marked as unsaved.
    if (d.kind === 'canvas') { d.board.markSaved(snap!); patch(id, { dirty: d.board.isDirty() }) }
    else {
      const cur = find(id) as TextDoc | undefined
      if (cur) patch(id, { saved: d.text, dirty: cur.text !== d.text })
    }
    if (as || !d.path) joinRoom(id, d.kind === 'canvas' ? snap! : d.text)
    return true
  } catch (e) {
    const why = String(e instanceof Error ? e.message : e)
    if (!auto || refused.get(id) !== why) fail(auto ? 'Auto save stopped' : 'Could not save', e)
    if (auto) refused.set(id, why)
    return false
  }
}

async function mayClose(id: string): Promise<boolean> {
  // A save that is under way decides whether there is anything left to ask about.
  await saving.get(id)?.run
  await saveNow(id)
  if (isLive(id)) await sent(id)
  const d = find(id)
  if (!d?.dirty) return true
  set({ active: id })
  const answer = await window.api.confirmClose(d.name)
  // Asks again if something was typed while the file was being written.
  return answer === 'discard' || (answer === 'save' && (await saveDoc(id)) && mayClose(id))
}

const asking = new Set<string>()
/** `discard` closes without asking. */
export async function closeDoc(id: string, discard = false) {
  settlePen(id)
  if (asking.has(id) || closing) return
  asking.add(id)
  try {
    if (!discard && !(await mayClose(id))) return
  } finally { asking.delete(id) }
  set((s) => {
    const i = s.docs.findIndex((x) => x.id === id), docs = s.docs.filter((x) => x.id !== id)
    return { docs, active: s.active === id ? (docs[Math.min(i, docs.length - 1)]?.id ?? null) : s.active }
  })
}

let closing = false
/** Asks about every unsaved document, then lets the app quit. Cancelling any of them keeps everything open. */
export async function closeAll() {
  if (closing || asking.size) return
  closing = true
  try {
    get().docs.forEach((d) => settlePen(d.id))
    for (const { id } of get().docs) if (!(await mayClose(id))) return window.api.finishClose(false)
    window.api.finishClose(true)
  } finally { closing = false }
}

export async function exportDoc(format: ExportFormat) {
  settlePen(get().active)
  const d = activeDoc()
  if (!d || get().busy) return
  set({ busy: `Exporting ${format.toUpperCase()}…` })
  try {
    const name = kindFromName(d.name) ? d.name.replace(/\.[^.]+$/, '') : d.name
    let data: Uint8Array | string
    if (d.kind === 'canvas') {
      const { elements, groups, background, selection } = d.board.get()
      // A selected frame brings what is inside it.
      const chosen = withFrameContents(elements, selection)
      data = await exportBoard(format, selection.length ? elements.filter((e) => chosen.has(e.id)) : elements, background, name, masksOf(elements, groups))
    } else data = await exportText(format, d.kind, d.text, d.path, d.path ? await window.api.setPreview(`${d.id}-md`, '', d.path) : null, name)
    set({ busy: null })
    const path = await window.api.saveExport({ name, format, data })
    if (path) toast(`Exported to ${path}`)
  } catch (e) { fail('Export failed', e) } finally { set({ busy: null }) }
}
