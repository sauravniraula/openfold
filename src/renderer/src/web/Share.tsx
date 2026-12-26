import { Eye, Lock, RefreshCw, Share2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { canEdit, type CloudFile, type Share } from '../../../shared/cloud'
import { Dialog } from '../components/Dialog'
import { toast } from '../lib/docs'
import { fileAt } from './api'
import { CopyButton, Field, useAction, useLoad } from './forms'
import { call } from './http'
import './share.css'

/** Makes and turns off the link with which anyone can look at a document. */
function ShareDialog({ file, onClose }: { file: CloudFile; onClose: () => void }) {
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
    <Dialog title={`Share “${file.name}”`} className="share" onClose={onClose}>
      {!!problem && <div className="notice"><div role="alert"><strong>The link could not be loaded</strong><p>{problem instanceof Error ? problem.message : String(problem)}</p></div><div className="actions"><button type="button" className="button" onClick={() => void again()}>Try again</button></div></div>}
      {failed && <div className="notice" role="alert"><p>{failed.text}</p></div>}
      {!data && !problem && <div className="part"><p>Loading…</p></div>}
      {data && <div className="part">
        {share && <div className="form line" ref={link}>
          <Field label="Link" name="link" value={share.url} readOnly spellCheck={false} onFocus={(e) => e.target.select()} />
          <CopyButton text={share.url} />
        </div>}
        {!share && <p>Make a link for people who are not in this workspace. They need no account.</p>}
        <ul className="points">
          <li><Eye /><span>Anyone with the link can view the whole document{board ? ', with all of its pages' : ' and the pictures and other files it uses'}.</span></li>
          <li><RefreshCw /><span>They also see what is changed in it later.</span></li>
          <li><Lock /><span>They can’t edit it, and they see nothing else in this workspace.</span></li>
        </ul>
        {!share && <button type="button" className="primary" aria-disabled={busy} onClick={() => { if (!busy) create() }}>{busy ? 'Creating…' : 'Create link'}</button>}
      </div>}
      {share && <div className="part off">
        <p>Once it is turned off, this link will not work again. A new one will be different.</p>
        <button type="button" className="danger" aria-disabled={busy} onClick={() => { if (!busy) off() }}>{busy ? 'Turning off…' : 'Turn off link'}</button>
      </div>}
      <p className="share-done" role="status">{done}</p>
    </Dialog>
  )
}

const may = () => !!window.api.web && canEdit(window.api.web.workspace.role)

/** The button in the bar for the open document. Nothing for a file without a path, or for viewers. */
export function ShareButton({ path }: { path: string | null }) {
  if (!path || !may()) return null
  return <button type="button" className="panel-toggle" aria-label="Share" title="Share" aria-haspopup="dialog" onClick={() => openShare(path)}><Share2 size={16} /></button>
}

let root: Root | null = null
/** Opens the dialog for a document, from the menu of the sidebar as well. */
export function openShare(path: string): void {
  if (!may()) return
  const file = fileAt(path), before = document.activeElement
  if (!file) return toast('This document no longer exists, so it can’t be shared.', true)
  // A root of its own, because the sidebar can ask for it while no document is open.
  root ??= createRoot(document.body.appendChild(document.createElement('div')))
  root.render(<ShareDialog key={file.id} file={file} onClose={() => {
    root!.render(null)
    if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
  }} />)
}
