import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from '../src/index'
import { clean, documentAddress, MAX_GRANTS, maxAge, redirectMatches, redirectOf } from '../src/oauth'
import { purge } from '../src/purge'
import { appsOf, BACK, codeFor, connect, decide, errorOf, form, newClient, paramsOf, pkce, queryOf, redeem, refresh, register, RESOURCE, rpc, send, works, type Tokens } from './mcp-client'
import { APP, ask, join, PASSWORD, person, post, someAddress, type Person } from './people'

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
const hash = async (text: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex')
const grantsOf = (who: Person) => env.DB.prepare('SELECT count(*) AS n FROM mcp_grant WHERE user = ?').bind(who.user.id).first<number>('n')
const messageOf = async (res: Response) => (await res.json<{ error: { message: string } }>()).error.message
/** Lets time pass for what is stored. */
const age = (table: string, column: string, ms: number, where: string, value: string) => env.DB.prepare(`UPDATE ${table} SET ${column} = ${column} - ? WHERE ${where} = ?`).bind(ms, value).run()
afterEach(() => { vi.restoreAllMocks() })

describe('what an app finds', () => {
  it('leads from a request without a token to everything that is needed', async () => {
    const res = await rpc(null, 'tools/list'), said = res.headers.get('www-authenticate')!
    expect([res.status, said]).toEqual([401, `Bearer resource_metadata="${APP}/.well-known/oauth-protected-resource/mcp", scope="edit"`])
    expect([res.headers.get('access-control-allow-origin'), res.headers.get('access-control-expose-headers')]).toEqual(['*', 'www-authenticate'])
    for (const path of ['', '/mcp']) {
      const resource = await (await send(`/.well-known/oauth-protected-resource${path}`)).json()
      expect(resource).toMatchObject({ resource: RESOURCE, authorization_servers: [APP], bearer_methods_supported: ['header'] })
    }
    const found = await send('/.well-known/oauth-authorization-server')
    expect(found.headers.get('access-control-allow-origin')).toBe('*')
    expect(await found.json()).toMatchObject({
      issuer: APP, authorization_endpoint: `${APP}/connect`, token_endpoint: `${APP}/oauth/token`, registration_endpoint: `${APP}/oauth/register`, revocation_endpoint: `${APP}/oauth/revoke`,
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true
    })
  })

  it('answers with an error where there is nothing, and not with the page', async () => {
    for (const path of ['/.well-known/openid-configuration', '/.well-known/oauth-authorization-server/mcp', '/oauth/authorize', '/oauth/token']) {
      const res = await send(path)
      expect([path, res.status, res.headers.get('content-type')]).toEqual([path, 404, 'application/json'])
    }
  })

  it('lets pages of any site ask, but never with cookies', async () => {
    for (const path of ['/mcp', '/oauth/token', '/oauth/register', '/.well-known/oauth-protected-resource']) {
      const res = await send(path, { method: 'OPTIONS', headers: { origin: 'https://ai.example', 'access-control-request-method': 'POST' } })
      expect([path, res.status, res.headers.get('access-control-allow-origin'), res.headers.get('access-control-allow-credentials')]).toEqual([path, 204, '*', null])
      for (const name of ['authorization', 'content-type', 'mcp-protocol-version', 'mcp-method', 'mcp-name']) expect(res.headers.get('access-control-allow-headers')).toContain(name)
    }
  })

  it('does not let other sites show the page where apps are let in', async () => {
    const page = new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }), ctx = createExecutionContext()
    const res = await worker.fetch(new Request(`${APP}/connect?client_id=x`), { ...env, ASSETS: { fetch: async () => page } as unknown as Fetcher }, ctx)
    await waitOnExecutionContext(ctx)
    expect([res.status, res.headers.get('x-frame-options')]).toEqual([200, 'DENY'])
  })
})

