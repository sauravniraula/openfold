import { Check, ChevronLeft, Copy, FolderOpen, Laptop, Plus, RotateCcw, ShieldCheck, X } from 'lucide-react'
import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { APP_NAME, type McpStatus } from '../../../shared/api'
import { shield } from './McpApproval'

const STATES = { on: 'Running on this computer', off: 'Off', error: 'Not running' }

function Switch({ on, onChange, ...more }: { on: boolean; onChange: (on: boolean) => void } & Pick<ComponentProps<'button'>, 'id' | 'aria-label' | 'aria-describedby'>) {
  return <button {...more} type="button" className="switch" role="switch" aria-checked={on} onClick={() => onChange(!on)} />
}

/** Text to paste somewhere else. `text` is what gets copied, `shown` the same laid out to be read. */
function Block({ text, shown = text }: { text: string; shown?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2500)
    return () => clearTimeout(timer)
  }, [state])
  const copy = () => navigator.clipboard.writeText(text).then(() => setState('copied'), () => setState('failed'))
  return (
    <>
      <div className="block">
        <code className="selectable">{shown}</code>
        <button type="button" className="button" onClick={() => void copy()}>{state === 'copied' ? <Check size={14} /> : <Copy size={14} />}<span aria-live="polite">{state === 'copied' ? 'Copied' : 'Copy'}</span></button>
      </div>
      {state === 'failed' && <span role="alert">Could not copy. Select the text instead.</span>}
    </>
  )
}

const APPS = ['Claude Code', 'Cursor', 'Another app'] as const

/** How to connect one app: which one, then what to do there. */
function Setup({ url }: { url: string }) {
  const [app, setApp] = useState<(typeof APPS)[number]>('Claude Code')
  const name = APP_NAME.toLowerCase(), command = 'claude mcp add --scope user --transport http'
  return (
    <>
      <div className="segmented" role="group" aria-label="App">
        {APPS.map((a) => <button key={a} type="button" aria-pressed={a === app} onClick={() => setApp(a)}>{a}</button>)}
      </div>
      <ol className="setup" key={app}>
        {app === 'Claude Code' && <><li>Run this in a terminal.<Block text={`${command} ${name} ${url}`} shown={`${command.replace(' --transport', ' \\\n  --transport')} \\\n  ${name} ${url}`} /></li>
          <li>In Claude Code, run <strong className="selectable">/mcp</strong>, pick <strong>{name}</strong> and choose <strong>Authenticate</strong>.</li></>}
        {app === 'Cursor' && <><li>Open <strong className="selectable">~/.cursor/mcp.json</strong> and add this.<Block text={JSON.stringify({ mcpServers: { [name]: { url } } }, null, 2)} /></li>
          <li>In Cursor, open <strong>Customize</strong>, then <strong>MCPs</strong>, and click <strong>Sign In</strong> on {name}.</li></>}
        {app === 'Another app' && <>
          <li>Copy the address.<Block text={url} /></li>
          <li>Add an MCP server in the app and paste it. Some apps call it a “custom connector”.</li>
        </>}
        <li>Choose <strong>Allow</strong> when {APP_NAME} comes forward.</li>
      </ol>
    </>
  )
}

function ago(time: number | null) {
  if (time === null) return 'Not used yet'
  const minutes = Math.round((time - Date.now()) / 60_000), format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (minutes > -2) return 'Used just now'
  if (minutes > -60) return `Used ${format.format(minutes, 'minute')}`
  if (minutes > -60 * 24) return `Used ${format.format(Math.round(minutes / 60), 'hour')}`
  return `Used ${format.format(Math.round(minutes / 60 / 24), 'day')}`
}

/** Why the server is not running, with both ways out. The first sentence of the reason is its title. */
function Problem({ reason, port, failure, onRetry, onPort }: { reason: string; port: number; failure: string | null; onRetry: () => void; onPort: (port: number) => void }) {
  const [next, setNext] = useState(String(port < 65535 ? port + 1 : port - 1))
  const [, title, rest] = /^(.+?)\.\s+(.+)$/s.exec(reason) ?? [null, 'The server couldn’t start', reason]
  return (
    <div className="notice">
      <div role="alert"><strong>{title}</strong><p>{rest}</p></div>
      <div className="actions"><button type="button" className="button" onClick={onRetry}><RotateCcw size={14} />Try again</button></div>
      <hr />
      <form onSubmit={(e) => { e.preventDefault(); onPort(Number(next)) }}>
        <label htmlFor="mcp-port">Use port</label>
        <input id="mcp-port" type="number" min={1024} max={65535} step={1} required value={next} onChange={(e) => setNext(e.target.value)} aria-describedby="mcp-port-hint" />
        <button type="submit" className="button">Change port</button>
      </form>
      {failure && <small role="alert">{failure}</small>}
      <small id="mcp-port-hint">The address changes too, so connected apps have to be set up again.</small>
    </div>
  )
}

