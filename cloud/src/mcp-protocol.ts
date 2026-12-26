import { version } from '../../package.json'
import type { McpToolInfo } from '../../src/shared/cloud'
import { APP, isObject, type McpHeaders } from './mcp-common'
import { ABOUT, GUIDE, INSTRUCTIONS, PROMPT, SKILL, SKILL_NAME } from './mcp-text'

/**
 * JSON-RPC as MCP uses it over HTTP, without sessions: https://modelcontextprotocol.io/specification/2026-07-28. Since that
 * version every request says in `_meta` which version it is, and headers repeat what it is about. Before it, apps began with
 * `initialize`. Both work here, and give the same as the desktop app (src-tauri/src/mcp/hub.rs).
 */

const MODERN = '2026-07-28', LAST_WITH_INITIALIZE = '2025-11-25', WITH_BATCHES = '2025-03-26'
const VERSIONS = [MODERN, LAST_WITH_INITIALIZE, '2025-06-18', WITH_BATCHES, '2024-11-05']
const MAX_BATCH = 50
const META = 'io.modelcontextprotocol/'

/** A failure of the request itself. What an agent should read and act on is a result with `isError` instead, because apps often hide these. */
export class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly status = 200, readonly data?: unknown) { super(message) }
}

export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
export interface ToolResult { content: Content[]; isError: boolean }
export const failed = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true })
/** What a command of the page gives, as the desktop app passes it on. */
export function resultOf(value: unknown): ToolResult {
  const content: Content = isObject(value) && typeof value.image === 'string' && Object.keys(value).length === 1 ? { type: 'image', data: value.image, mimeType: 'image/png' }
    : { type: 'text', text: typeof value === 'string' ? value : value === null || value === undefined ? 'Done.' : JSON.stringify(value) }
  return { content: [content], isError: false }
}

/** What the hub does for one app. */
export interface Server {
  tools(): McpToolInfo[]
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>
}

type Id = string | number | null
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })
const errorBody = (id: Id, code: number, message: string, data?: unknown) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } })
export const failure = (id: Id, code: number, message: string, status: number, headers?: Record<string, string>) => reply(errorBody(id, code, message), status, headers)

/** Answers what an app has sent. */
export async function answer(text: string, headers: McpHeaders, server: Server): Promise<Response> {
  let body: unknown
  try { body = JSON.parse(text) } catch { return failure(null, -32700, 'The message is not JSON.', 400) }
  if (!Array.isArray(body)) {
    const one = await answerOne(body, headers, server, false)
    return one ? reply(one.body, one.status) : new Response(null, { status: 202 })
  }
  // Several at once were only possible in one version, which also is that of apps that do not name theirs.
  if ((headers.version ?? WITH_BATCHES) !== WITH_BATCHES) return failure(null, -32600, 'Send one message at a time. This version has no batches.', 400)
  if (!body.length || body.length > MAX_BATCH) return failure(null, -32600, `A batch has 1 to ${MAX_BATCH} messages.`, 400)
  const all = (await Promise.all(body.map((m) => answerOne(m, { ...headers, version: WITH_BATCHES }, server, true)))).filter((a) => a !== null)
  return all.length ? reply(all.map((a) => a.body)) : new Response(null, { status: 202 })
}

/** Null for a message that wants no answer. */
async function answerOne(m: unknown, headers: McpHeaders, server: Server, batch: boolean): Promise<{ body: unknown; status: number } | null> {
  let id: Id = null
  try {
    if (!isObject(m) || m.jsonrpc !== '2.0') throw new RpcError(-32600, 'This is not a message of JSON-RPC 2.0.', 400)
    if (typeof m.id === 'string' || typeof m.id === 'number') id = m.id
    // Answers to questions, which are never asked here, and notifications. Nothing follows from either.
    if (m.method === undefined && ('result' in m || 'error' in m)) return null
    if (typeof m.method !== 'string') throw new RpcError(-32600, 'The message has no method.', 400)
    if (!('id' in m)) return null
    if (id === null) throw new RpcError(-32600, 'The id must be a text or a number.', 400)
    if (m.params !== undefined && !isObject(m.params)) throw new RpcError(-32602, 'params must be an object.')
    const params = m.params ?? {}
    if (batch && m.method === 'initialize') throw new RpcError(-32600, 'initialize cannot be in a batch.')
    const modern = isModern(m.method, params, headers), result = await run(m.method, params, server, modern)
    return { status: 200, body: { jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: INFO } } : result } }
  } catch (e) {
    // The reason stays here: it could have parts of what was sent.
    if (!(e instanceof RpcError)) console.error('A request of an AI app failed:', e instanceof Error ? e.name : 'unknown')
    const known = e instanceof RpcError ? e : new RpcError(-32603, 'Something went wrong on the server. Try again in a moment.')
    // Old versions had no status of their own for a method that is not there.
    const status = known.code === -32601 && !isOld(headers.version) ? 404 : known.status
    return { status, body: errorBody(id, known.code, known.message, known.data) }
  }
}

const isOld = (version: string | null) => version === null || version < MODERN