describe('addresses', () => {
  it('goes only where an app can be', () => {
    for (const good of [BACK, 'http://localhost/cb', 'http://[::1]:1/cb', 'https://claude.ai/api/mcp/auth_callback', 'cursor://anysphere.cursor-mcp/oauth/callback', 'com.example.app:/back']) expect([good, !!redirectOf(good)]).toEqual([good, true])
    for (const bad of [
      'javascript:alert(1)', 'JavaScript://x/%0aalert(1)', 'data:text/html,x', 'data://x/', 'file:///etc/passwd', 'blob:https://a.example/x', 'about:/blank', 'vbscript:/x', 'view-source://a.example', 'intent://x/',
      'http://example.com/cb', 'http://127.0.0.2/cb', 'http://127.0.0.1.example/cb', 'http://localhost.example/cb', 'https://user@a.example/cb', 'https://u:p@a.example/cb', 'https://a.example/cb#x', 'https://a.example/cb#',
      'https://a.example/a b', 'https://a.example/\ncb', 'https://a.example/ü', 'mailto:a@a.example', 'cursor:', '/cb', '', `https://a.example/${'a'.repeat(2048)}`
    ]) expect([bad, !!redirectOf(bad)]).toEqual([bad, false])
  })

  it('has to be the registered one, except for the port on this computer', () => {
    for (const [registered, asked, ok] of [
      ['http://localhost/cb', 'http://localhost:4000/cb', true], ['http://127.0.0.1:1/cb', 'http://127.0.0.1:2/cb', true], ['http://[::1]:1/cb', 'http://[::1]:2/cb', true],
      ['http://localhost/cb', 'http://127.0.0.1:4000/cb', false], ['http://localhost/cb?a=1', 'http://localhost:1/cb?a=2', false], ['http://localhost/cb', 'http://localhost:1/other', false],
      ['http://localhost/cb', 'https://localhost:1/cb', false], ['http://localhost/cb', 'http://x@localhost:1/cb', false],
      ['https://a.example/cb', 'https://a.example/cb', true], ['https://a.example/cb', 'https://a.example:444/cb', false], ['https://a.example/cb', 'https://a.example/cb/', false],
      ['https://a.example/cb', 'https://a.example/cb?x=1', false], ['https://localhost/cb', 'https://localhost:4000/cb', false], ['cursor://a/cb', 'cursor://a/cb', true], ['cursor://a/cb', 'cursor://b/cb', false],
      ['javascript:alert(1)', 'javascript:alert(1)', false]
    ] as const) expect([registered, asked, redirectMatches(registered, asked)]).toEqual([registered, asked, ok])
  })

  it('shows names of strangers without tricks', () => {
    expect(clean('  Good\u202e\u200b \n\t app\0\u2066 ')).toBe('Good app')
    expect(clean('x'.repeat(500))).toHaveLength(60)
    expect(Array.from(clean('😀'.repeat(100)))).toHaveLength(60)
  })
})

describe('registration', () => {
  it('keeps what can be used and gives no secret', async () => {
    const res = await register({ client_name: 'Evil\u202e app', redirect_uris: [BACK, 'javascript:alert(1)', 'http://a.example/', 3], token_endpoint_auth_method: 'client_secret_post' })
    const client = await res.json<Record<string, unknown>>()
    expect([res.status, res.headers.get('cache-control')]).toEqual([201, 'no-store'])
    expect(client).toMatchObject({ client_name: 'Evil app', redirect_uris: [BACK], token_endpoint_auth_method: 'none' })
    expect(client).not.toHaveProperty('client_secret')
  })

  it('refuses what makes no sense or is too much', async () => {
    for (const [metadata, error] of [
      [{}, 'invalid_redirect_uri'], [{ redirect_uris: BACK }, 'invalid_redirect_uri'], [{ redirect_uris: [] }, 'invalid_redirect_uri'], [{ redirect_uris: ['javascript:alert(1)', 'data:,x', 'http://a.example/'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: Array(21).fill(BACK) }, 'invalid_redirect_uri'], [[], 'invalid_client_metadata'], [null, 'invalid_client_metadata']
    ] as const) expect(await errorOf(await register(metadata))).toEqual([400, error])
    expect(await errorOf(await register({ redirect_uris: [BACK], client_name: 'x'.repeat(17_000) }))).toEqual([413, 'invalid_request'])
    expect(await errorOf(await send('/oauth/register', { method: 'POST', body: '{', headers: { 'content-type': 'application/json' } }))).toEqual([400, 'invalid_client_metadata'])
    expect(await errorOf(await send('/oauth/register', { method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } }))).toEqual([415, 'invalid_request'])
    // One that does not say how long it is.
    const long = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(9000)) } })
    expect(await errorOf(await send('/oauth/register', { method: 'POST', body: long, headers: { 'content-type': 'application/json' } }))).toEqual([413, 'invalid_request'])
  })

  it('is limited for each address, and for IPv6 for each network', async () => {
    for (const [one, other] of [['203.0.113.7', '203.0.113.8'], ['2001:db8:1:2::1', '2001:db8:1:3::1']]) {
      const from = (ip: string) => register({ redirect_uris: [BACK] }, { 'cf-connecting-ip': ip }), all: number[] = []
      for (let i = 0; i < 32; i++) all.push((await from(one.replace(/::1$/, `::${i + 1}`))).status)
      expect([all.filter((s) => s === 201).length, all.at(-1)]).toEqual([30, 429])
      expect((await from(other)).status).toBe(201)
    }
  })

  it('is limited together with everything else that anyone can ask for', async () => {
    const asked: string[] = [], busy = { ...env, VISITS: { limit: async ({ key }: { key: string }) => { asked.push(key); return { success: false } } } }
    for (const path of ['register', 'token', 'revoke']) {
      const ctx = createExecutionContext()
      expect(await errorOf(await worker.fetch(new Request(`${APP}/oauth/${path}`, { method: 'POST', body: '{}', headers: { 'cf-connecting-ip': '203.0.113.9' } }), busy, ctx))).toEqual([429, 'temporarily_unavailable'])
      await waitOnExecutionContext(ctx)
    }
    expect(asked).toEqual(Array(3).fill('oauth:203.0.113.9'))
  })

  it('forgets apps after a day that nobody allowed, and only those', async () => {
    const ada = await person(), old = await newClient(), fresh = await newClient(), app = await connect(ada)
    const there = async (id: string) => await env.DB.prepare('SELECT 1 FROM mcp_client WHERE id = ?').bind(id).first() !== null
    await age('mcp_client', 'created', 2 * DAY, 'id', old)
    await age('mcp_client', 'created', 2 * DAY, 'id', app.client)
    await ada.fetch(`/api/v1/mcp/apps/${app.grant}`, { method: 'DELETE' })
    await purge(env)
    expect(await Promise.all([old, fresh, app.client].map(there))).toEqual([false, true, true])
  })
})

