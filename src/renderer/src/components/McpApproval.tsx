import { Clock, FolderOpen, ShieldAlert, SquarePen } from 'lucide-react'
import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { APP_NAME, type McpApprovalRequest } from '../../../shared/api'
import { LineArt } from './Art'

/** Time to notice the dialog, so a click or key meant for something else cannot approve an app. */
const GUARD = 1000

/** Where the answer goes: the full host with its port, never shortened, and whether that is this computer. */
function target(url: string) {
  try {
    const { host, hostname } = new URL(url)
    return { host, local: hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d+){3}$/.test(hostname) }
  } catch { return { host: url, local: false } }
}

/** Keys and the clipboard belong to the open dialog. The canvas listens on the window and would act on them too. */
const own = (e: SyntheticEvent) => e.stopPropagation()
export const shield = { onKeyDown: own, onKeyUp: own, onCopy: own, onCut: own, onPaste: own }

/** Asks the user about each app that wants to sign in. This dialog is the only way to approve one. */
export function McpApproval() {
  const [queue, setQueue] = useState<McpApprovalRequest[]>([])
  const [ready, setReady] = useState(false)
  const [late, setLate] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const refuse = useRef<HTMLButtonElement>(null)
  const current = queue[0]
  const id = current?.id
  const next = () => setQueue((q) => q.slice(1))

  // The same request can arrive twice: as an event and in the list of open ones after a reload.
  useEffect(() => window.api.onMcpApproval((r) => setQueue((q) => (q.some((x) => x.id === r.id) ? q : [...q, r]))), [])

  useEffect(() => {
    if (id === undefined) return
    const el = dialog.current!, before = document.activeElement
    if (!el.open) el.showModal()
    el.focus()
    setLate(false)
    setReady(false)
    let timer = 0
    const arm = () => { clearTimeout(timer); setReady(false); timer = window.setTimeout(() => setReady(true), GUARD) }
    arm()
    // The app comes forward with the dialog, so the wait starts again when it gets the focus.
    window.addEventListener('focus', arm)
    return () => {
      clearTimeout(timer); window.removeEventListener('focus', arm)
      el.close()
      if (before instanceof HTMLElement) before.focus()
    }
  }, [id])
  // Gone with its time, unless the person is reading that it was too late.
  useEffect(() => {
    if (id === undefined || late) return
    const expiry = window.setTimeout(() => setQueue((q) => q.filter((x) => x.id !== id)), Math.max(0, current.expires - Date.now()))
    return () => clearTimeout(expiry)
  }, [id, late])
  // The answer that changes nothing has the keyboard, but only once it can be meant.
  useEffect(() => { if (ready || late) refuse.current?.focus() }, [ready, late])

  if (!current) return null
  const answer = async (allow: boolean) => {
    setReady(false)
    // Nobody waits for this answer any more: the only reason the app has to turn it down.
    try { await window.api.mcpApprovalReply({ id: current.id, allow }); next() } catch { setLate(true) }
  }
  const { host, local } = target(current.redirect)
  if (late) return (
    <dialog {...shield} ref={dialog} className="dialog approval short" role="alertdialog" tabIndex={-1} aria-labelledby="mcp-approval-title" aria-describedby="mcp-approval-text" onCancel={(e) => { e.preventDefault(); next() }}>
      <div className="dialog-body">
        <h2 id="mcp-approval-title">This request has expired</h2>
        <p id="mcp-approval-text">Nothing was allowed. To try again, start connecting from the app.</p>
      </div>
      <div className="foot"><button ref={refuse} type="button" className="button" onClick={next}>Close</button></div>
    </dialog>
  )
  return (
    <dialog {...shield} ref={dialog} className="dialog approval" role="alertdialog" tabIndex={-1} aria-labelledby="mcp-approval-title" aria-describedby="mcp-approval-text" onCancel={(e) => { e.preventDefault(); if (ready) void answer(false) }}>
      <div className="dialog-body">
        <LineArt of="request" />
        <h2 id="mcp-approval-title">Allow this app to use {APP_NAME}?</h2>
        <div id="mcp-approval-text">
          {/* What the app says about itself only appears here, as a fact. The question is always in our words. */}
          <dl className="facts selectable">
            <dt>App</dt>
            <dd><strong><bdi>{current.client}</bdi></strong><small>{current.site ? <>Described by <bdi>{current.site}</bdi></> : 'The app gave this name. It can’t be checked.'}</small></dd>
            <dt>Returns to</dt>
            <dd><strong className="address"><bdi>{host}</bdi></strong><small>{local ? 'An app on this computer' : 'A website, not this computer'}</small></dd>
          </dl>
          <h3>If you allow it, it can</h3>
          <ul className="points">
            <li><SquarePen /><span>Read, change and export your open documents</span></li>
            <li><FolderOpen /><span>Open and save documents anywhere on this computer</span></li>
            <li><Clock /><span>Come back at any time, until you disconnect it</span></li>
          </ul>
          <p className="caution"><ShieldAlert /><span>Only allow it if you started this a moment ago{local ? '' : <> and trust <bdi>{host}</bdi></>}.</span></p>
        </div>
        {queue.length > 1 && <p className="waiting">{queue.length - 1} more waiting</p>}
      </div>
      <div className="approval-actions">
        <button ref={refuse} type="button" className="button" disabled={!ready} onClick={() => void answer(false)}>Don’t allow</button>
        <button type="button" className="button" disabled={!ready} onClick={() => void answer(true)}>Allow</button>
      </div>
    </dialog>
  )
}