/** Turns the MCP server on, shows how to connect to it and who is connected. */
export function McpSettings({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<McpStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Showing the steps although apps are connected. Without any they are always there. */
  const [connecting, setConnecting] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const last = useRef(Promise.resolve())

  /** Runs the changes one after the other and shows the result of each, or why it failed. */
  const run = (change: () => Promise<McpStatus>) => {
    last.current = last.current.then(async () => {
      setError(null)
      try { setStatus(await change()) } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    })
  }
  useEffect(() => {
    const el = dialog.current!
    if (!el.open) el.showModal()
    el.focus()
    run(() => window.api.mcpStatus())
    const off = window.api.onMcpStatus(setStatus)
    return () => { off(); el.close() }
  }, [])
  // The button that was pressed can be gone with its view. The keyboard then stays with the dialog instead of the board.
  useEffect(() => { if (document.activeElement === document.body) dialog.current!.focus() })

  const state = !status?.enabled ? 'off' : status.error ? 'error' : 'on'
  const count = status?.clients.length ?? 0
  // An app that just got in is the end of the steps.
  useEffect(() => setConnecting(false), [count, state])

  const steps = connecting && state === 'on'
  const enable = (on: boolean) => run(() => window.api.mcpSetEnabled(on))
  const close = <button type="button" aria-label="Close" title="Close" onClick={onClose}><X size={16} /></button>
  return (
    <dialog {...shield} ref={dialog} className="dialog" tabIndex={-1} aria-labelledby="mcp-title" onCancel={(e) => { e.preventDefault(); onClose() }}>
      {steps
        ? <header className="dialog-head back"><button type="button" aria-label="Back" title="Back" onClick={() => setConnecting(false)}><ChevronLeft size={18} /></button><h2 id="mcp-title">Connect an app</h2>{close}</header>
        : <header className="dialog-head">
            <h2><span id="mcp-title">MCP server</span>{status && <small className={state === 'error' ? 'bad' : undefined}><span className="status-mark" data-state={state} aria-hidden="true" />{STATES[state]}</small>}</h2>
            {status && <Switch aria-label="Enable MCP server" on={status.enabled} onChange={enable} />}
            {close}
          </header>}
      <div className="dialog-body">
        {error && state !== 'error' && <div className="notice" role="alert"><p className="selectable">{error}</p></div>}
        {!status && !error && <div className="part"><p>Loading…</p></div>}
        {status && steps && <div className="part"><Setup url={status.url} /></div>}
        {status && !steps && <>
          {state === 'error' && <Problem key={status.url} reason={status.error!} port={Number(new URL(status.url).port)} failure={error} onRetry={() => enable(true)} onPort={(port) => run(() => window.api.mcpSetPort(port))} />}
          {state === 'off' && <div className="part">
            <h3 className="lead">Let AI apps work in {APP_NAME}</h3>
            <p>Apps such as Claude or Cursor can then write, draw and edit with you.</p>
            <ul className="points">
              <li><Laptop /><span>Only apps on this computer can connect.</span></li>
              <li><ShieldCheck /><span>You allow each app here before it can do anything.</span></li>
              <li><FolderOpen /><span>An app you allow can do everything you can, including opening and saving documents anywhere on this computer.</span></li>
            </ul>
          </div>}
          {state === 'on' && !count && <div className="part"><h3 className="lead">Connect your first app</h3><Setup url={status.url} /></div>}
          {count > 0 && <section className="part" aria-labelledby="mcp-apps">
            <div className="part-head"><h3 id="mcp-apps">Connected apps</h3>{state === 'on' && <button type="button" className="button" onClick={() => setConnecting(true)}><Plus size={14} />Connect an app</button>}</div>
            <ul className="app-list">{status.clients.map((c) => (
              <li key={c.id}>
                <strong title={c.name}><bdi>{c.name}</bdi></strong><span>{ago(c.lastUsed)}</span>
                <button type="button" className="quiet" aria-label={`Disconnect ${c.name}`} onClick={() => run(() => window.api.mcpDisconnect(c.id))}>Disconnect</button>
              </li>
            ))}</ul>
          </section>}
          {/* It outlives the server, so while it is on it can always be switched off here. */}
          {(state !== 'off' || status.alwaysOn) && <div className="part"><div className="setting">
            <label htmlFor="mcp-always">Always running</label>
            <p id="mcp-always-hint">Starts at login and stays on after you close the window.</p>
            <Switch id="mcp-always" aria-describedby="mcp-always-hint" on={status.alwaysOn} onChange={(on) => run(() => window.api.mcpSetAlwaysOn(on))} />
          </div></div>}
        </>}
      </div>
      {status && state === 'off' && <div className="foot"><button type="button" className="primary" onClick={() => enable(true)}>Turn on</button></div>}
    </dialog>
  )
}
