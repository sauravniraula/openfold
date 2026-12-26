import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLOSE, type McpToolInfo, type Role } from '../../src/shared/cloud'
import desktop from '../../src-tauri/src/mcp/instructions.md?raw'
import hubRs from '../../src-tauri/src/mcp/hub.rs?raw'
import { FACTS } from '../src/mcp-common'
import { ABOUT, GUIDE, INSTRUCTIONS, PROMPT, SKILL, SKILL_NAME } from '../src/mcp-text'
import real from '../src/tools.json'
import { appsOf, ask, call, connect, hubOf, openTab, raw, refresh, rpc, send, upgrade, works, type Reply, type Tokens } from './mcp-client'
import { APP, join, person, post, type Person } from './people'
import { until } from './room-client'

const MODERN = '2026-07-28'
const tool = (name: string, readOnly: boolean, look = readOnly): McpToolInfo => ({ name, description: `About ${name}`, inputSchema: { type: 'object' }, readOnly, look })
const TOOLS = [tool(GUIDE, true), tool('see', true), tool('open', false, true), tool('change', false)]
/** The hub of a person with tools made for the test, and less patience if asked for. */
const prepare = (who: Person, { limit = 120_000, workspace = who.workspace.id } = {}) => runInDurableObject(hubOf(who, workspace), (hub) => { hub.tools = TOOLS; hub.limit = limit })
const namesOf = async (token: string) => ((await ask(token, 'tools/list')).result.tools as McpToolInfo[]).map((t) => t.name)
const setRole = async (owner: Person, who: Person, role: Role) => {
  const id = await env.DB.prepare('SELECT id FROM member WHERE organizationId = ? AND userId = ?').bind(owner.workspace.id, who.user.id).first<string>('id')
  expect((await post(owner, '/api/auth/organization/update-member-role', { organizationId: owner.workspace.id, memberId: id, role })).status).toBe(200)
}
afterEach(() => { vi.restoreAllMocks() })

describe('who gets in', () => {
  it('needs an access token in the header, and nothing else opens the door', async () => {
    const ada = await person(), app = await connect(ada), session = await env.DB.prepare('SELECT token FROM session WHERE userId = ?').bind(ada.user.id).first<string>('token')
    const refused = async (what: string, res: Promise<Response>, error: boolean) => {
      const r = await res, said = r.headers.get('www-authenticate') ?? ''
      expect([what, r.status, said.includes(`resource_metadata="${APP}/.well-known/oauth-protected-resource/mcp"`), said.includes('error="invalid_token"'), said.includes('scope="edit"')]).toEqual([what, 401, true, error, true])
      expect(await r.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32001 } })
    }
    for (const method of ['initialize', 'server/discover', 'tools/list', 'tools/call', 'ping']) await refused(method, rpc(null, method), false)
    await refused('a cookie', rpc(null, 'tools/list', {}, { cookie: ada.cookie, origin: APP }), false)
    for (const value of ['Bearer', `Bearer ${session}`, `Bearer ${app.refresh_token}`, `Bearer ${app.code}`, `Bearer ${app.access_token}x`, `Basic ${app.access_token}`, app.access_token, `Bearer ${app.access_token}, Bearer ${app.access_token}`, `Bearer ${'a'.repeat(43)}`])
      await refused(value, rpc(null, 'tools/list', {}, { authorization: value }), true)
    await refused('an address', send(`/mcp?access_token=${app.access_token}`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }), false)
    expect(await works(app.access_token)).toBe(true)
    await env.DB.prepare('UPDATE mcp_grant SET token_expires = ? WHERE id = ?').bind(Date.now(), app.grant).run()
    await refused('an old token', rpc(app.access_token, 'ping'), true)
  })

  it('gives an app nothing anywhere else', async () => {
    const ada = await person(), app = await connect(ada)
    for (const token of [app.access_token, app.refresh_token]) for (const path of ['/api/v1/me', '/api/v1/mcp/apps', `/api/v1/w/${ada.workspace.id}/changes?since=0`, '/api/auth/get-session']) {
      const res = await send(path, { headers: { authorization: `Bearer ${token}` } }), text = await res.text()
      expect([path, res.status === 401 || res.status === 403 || text === 'null']).toEqual([path, true])
    }
  })

  it('has only POST, and no more than 16 MB', async () => {
    const ada = await person(), app = await connect(ada), auth = { authorization: `Bearer ${app.access_token}` }
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const res = await send('/mcp', { method, headers: auth })
      expect([method, res.status, res.headers.get('allow'), res.headers.get('access-control-allow-origin')]).toEqual([method, 405, 'POST, OPTIONS', '*'])
    }
    expect((await raw(app.access_token, 'x'.repeat(16 * 1024 * 1024 + 1))).status).toBe(413)
    let sent = 0
    const long = new ReadableStream({ pull(c) { if (++sent > 20) c.close(); else c.enqueue(new Uint8Array(1024 * 1024).fill(32)) } })
    expect((await send('/mcp', { method: 'POST', body: long, headers: { ...auth, 'content-type': 'application/json' } })).status).toBe(413)
    expect((await raw(app.access_token, '{}', { 'content-type': 'text/plain' })).status).toBe(415)
  })

  it('writes down when an app was used, at most once a minute', async () => {
    const ada = await person(), app = await connect(ada), used = async () => (await appsOf(ada))[0].used
    expect(await used()).toBe(null)
    await works(app.access_token)
    await until(async () => await used() !== null)
    const first = (await used())!
    expect(Date.now() - first).toBeLessThan(10_000)
    for (const [ago, changes] of [[30_000, false], [61_000, true]] as const) {
      await env.DB.prepare('UPDATE mcp_grant SET used = ? WHERE id = ?').bind(first - ago, app.grant).run()
      await works(app.access_token)
      await new Promise((r) => setTimeout(r, 50))
      expect([ago, await used() !== first - ago]).toEqual([ago, changes])
    }
  })
})

