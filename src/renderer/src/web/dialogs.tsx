import { Search, Upload, X } from 'lucide-react'
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DocKind } from '../../../shared/api'
import { KindIcon } from '../components/icons'
import { shield } from '../components/McpApproval'
import './dialogs.css'

/** The questions that the desktop app asks in dialogs of the system. One at a time, each a promise of the answer. */

let root: Root | null = null
let shown = 0
let last: Promise<unknown> = Promise.resolve()

/** Shows a dialog once those before it are answered. */
function show<T>(draw: (answer: (value: T) => void) => ReactNode): Promise<T> {
  const next = last.then(() => new Promise<T>((done) => {
    // A root of its own, so a question can be asked and answered whatever state the app is in.
    root ??= createRoot(document.body.appendChild(document.createElement('div')))
    // The key keeps two that follow each other apart.
    root.render(<Fragment key={++shown}>{draw((value) => { root!.render(null); done(value) })}</Fragment>)
  }))
  last = next.catch(() => {})
  return next
}

function Dialog({ title, className = '', alert, onCancel, children }: { title: string; className?: string; alert?: boolean; onCancel: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId()
  useLayoutEffect(() => {
    const el = ref.current!, before = document.activeElement
    el.showModal()
    ;(el.querySelector<HTMLElement>('[data-first]') ?? el).focus()
    return () => {
      el.close()
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog {...shield} ref={ref} className={`dialog ${className}`} role={alert ? 'alertdialog' : undefined} tabIndex={-1} aria-labelledby={`${id}t`} aria-describedby={alert ? `${id}d` : undefined} onCancel={(e) => { if (e.target !== e.currentTarget) return; e.preventDefault(); onCancel() }}>
      {alert
        ? <div className="dialog-body"><h2 id={`${id}t`}>{title}</h2><div id={`${id}d`}>{children}</div></div>
        : <><header className="dialog-head"><h2 id={`${id}t`}>{title}</h2><button type="button" aria-label="Close" title="Close" onClick={onCancel}><X size={16} /></button></header>{children}</>}
    </dialog>
  )
}

interface Choice<T> { value: T; label: string; look?: 'primary' | 'danger' }
/** `choices` stand from left to right. The one with a look is what the question is about, and has the keyboard. Escape gives `cancel`. */
function ask<T>(title: string, text: string, choices: Choice<T>[], cancel: T): Promise<T> {
  return show<T>((answer) => (
    <Dialog alert className="approval short question" title={title} onCancel={() => answer(cancel)}>
      <p className="selectable">{text}</p>
      <div className="foot">
        {choices.map((c) => <button key={c.label} type="button" data-first={c.look && ''} className={c.look === 'primary' ? 'primary' : `button ${c.look ?? ''}`} onClick={() => answer(c.value)}>{c.label}</button>)}
      </div>
    </Dialog>
  ))
}

export const tell = (title: string, text: string) => ask<void>(title, text, [{ value: undefined, label: 'OK', look: 'primary' }], undefined)

export const askClose = (name: string) => ask<'save' | 'discard' | 'cancel'>(`Save changes to “${name}”?`, 'Your changes will be lost if you don’t save them.',
  [{ value: 'discard', label: 'Don’t Save' }, { value: 'cancel', label: 'Cancel' }, { value: 'save', label: 'Save', look: 'primary' }], 'cancel')

export const askTrash = (name: string, unsaved: boolean) => ask(`Move “${name}” to the trash?`,
  `It goes away for everyone in this workspace.${unsaved ? ' It has unsaved changes. They stay open in a tab, so you can save them somewhere else.' : ''}`,
  [{ value: false, label: 'Cancel' }, { value: true, label: 'Move to Trash', look: 'danger' }], false)

export const askConflict = (name: string) => ask<'save-as' | 'overwrite' | 'cancel'>(`“${name}” was changed by someone else`, 'Saving here would overwrite those changes. Save your version under another name to keep both.',
  [{ value: 'cancel', label: 'Cancel' }, { value: 'overwrite', label: 'Overwrite' }, { value: 'save-as', label: 'Save As…', look: 'primary' }], 'cancel')

export const askReplace = (name: string) => ask(`“${name}” already exists. Replace it?`, 'Replacing it overwrites what it contains now.',
  [{ value: false, label: 'Cancel' }, { value: true, label: 'Replace', look: 'danger' }], false)

export interface Listed { path: string; name: string; kind: DocKind; folder: string }
const SHOWN = 200

/** A path of the workspace, or `upload` for files of this computer, which `pick` has asked for. */
export type Opened = { path: string } | { upload: File[] } | null
function OpenList({ files, pick, answer }: { files: Listed[]; pick: (() => Promise<File[]>) | null; answer: (value: Opened) => void }) {
  const [query, setQuery] = useState(''), [at, setAt] = useState(0)
  const list = useRef<HTMLUListElement>(null), id = useId()
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = files.filter((f) => { const text = `${f.folder}/${f.name}`.toLowerCase(); return words.every((w) => text.includes(w)) }), shown = found.slice(0, SHOWN)
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [at, query])
  const keys = (e: KeyboardEvent) => {
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + 8, PageUp: at - 8 }[e.key]
    if (to !== undefined) { e.preventDefault(); setAt(Math.max(0, Math.min(shown.length - 1, to))) }
    // An input method uses Enter for itself.
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing && shown[at]) { e.preventDefault(); answer({ path: shown[at].path }) }
  }
  return (
    <Dialog title="Open a document" className="pick" onCancel={() => answer(null)}>
      <label className="pick-search"><Search size={15} /><input
        data-first="" type="search" role="combobox" aria-expanded="true" aria-controls={`${id}l`} aria-activedescendant={shown[at] ? `${id}${at}` : undefined} aria-label="Search documents" placeholder="Search" autoComplete="off" spellCheck={false}
        value={query} onChange={(e) => { setQuery(e.target.value); setAt(0) }} onKeyDown={keys}
      /></label>
      <ul id={`${id}l`} role="listbox" aria-label="Documents" ref={list}>
        {shown.map((f, i) => (
          <li key={f.path} id={`${id}${i}`} role="option" aria-selected={i === at} title={f.path} onPointerMove={() => { if (i !== at) setAt(i) }} onClick={() => answer({ path: f.path })}>
            <KindIcon kind={f.kind} size={15} /><strong>{f.name}</strong><span>{f.folder}</span>
          </li>
        ))}
      </ul>
      {!shown.length && <p className="pick-none" role="status">{files.length ? 'No document has this name.' : 'There are no documents in this workspace yet.'}</p>}
      {found.length > SHOWN && <p className="pick-none">{found.length - SHOWN} more. Search to find them.</p>}
      {pick && <div className="foot pick-foot"><button type="button" className="button" onClick={() => void pick().then((upload) => { if (upload.length) answer({ upload }) })}><Upload size={15} />Upload from this computer…</button></div>}
    </Dialog>
  )
}
export const askOpen = (files: Listed[], pick: (() => Promise<File[]>) | null) => show<Opened>((answer) => <OpenList files={files} pick={pick} answer={answer} />)

