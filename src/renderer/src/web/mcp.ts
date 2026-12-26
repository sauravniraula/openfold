import type { FromTab, McpApp, ToTab } from '../../../shared/cloud'
import { waitFor } from '../lib/live'
import { upToDate } from './api'
import { call, CloudFailure } from './http'
import { onApps } from './session'

/**
 * AI apps work in the tab where the person has the workspace open: this connects the tab to the hub of the server, which passes
 * the calls of the apps on. Only for people who have connected one, so for everyone else it is a single request.
 * See docs/cloud/MCP.md.
 */

/** A connection can be dead without anyone noticing, and calls would be lost in it. The hub answers `ping` without waking up. */
const BEAT = 30_000, PATIENCE = 5000
/** What the hub takes: MAX_MESSAGE in cloud/src/mcp-common.ts. */
const LONGEST = 16 * 1024 * 1024
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The reply as it is sent. A result that cannot be sent would leave the app waiting, so it hears why instead. */
export function packed(id: string, result: unknown): string {
  const failed = (error: string) => JSON.stringify({ type: 'reply', id, error } satisfies FromTab)
  try {
    const text = JSON.stringify({ type: 'reply', id, result: result ?? null } satisfies FromTab)
    return new Blob([text]).size <= LONGEST ? text : failed('The result is too large to be sent. Ask for less of it, such as a picture with a smaller max_size or a text in parts.')
  } catch (e) { return failed(`The result could not be sent: ${reason(e)}`) }
}

/** Connects this tab whenever an app is connected to the workspace. Returns a function that stops it. */
export function startMcp(workspace: string): () => void {
  const id = crypto.randomUUID()
  let ws: WebSocket | null = null, run: typeof import('../lib/commands').runCommand | null = null
  let wanted = false, over = false, tries = 0, turn = 0, timer: ReturnType<typeof setTimeout> | undefined
  let heardAt = 0, running = 0, checking: ReturnType<typeof setTimeout> | undefined

  const later = () => { clearTimeout(timer); timer = setTimeout(() => void look(), waitFor(tries++)) }
  const send = (message: FromTab) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)) }

  /** Asks whether an app is connected, and connects or disconnects this tab. */
  async function look() {
    const mine = ++turn
    clearTimeout(timer)
    timer = undefined
    let apps: McpApp[]
    try { apps = await call<McpApp[]>('/mcp/apps') } catch (e) {
      if (mine !== turn || over) return
      // Signed out: it goes on once the person is back. Everything but a server that has no such thing is asked again.
      const code = e instanceof CloudFailure ? e.code : 'unavailable'
      if (code === 'unavailable' || code === 'too-many') later()
      return
    }
    if (mine !== turn || over) return
    wanted = apps.some((a) => a.workspace === workspace)
    if (wanted) void connect()
    else leave()
  }

  async function connect() {
    if (ws || over) return
    const mine = turn
    if (!run) try {
      // The first call finds the tools and the files there.
      const [{ runCommand }] = await Promise.all([import('../lib/commands'), upToDate()])
      run = runCommand
    } catch { if (mine === turn && !over) later(); return }
    if (ws || over || !wanted) return
    const s = ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/v1/w/${workspace}/mcp`)
    let openedAt = 0
    s.onopen = () => { openedAt = heardAt = Date.now(); send({ type: 'hello', id, front: document.hasFocus() }) }
    s.onmessage = ({ data }) => { heardAt = Date.now(); void answer(s, data) }
    s.onclose = () => {
      if (ws !== s) return
      ws = null
      // One that breaks off right after it began is not asked for as if it were the first time.
      if (openedAt && Date.now() - openedAt > 10_000) tries = 0
      // Whatever the reason was, the next try begins with the question. Nothing comes back for someone who was signed out or removed.
      later()
    }
  }
  /** Gives up a connection that does not answer. A tool can keep the page so busy that the answer is not heard in time, so not while one runs. */
  function check() {
    const s = ws, since = Date.now()
    if (checking || s?.readyState !== WebSocket.OPEN) return
    s.send('ping')
    checking = setTimeout(() => { checking = undefined; if (ws === s && heardAt < since && !running) { ws = null; s.close(); back() } }, PATIENCE)
  }
  function leave() {
    clearTimeout(timer)
    timer = undefined
    wanted = false
    const s = ws
    ws = null
    s?.close(1000)
  }

  /** Several calls can run at the same time, as in the desktop app. Each answer names the call it is for. */
  async function answer(s: WebSocket, data: unknown) {
    let c: ToTab
    try { c = JSON.parse(String(data)) } catch { return }
    if (c?.type !== 'call') return
    let reply: string
    running++
    // Others may have made the file that is asked for while nobody looked at this page.
    try { await upToDate(); reply = packed(c.id, await run!(c.name, c.args)) } catch (e) { reply = JSON.stringify({ type: 'reply', id: c.id, error: reason(e) } satisfies FromTab) } finally { running-- }
    // After an interruption nobody waits for it any more.
    if (s.readyState === WebSocket.OPEN) s.send(reply)
  }

  const front = () => {
    if (document.visibilityState !== 'visible') return
    if (ws) { send({ type: 'front' }); check() }
    else if (timer) back()
  }
  const back = () => { tries = 0; void look() }
  const online = () => { if (ws) check(); else if (timer) back() }
  const beat = setInterval(check, BEAT)
  const off = onApps(back)
  const listeners: [EventTarget, string, () => void][] = [[window, 'focus', front], [document, 'visibilitychange', front], [window, 'online', online], [window, 'openpleat:signed-in', back]]
  for (const [on, name, fn] of listeners) on.addEventListener(name, fn)
  void look()
  return () => {
    over = true
    off()
    clearInterval(beat)
    clearTimeout(checking)
    for (const [on, name, fn] of listeners) on.removeEventListener(name, fn)
    leave()
  }
}