describe('the protocol', () => {
  it('begins with a version that both know', async () => {
    const ada = await person(), app = await connect(ada)
    for (const [asked, given] of [['2025-11-25', '2025-11-25'], ['2025-06-18', '2025-06-18'], ['2025-03-26', '2025-03-26'], ['2024-11-05', '2024-11-05'], ['1999-01-01', '2025-11-25'], [MODERN, '2025-11-25'], ['3000-01-01', '2025-11-25']]) {
      const { result } = await ask(app.access_token, 'initialize', { protocolVersion: asked, capabilities: {}, clientInfo: { name: 'test', version: '1' } })
      expect([asked, result.protocolVersion]).toEqual([asked, given])
      expect(result).toMatchObject({ serverInfo: { name: 'openpleat', title: 'Openpleat' }, capabilities: { tools: {}, prompts: {}, resources: {} }, instructions: INSTRUCTIONS })
    }
    expect((await ask(app.access_token, 'initialize', {})).error!.code).toBe(-32602)
    const ready = await raw(app.access_token, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), { 'mcp-protocol-version': '2025-11-25' })
    expect([ready.status, await ready.text()]).toEqual([202, ''])
    expect((await ask(app.access_token, 'ping')).result).toEqual({})
  })

  it('works without a beginning since the current version', async () => {
    const ada = await person(), app = await connect(ada)
    await prepare(ada)
    const tab = await openTab(ada), meta = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} }
    const modern = async (method: string, params: Record<string, unknown> = {}, headers: Record<string, string | null> = {}) => {
      const all = { 'mcp-protocol-version': MODERN, 'mcp-method': method, ...headers }
      const res = await rpc(app.access_token, method, { _meta: meta, ...params }, Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== null)))
      return { status: res.status, ...await res.json<Reply>() }
    }
    const found = await modern('server/discover')
    expect(found.result).toMatchObject({ resultType: 'complete', supportedVersions: [MODERN, '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'], capabilities: { tools: {} }, ttlMs: 0, cacheScope: 'private', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'openpleat' } } })
    expect((await modern('tools/list')).result).toMatchObject({ resultType: 'complete', ttlMs: 0, cacheScope: 'private' })
    expect((await modern('tools/call', { name: 'see', arguments: { a: 1 } }, { 'mcp-name': 'see' })).result).toMatchObject({ resultType: 'complete', isError: false, content: [{ type: 'text', text: '{"a":1}' }] })
    expect((await modern('tools/call', { name: 'see' }, { 'mcp-name': `=?base64?${btoa('see')}?=` })).status).toBe(200)
    for (const [what, reply, status, code] of [
      ['no method there', await modern('nothing/here'), 404, -32601],
      ['another method', await modern('tools/list', {}, { 'mcp-method': 'ping' }), 400, -32020], ['no method header', await modern('tools/list', {}, { 'mcp-method': null }), 400, -32020],
      ['another name', await modern('tools/call', { name: 'change' }, { 'mcp-name': 'see' }), 400, -32020], ['no name header', await modern('tools/call', { name: 'see' }), 400, -32020],
      ['no version header', await modern('tools/list', {}, { 'mcp-protocol-version': null }), 400, -32020], ['another version', await modern('tools/list', {}, { 'mcp-protocol-version': '2025-11-25' }), 400, -32020],
      ['nothing in _meta', await modern('tools/list', { _meta: undefined }), 400, -32602], ['no abilities', await modern('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } }), 400, -32602],
      ['an unknown version', await modern('tools/list', { _meta: { ...meta, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } }, { 'mcp-protocol-version': '1900-01-01' }), 400, -32022]
    ] as const) expect([what, reply.status, reply.error!.code]).toEqual([what, status, code])
    expect((await modern('tools/list', {}, { 'mcp-protocol-version': '1900-01-01' })).error).toBeDefined()
    expect(tab.calls.map((c) => c.name)).toEqual(['see', 'see'])
  })

  it('answers a mistake with an error that names it', async () => {
    const ada = await person(), app = await connect(ada)
    for (const [body, status, code] of [
      ['{', 400, -32700], ['"x"', 400, -32600], ['{}', 400, -32600], ['{"jsonrpc":"1.0","id":1,"method":"ping"}', 400, -32600], ['{"jsonrpc":"2.0","id":null,"method":"ping"}', 400, -32600], ['{"jsonrpc":"2.0","id":1}', 400, -32600],
      ['{"jsonrpc":"2.0","id":1,"method":"ping","params":[1]}', 200, -32602], ['{"jsonrpc":"2.0","id":1,"method":"nope"}', 200, -32601], ['{"jsonrpc":"2.0","id":1,"method":"tools/call"}', 200, -32602],
      ['{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_status","arguments":[]}}', 200, -32602], ['{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nope"}}', 200, -32602],
      ['{"jsonrpc":"2.0","id":1,"method":"prompts/get","params":{"name":"nope"}}', 200, -32602], ['{"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"skill://other"}}', 200, -32002]
    ] as const) {
      const res = await raw(app.access_token, body)
      expect([body, res.status, (await res.json<Reply>()).error?.code]).toEqual([body, status, code])
    }
    const broken = await send('/mcp', { method: 'POST', body: new Uint8Array([0x22, 0xff, 0x22]), headers: { 'content-type': 'application/json', authorization: `Bearer ${app.access_token}` } })
    expect([broken.status, (await broken.json<Reply>()).error!.code]).toEqual([400, -32700])
    expect((await raw(app.access_token, '{"jsonrpc":"2.0","id":1,"result":{}}')).status).toBe(202)
  })

  it('takes several messages at once only in the version that had it', async () => {
    const ada = await person(), app = await connect(ada), m = (id: number | undefined, method: string) => ({ jsonrpc: '2.0', id, method })
    const batch = (all: unknown[], headers = {}) => raw(app.access_token, JSON.stringify(all), headers)
    for (const headers of [{}, { 'mcp-protocol-version': '2025-03-26' }] as Record<string, string>[]) {
      const res = await batch([m(1, 'ping'), m(undefined, 'notifications/x'), m(2, 'nope'), m(3, 'initialize')], headers)
      expect([res.status, (await res.json<Reply[]>()).map((r) => [r.id, r.error?.code])]).toEqual([200, [[1, undefined], [2, -32601], [3, -32600]]])
    }
    expect((await batch([m(undefined, 'notifications/x')])).status).toBe(202)
    for (const version of ['2025-06-18', '2025-11-25', MODERN]) expect([version, (await batch([m(1, 'ping')], { 'mcp-protocol-version': version })).status]).toEqual([version, 400])
    for (const wrong of [[], Array(51).fill(m(1, 'ping'))]) expect((await batch(wrong)).status).toBe(400)
  })

  it('teaches how to design a board, with the guide of the page', async () => {
    const ada = await person(), app = await connect(ada, 'read')
    await prepare(ada)
    const prompts = (await ask(app.access_token, 'prompts/list')).result.prompts
    expect([prompts.length, prompts[0].name, prompts[0].arguments[0].required]).toEqual([1, 'design_board', false])
    const get = async (given: unknown) => (await ask(app.access_token, 'prompts/get', { name: 'design_board', arguments: given }))
    // Without a tab nobody has the guide.
    expect((await get({})).error).toMatchObject({ code: -32603, message: expect.stringContaining(`${APP}/w/${ada.workspace.id}`) })
    await openTab(ada, (c) => ({ result: `# Guide of ${c.args.topic}` }))
    const wish = (await get({ request: ' A sign-up flow ' })).result.messages[0]
    expect([wish.role, wish.content.text]).toEqual(['user', '# Guide of all\n\n---\n\nFollow this guide and make this in Openpleat:\n\nA sign-up flow'])
    expect((await get(undefined)).result.messages[0].content.text).toContain('what I ask you')
    const { skills } = (await ask(app.access_token, 'skills/list')).result
    expect(skills).toEqual([{ uri: SKILL, frontmatter: { name: SKILL_NAME, description: ABOUT }, resources: 'dynamic' }])
    expect((await ask(app.access_token, 'skills/get', { uri: SKILL })).result.skill).toEqual(skills[0])
    expect((await ask(app.access_token, 'resources/list')).result.resources[0].uri).toBe(SKILL)
    expect((await ask(app.access_token, 'resources/read', { uri: SKILL })).result.contents).toEqual([{ uri: SKILL, mimeType: 'text/markdown', text: `---\nname: design-board\ndescription: ${ABOUT}\n---\n\n# Guide of all` }])
  })

  it('has the texts and the tools of the desktop app', () => {
    const rest = (text: string) => text.trim().split('\n\n').slice(1).join('\n\n')
    expect(rest(INSTRUCTIONS)).toBe(rest(desktop))
    expect(INSTRUCTIONS.length).toBeLessThan(1800)
    for (const text of [ABOUT, GUIDE, PROMPT, SKILL, SKILL_NAME]) expect(hubRs).toContain(`"${text}"`)
    expect((real as McpToolInfo[]).find((t) => t.name === GUIDE)).toMatchObject({ readOnly: true })
  })
})