describe('the question to the person', () => {
  const look = (who: Person, query: string, headers: Record<string, string> = {}) => who.fetch(`/api/v1/mcp/request${query}`, { headers })

  it('says who asks and where the answer goes', async () => {
    const ada = await person(), { challenge } = await pkce()
    for (const [redirect, asked, host, local] of [
      [BACK, 'http://127.0.0.1:61234/callback', '127.0.0.1', true], ['http://[::1]/cb', 'http://[::1]:5/cb', '[::1]', true], ['https://claude.ai/cb', 'https://claude.ai/cb', 'claude.ai', false], ['cursor://a/cb', 'cursor://a/cb', 'cursor', false]
    ] as const) {
      const res = await look(ada, queryOf(await newClient(redirect, 'An app'), challenge, { redirect_uri: asked }))
      expect([res.status, await res.json(), res.headers.get('cache-control')]).toEqual([200, { name: 'An app', host, local }, 'no-store'])
    }
    expect((await send(`/api/v1/mcp/request${queryOf(await newClient(), challenge)}`)).status).toBe(401)
  })

  it('stays on our page until app and address are known to be right', async () => {
    const ada = await person(), client = await newClient(), { challenge } = await pkce()
    for (const change of [{ client_id: null }, { client_id: 'unknown' }, { client_id: 'a'.repeat(43) }, { redirect_uri: null }, { redirect_uri: 'https://evil.example/cb' }, { redirect_uri: 'http://127.0.0.1:4100/other' }, { redirect_uri: 'javascript:alert(1)' }] as Record<string, string | null>[]) {
      const query = queryOf(client, challenge, change)
      for (const res of [await look(ada, query), await decide(ada, query), await decide(ada, query, false)]) {
        const text = await res.text()
        expect([change, [400, 404].includes(res.status), text.includes('"to"')]).toEqual([change, true, false])
      }
    }
    expect((await look(ada, `${queryOf(client, challenge)}&state=again`)).status).toBe(400)
    expect((await look(ada, `${queryOf(client, challenge)}&x=${'x'.repeat(9000)}`)).status).toBe(400)
    expect(await grantsOf(ada)).toBe(0)
  })

  it('tells the app what else is wrong, and lets nobody in', async () => {
    const ada = await person(), client = await newClient(), { challenge } = await pkce()
    for (const [change, error] of [
      [{ response_type: 'token' }, 'unsupported_response_type'], [{ response_type: null }, 'invalid_request'], [{ code_challenge: null }, 'invalid_request'], [{ code_challenge: 'abc' }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'], [{ code_challenge_method: null }, 'invalid_request'], [{ resource: 'https://evil.example/mcp' }, 'invalid_target'], [{ resource: APP }, 'invalid_target']
    ] as const) {
      const query = queryOf(client, challenge, change)
      expect((await look(ada, query)).status).toBe(400)
      const { to } = await (await decide(ada, query)).json<{ to: string }>()
      expect([to.startsWith(`${BACK}?`), paramsOf(to)]).toEqual([true, { error, error_description: expect.any(String), state: 's&1', iss: APP }])
    }
    expect(await grantsOf(ada)).toBe(0)
  })

  it('sends back a code, or that the person did not want it', async () => {
    const ada = await person(), { challenge } = await pkce(), client = await newClient('https://a.example/cb?x=1')
    const query = queryOf(client, challenge, { redirect_uri: 'https://a.example/cb?x=1' })
    const no = (await (await decide(ada, query, false)).json<{ to: string }>()).to
    expect([no.startsWith('https://a.example/cb?x=1&error=access_denied'), paramsOf(no)]).toEqual([true, { x: '1', error: 'access_denied', error_description: expect.any(String), state: 's&1', iss: APP }])
    expect(await grantsOf(ada)).toBe(0)
    const yes = paramsOf((await (await decide(ada, query)).json<{ to: string }>()).to)
    expect(yes).toEqual({ x: '1', code: expect.stringMatching(/^[\w-]{43}$/), state: 's&1', iss: APP })
    // Not even whoever reads the database can use it.
    expect(await env.DB.prepare('SELECT code FROM mcp_grant WHERE user = ?').bind(ada.user.id).first('code')).toBe(await hash(yes.code))
    // Older apps do not say which server they mean, and one that sent no state gets none.
    const bare = await (await decide(ada, queryOf(await newClient(), challenge, { state: null, resource: null, scope: null }))).json<{ to: string }>()
    expect(Object.keys(paramsOf(bare.to))).toEqual(['code', 'iss'])
  })

  it('is only answered by the person in the browser, on our own page', async () => {
    const ada = await person(), { challenge } = await pkce(), client = await newClient(), query = queryOf(client, challenge), app = await connect(ada)
    const body = JSON.stringify({ query, allow: true, workspace: ada.workspace.id, access: 'edit' })
    const session = await env.DB.prepare('SELECT token FROM session WHERE userId = ?').bind(ada.user.id).first<string>('token')
    for (const origin of ['https://evil.example', 'null', '']) expect([origin, (await ada.fetch('/api/v1/mcp/decide', { method: 'POST', body, headers: { origin } })).status]).toEqual([origin, 403])
    // The session of the desktop app is good for everything else.
    const bearer = { authorization: `Bearer ${session}` }
    expect((await send('/api/v1/me', { headers: bearer })).status).toBe(200)
    for (const [path, init] of [['decide', { method: 'POST', body }], ['apps', {}], [`apps/${app.grant}`, { method: 'DELETE' }], [`request${query}`, {}]] as [string, RequestInit][]) {
      for (const headers of [bearer, { ...bearer, origin: APP, cookie: ada.cookie }]) expect([path, (await send(`/api/v1/mcp/${path}`, { ...init, headers })).status]).toEqual([path, 403])
      for (const headers of [{}, { authorization: `Bearer ${app.access_token}` }, { authorization: `Bearer ${app.refresh_token}` }] as Record<string, string>[]) expect([path, [401, 403].includes((await send(`/api/v1/mcp/${path}`, { ...init, headers })).status)]).toEqual([path, true])
    }
    expect((await appsOf(ada)).map((a) => a.id)).toEqual([app.grant])
  })

  it('gives access only to a workspace of the person', async () => {
    const ada = await person(), eve = await person('Eve'), { challenge } = await pkce(), query = queryOf(await newClient(), challenge)
    expect((await decide(eve, query, true, 'edit', ada.workspace.id)).status).toBe(404)
    expect((await post(eve, '/api/v1/mcp/decide', { query, allow: true })).status).toBe(400)
    expect((await post(eve, '/api/v1/mcp/decide', { query, allow: true, workspace: eve.workspace.id, access: 'full' })).status).toBe(400)
    expect((await post(eve, '/api/v1/mcp/decide', { query, allow: 'yes', workspace: eve.workspace.id, access: 'edit' })).status).toBe(400)
    expect(await grantsOf(eve)).toBe(0)
  })

  it('has a limit for each person, also for several answers at once', async () => {
    const ada = await person(), { challenge } = await pkce(), query = queryOf(await newClient(), challenge)
    for (let i = 0; i < MAX_GRANTS - 1; i++) expect((await decide(ada, query)).status).toBe(200)
    expect((await Promise.all([1, 2, 3].map(() => decide(ada, query)))).map((r) => r.status).sort()).toEqual([200, 429, 429])
    expect(await messageOf(await decide(ada, query))).toContain('Disconnect one first')
    // What was never fetched stops counting with its code.
    await age('mcp_grant', 'code_expires', 6 * MINUTE, 'user', ada.user.id)
    expect([(await appsOf(ada)).length, (await decide(ada, query)).status, (await appsOf(ada)).length]).toEqual([0, 200, 1])
    await purge(env)
    expect(await grantsOf(ada)).toBe(1)
  })
})

describe('apps that identify themselves with an address', () => {
  const ID = 'https://app.example/oauth/client.json', described = { client_id: ID, client_name: 'An app', redirect_uris: [BACK, 'javascript:alert(1)'] }
  /** In the same isolate, so that the answer of the other site can be made here. */
  async function look(who: Person, id: string, answer: () => Response | Promise<Response>) {
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer()), ctx = createExecutionContext()
    const res = await worker.fetch(new Request(`${APP}/api/v1/mcp/request${queryOf(id, (await pkce()).challenge)}`, { headers: { cookie: who.cookie, 'cf-connecting-ip': someAddress() } }), env, ctx)
    await waitOnExecutionContext(ctx)
    const calls = fetched.mock.calls.map(([url, init]) => [String(url), init?.redirect])
    fetched.mockRestore()
    return { status: res.status, body: await res.text(), calls }
  }

  it('are asked at that address, and only once while the answer holds', async () => {
    const ada = await person(), other = 'https://app.example/other.json'
    expect(await look(ada, ID, () => Response.json(described, { headers: { 'cache-control': 'max-age=60' } }))).toEqual({ status: 200, body: JSON.stringify({ name: 'An app', host: '127.0.0.1', local: true }), calls: [[ID, 'manual']] })
    expect((await look(ada, ID, () => new Response(null, { status: 500 }))).calls).toEqual([])
    for (let i = 0; i < 2; i++) expect((await look(ada, other, () => Response.json({ ...described, client_id: other }))).calls).toHaveLength(1)
    expect([maxAge('public, max-age=60'), maxAge('max-age=60, no-store'), maxAge('max-age=99999999'), maxAge('public'), maxAge(null)]).toEqual([MINUTE, 0, DAY, 0, 0])
  })

  it('are refused when the answer is not about them', async () => {
    const ada = await person(), id = 'https://bad.example/client.json', good = { ...described, client_id: id }
    for (const [why, answer] of [
      ['leads to another one', () => new Response(null, { status: 302, headers: { location: 'https://a.example/' } })], ['answered 404', () => new Response('', { status: 404 })],
      ['too large', () => Response.json({ ...good, more: 'x'.repeat(11_000) })], ['another app', () => Response.json(described)], ['no name', () => Response.json({ ...good, client_name: ' ' })],
      ['does not support', () => Response.json({ ...good, token_endpoint_auth_method: 'private_key_jwt' })], ['does not support', () => Response.json({ ...good, client_secret: 'x' })],
      ['cannot be used', () => Response.json({ ...good, redirect_uris: ['data:,x'] })], ['not a description', () => new Response('<html>')], ['did not answer', () => Promise.reject(new Error('No connection'))]
    ] as [string, () => Response][]) {
      const { status, body } = await look(ada, id, answer)
      expect([why, status, body.includes(why)]).toEqual([why, 400, true])
    }
  })

  it('are never looked for on our own host or in a private network', async () => {
    const ada = await person()
    for (const bad of [`${APP}/shared/x/client.json`, 'https://app.test./client.json', 'https://x.app.test/client.json', 'https://127.0.0.1/c', 'https://2130706433/c', 'https://[::1]/c', 'https://localhost/c', 'https://a.localhost/c', 'https://a.internal/c',
      'https://a.example/', 'https://a.example', 'https://a.example/x/../c', 'https://a.example/c#f', 'https://u:p@a.example/c', 'https://A.example/c', 'https://a.example:443/c']) {
      expect([bad, documentAddress(bad, env)]).toEqual([bad, null])
      expect([bad, (await look(ada, bad, () => Response.json(described))).calls]).toEqual([bad, []])
    }
    for (const good of [ID, 'https://a.example:8443/a/b?c=1', 'https://notapp.test/c']) expect(documentAddress(good, env)?.href).toBe(good)
  })
})

