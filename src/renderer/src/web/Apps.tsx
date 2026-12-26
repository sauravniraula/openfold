import { Plus } from 'lucide-react'
import { useState } from 'react'
import { APP_NAME } from '../../../shared/api'
import type { McpApp, Me } from '../../../shared/cloud'
import { when } from '../components/Dialog'
import { CopyButton, useAction, useLoad } from './forms'
import { call } from './http'
import { appsChanged } from './session'

const Block = ({ text, shown = text }: { text: string; shown?: string }) => <div className="block"><code className="selectable">{shown}</code><CopyButton words="Copy" text={text} /></div>

const APPS = ['Claude Code', 'Cursor', 'Another app'] as const
/** How to connect one app, in the words of the desktop app: see components/McpSettings.tsx. */
function Setup() {
  const [app, setApp] = useState<(typeof APPS)[number]>('Claude Code')
  const url = `${location.origin}/mcp`, name = APP_NAME.toLowerCase(), command = 'claude mcp add --scope user --transport http'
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
        {app === 'Another app' && <><li>Copy the address.<Block text={url} /></li>
          <li>Add an MCP server in the app and paste it. Some apps call it a “custom connector”.</li></>}
        <li>Choose a workspace and <strong>Allow</strong> on the page that opens.</li>
        <li>Keep the workspace open in a browser tab while the app works in it.</li>
      </ol>
    </>
  )
}

/** The AI apps that the person has connected, and how to connect one. A part of the account. */
export function Apps({ me }: { me: Me }) {
  const { data, problem, again } = useLoad(() => call<McpApp[]>('/mcp/apps')), { busy, problem: failed, run } = useAction()
  /** The app about to be disconnected, until that is confirmed. */
  const [sure, setSure] = useState<string | null>(null), [connecting, setConnecting] = useState(false)
  const disconnect = (id: string) => void run(async () => {
    // Also when it failed: it may have been disconnected elsewhere.
    try { await call(`/mcp/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }); appsChanged() } finally { await again() }
  }).then(() => setSure(null))
  return (
    <section className="part" aria-labelledby="apps-title">
      <div className="part-head"><h3 id="apps-title">AI apps</h3>{!!data?.length && !connecting && <button type="button" className="button" onClick={() => setConnecting(true)}><Plus size={14} />Connect an app</button>}</div>
      {!!problem && <p className="form-error" role="alert">{problem instanceof Error ? problem.message : String(problem)}</p>}
      {failed && <p className="form-error" role="alert">{failed.text}</p>}
      {!data && !problem && <p>Loading…</p>}
      {!!data?.length && <ul className="app-list">{data.map((a) => (
        <li key={a.id}>
          <strong title={a.name}><bdi>{a.name}</bdi></strong>
          <span>{sure === a.id ? 'It loses access at once. What it made stays.' : <><bdi>{me.workspaces.find((w) => w.id === a.workspace)?.name ?? 'A workspace you are no longer in'}</bdi>, {a.access === 'edit' ? 'can edit' : 'can only view'}, {a.used === null ? 'not used yet' : `used ${when(a.used)}`}</>}</span>
          {sure === a.id
            ? <div className="row-actions sure" role="group" aria-label={`Disconnect ${a.name}?`}>
                <button type="button" className="quiet plain" onClick={() => setSure(null)}>Keep</button>
                <button type="button" className="danger" ref={(el) => el?.focus()} aria-disabled={busy} onClick={() => { if (!busy) disconnect(a.id) }}>Disconnect now</button>
              </div>
            : <button type="button" className="quiet" aria-label={`Disconnect ${a.name}`} onClick={() => setSure(a.id)}>Disconnect</button>}
        </li>
      ))}</ul>}
      {data && (!data.length || connecting) && <>
        <p>Apps such as Claude or Cursor can write, draw and edit with you in a workspace that you choose. Each one asks you first.</p>
        <Setup />
      </>}
    </section>
  )
}