describe('what an app may do', () => {
  it('is the smaller of its access and the role of the person right now', async () => {
    const ada = await person(), bob = await person('Bob')
    await join(ada, bob, 'member')
    const workspace = ada.workspace.id, app = await connect(bob, 'edit', workspace), look = await connect(bob, 'read', workspace)
    await prepare(bob, { workspace })
    const tab = await openTab(bob, undefined, { workspace }), all = TOOLS.map((t) => t.name), reading = [GUIDE, 'see', 'open']
    expect([await namesOf(app.access_token), await namesOf(look.access_token)]).toEqual([all, reading])
    expect((await ask(app.access_token, 'tools/list')).result.tools[3]).toEqual({ name: 'change', description: 'About change', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } })
    expect(await call(app.access_token, 'change')).toEqual({ text: '{}', isError: false })
    expect(await call(look.access_token, 'open')).toEqual({ text: '{}', isError: false })
    const no = await call(look.access_token, 'change')
    expect([no.isError, no.text]).toEqual([true, expect.stringContaining('may only look')])
    await setRole(ada, bob, 'viewer')
    expect(await namesOf(app.access_token)).toEqual(reading)
    const viewer = await call(app.access_token, 'change')
    expect([viewer.isError, viewer.text]).toEqual([true, expect.stringContaining('can only view this workspace')])
    await setRole(ada, bob, 'admin')
    expect((await call(app.access_token, 'change')).isError).toBe(false)
    expect(tab.calls.map((c) => c.name)).toEqual(['change', 'open', 'change'])
    await expect(call(app.access_token, 'nope')).rejects.toThrow('Unknown tool: nope')
  })

  it('uses the tools that the interface has', async () => {
    const ada = await person(), app = await connect(ada), look = await connect(ada, 'read'), all = real as McpToolInfo[]
    expect(await namesOf(app.access_token)).toEqual(all.map((t) => t.name))
    expect(await namesOf(look.access_token)).toEqual(all.filter((t) => t.readOnly || t.look).map((t) => t.name))
  })
})

