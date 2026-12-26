import { Hono, type Context, type MiddlewareHandler } from 'hono'
import type { McpAccess, McpApp, McpRequest } from '../../src/shared/cloud'
import { roleIn } from './access'
import { consume, credentials } from './auth'
import type { App, Env } from './env'
import { readJson } from './files'
import { fail } from './http'
import { APP, hashOf, isObject, readUpTo, secret, SECRET, textOf } from './mcp-common'

/** Lets AI apps sign in: OAuth 2.1 as the authorization of MCP asks for it. See docs/cloud/MCP.md, and src-tauri/src/mcp/oauth.rs for the desktop app. */

const SECOND = 1000, MINUTE = 60 * SECOND, DAY = 24 * 60 * MINUTE
const CODE_LIFE = 5 * MINUTE, TOKEN_LIFE = 60 * MINUTE, REFRESH_LIFE = 30 * DAY
/** An answer can get lost on the way, so a refresh token that was replaced works this much longer. */
const GRACE = MINUTE
export const MAX_GRANTS = 20
const MAX_FORM = 16 * 1024, MAX_QUERY = 8 * 1024, MAX_ADDRESS = 2048, MAX_REDIRECTS = 20
/** What an app can ask for. The person decides which one it gets, and `edit` includes `read`. */
const SCOPES: McpAccess[] = ['read', 'edit']

const resourceOf = (env: Env) => `${env.APP_URL}/mcp`
/** What a request without a token is told, so that the app finds the way to sign in. */
export const challengeOf = (env: Env, error: boolean) =>
  `Bearer ${error ? 'error="invalid_token", ' : ''}resource_metadata="${env.APP_URL}/.well-known/oauth-protected-resource/mcp", scope="edit"`

/** An error in the form that OAuth has for it. */
class Refused extends Error {
  constructor(readonly code: string, message: string, readonly status = code === 'invalid_client' ? 401 : 400) { super(message) }
}

// ---- What apps say about themselves ----

interface Client { id: string; name: string; redirects: string[] }

