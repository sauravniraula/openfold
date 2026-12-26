import { Eye, Link, Lock, Share2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { create } from 'zustand'
import { canEdit, type CloudFile, type Share } from '../../../shared/cloud'
import { Dialog, when } from '../components/Dialog'
import { toast } from '../lib/docs'
import { fileAt } from './api'
import { CopyButton, Field, useAction, useLoad } from './forms'
import { call } from './http'
import './share.css'

/** Makes and turns off the link with which anyone can look at a document. */
function ShareDialog({ file, right, onClose }: { file: CloudFile; /** Below the button in the bar, whose right edge this is. */ right?: number; onClose: () => void }) {
  const w = `/w/${file.workspace}`, path = `${w}/files/${file.id}/share`, board = file.kind === 'canvas'
  const { data, problem, again } = useLoad(async () => ({ share: (await call<Share[]>(`${w}/shares`)).find((s) => s.file === file.id) ?? null }))
  const { busy, problem: failed, run } = useAction()
  /** What was just done, for whoever can't see it. */
  const [done, setDone] = useState('')
  const link = useRef<HTMLDivElement>(null), share = data?.share
  const create = () => void run(async () => { await call<Share>(path, { method: 'PUT' }); await again(); setDone('The link is ready.') })
  const off = () => void run(async () => { await call(path, { method: 'DELETE' }); await again(); setDone('The link is turned off. It does not work any more.') })
  // The button that made the link is gone, so the keyboard goes on with the link.
  useEffect(() => { if (share && done) link.current?.querySelector('input')?.focus() }, [share, done])

  return (
    <Dialog title={`Share “${file.name}”`} className={right === undefined ? 'share short' : 'share popover'} style={right === undefined ? undefined : { marginRight: right }} onClose={onClose}>
      {!!problem && <div className="notice"><div role="alert"><strong>The link could not be loaded</strong><p>{problem instanceof Error ? problem.message : String(problem)}</p></div><div className="actions"><button type="button" className="button" onClick={() => void again()}>Try again</button></div></div>}
      {failed && <div className="notice" role="alert"><p>{failed.text}</p></div>}
      {!data && !problem && <div className="part"><p>Loading…</p></div>}
      {data && <div className="part">
        {share && <>
          <p className="share-state"><span className="status-mark" data-state="on" aria-hidden="true" /><strong>Anyone with the link can view</strong></p>
          <div className="share-link" ref={link}>
            <Field label="Link" name="link" value={share.url} readOnly spellCheck={false} onFocus={(e) => e.target.select()} />
            <CopyButton primary text={share.url} />
          </div>
        </>}
        {!share && <p>Make a link that anyone can open, without an account.</p>}
        <ul className="points">
          <li><Eye /><span>They see the whole {board ? 'board, with all of its pages,' : 'document, the pictures and other files it uses,'} and what changes in it later.</span></li>
          <li><Lock /><span>They can’t edit it, and see nothing else in {window.api.web!.workspace.name}.</span></li>
        </ul>
        {!share && <button type="button" className="primary" aria-disabled={busy} onClick={() => { if (!busy) create() }}><Link size={14} />{busy ? 'Creating…' : 'Create link'}</button>}
      </div>}
      {share && <div className="part off">
        <p>Made {when(share.created)}. Once it is off, this link never works again.</p>
        <button type="button" className="danger" aria-disabled={busy} onClick={() => { if (!busy) off() }}>{busy ? 'Turning off…' : 'Turn off link'}</button>
      </div>}
      <p className="share-done" role="status">{done}</p>
    </Dialog>
  )
}

/** Ids of the documents that have a link. */
const useShared = create<{ files: string[] }>(() => ({ files: [] }))
const look = async () => { if (may()) try { useShared.setState({ files: (await call<Share[]>(`/w/${window.api.web!.workspace.id}/shares`)).map((s) => s.file) }) } catch { /* The button then only says less. */ } }

const may = () => !!window.api.web && canEdit(window.api.web.workspace.role)

/** The button in the bar for the open document. Nothing for a file without a path, or for viewers. */
export function ShareButton({ path }: { path: string | null }) {
  const id = path && fileAt(path)?.id, shared = useShared((s) => s.files.includes(id ?? ''))
  useEffect(() => { void look() }, [path])
  if (!path || !may()) return null
  // That a document is out there is worth seeing before it is opened to more people.
  return <button type="button" className="button share-button" aria-haspopup="dialog" title={shared ? 'Anyone with the link can view this' : 'Share this document'} onClick={(e) => openShare(path, innerWidth - e.currentTarget.getBoundingClientRect().right)}>{shared ? <Link size={15} /> : <Share2 size={15} />}{shared ? 'Shared' : 'Share'}</button>
}

let root: Root | null = null
/** Opens the dialog for a document, from the menu of the sidebar as well. */
export function openShare(path: string, right?: number): void {
  if (!may()) return
  const file = fileAt(path), before = document.activeElement
  if (!file) return toast('This document no longer exists, so it can’t be shared.', true)
  // A root of its own, because the sidebar can ask for it while no document is open.
  root ??= createRoot(document.body.appendChild(document.createElement('div')))
  root.render(<ShareDialog key={file.id} file={file} right={right} onClose={() => {
    root!.render(null)
    void look()
    if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
  }} />)
}