describe('tabs', () => {
  it('answer calls in any order, and as the desktop app does', async () => {
    const ada = await person(), app = await connect(ada)
    await prepare(ada)
    const tab = await openTab(ada, () => null), all = Array.from({ length: 20 }, (_, n) => ask(app.access_token, 'tools/call', { name: 'see', arguments: { n } }))
    await until(() => tab.calls.length === 20)
    expect(tab.calls[0]).toEqual({ type: 'call', id: expect.any(String), name: 'see', args: { n: expect.any(Number) }, app: 'Test app' })
    for (const c of tab.calls.toReversed()) tab.send({ type: 'reply', id: c.id, result: c.args.n })
    expect((await Promise.all(all)).map((r) => r.result.content[0].text)).toEqual(all.map((_, n) => String(n)))
    const answers: [{ result?: unknown; error?: string }, unknown][] = [
      [{ result: { a: 1 } }, { content: [{ type: 'text', text: '{"a":1}' }], isError: false }], [{ result: 'plain' }, { content: [{ type: 'text', text: 'plain' }], isError: false }],
      [{ result: null }, { content: [{ type: 'text', text: 'Done.' }], isError: false }], [{}, { content: [{ type: 'text', text: 'Done.' }], isError: false }],
      [{ result: { image: 'aGk=' } }, { content: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }], isError: false }], [{ error: 'No open board' }, { content: [{ type: 'text', text: 'No open board' }], isError: true }]
    ]
    for (const [reply, result] of answers) {
      const asked = ask(app.access_token, 'tools/call', { name: 'see' }), n = tab.calls.length
      await until(() => tab.calls.length > n)
      tab.send({ type: 'reply', id: tab.calls.at(-1)!.id, ...reply })
      expect((await asked).result).toEqual(result)
    }
    // Answers that nobody waits for.
    tab.send({ type: 'reply', id: tab.calls[0].id, result: 'late' })
    tab.send({ type: 'reply', id: 'unknown', result: 'x' })
    tab.ws.send('ping')
    await until(() => tab.pongs === 1)
  })

  it('get the calls when they were in front last', async () => {
    const ada = await person(), app = await connect(ada)
    await prepare(ada)
    const where = (name: string) => () => ({ result: name }), asked = async () => (await call(app.access_token, 'see')).text
    const one = await openTab(ada, where('one')), two = await openTab(ada, where('two'), { front: false })
    await openTab(ada, where('three'))
    expect(await asked()).toBe('three')
    two.send({ type: 'front' })
    await until(async () => await asked() === 'two')
    one.send({ type: 'front' })
    await until(async () => await asked() === 'one')
    one.ws.close(1000)
    await until(async () => await asked() === 'two')
    two.ws.close(1000)
    await until(async () => await asked() === 'three')
    // The same tab after an interruption: the old connection is passed over, although it looks alive.
    const id = crypto.randomUUID()
    await openTab(ada, () => null, { id })
    await openTab(ada, where('again'), { id, front: false })
    expect(await asked()).toBe('again')
  })

  it('are named when there is none', async () => {
    const ada = await person(), app = await connect(ada), none = { text: `This workspace is not open in a browser. Ask the person to open ${APP}/w/${ada.workspace.id} and try again.`, isError: true }
    await prepare(ada)
    expect(await call(app.access_token, 'see')).toEqual(none)
    // One that has not said hello is not ready.
    const silent = (await upgrade(ada)).webSocket!
    silent.accept()
    expect(await call(app.access_token, 'see')).toEqual(none)
    // Neither is one that is open in another workspace, or that of someone else.
    const bob = await person('Bob')
    await join(ada, bob, 'member')
    const other = await openTab(bob, undefined, { workspace: ada.workspace.id })
    await openTab(bob)
    expect(await call(app.access_token, 'see')).toEqual(none)
    expect(other.calls).toEqual([])
  })

  it('that close or stay silent do not leave the app waiting', async () => {
    const ada = await person(), app = await connect(ada)
    await prepare(ada, { limit: 300 })
    const tab = await openTab(ada, () => null), slow = await call(app.access_token, 'see')
    expect([slow.isError, slow.text]).toEqual([true, expect.stringContaining('did not answer within 0.3 seconds')])
    tab.send({ type: 'reply', id: tab.calls[0].id, result: 'late' })
    await prepare(ada)
    const other = await openTab(ada, () => null, { front: false }), running = call(app.access_token, 'see')
    await until(() => tab.calls.length === 2)
    other.ws.close(1000)
    tab.ws.close(1000)
    const cut = await running
    expect([cut.isError, cut.text]).toEqual([true, expect.stringContaining('may be only partly done')])
    expect(await runInDurableObject(hubOf(ada), (hub) => (hub as unknown as { running: Map<string, unknown> }).running.size)).toBe(0)
  })

  it('go on after the hub has slept', async () => {
    const ada = await person(), app = await connect(ada)
    const tab = await openTab(ada, (c) => ({ result: c.name }))
    await evictDurableObject(hubOf(ada))
    const info = await runInDurableObject(hubOf(ada), (_, state) => state.getWebSockets().map((ws) => ws.deserializeAttachment() as object))
    expect(info).toEqual([{ key: expect.any(String), id: expect.any(String), session: expect.any(String), since: expect.any(Number), front: expect.any(Number), ready: true }])
    expect(await runInDurableObject(hubOf(ada), async (_, state) => (await state.storage.list()).size)).toBe(0)
    expect((await call(app.access_token, 'get_status')).text).toBe('get_status')
    await evictDurableObject(hubOf(ada))
    tab.ws.close(1000)
    await until(async () => (await call(app.access_token, 'get_status')).isError)
    expect(tab.calls.length).toBeGreaterThan(0)
  })

  it('may send large answers and get large calls', async () => {
    const ada = await person(), app = await connect(ada), megabytes = (n: number) => 'x'.repeat(n * 1024 * 1024)
    await prepare(ada)
    const tab = await openTab(ada, (c) => ({ result: { image: megabytes(c.args.n as number) } }))
    const image = (await ask(app.access_token, 'tools/call', { name: 'see', arguments: { n: 24 } })).result.content[0]
    expect([image.type, image.data.length]).toEqual(['image', 24 * 1024 * 1024])
    expect((await ask(app.access_token, 'tools/call', { name: 'change', arguments: { n: 1, svg: megabytes(15) } })).result.isError).toBe(false)
    expect((tab.calls[1].args.svg as string).length).toBe(15 * 1024 * 1024)
  })

  it('are limited, and so are the calls that run at once', async () => {
    const ada = await person(), app = await connect(ada)
    await prepare(ada)
    const tab = await openTab(ada, () => null), all = Array.from({ length: 50 }, () => call(app.access_token, 'see'))
    await until(() => tab.calls.length === 50)
    expect((await call(app.access_token, 'see')).text).toContain('Too many commands')
    tab.ws.close(1000)
    await Promise.all(all)
    const many = await Promise.all(Array.from({ length: 51 }, () => upgrade(ada)))
    expect(many.map((r) => r.status).filter((s) => s !== 101)).toEqual([429])
    for (const r of many) { r.webSocket?.accept(); r.webSocket?.close(1000) }
  })

  it('that send nonsense are closed', async () => {
    const ada = await person(), tab = await openTab(ada)
    tab.ws.send('nonsense')
    await until(() => tab.code !== null)
    expect(tab.code).toBe(1007)
  })
})