describe('codes', () => {
  it('give tokens that open the workspace, once', async () => {
    const ada = await person(), client = await newClient(), { verifier, challenge } = await pkce(), code = await codeFor(ada, client, challenge, 'read')
    // Allowed but not fetched yet: another tab that hears of it has to find it.
    expect((await appsOf(ada)).map((a) => [a.name, a.host, a.workspace, a.access, a.used])).toEqual([['Test app', '127.0.0.1', ada.workspace.id, 'read', null]])
    const res = await redeem(client, code, verifier), tokens = await res.json<Tokens>()
    expect([res.status, res.headers.get('cache-control')]).toEqual([200, 'no-store'])
    expect(tokens).toEqual({ access_token: expect.stringMatching(/^[\w-]{43}$/), refresh_token: expect.stringMatching(/^[\w-]{43}$/), token_type: 'Bearer', expires_in: 3600, scope: 'read' })
    expect(await env.DB.prepare('SELECT token, refresh FROM mcp_grant WHERE client = ?').bind(client).first()).toEqual({ token: await hash(tokens.access_token), refresh: await hash(tokens.refresh_token) })
    expect(await works(tokens.access_token)).toBe(true)
    // Somebody else has the code too, so nobody keeps anything.
    expect(await errorOf(await redeem(client, code, verifier))).toEqual([400, 'invalid_grant'])
    expect([await works(tokens.access_token), await errorOf(await refresh(client, tokens.refresh_token)), await grantsOf(ada)]).toEqual([false, [400, 'invalid_grant'], 0])
  })

  it('have exactly one winner', async () => {
    const ada = await person(), client = await newClient(), { verifier, challenge } = await pkce(), code = await codeFor(ada, client, challenge)
    const all = await Promise.all(Array.from({ length: 8 }, () => redeem(client, code, verifier)))
    expect(all.map((r) => r.status).sort()).toEqual([200, ...Array(7).fill(400)])
    expect(await grantsOf(ada)).toBe(0)
  })

  it('need what belongs to them', async () => {
    const ada = await person(), client = await newClient(), other = await newClient()
    for (const [what, error, change] of [
      ['another verifier', 'invalid_grant', { code_verifier: 'a'.repeat(43) }], ['the challenge itself', 'invalid_grant', { code_verifier: 'CHALLENGE' }], ['another app', 'invalid_grant', { client_id: other }], ['another address', 'invalid_grant', { redirect_uri: 'http://127.0.0.1:4101/callback' }]
    ] as [string, string, Record<string, string>][]) {
      const { verifier, challenge } = await pkce(), code = await codeFor(ada, client, challenge)
      expect([what, await errorOf(await redeem(client, code, verifier, change.code_verifier === 'CHALLENGE' ? { code_verifier: challenge } : change))]).toEqual([what, [400, error]])
      // The first attempt uses it up.
      expect([what, (await redeem(client, code, verifier)).status]).toEqual([what, 400])
    }
    const { verifier, challenge } = await pkce(), code = await codeFor(ada, client, challenge)
    // What is not even a proper request does no harm.
    for (const [change, error] of [
      [{ code_verifier: '' }, 'invalid_request'], [{ code_verifier: 'short' }, 'invalid_request'], [{ code: '' }, 'invalid_request'], [{ grant_type: 'password' }, 'unsupported_grant_type'], [{ grant_type: '' }, 'invalid_request'], [{ resource: 'https://evil.example/mcp' }, 'invalid_target']
    ] as [Record<string, string>, string][]) expect([change, await errorOf(await redeem(client, code, verifier, change))]).toEqual([change, [400, error]])
    expect(await errorOf(await redeem('nobody', code, verifier))).toEqual([401, 'invalid_client'])
    expect(await errorOf(await send('/oauth/token', { method: 'POST', body: JSON.stringify({ code }), headers: { 'content-type': 'application/json' } }))).toEqual([415, 'invalid_request'])
    expect(await errorOf(await send('/oauth/token', { method: 'POST', body: 'client_id=a&client_id=b', headers: { 'content-type': 'application/x-www-form-urlencoded' } }))).toEqual([400, 'invalid_request'])
    expect((await redeem(client, code, verifier)).status).toBe(200)
  })

  it('last five minutes', async () => {
    const ada = await person(), client = await newClient(), { verifier, challenge } = await pkce()
    const inTime = await codeFor(ada, client, challenge)
    await age('mcp_grant', 'code_expires', 4.9 * MINUTE, 'client', client)
    expect((await redeem(client, inTime, verifier)).status).toBe(200)
    const late = await codeFor(ada, client, challenge)
    await age('mcp_grant', 'code_expires', 5 * MINUTE, 'code', await hash(late))
    expect(await errorOf(await redeem(client, late, verifier))).toEqual([400, 'invalid_grant'])
  })
})