/** `folder` is the path of a folder of the workspace. */
export interface Place { folder: string; name: string }
function SavePlace({ start, folders, problem, answer }: { start: Place; folders: { path: string; label: string }[]; problem: (place: Place) => string | null; answer: (value: Place | null) => void }) {
  const [name, setName] = useState(start.name), [folder, setFolder] = useState(start.folder), [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null), id = useId()
  // The ending is rarely what someone wants to change.
  useEffect(() => { const dot = start.name.lastIndexOf('.'); input.current!.setSelectionRange(0, dot > 0 ? dot : start.name.length) }, [start.name])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const place = { folder, name: name.trim() }, wrong = problem(place)
    if (!wrong) return answer(place)
    setError(wrong)
    input.current!.focus()
  }
  return (
    <Dialog title="Save as" className="place" onCancel={() => answer(null)}>
      <form onSubmit={submit}>
        <label htmlFor={`${id}n`}>Name</label>
        <input ref={input} data-first="" id={`${id}n`} value={name} autoComplete="off" spellCheck={false} aria-invalid={!!error} aria-describedby={error ? `${id}e` : undefined} onChange={(e) => { setName(e.target.value); setError(null) }} />
        {error && <small role="alert" id={`${id}e`}>{error}</small>}
        <label htmlFor={`${id}f`}>Folder</label>
        <select id={`${id}f`} value={folder} onChange={(e) => setFolder(e.target.value)}>{folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}</select>
        <div className="foot"><button type="button" className="button" onClick={() => answer(null)}>Cancel</button><button type="submit" className="primary">Save</button></div>
      </form>
    </Dialog>
  )
}
/** `problem` says why a place can't be used. */
export const askPlace = (start: Place, folders: { path: string; label: string }[], problem: (place: Place) => string | null) =>
  show<Place | null>((answer) => <SavePlace start={start} folders={folders} problem={problem} answer={answer} />)

/** Asks the browser for files of this computer. Empty when nothing was picked. Must run in a click. */
export function pickFiles(accept: string): Promise<File[]> {
  const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept, hidden: true })
  // Safari forgets inputs that are not on the page.
  document.body.append(input)
  return new Promise<File[]>((done) => {
    input.onchange = () => done([...(input.files ?? [])])
    input.oncancel = () => done([])
    input.click()
  }).finally(() => input.remove())
}