describe('the connection of a tab', () => {
  it('is only for the person, in the browser, on our own page', async () => {
    const ada = await person(), eve = await person('Eve'), app = await connect(ada), path = `/api/v1/w/${ada.workspace.id}/mcp`
    const session = await env.DB.prepare('SELECT token FROM session WHERE userId = ?').bind(ada.user.id).first<string>('token')
    expect((await ada.fetch(path)).status).toBe(400)
    for (const origin of ['https://evil.example', 'null', '']) expect([origin, (await upgrade(ada, ada.workspace.id, { origin })).status]).toEqual([origin, 403])
    expect((await upgrade(eve, ada.workspace.id)).status).toBe(404)
    for (const [token, status] of [[session, 403], [app.access_token, 401]] as const) expect((await send(path, { headers: { upgrade: 'websocket', origin: APP, authorization: `Bearer ${token}` } })).status).toBe(status)
    expect((await send(path, { headers: { upgrade: 'websocket', origin: APP } })).status).toBe(401)
    // What a client claims about itself does not reach the hub.
    const forged = encodeURIComponent(JSON.stringify({ type: 'app', user: ada.user.id, workspace: ada.workspace.id, access: 'edit', role: 'owner', grant: 'x', app: 'x', headers: {} }))
    expect((await rpc(null, 'tools/list', {}, { [FACTS]: forged })).status).toBe(401)
    expect((await hubOf(ada).fetch('https://hub/', { method: 'POST', body: '{}' })).status).toBe(400)
    // No app has to be connected.
    expect((await upgrade(eve)).status).toBe(101)
  })
})

