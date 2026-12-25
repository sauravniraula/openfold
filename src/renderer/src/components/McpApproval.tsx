import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { APP_NAME, type McpApprovalRequest } from '../../../shared/api'
import './mcp.css'

/** Time to notice the dialog, so a click or key meant for something else cannot approve an app. */
const GUARD = 1000

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^\[|\]$/g, '') } catch { return url } }
const isLocal = (host: string) => host === 'localhost' || host === '::1' || host.startsWith('127.')

/** Keys and the clipboard belong to the open dialog. The canvas listens on the window and would act on them too. */
const own = (e: SyntheticEvent) => e.stopPropagation()
export const shield = { onKeyDown: own, onKeyUp: own, onCopy: own, onCut: own, onPaste: own }

/** Asks the user about each app that wants to sign in. This dialog is the only way to approve one. */
export function McpApproval() {
  const [queue, setQueue] = useState<McpApprovalRequest[]>([])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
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
    setError(null)
    setReady(false)
    let timer = 0
    const arm = () => { clearTimeout(timer); setReady(false); timer = window.setTimeout(() => setReady(true), GUARD) }
    arm()
    // The app comes forward with the dialog, so the wait starts again when it gets the focus.
    window.addEventListener('focus', arm)
    const expiry = window.setTimeout(() => setQueue((q) => q.filter((x) => x.id !== id)), Math.max(0, current.expires - Date.now()))
    return () => {
      clearTimeout(timer); clearTimeout(expiry); window.removeEventListener('focus', arm)
      el.close()
      if (before instanceof HTMLElement) before.focus()
    }
  }, [id])

  if (!current) return null
  const answer = async (allow: boolean) => {
    setReady(false)
    try { await window.api.mcpApprovalReply({ id: current.id, allow }); next() } catch (e) { setError(String(e)) }
  }
  const host = hostOf(current.redirect), local = isLocal(host)
  return (
    <dialog {...shield} ref={dialog} className="mcp-dialog mcp-approval" tabIndex={-1} aria-labelledby="mcp-approval-title" aria-describedby="mcp-approval-text" onCancel={(e) => { e.preventDefault(); if (error) next(); else if (ready) void answer(false) }}>
      <h2 id="mcp-approval-title">Allow “{current.client}” to use {APP_NAME}?</h2>
      <div id="mcp-approval-text">
        <p>It will be able to do everything you can do in {APP_NAME}: read, change and export your open documents, and open and save documents anywhere on this computer. You can disconnect it at any time in the MCP server settings.</p>
        <dl className="mcp-facts">
          <dt>Described by</dt>
          <dd className="mcp-site">{current.site ?? 'The app itself. Its name cannot be checked.'}</dd>
          <dt>Returns to</dt>
          <dd className="mcp-redirect"><strong>{local ? 'An app on this computer' : host}</strong> <span>{current.redirect}</span></dd>
        </dl>
        <p className="mcp-warning">{local ? 'Any app on this computer can use this name. ' : ''}Only allow it if you just started connecting this app yourself.</p>
      </div>
      {error && <p className="mcp-error" role="alert">{error}</p>}
      {queue.length > 1 && <p className="mcp-waiting">{queue.length - 1} more waiting</p>}
      <div className="mcp-actions">
        {error ? <button type="button" onClick={next}>Close</button> : <>
          <button type="button" disabled={!ready} onClick={() => void answer(false)}>Don’t allow</button>
          <button type="button" className="primary" disabled={!ready} onClick={() => void answer(true)}>Allow</button>
        </>}
      </div>
    </dialog>
  )
}
