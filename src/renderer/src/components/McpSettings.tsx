import { useEffect, useRef, useState, type ReactNode } from 'react'
import { APP_NAME, type McpStatus } from '../../../shared/api'
import { shield } from './McpApproval'
import './mcp.css'

function Switch({ label, hint, on, disabled, onChange }: { label: string; hint: string; on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  const id = `mcp-${label.toLowerCase().replaceAll(' ', '-')}`
  return (
    <div className="mcp-switch">
      <input id={id} type="checkbox" role="switch" checked={on} disabled={disabled} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.target.checked)} />
      <div><label htmlFor={id}>{label}</label><p id={`${id}-hint`} className="muted">{hint}</p></div>
    </div>
  )
}

function Copy({ text, children }: { text: string; children: ReactNode }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2500)
    return () => clearTimeout(timer)
  }, [state])
  const copy = () => navigator.clipboard.writeText(text).then(() => setState('copied'), () => setState('failed'))
  return <button type="button" className="mcp-copy" onClick={() => void copy()}><span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy. Select the text instead' : children}</span></button>
}

function ago(time: number | null) {
  if (time === null) return 'Not used yet'
  const minutes = Math.round((time - Date.now()) / 60_000), format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (minutes > -2) return 'Used just now'
  if (minutes > -60) return `Used ${format.format(minutes, 'minute')}`
  if (minutes > -60 * 24) return `Used ${format.format(Math.round(minutes / 60), 'hour')}`
  return `Used ${format.format(Math.round(minutes / 60 / 24), 'day')}`
}

/** Turns the MCP server on, shows how to connect to it and who is connected. */
export function McpSettings({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<McpStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [port, setPort] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)

  /** Runs one change at a time and shows its result, or why it failed. */
  const run = async (change: () => Promise<McpStatus>) => {
    setBusy(true)
    setError(null)
    try { setStatus(await change()) } catch (e) { setError(String(e)) }
    setBusy(false)
  }
  useEffect(() => {
    const el = dialog.current!
    if (!el.open) el.showModal()
    void run(() => window.api.mcpStatus())
    const off = window.api.onMcpStatus(setStatus)
    return () => { off(); el.close() }
  }, [])

  const on = !!status?.enabled, live = on && !status.error
  const command = `claude mcp add --transport http ${APP_NAME.toLowerCase()} ${status?.url}`
  return (
    <dialog {...shield} ref={dialog} className="mcp-dialog mcp-settings" aria-labelledby="mcp-title" onCancel={(e) => { e.preventDefault(); onClose() }}>
      <header><h2 id="mcp-title">MCP server</h2><button type="button" aria-label="Close" onClick={onClose}>✕</button></header>
      <p>Let AI apps such as Claude or Cursor work in {APP_NAME}. You approve each app here before it can do anything.</p>
      {error && <p className="mcp-error" role="alert">{error}</p>}
      {!status && !error && <p className="mcp-loading muted">Loading…</p>}
      {status && <>
        <Switch label="Enable MCP server" hint={`Apps you allow can do everything you can do in ${APP_NAME}, including opening and saving documents anywhere on this computer. Only apps on this computer can connect.`} on={on} disabled={busy} onChange={(v) => void run(() => window.api.mcpSetEnabled(v))} />
        {status.error && <section className="mcp-problem" aria-label="Server problem">
          <p className="mcp-error" role="alert">The server is not running. {status.error}</p>
          <button type="button" disabled={busy} onClick={() => void run(() => window.api.mcpSetEnabled(true))}>Try again</button>
          <form onSubmit={(e) => { e.preventDefault(); void run(() => window.api.mcpSetPort(Number(port))) }}>
            <label htmlFor="mcp-port">Use another port</label>
            <input id="mcp-port" type="number" min={1024} max={65535} step={1} required value={port} onChange={(e) => setPort(e.target.value)} aria-describedby="mcp-port-hint" />
            <button type="submit" disabled={busy}>Change port</button>
            <p id="mcp-port-hint" className="muted">This changes the server URL, so connected apps have to be set up again.</p>
          </form>
        </section>}
        {live && <section className="mcp-connect" aria-labelledby="mcp-connect-title">
          <h3 id="mcp-connect-title">Connect an app</h3>
          <div className="mcp-url"><code>{status.url}</code><Copy text={status.url}>Copy URL</Copy></div>
          <ol>
            <li>Add a remote (HTTP) MCP server with this URL in the app. In Claude Code, run this command:
              <div className="mcp-url mcp-command"><code>{command}</code><Copy text={command}>Copy command</Copy></div>
            </li>
            <li>Sign in when your browser opens.</li>
            <li>Choose Allow when {APP_NAME} comes forward.</li>
          </ol>
        </section>}
        <Switch label="Always running" hint={`${APP_NAME} starts when you log in and keeps the server available after you close the window or restart the computer.`} on={status.alwaysOn} disabled={busy || (!on && !status.alwaysOn)} onChange={(v) => void run(() => window.api.mcpSetAlwaysOn(v))} />
        <section className="mcp-clients" aria-labelledby="mcp-clients-title">
          <h3 id="mcp-clients-title">Connected apps</h3>
          {status.clients.length ? <ul>{status.clients.map((c) => (
            <li key={c.id}>
              <div><strong>{c.name}</strong> <span className="muted">{ago(c.lastUsed)}</span></div>
              <button type="button" disabled={busy} aria-label={`Disconnect ${c.name}`} onClick={() => void run(() => window.api.mcpDisconnect(c.id))}>Disconnect</button>
            </li>
          ))}</ul> : <p className="muted">No apps are connected.</p>}
        </section>
      </>}
    </dialog>
  )
}
