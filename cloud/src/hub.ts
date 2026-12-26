import { DurableObject } from 'cloudflare:workers'
import { canEdit, CLOSE, type McpAccess, type McpToolInfo, type Role, type ToTab } from '../../src/shared/cloud'
import type { Env } from './env'
import { fail } from './http'
import { APP, FACTS, isObject, MAX_MESSAGE, readUpTo, textOf, type Facts } from './mcp-common'
import { answer, failed, failure, resultOf, RpcError, short, type ToolResult } from './mcp-protocol'
import tools from './tools.json'

/**
 * Where the AI apps of one person meet the tabs in which that person has one workspace open. The tools need a real page, so the
 * hub passes each call to a tab and the answer back to the app. It stores nothing: tabs stay connected while it sleeps, and
 * while a call runs, the request that waits for it keeps the hub awake.
 */

type Asking = Extract<Facts, { type: 'app' }>
/** Kept with a connection while the hub sleeps. `front` is when the tab was in front last, `ready` whether calls may go to it. */
interface Tab { key: string; session: string; since: number; front: number; ready: boolean; id?: string }
interface Running { key: string; done(result: ToolResult): void }

const MAX_TABS = 50, MAX_RUNNING = 50
const ENDED = failed('This app is not connected to the workspace any more. The person can connect it again.')