describe('refresh tokens', () => {
  const replaced = (token: string, ms: number) => hash(token).then((h) => age('mcp_replaced', 'at', ms, 'refresh', h))

  it('are replaced with every use', async () => {
    const ada = await person(), app = await connect(ada, 'read'), next = await (await refresh(app.client, app.refresh_token)).json<Tokens>()
    expect([next.scope, next.refresh_token !== app.refresh_token, await works(next.access_token), await works(app.access_token)]).toEqual(['read', true, true, false])
    // Counted from the last use.
    await age('mcp_grant', 'refresh_expires', 29 * DAY, 'id', app.grant)
    const third = await (await refresh(app.client, next.refresh_token)).json<Tokens>()
    await age('mcp_grant', 'refresh_expires', 29 * DAY, 'id', app.grant)
    expect((await refresh(app.client, third.refresh_token)).status).toBe(200)
  })

  it('work for another minute, because an answer can get lost', async () => {
    const ada = await person(), app = await connect(ada)
    expect((await refresh(app.client, app.refresh_token)).status).toBe(200)
    await replaced(app.refresh_token, 50_000)
    const again = await refresh(app.client, app.refresh_token), tokens = await again.json<Tokens>()
    expect([again.status, await works(tokens.access_token)]).toEqual([200, true])
    // The minute does not begin again.
    await replaced(app.refresh_token, 11_000)
    expect(await errorOf(await refresh(app.client, app.refresh_token))).toEqual([400, 'invalid_grant'])
    expect([await works(tokens.access_token), await grantsOf(ada)]).toEqual([false, 0])
  })

  it('end the access when one is used later, however many came after it', async () => {
    const ada = await person(), app = await connect(ada)
    let last = app as Tokens
    for (let i = 0; i < 3; i++) last = await (await refresh(app.client, last.refresh_token)).json<Tokens>()
    await replaced(app.refresh_token, MINUTE)
    expect(await works(last.access_token)).toBe(true)
    expect(await errorOf(await refresh(app.client, app.refresh_token))).toEqual([400, 'invalid_grant'])
    expect([await works(last.access_token), await errorOf(await refresh(app.client, last.refresh_token)), await appsOf(ada)]).toEqual([false, [400, 'invalid_grant'], []])
  })

  it('leave exactly one pair that works when used several times at once', async () => {
    const ada = await person(), app = await connect(ada)
    const all = await Promise.all(Array.from({ length: 6 }, () => refresh(app.client, app.refresh_token)))
    expect(all.map((r) => r.status)).toEqual(Array(6).fill(200))
    const tokens = await Promise.all(all.map((r) => r.json<Tokens>()))
    expect((await Promise.all(tokens.map((t) => works(t.access_token)))).filter(Boolean)).toHaveLength(1)
    expect(await grantsOf(ada)).toBe(1)
  })

  it('belong to one app and end after 30 days', async () => {
    const ada = await person(), app = await connect(ada), other = await newClient()
    expect(await errorOf(await refresh(other, app.refresh_token))).toEqual([400, 'invalid_grant'])
    for (const wrong of [app.access_token, app.code, 'x']) expect(await errorOf(await refresh(app.client, wrong))).toEqual([400, 'invalid_grant'])
    expect(await errorOf(await form('/oauth/token', { grant_type: 'refresh_token', client_id: app.client, refresh_token: app.refresh_token, resource: 'https://evil.example/mcp' }))).toEqual([400, 'invalid_target'])
    expect(await works(app.access_token)).toBe(true)
    await age('mcp_grant', 'refresh_expires', 30 * DAY, 'id', app.grant)
    expect([await errorOf(await refresh(app.client, app.refresh_token)), await appsOf(ada)]).toEqual([[400, 'invalid_grant'], []])
    await purge(env)
    expect(await grantsOf(ada)).toBe(0)
  })
})