/** Which kind of version a request is of. Throws when it contradicts itself or is of none that is known. */
function isModern(method: string, params: Record<string, unknown>, headers: McpHeaders): boolean {
  if (method === 'initialize') return false
  const meta = isObject(params._meta) ? params._meta : {}, said = meta[`${META}protocolVersion`], { version } = headers
  const mismatch = (what: string) => new RpcError(-32020, `Header mismatch: ${what}`, 400)
  if (said !== undefined) {
    if (version === null) throw mismatch('the MCP-Protocol-Version header is missing')
    if (version !== said) throw mismatch('the MCP-Protocol-Version header does not match the version in _meta')
  }
  if (version !== null && !VERSIONS.includes(version)) throw new RpcError(-32022, 'Unsupported protocol version', 400, { supported: VERSIONS, requested: version.slice(0, 100) })
  if (isOld(version) && method !== 'server/discover') return false
  if (said === undefined || !isObject(meta[`${META}clientCapabilities`])) throw new RpcError(-32602, `_meta must have ${META}protocolVersion and ${META}clientCapabilities.`, 400)
  if (isOld(version)) return false
  if (headers.method !== method) throw mismatch('the Mcp-Method header does not match the method')
  const about = method === 'tools/call' || method === 'prompts/get' ? params.name : method === 'resources/read' ? params.uri : undefined
  if (about !== undefined && decoded(headers.name) !== about) throw mismatch('the Mcp-Name header does not match what is asked for')
  return true
}

/** Names that do not fit into a header come in Base64. */
function decoded(value: string | null): string | null {
  const inner = value && /^=\?base64\?(.*)\?=$/.exec(value)?.[1]
  return typeof inner === 'string' ? Buffer.from(inner, 'base64').toString() : value
}

const INFO = { name: APP.toLowerCase(), title: APP, version }
const ABILITIES = { tools: {}, prompts: {}, resources: {}, extensions: { [`${META}skills`]: {} } }
const PROMPTS = [{ name: PROMPT, title: 'Design a board', description: ABOUT, arguments: [{ name: 'request', title: 'What to make', description: 'For example: three screens for signing up on a phone.', required: false }] }]
const RESOURCES = [{ uri: SKILL, name: SKILL_NAME, title: 'Design guide for boards', description: ABOUT, mimeType: 'text/markdown' }]
/** Its text comes from the page, so there are no digests to promise. */
const SKILLS = [{ uri: SKILL, frontmatter: { name: SKILL_NAME, description: ABOUT }, resources: 'dynamic' }]

async function run(method: string, params: Record<string, unknown>, server: Server, modern: boolean): Promise<Record<string, unknown>> {
  // The list of tools depends on who asks and can change at any moment, so nothing is kept for later.
  const kept = modern ? { ttlMs: 0, cacheScope: 'private' } : {}
  switch (method) {
    case 'initialize': {
      if (typeof params.protocolVersion !== 'string') throw new RpcError(-32602, 'protocolVersion is missing.')
      const asked = params.protocolVersion
      return { protocolVersion: VERSIONS.includes(asked) && isOld(asked) ? asked : LAST_WITH_INITIALIZE, capabilities: ABILITIES, serverInfo: INFO, instructions: INSTRUCTIONS }
    }
    case 'server/discover': return { supportedVersions: VERSIONS, capabilities: ABILITIES, instructions: INSTRUCTIONS, ...kept }
    case 'ping': return {}
    case 'tools/list': return { tools: server.tools().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: t.readOnly } })), ...kept }
    case 'tools/call': {
      const { name, arguments: args = {} } = params
      if (typeof name !== 'string') throw new RpcError(-32602, 'The name of the tool is missing.')
      if (!isObject(args)) throw new RpcError(-32602, 'arguments must be an object.')
      return { ...await server.call(name, args) }
    }
    case 'prompts/list': return { prompts: PROMPTS, ...kept }
    case 'prompts/get': {
      if (params.name !== PROMPT) throw new RpcError(-32602, `Unknown prompt: ${short(params.name)}`)
      const given = isObject(params.arguments) ? params.arguments.request : undefined, wish = typeof given === 'string' ? given.trim() : ''
      const task = wish ? `Follow this guide and make this in ${APP}:\n\n${wish}` : `Follow this guide for what I ask you to make in ${APP}.`
      return { description: ABOUT, messages: [{ role: 'user', content: { type: 'text', text: `${await guide(server)}\n\n---\n\n${task}` } }] }
    }
    case 'resources/list': return { resources: RESOURCES, ...kept }
    case 'resources/templates/list': return { resourceTemplates: [], ...kept }
    case 'resources/read': {
      // The code for it was another one before.
      if (params.uri !== SKILL) throw new RpcError(modern ? -32602 : -32002, `Unknown resource: ${short(params.uri)}`)
      return { contents: [{ uri: SKILL, mimeType: 'text/markdown', text: `---\nname: ${SKILL_NAME}\ndescription: ${ABOUT}\n---\n\n${await guide(server)}` }], ...kept }
    }
    case 'skills/list': return { skills: SKILLS, ...kept }
    case 'skills/get': {
      if (params.uri !== SKILL) throw new RpcError(-32602, `Unknown skill: ${short(params.uri)}`)
      return { skill: SKILLS[0], ...kept }
    }
    default: throw new RpcError(-32601, `Method not found: ${short(method)}`)
  }
}

export const short = (v: unknown) => (typeof v === 'string' ? v.slice(0, 100) : 'none')

/** The whole design guide, as Markdown. Its text is in the page and exists once. */
async function guide(server: Server): Promise<string> {
  const { content: [first], isError } = await server.call(GUIDE, { topic: 'all' }), text = first.type === 'text' ? first.text : ''
  if (isError) throw new RpcError(-32603, text)
  return text
}