export class Hub extends DurableObject<Env> {
  /** Both are changed by tests. */
  tools = tools as McpToolInfo[]
  limit = 120_000
  private running = new Map<string, Running>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // A tab can find out whether its connection still works without waking the hub.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async fetch(request: Request): Promise<Response> {
    const facts = JSON.parse(decodeURIComponent(request.headers.get(FACTS) ?? 'null')) as Facts | null
    if (facts?.type === 'tab' && request.headers.get('upgrade')?.toLowerCase() === 'websocket') return this.join(facts.session)
    if (facts?.type !== 'app') return fail('bad-request', 'This is only for AI apps.').getResponse()
    const data = await readUpTo(request.body, MAX_MESSAGE)
    if (!data) return failure(null, -32600, 'The message is too large.', 413)
    let text: string
    try { text = textOf(data) } catch { return failure(null, -32700, 'The message is not a text in UTF-8.', 400) }
    return answer(text, facts.headers, {
      tools: () => this.tools.filter((t) => mayUse(t, facts.access, facts.role)),
      call: (name, args) => this.call(facts, name, args)
    })
  }

  // ---- Tabs ----

  private join(session: string): Response {
    if (this.tabs().length >= MAX_TABS) return fail('too-many', 'This workspace is open in too many tabs.').getResponse()
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    keep(server, { key: crypto.randomUUID(), session, since: Date.now(), front: 0, ready: false })
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    let m: unknown
    try { m = JSON.parse(typeof data === 'string' ? data : textOf(new Uint8Array(data))) } catch { /* Said below. */ }
    if (!isObject(m)) return this.drop(ws, 1007, 'This message could not be read')
    const tab = tabOf(ws)
    if (m.type === 'hello') {
      const id = typeof m.id === 'string' ? m.id.slice(0, 100) : undefined
      let front = m.front === true ? Date.now() : tab.front
      // The same tab after an interruption. Its old connection can look alive for a while, and calls would get lost there. The
      // newer one of two that were in front at the same time is preferred, so it only has to take over the time.
      if (id) for (const other of this.tabs()) if (tabOf(other).id === id) front = Math.max(front, tabOf(other).front)
      keep(ws, { ...tab, id, front, ready: true })
    } else if (m.type === 'front') keep(ws, { ...tab, front: Date.now(), ready: true })
    // All tabs here are of the same person, and nobody can guess the id of a call. One that nobody waits for is passed over.
    else if (m.type === 'reply' && typeof m.id === 'string') this.running.get(m.id)?.done(typeof m.error === 'string' ? failed(m.error) : resultOf(m.result))
  }
  async webSocketClose(ws: WebSocket): Promise<void> { this.drop(ws, 1000, '') }
  async webSocketError(ws: WebSocket): Promise<void> { this.drop(ws, 1011, '') }

  private tabs(): WebSocket[] { return this.ctx.getWebSockets().filter((ws) => ws.readyState === 1) }
  private drop(ws: WebSocket, code: number, reason: string): void {
    const { key } = tabOf(ws)
    try { ws.close(code, reason) } catch { /* Closed already. */ }
    for (const r of [...this.running.values()]) if (r.key === key) r.done(failed('The tab was closed or reloaded while this was running, so it may be only partly done. Check before trying again.'))
  }

  // ---- Calls ----

  /** Asked before and after every call, so that nothing goes on once the app, the person or the browser has lost its access. */
  private async access(app: Asking, sessions: string[]): Promise<{ access: McpAccess; role: Role; sessions: string[] } | null> {
    const row = await this.env.DB.prepare(`SELECT g.access, m.role, (SELECT json_group_array(s.id) FROM session s WHERE s.id IN (SELECT value FROM json_each(?2)) AND s.userId = g.user AND s.expiresAt > ?3) AS sessions
      FROM mcp_grant g JOIN member m ON m.organizationId = g.workspace AND m.userId = g.user WHERE g.id = ?1`)
      .bind(app.grant, JSON.stringify(sessions), new Date().toISOString()).first<{ access: McpAccess; role: Role; sessions: string }>()
    return row && { ...row, sessions: JSON.parse(row.sessions) as string[] }
  }

  private async call(app: Asking, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const tool = this.tools.find((t) => t.name === name)
    if (!tool) throw new RpcError(-32602, `Unknown tool: ${short(name)}`)
    const sessions = [...new Set(this.tabs().map((ws) => tabOf(ws).session))], now = await this.access(app, sessions)
    if (!now) return ENDED
    if (!mayUse(tool, now.access, now.role)) return failed(now.access === 'read'
      ? `This app may only look at this workspace, and “${name}” changes something. The person can connect it again and let it edit.`
      : `The person can only view this workspace, and “${name}” changes something. An owner or admin of the workspace can change that.`)
    const ws = this.front(sessions, now.sessions)
    if (!ws) return failed(`This workspace is not open in a browser. Ask the person to open ${this.env.APP_URL}/w/${app.workspace} and try again.`)
    if (this.running.size >= MAX_RUNNING) return failed('Too many commands are running at once. Wait until some are done.')
    const result = await this.ask(ws, { type: 'call', id: crypto.randomUUID(), name, args, app: app.app })
    return await this.access(app, []) ? result : ENDED
  }

  /** The tab that was in front last, of those that are still signed in. `asked` are the sessions that were looked up, `valid` those that go on. */
  private front(asked: string[], valid: string[]): WebSocket | null {
    let best: WebSocket | null = null
    for (const ws of this.tabs()) {
      const tab = tabOf(ws)
      if (!valid.includes(tab.session)) {
        // One that connected in the meantime was not asked about, and has to wait for the next call.
        if (asked.includes(tab.session)) this.drop(ws, CLOSE.signedOut, 'Signed out')
        continue
      }
      if (!tab.ready) continue
      const other = best && tabOf(best)
      if (!other || tab.front > other.front || (tab.front === other.front && tab.since >= other.since)) best = ws
    }
    return best
  }

  private ask(ws: WebSocket, call: ToTab): Promise<ToolResult> {
    return new Promise((resolve) => {
      const done = (result: ToolResult) => { clearTimeout(timer); this.running.delete(call.id); resolve(result) }
      const timer = setTimeout(() => done(failed(`${APP} did not answer within ${this.limit / 1000} seconds. The command may still finish, so check before trying again.`)), this.limit)
      this.running.set(call.id, { key: tabOf(ws).key, done })
      try { ws.send(JSON.stringify(call)) } catch { done(failed('The tab was closed just now. Try again.')) }
    })
  }
}

const tabOf = (ws: WebSocket) => ws.deserializeAttachment() as Tab
const keep = (ws: WebSocket, tab: Tab) => ws.serializeAttachment(tab)
/** What an app may do is the smaller of its access and the role of the person. */
const mayUse = (tool: McpToolInfo, access: McpAccess, role: Role) => (access === 'edit' && canEdit(role)) || tool.readOnly || tool.look