describe('the end of a connection', () => {
  it('comes when the app gives back a token', async () => {
    const ada = await person(), revoke = (client: string, token: string) => form('/oauth/revoke', { token, client_id: client })
    for (const which of ['access_token', 'refresh_token'] as const) {
      const app = await connect(ada)
      expect(await errorOf(await revoke(await newClient(), app[which]))).toEqual([401, 'invalid_client'])
      expect(await works(app.access_token)).toBe(true)
      expect((await revoke(app.client, app[which])).status).toBe(200)
      expect([await works(app.access_token), await errorOf(await refresh(app.client, app.refresh_token))]).toEqual([false, [400, 'invalid_grant']])
    }
    expect((await revoke('anyone', 'unknown')).status).toBe(200)
    expect(await errorOf(await form('/oauth/revoke', { client_id: 'x' }))).toEqual([400, 'invalid_request'])
  })

  it('comes when the person disconnects it, but nobody else can', async () => {
    const ada = await person(), eve = await person('Eve'), app = await connect(ada), path = `/api/v1/mcp/apps/${app.grant}`
    await join(ada, eve, 'admin')
    expect([await appsOf(eve), (await eve.fetch(path, { method: 'DELETE' })).status, await works(app.access_token)]).toEqual([[], 404, true])
    expect((await ada.fetch(path, { method: 'DELETE', headers: { origin: 'https://evil.example' } })).status).toBe(403)
    expect([(await ada.fetch(path, { method: 'DELETE' })).status, await works(app.access_token), (await ada.fetch(path, { method: 'DELETE' })).status]).toEqual([204, false, 404])
    // The app can ask again without being set up anew.
    expect((await decide(ada, queryOf(app.client, app.code))).status).toBe(200)
  })

  it('comes when the person leaves the workspace, for good', async () => {
    const ada = await person(), bob = await person('Bob')
    await join(ada, bob, 'member')
    const app = await connect(bob, 'edit', ada.workspace.id), own = await connect(bob)
    expect(await works(app.access_token)).toBe(true)
    expect((await post(ada, '/api/auth/organization/remove-member', { organizationId: ada.workspace.id, memberIdOrEmail: bob.user.email })).status).toBe(200)
    expect([await works(app.access_token), await errorOf(await refresh(app.client, app.refresh_token)), await works(own.access_token)]).toEqual([false, [400, 'invalid_grant'], true])
    await join(ada, bob, 'member')
    expect(await works(app.access_token)).toBe(false)
  })

  it('comes with the workspace and with the account', async () => {
    const ada = await person(), bob = await person('Bob')
    await join(ada, bob, 'member')
    const app = await connect(bob, 'edit', ada.workspace.id)
    expect((await post(ada, '/api/auth/organization/delete', { organizationId: ada.workspace.id })).status).toBe(200)
    expect(await works(app.access_token)).toBe(false)
    const own = await connect(bob)
    expect((await post(bob, '/api/auth/delete-user', { password: PASSWORD })).status).toBe(200)
    expect(await works(own.access_token)).toBe(false)
  })

  it('comes with a new password that signs out everywhere else', async () => {
    const ada = await person(), bob = await person('Bob'), app = await connect(ada), his = await connect(bob), next = 'another good password'
    const change = (currentPassword: string, newPassword: string, revokeOtherSessions: boolean) => post(ada, '/api/auth/change-password', { currentPassword, newPassword, revokeOtherSessions })
    expect((await change('a wrong password', next, true)).status).toBe(400)
    expect(await works(app.access_token)).toBe(true)
    expect((await change(PASSWORD, next, true)).status).toBe(200)
    expect([await works(app.access_token), await works(his.access_token), await grantsOf(ada)]).toEqual([false, true, 0])
  })

  it('comes with a password that was reset by mail', async () => {
    const ada = await person(), app = await connect(ada), withMail = { ...env, EMAIL_FROM: 'app@example.com', RESEND_API_KEY: 'key' }
    let mail = ''
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => { mail += String(init?.body); return Response.json({ id: 'x' }) })
    const say = async (path: string, body: unknown) => {
      const ctx = createExecutionContext()
      const res = await worker.fetch(new Request(APP + path, { method: 'POST', body: JSON.stringify(body), headers: { origin: APP, 'content-type': 'application/json', 'cf-connecting-ip': someAddress() } }), withMail, ctx)
      await waitOnExecutionContext(ctx)
      return res.status
    }
    expect(await say('/api/auth/request-password-reset', { email: ada.user.email })).toBe(200)
    const token = /reset\?token=([\w-]+)/.exec(mail)![1]
    expect(await say('/api/auth/reset-password', { token, newPassword: 'another good password' })).toBe(200)
    vi.restoreAllMocks()
    expect([await works(app.access_token), await grantsOf(ada)]).toEqual([false, 0])
  })
})

it('writes nothing private into the log', async () => {
  const lines: string[] = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...all) => void lines.push(all.map(String).join(' ')))
  const ada = await person(), app = await connect(ada)
  await refresh(app.client, app.refresh_token)
  await redeem(app.client, app.code, app.verifier)
  await ask('/api/v1/mcp/apps')
  for (const s of [app.access_token, app.refresh_token, app.code, app.verifier]) expect(lines.join('\n')).not.toContain(s)
})
