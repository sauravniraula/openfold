import { env, exports } from 'cloudflare:workers'
import { expect } from 'vitest'
import type { FromTab, McpAccess, McpApp, ToTab } from '../../src/shared/cloud'
import type { Hub } from '../src/hub'
import { APP, post, someAddress, type Person } from './people'

/** The two ends of a connection: an AI app with OAuth and JSON-RPC, and a tab. */

export const BACK = 'http://127.0.0.1:4100/callback'
export const RESOURCE = `${APP}/mcp`

/** A request without anything of a person. */
export const send = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', someAddress())
  return exports.default.fetch(new Request(APP + path, { redirect: 'manual', ...init, headers }))
}
export const register = (metadata: unknown, headers: Record<string, string> = {}) =>
  send('/oauth/register', { method: 'POST', body: JSON.stringify(metadata), headers: { 'content-type': 'application/json', ...headers } })
export async function newClient(redirect = BACK, name = 'Test app'): Promise<string> {
  const res = await register({ client_name: name, redirect_uris: [redirect] })
  expect(res.status).toBe(201)
  return (await res.json<{ client_id: string }>()).client_id
}

export async function pkce() {
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
  return { verifier, challenge: Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url') }
}
/** The query of an authorization request. A null leaves a parameter out. */
export function queryOf(client: string, challenge: string, change: Record<string, string | null> = {}): string {
  const all: Record<string, string | null> = { response_type: 'code', client_id: client, redirect_uri: BACK, code_challenge: challenge, code_challenge_method: 'S256', state: 's&1', resource: RESOURCE, scope: 'edit', ...change }
  return `?${new URLSearchParams(Object.entries(all).filter((e): e is [string, string] => e[1] !== null))}`
}
export const decide = (who: Person, query: string, allow = true, access: McpAccess = 'edit', workspace = who.workspace.id) => post(who, '/api/v1/mcp/decide', { query, allow, workspace, access })
export const paramsOf = (to: string) => Object.fromEntries(new URL(to).searchParams)
export async function codeFor(who: Person, client: string, challenge: string, access: McpAccess = 'edit', workspace = who.workspace.id): Promise<string> {
  const res = await decide(who, queryOf(client, challenge), true, access, workspace)
  expect(res.status).toBe(200)
  return paramsOf((await res.json<{ to: string }>()).to).code
}

export interface Tokens { access_token: string; refresh_token: string; expires_in: number; token_type: string; scope: string }
export const form = (path: string, fields: Record<string, string>) => send(path, { method: 'POST', body: new URLSearchParams(fields) })
export const redeem = (client: string, code: string, verifier: string, more: Record<string, string> = {}) =>
  form('/oauth/token', { grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier, redirect_uri: BACK, resource: RESOURCE, ...more })
export const refresh = (client: string, token: string) => form('/oauth/token', { grant_type: 'refresh_token', client_id: client, refresh_token: token, resource: RESOURCE })
export async function errorOf(res: Response): Promise<[number, string]> { return [res.status, (await res.json<{ error: string }>()).error] }

/** An app that a person has let in. */
export interface Connected extends Tokens { client: string; code: string; verifier: string; grant: string }
export async function connect(who: Person, access: McpAccess = 'edit', workspace = who.workspace.id): Promise<Connected> {
  const client = await newClient(), { verifier, challenge } = await pkce(), code = await codeFor(who, client, challenge, access, workspace)
  const res = await redeem(client, code, verifier)
  expect(res.status).toBe(200)
  const tokens = await res.json<Tokens>()
  const grant = (await env.DB.prepare('SELECT id FROM mcp_grant WHERE client = ?').bind(client).first<string>('id'))!
  return { ...tokens, client, code, verifier, grant }
}
export const appsOf = async (who: Person) => (await who.fetch('/api/v1/mcp/apps')).json<McpApp[]>()

export const raw = (token: string | null, body: string, headers: Record<string, string> = {}) => send('/mcp', {
  method: 'POST', body, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }
})
export const rpc = (token: string | null, method: string, params?: unknown, headers?: Record<string, string>) => raw(token, JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }), headers)
export interface Reply { id: number; result?: any; error?: { code: number; message: string; data?: any } }
export const ask = async (token: string, method: string, params?: unknown): Promise<Reply> => (await rpc(token, method, params)).json()
export async function call(token: string, name: string, args?: unknown): Promise<{ text: string; isError: boolean }> {
  const { result, error } = await ask(token, 'tools/call', { name, arguments: args })
  if (error) throw new Error(error.message)
  return { text: result.content[0].text, isError: result.isError }
}
/** Whether an access token opens the door. */
export const works = async (token: string) => (await rpc(token, 'ping')).status === 200

export const hubOf = (who: Person, workspace = who.workspace.id) => env.HUB.get(env.HUB.idFromName(`${who.user.id}:${workspace}`)) as DurableObjectStub<Hub>

/** A tab that answers calls with what `run` gives. Null leaves a call open. */
export class Tab {
  calls: ToTab[] = []
  code: number | null = null
  pongs = 0
  constructor(readonly ws: WebSocket, readonly run: (c: ToTab) => { result?: unknown; error?: string } | null) {
    ws.accept()
    ws.addEventListener('message', ({ data }) => {
      if (data === 'pong') { this.pongs++; return }
      const c = JSON.parse(data as string) as ToTab, reply = run(c)
      this.calls.push(c)
      if (reply) this.send({ type: 'reply', id: c.id, ...reply })
    })
    ws.addEventListener('close', (e) => { this.code = e.code })
  }
  send(m: FromTab) { this.ws.send(JSON.stringify(m)) }
}
export const upgrade = (who: Person, workspace = who.workspace.id, headers: Record<string, string> = {}) => who.fetch(`/api/v1/w/${workspace}/mcp`, { headers: { upgrade: 'websocket', ...headers } })
export async function openTab(who: Person, run: Tab['run'] = (c) => ({ result: c.args }), { front = true, id = crypto.randomUUID() as string, workspace = who.workspace.id } = {}): Promise<Tab> {
  const res = await upgrade(who, workspace)
  if (!res.webSocket) throw new Error(`No connection: ${res.status} ${await res.text()}`)
  const tab = new Tab(res.webSocket, run)
  tab.send({ type: 'hello', id, front })
  // The answer to a call comes after everything that was sent before it, but one of a connection of another kind does not.
  await new Promise((r) => setTimeout(r, 30))
  return tab
}