/** Text of a stranger that a person sees: short, without control characters and those that change the direction of writing. */
export function clean(text: string): string {
  const visible = text.replace(/\s/gu, ' ').replace(/[\p{Cc}\p{Cs}\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/gu, '')
  return Array.from(visible.replace(/ +/g, ' ').trim()).slice(0, 60).join('').trim()
}

const LOCAL = ['127.0.0.1', '[::1]', 'localhost']
/** Schemes that run something, read something on the computer or belong to the browser, and not to an app that waits for an answer. */
const DANGEROUS = /^(javascript|vbscript|data|file|blob|about|filesystem|view-source|resource|jar|chrome|chrome-extension|moz-extension|intent|shell|ws|wss|ftp|mailto|tel|sms):$/

/** An address that an answer may go to, or null. */
export function redirectOf(address: string): URL | null {
  if (address.length > MAX_ADDRESS || !/^[!-~]+$/.test(address)) return null
  const url = URL.parse(address)
  if (!url || url.username || url.password || address.includes('#')) return null
  if (url.protocol === 'https:') return url
  if (url.protocol === 'http:') return LOCAL.includes(url.hostname) ? url : null
  // With a path, as every app has it. Without one it is not an address but a command, such as `mailto:`.
  return !DANGEROUS.test(url.protocol) && /^[a-z][a-z\d+.-]*:\//i.test(address) ? url : null
}

/** Exactly the same, except that an app on this computer may listen on any port (RFC 8252, 7.3). */
export function redirectMatches(registered: string, asked: string): boolean {
  const a = redirectOf(registered), b = redirectOf(asked)
  if (!a || !b) return false
  return registered === asked || (a.protocol === 'http:' && b.protocol === 'http:' && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search)
}

/** Of a registration and of a client ID metadata document. */
function describe(id: string, metadata: Record<string, unknown>): Client {
  const listed = metadata.redirect_uris
  if (!Array.isArray(listed)) throw new Refused('invalid_redirect_uri', 'redirect_uris is missing')
  if (listed.length > MAX_REDIRECTS) throw new Refused('invalid_redirect_uri', `There can be at most ${MAX_REDIRECTS} redirect addresses`)
  const redirects = listed.filter((r): r is string => typeof r === 'string' && !!redirectOf(r))
  if (!redirects.length) throw new Refused('invalid_redirect_uri', `${APP} only accepts redirect addresses that use https, point to this computer or belong to an app`)
  return { id, name: clean(typeof metadata.client_name === 'string' ? metadata.client_name : '') || 'Unnamed app', redirects }
}

/** Counts by address of the internet, IPv6 by /64. Nothing is limited on localhost, where everyone has the same address. */
async function tooOften(c: Context<App>, what: string, max: number): Promise<boolean> {
  const ip = c.req.header('cf-connecting-ip')
  if (!ip || new URL(c.env.APP_URL).hostname === 'localhost') return false
  const [start, end] = ip.split('::').map((part) => part.split(':').filter(Boolean))
  const network = ip.includes(':') ? [...start, ...(end ? [...Array(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end] : [])].slice(0, 4).join(':') : ip
  return !(await consume(c.env, `mcp:${what}:${network}`, { window: 10 * 60, max })).allowed
}

const documents = new Map<string, { client: Client; until: number }>()
const MAX_DOCUMENT = 10 * 1024

/** An address that says who an app is, by the rules of the draft. Null for one that must not be asked. */
export function documentAddress(id: string, env: Env): URL | null {
  const url = id.length <= MAX_ADDRESS ? URL.parse(id) : null
  // Comparing with the usual way to write it also turns away dots in the path and other ways to say the same.
  if (!url || url.href !== id || url.protocol !== 'https:' || url.username || url.password || id.includes('#') || url.pathname === '/') return null
  const host = url.hostname.replace(/\.+$/, ''), own = new URL(env.APP_URL).hostname
  // Our own host has documents of other people, at the addresses of previews and shared links.
  if (host === own || host.endsWith(`.${own}`)) return null
  return /^[\d.]+$/.test(host) || !host.includes('.') || /\.(localhost|local|internal)$/.test(host) ? null : url
}

/** How long an answer may be used again, in milliseconds. */
export function maxAge(header: string | null): number {
  const parts = (header ?? '').split(',').map((p) => p.trim().toLowerCase())
  if (parts.some((p) => p === 'no-store' || p.startsWith('no-cache'))) return 0
  const age = parts.map((p) => /^max-age="?(\d+)"?$/.exec(p)?.[1]).find(Boolean)
  return Math.min(Number(age ?? 0) * SECOND, DAY)
}

/** Asks the address with which an app identifies itself who the app is. */
async function documentOf(c: Context<App>, id: string): Promise<Client> {
  const url = documentAddress(id, c.env)
  if (!url) throw fail('bad-request', `The app identifies itself with an address that ${APP} cannot accept.`)
  const known = documents.get(id)
  if (known && known.until > Date.now()) return known.client
  if (await tooOften(c, 'document', 30)) throw fail('too-many', 'Too many apps are asking at once. Wait a few minutes, then try again.')
  const failed = (why: string) => fail('bad-request', `${APP} could not check the app at ${url.host}: ${why}.`)
  const res = await fetch(url.href, { headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(5 * SECOND) }).catch(() => null)
  const data = res?.status === 200 ? await readUpTo(res.body, MAX_DOCUMENT).catch(() => undefined) : undefined
  if (res && res.status !== 200) throw failed(res.status >= 300 && res.status < 400 ? 'the address leads to another one' : `the site answered ${res.status}`)
  if (!res || data === undefined) throw failed('the site did not answer')
  if (!data) throw failed('the answer is too large')
  let found: unknown
  try { found = JSON.parse(textOf(data)) } catch { /* Said below. */ }
  if (!isObject(found)) throw failed('the answer is not a description of an app')
  if (found.client_id !== id) throw failed('it describes another app')
  if (typeof found.client_name !== 'string' || !clean(found.client_name)) throw failed('the app has no name')
  if ((found.token_endpoint_auth_method ?? 'none') !== 'none' || found.client_secret !== undefined) throw failed(`the app wants to sign in in a way that ${APP} does not support`)
  let client: Client
  try { client = describe(id, found) } catch (e) { throw failed(`it cannot be used. ${(e as Error).message}`) }
  const age = maxAge(res.headers.get('cache-control'))
  documents.delete(id)
  if (age) {
    if (documents.size >= 50) documents.delete(documents.keys().next().value!)
    documents.set(id, { client, until: Date.now() + age })
  }
  return client
}

async function registered(env: Env, id: string): Promise<Client | null> {
  const row = SECRET.test(id) ? await env.DB.prepare('SELECT name, redirects FROM mcp_client WHERE id = ?').bind(id).first<{ name: string; redirects: string }>() : null
  return row && { id, name: row.name, redirects: JSON.parse(row.redirects) as string[] }
}

// ---- Requests ----

/** The fields of a form or an address. OAuth forbids repeating any of them except `resource`. */
class Form {
  private values = new Map<string, string>()
  private resources: string[] = []
  constructor(encoded: string) {
    for (const [key, value] of new URLSearchParams(encoded)) {
      if (key === 'resource') this.resources.push(value)
      else if (this.values.has(key)) throw new Refused('invalid_request', `${clean(key)} is there more than once`)
      else this.values.set(key, value)
    }
  }
  get(key: string): string | null { return this.values.get(key) || null }
  need(key: string): string {
    const value = this.get(key)
    if (!value) throw new Refused('invalid_request', `${key} is missing`)
    return value
  }
  /** Tokens are only ever for this server. Older apps do not say which one they mean. */
  checkResource(env: Env): void {
    if (!this.resources.every((r) => URL.parse(r)?.href === resourceOf(env))) throw new Refused('invalid_target', `resource must be ${resourceOf(env)}`)
  }
}

interface Asked {
  client: Client
  redirect: string
  state: string | null
  challenge: string
  /** What is wrong with the request of an app that is known otherwise. Only this may be sent to its address. */
  problem: Refused | null
}

/** Checks the request that an app opened the page with. Whatever is thrown here is for the page and not for the app. */
async function asked(c: Context<App>, query: string): Promise<Asked> {
  if (query.length > MAX_QUERY) throw fail('bad-request', 'The request of the app is too long.')
  let form: Form
  try { form = new Form(query) } catch (e) { throw fail('bad-request', `The app sent a request that ${APP} cannot accept: ${(e as Error).message}.`) }
  const id = form.get('client_id')
  if (!id) throw fail('bad-request', 'The app did not say who it is.')
  const client = id.startsWith('https://') ? await documentOf(c, id) : await registered(c.env, id)
  if (!client) throw fail('not-found', `${APP} does not know this app. Remove the connection in the app and add it again.`)
  const redirect = form.get('redirect_uri')
  if (!redirect || !client.redirects.some((r) => redirectMatches(r, redirect))) throw fail('bad-request', 'The address that this app wants to return to is not one that it registered.')
  let challenge = '', problem: Refused | null = null
  try {
    if (form.need('response_type') !== 'code') throw new Refused('unsupported_response_type', 'response_type must be code')
    challenge = form.need('code_challenge')
    if (form.get('code_challenge_method') !== 'S256') throw new Refused('invalid_request', 'code_challenge_method must be S256')
    if (!SECRET.test(challenge)) throw new Refused('invalid_request', 'code_challenge is not a SHA-256 value')
    form.checkResource(c.env)
  } catch (e) {
    if (!(e instanceof Refused)) throw e
    problem = e
  }
  return { client, redirect, state: form.get('state'), challenge, problem }
}

/** `iss` lets the app notice an answer from the wrong server (RFC 9207). */
function answerTo(env: Env, { redirect, state }: Asked, answer: Record<string, string>): string {
  const params = new URLSearchParams({ ...answer, ...(state !== null ? { state } : {}), iss: env.APP_URL })
  return `${redirect}${redirect.includes('?') ? '&' : '?'}${params}`
}

// ---- For the person, below /api/v1 ----

export const approvals = new Hono<App>()

/** The desktop app has a session too, and must not let in an app that nobody saw in the browser. */
export const browserOnly: MiddlewareHandler<App> = async (c, next) => {
  if (credentials(c.req.raw).bearer) throw fail('forbidden', 'Apps are connected and disconnected in the browser.')
  await next()
  c.header('cache-control', 'no-store')
}
approvals.use('/mcp/*', browserOnly)

approvals.get('/mcp/request', async (c) => {
  const { client, redirect, problem } = await asked(c, new URL(c.req.url).search)
  if (problem) throw fail('bad-request', `The app sent a request that ${APP} cannot accept: ${problem.message}.`)
  return c.json<McpRequest>({ name: client.name, ...placeOf(redirect) })
})

function placeOf(redirect: string): { host: string; local: boolean } {
  const url = redirectOf(redirect)!
  if (url.protocol === 'http:') return { host: url.hostname, local: true }
  return { host: url.protocol === 'https:' ? url.host : url.protocol.slice(0, -1), local: url.protocol === 'https:' && LOCAL.includes(url.hostname) }
}

/** Grants that still can be used. One that was allowed a moment ago counts, although the app has not fetched its tokens yet. */
const ALIVE = '(refresh_expires > ?1 OR (redeemed = 0 AND code_expires > ?1))'

approvals.post('/mcp/decide', async (c) => {
  // What the page has shown is not believed: everything is checked again.
  const { query, allow, workspace, access } = await readJson(c, 4 * MAX_QUERY), { env } = c
  if (typeof query !== 'string' || typeof allow !== 'boolean') throw fail('bad-request', 'This request could not be read.')
  const request = await asked(c, query)
  const back = (answer: Record<string, string>) => c.json({ to: answerTo(env, request, answer) })
  if (request.problem) return back({ error: request.problem.code, error_description: request.problem.message })
  if (!allow) return back({ error: 'access_denied', error_description: 'The person did not allow it' })
  if (typeof workspace !== 'string' || (access !== 'read' && access !== 'edit')) throw fail('bad-request', 'Choose a workspace and what the app may do.')
  const { user } = c.var.session, { client, redirect, challenge } = request, id = crypto.randomUUID(), code = secret(), now = Date.now()
  const [made] = await env.DB.batch([
    // Counted in the same statement, so that two approvals at once cannot go over the limit.
    env.DB.prepare(`INSERT INTO mcp_grant (id, user, workspace, client, name, host, access, created, code, code_expires, challenge, redirect)
      SELECT ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?1, ?9, ?10, ?11, ?12 WHERE EXISTS (SELECT 1 FROM member WHERE organizationId = ?4 AND userId = ?3)
        AND (SELECT count(*) FROM mcp_grant WHERE user = ?3 AND ${ALIVE}) < ${MAX_GRANTS}`)
      .bind(now, id, user.id, workspace, client.id, client.name, placeOf(redirect).host, access, await hashOf(code), now + CODE_LIFE, challenge, redirect),
    env.DB.prepare('UPDATE mcp_client SET approved = 1 WHERE id = ? AND EXISTS (SELECT 1 FROM mcp_grant WHERE id = ?)').bind(client.id, id)
  ])
  if (!made.meta.changes) {
    if (!await roleIn(env, user.id, workspace)) throw fail('not-found', 'There is no such workspace, or you are not in it.')
    throw fail('too-many', `You can have at most ${MAX_GRANTS} connected apps. Disconnect one first.`)
  }
  return back({ code })
})

approvals.get('/mcp/apps', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT id, name, host, workspace, access, created, used FROM mcp_grant WHERE user = ?2 AND ${ALIVE} ORDER BY created DESC, id`)
    .bind(Date.now(), c.var.session.user.id).all<McpApp>()
  return c.json<McpApp[]>(results)
})

approvals.delete('/mcp/apps/:id', async (c) => {
  const { meta } = await c.env.DB.prepare('DELETE FROM mcp_grant WHERE id = ? AND user = ?').bind(c.req.param('id'), c.var.session.user.id).run()
  if (!meta.changes) throw fail('not-found', 'This app is not connected any more.')
  return c.body(null, 204)
})

// ---- For the apps ----

/** Apps can be pages of any site. They prove themselves with what they send, and never with a cookie. */
export const anyOrigin: MiddlewareHandler<App> = async (c, next) => {
  if (c.req.method === 'OPTIONS') {
    c.res = new Response(null, { status: 204, headers: {
      'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-max-age': '86400',
      'access-control-allow-headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id, last-event-id'
    } })
  } else await next()
  c.header('access-control-allow-origin', '*')
  c.header('access-control-expose-headers', 'www-authenticate')
  c.header('x-content-type-options', 'nosniff')
}

export const oauth = new Hono<App>()
oauth.use('/.well-known/*', anyOrigin)
oauth.use('/oauth/*', anyOrigin, async (c, next) => {
  const ip = c.req.header('cf-connecting-ip')
  if (ip && !(await c.env.VISITS.limit({ key: `oauth:${ip}` })).success) throw new Refused('temporarily_unavailable', 'Too many requests. Try again in a minute', 429)
  await next()
})
oauth.onError((e) => {
  if (e instanceof Refused) return Response.json({ error: e.code, error_description: e.message }, { status: e.status, headers: { 'cache-control': 'no-store' } })
  console.error(e)
  return Response.json({ error: 'server_error', error_description: 'Something went wrong on the server. Try again in a moment.' }, { status: 503, headers: { 'cache-control': 'no-store' } })
})

const PUBLIC = { 'cache-control': 'public, max-age=3600' }
for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) oauth.get(path, (c) => c.json({
  resource: resourceOf(c.env), authorization_servers: [c.env.APP_URL], scopes_supported: SCOPES, bearer_methods_supported: ['header'], resource_name: APP
}, 200, PUBLIC))

oauth.get('/.well-known/oauth-authorization-server', (c) => {
  const url = c.env.APP_URL
  return c.json({
    issuer: url,
    authorization_endpoint: `${url}/connect`,
    token_endpoint: `${url}/oauth/token`,
    registration_endpoint: `${url}/oauth/register`,
    revocation_endpoint: `${url}/oauth/revoke`,
    scopes_supported: SCOPES,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true
  }, 200, PUBLIC)
})

/** The body of a request, if it is what it has to be. */
async function bodyOf(c: Context<App>, type: string): Promise<string> {
  if (c.req.header('content-type')?.split(';')[0].trim().toLowerCase() !== type) throw new Refused('invalid_request', `Content-Type must be ${type}`, 415)
  const data = Number(c.req.header('content-length') ?? 0) > MAX_FORM ? null : await readUpTo(c.req.raw.body, MAX_FORM)
  if (!data) throw new Refused('invalid_request', 'The request is too large', 413)
  try { return textOf(data) } catch { throw new Refused('invalid_request', 'The request is not a text in UTF-8') }
}
const formOf = async (c: Context<App>) => new Form(await bodyOf(c, 'application/x-www-form-urlencoded'))

oauth.post('/oauth/register', async (c) => {
  if (await tooOften(c, 'register', 30)) throw new Refused('temporarily_unavailable', 'Too many registrations. Try again in a few minutes', 429)
  const text = await bodyOf(c, 'application/json')
  let metadata: unknown
  try { metadata = JSON.parse(text) } catch { /* Said below. */ }
  if (!isObject(metadata)) throw new Refused('invalid_client_metadata', 'The body is not a JSON object')
  const { id, name, redirects } = describe(secret(), metadata), now = Date.now()
  await c.env.DB.prepare('INSERT INTO mcp_client (id, name, redirects, created) VALUES (?, ?, ?, ?)').bind(id, name, JSON.stringify(redirects), now).run()
  // Whatever the app asked for, it gets no secret: one inside an app on somebody's computer would not be one.
  return c.json({
    client_id: id, client_id_issued_at: Math.floor(now / SECOND), client_name: name, redirect_uris: redirects,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPES.join(' ')
  }, 201, { 'cache-control': 'no-store' })
})

oauth.post('/oauth/token', async (c) => {
  const form = await formOf(c), id = form.need('client_id'), { env } = c
  if (!id.startsWith('https://') && !await registered(env, id)) throw new Refused('invalid_client', 'This client_id is not known. Register again')
  form.checkResource(env)
  const type = form.need('grant_type')
  if (type !== 'authorization_code' && type !== 'refresh_token') throw new Refused('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token')
  const now = Date.now(), token = secret(), refresh = secret(), made = { now, token: await hashOf(token), refresh: await hashOf(refresh) }
  const scope = await (type === 'refresh_token' ? renew : redeem)(env, id, form, made)
  return c.json({ access_token: token, token_type: 'Bearer', expires_in: TOKEN_LIFE / SECOND, refresh_token: refresh, scope }, 200, { 'cache-control': 'no-store' })
})

interface Made { now: number; token: string; refresh: string }

/** A code for the first tokens. One statement decides, so of several attempts at the same moment only one can succeed. */
async function redeem(env: Env, client: string, form: Form, { now, token, refresh }: Made): Promise<McpAccess> {
  const code = await hashOf(form.need('code')), verifier = form.need('code_verifier')
  if (!/^[\w.~-]{43,128}$/.test(verifier)) throw new Refused('invalid_request', 'code_verifier must have 43 to 128 characters')
  const challenge = Buffer.from(await hashOf(verifier), 'hex').toString('base64url')
  const access = await env.DB.prepare(`UPDATE mcp_grant SET redeemed = 1, token = ?1, token_expires = ?2, refresh = ?3, refresh_expires = ?4
    WHERE code = ?5 AND redeemed = 0 AND code_expires > ?6 AND client = ?7 AND challenge = ?8 AND (?9 IS NULL OR redirect = ?9) RETURNING access`)
    .bind(token, now + TOKEN_LIFE, refresh, now + REFRESH_LIFE, code, now, client, challenge, form.get('redirect_uri')).first<McpAccess>('access')
  if (access) return access
  // Used before, or in the hands of someone who does not know what belongs to it. Either way it was seen by others.
  await env.DB.prepare('DELETE FROM mcp_grant WHERE code = ?').bind(code).run()
  throw new Refused('invalid_grant', 'The code is unknown, has expired, was used before or belongs to another request')
}

/** New tokens for a refresh token. The one that is replaced is written down in the same transaction. */
async function renew(env: Env, client: string, form: Form, { now, token, refresh }: Made): Promise<McpAccess> {
  const old = await hashOf(form.need('refresh_token'))
  const mine = 'client = ?1 AND refresh_expires > ?2 AND (refresh = ?3 OR id = (SELECT grant_id FROM mcp_replaced WHERE refresh = ?3 AND at > ?4))'
  const [, renewed] = await env.DB.batch<{ access: McpAccess }>([
    env.DB.prepare(`INSERT INTO mcp_replaced (refresh, grant_id, at) SELECT refresh, id, ?2 FROM mcp_grant WHERE ${mine}`).bind(client, now, old, now - GRACE),
    env.DB.prepare(`UPDATE mcp_grant SET token = ?5, token_expires = ?6, refresh = ?7, refresh_expires = ?8 WHERE ${mine} RETURNING access`)
      .bind(client, now, old, now - GRACE, token, now + TOKEN_LIFE, refresh, now + REFRESH_LIFE)
  ])
  if (renewed.results[0]) return renewed.results[0].access
  // Someone has a copy. Who of the two is the app cannot be known, so nobody keeps the access.
  const { meta } = await env.DB.prepare('DELETE FROM mcp_grant WHERE id = (SELECT grant_id FROM mcp_replaced WHERE refresh = ? AND at <= ?)').bind(old, now - GRACE).run()
  throw new Refused('invalid_grant', meta.changes ? 'The refresh token was already used, so the access has ended' : 'The refresh token is unknown, has expired or belongs to another app')
}

oauth.post('/oauth/revoke', async (c) => {
  const form = await formOf(c), token = await hashOf(form.need('token')), client = form.need('client_id'), { env } = c
  const found = await env.DB.prepare('SELECT id, client FROM mcp_grant WHERE token = ?1 OR refresh = ?1 OR id = (SELECT grant_id FROM mcp_replaced WHERE refresh = ?1)').bind(token).first<{ id: string; client: string }>()
  if (found && found.client !== client) throw new Refused('invalid_client', 'The token belongs to another app')
  if (found) await env.DB.prepare('DELETE FROM mcp_grant WHERE id = ?').bind(found.id).run()
  // Unknown tokens are fine too, as the standard asks.
  return c.json({}, 200, { 'cache-control': 'no-store' })
})

// Apps look for more than there is. They have to be told so, and not get the page.
for (const path of ['/.well-known/*', '/oauth/*']) oauth.all(path, () => { throw new Refused('not_found', 'There is nothing here', 404) })