describe('nothing goes on', () => {
  /** A call that is running while something is taken away. Gives what the app hears once the tab has answered. */
  async function during(who: Person, token: string, workspace: string, what: () => Promise<unknown>) {
    await prepare(who, { workspace })
    const tab = await openTab(who, () => null, { workspace }), asked = call(token, 'see')
    await until(() => tab.calls.length === 1)
    await what()
    tab.send({ type: 'reply', id: tab.calls[0].id, result: 'private' })
    return asked
  }

  it('to an app that was disconnected while a call was running', async () => {
    const ada = await person(), app = await connect(ada)
    const heard = await during(ada, app.access_token, ada.workspace.id, () => ada.fetch(`/api/v1/mcp/apps/${app.grant}`, { method: 'DELETE' }))
    expect([heard.isError, heard.text]).toEqual([true, expect.stringContaining('not connected to the workspace any more')])
    expect((await rpc(app.access_token, 'tools/list')).status).toBe(401)
  })

  it('to an app of someone who was removed while a call was running', async () => {
    const ada = await person(), bob = await person('Bob'), workspace = ada.workspace.id
    await join(ada, bob, 'member')
    const app = await connect(bob, 'edit', workspace)
    const heard = await during(bob, app.access_token, workspace, () => post(ada, '/api/auth/organization/remove-member', { organizationId: workspace, memberIdOrEmail: bob.user.email }))
    expect(heard.text).not.toContain('private')
    expect((await rpc(app.access_token, 'tools/list')).status).toBe(401)
  })

  it('but a new token in the meantime does no harm', async () => {
    const ada = await person(), app = await connect(ada)
    expect(await during(ada, app.access_token, ada.workspace.id, async () => (await refresh(app.client, app.refresh_token)).json<Tokens>())).toEqual({ text: 'private', isError: false })
  })

  it('in a tab that was signed out', async () => {
    const ada = await person(), app = await connect(ada)
    await prepare(ada)
    const tab = await openTab(ada)
    expect((await call(app.access_token, 'see')).isError).toBe(false)
    expect((await post(ada, '/api/auth/sign-out', {})).status).toBe(200)
    expect((await call(app.access_token, 'see')).text).toContain('not open in a browser')
    await until(() => tab.code !== null)
    expect([tab.code, tab.calls.length]).toEqual([CLOSE.signedOut, 1])
  })
})

it('writes nothing private into the log', async () => {
  const lines: string[] = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...all) => void lines.push(all.map(String).join(' ')))
  const ada = await person(), app = await connect(ada)
  await prepare(ada)
  const tab = await openTab(ada, () => ({ error: 'the secret answer' }))
  await call(app.access_token, 'change', { text: 'the secret plan' })
  await raw(app.access_token, '{"the secret plan')
  tab.ws.send('the secret answer')
  await until(() => tab.code !== null)
  for (const s of [app.access_token, 'secret']) expect(lines.join('\n')).not.toContain(s)
})
