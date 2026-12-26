import type { Page } from '@playwright/test'
import { createHash, randomBytes } from 'node:crypto'
import type { CloudFile } from '../../src/shared/cloud'
import { expect, test, type Person } from './server'

/** An AI app that knows nothing but the address of the server, and a person who lets it in. */
const BACK = 'http://127.0.0.1:47123/callback'
interface Tool { name: string; annotations?: { readOnlyHint?: boolean } }
interface Content { type: string; text?: string; data?: string; mimeType?: string }

class AiApp {
  private token = ''
  private refresh = ''
  private ids = 0
  private constructor(readonly url: string, readonly client: string, private readonly at: Record<string, string>) {}

  static async arrive(url: string): Promise<AiApp> {
    const first = await fetch(`${url}/mcp`, { method: 'POST', body: '{}' })
    expect(first.status).toBe(401)
    const resource = /resource_metadata="([^"]+)"/.exec(first.headers.get('www-authenticate')!)![1]
    const { authorization_servers: [issuer] } = await (await fetch(resource)).json() as { authorization_servers: string[] }
    const at = await (await fetch(`${issuer}/.well-known/oauth-authorization-server`)).json() as Record<string, string>
    const { client_id } = await (await fetch(at.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude Code', redirect_uris: [BACK], token_endpoint_auth_method: 'none' }) })).json() as { client_id: string }
    return new AiApp(url, client_id, at)
  }

  /** Opens the browser of the person, who decides there. */
  async signIn(who: Person, choose: (page: Page) => Promise<void>): Promise<string> {
    const verifier = randomBytes(32).toString('base64url'), page = await who.context.newPage()
    const query = new URLSearchParams({ response_type: 'code', client_id: this.client, redirect_uri: BACK, state: 'st&1', resource: `${this.url}/mcp`, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })
    // The app listens here while it waits.
    const answer = new Promise<URL>((got) => void page.context().route(`${BACK}?**`, (r) => { got(new URL(r.request().url())); return r.fulfill({ status: 200, contentType: 'text/html', body: 'You can go back.' }) }))
    const opened = await page.goto(`${this.at.authorization_endpoint}?${query}`)
    expect(opened!.headers()['content-security-policy']).toMatch(/script-src 'self'.*frame-ancestors 'none'/)
    expect(opened!.headers()['x-frame-options']).toBe('DENY')
    await expect(page.getByRole('heading', { name: 'Connect this AI app?' })).toBeVisible()
    await choose(page)
    const back = await answer
    await page.close()
    await who.context.unroute(`${BACK}?**`)
    expect([back.searchParams.get('state'), back.searchParams.get('iss')]).toEqual(['st&1', this.url])
    if (back.searchParams.has('error')) return back.searchParams.get('error')!
    await this.tokens({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri: BACK, code_verifier: verifier })
    return 'allowed'
  }
  private async tokens(fields: Record<string, string>) {
    const r = await fetch(this.at.token_endpoint, { method: 'POST', body: new URLSearchParams({ client_id: this.client, resource: `${this.url}/mcp`, ...fields }) }), t = await r.json() as Record<string, string>
    expect([r.status, t.error]).toEqual([200, undefined])
    this.token = t.access_token; this.refresh = t.refresh_token
  }
  renew = () => this.tokens({ grant_type: 'refresh_token', refresh_token: this.refresh })

  async status(): Promise<number> { return (await this.post('ping')).status }
  private post(method: string, params?: unknown) {
    return fetch(`${this.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${this.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++this.ids, method, params }) })
  }
  async ask<T>(method: string, params?: unknown): Promise<T> {
    const r = await this.post(method, params), { result, error } = await r.json() as { result: T; error?: { message: string } }
    if (error) throw new Error(error.message)
    return result
  }
  tools = async () => (await this.ask<{ tools: Tool[] }>('tools/list')).tools.map((t) => t.name)
  /** What a tool answers. What it refuses is thrown. */
  async use<T = Record<string, unknown>>(name: string, args: object = {}): Promise<T> {
    const { content: [c], isError } = await this.ask<{ content: Content[]; isError?: boolean }>('tools/call', { name, arguments: args })
    if (isError) throw new Error(c.text)
    return (c.type === 'image' ? c : /^[{[]/.test(c.text!) ? JSON.parse(c.text!) : c.text) as T
  }
}
const press = (name: string) => async (page: Page) => { await expect(page.getByRole('button', { name, exact: true })).toBeEnabled(); await page.getByRole('button', { name, exact: true }).click() }
const list = async (who: Person) => (await (await who.request.get(`${who.url}/api/v1/w/${who.team.id}/changes?since=0`)).json() as { files: CloudFile[] }).files

test('an AI app is let in, works in the open tab, and is out once it is disconnected', async ({ person, server }) => {
  const ada = await person('Ada'), app = await AiApp.arrive(server.url)
  expect(await app.signIn(ada, press('Deny'))).toBe('access_denied')
  expect(await app.signIn(ada, async (page) => {
    await expect(page.getByText('Claude Code')).toBeVisible()
    await expect(page.getByText('127.0.0.1', { exact: true })).toBeVisible()
    await press('Allow')(page)
  })).toBe('allowed')

  // The tools are known without a tab, and say what to do.
  expect(await app.tools()).toEqual(expect.arrayContaining(['get_status', 'create_document', 'create_elements', 'take_picture']))
  await expect(app.use('get_status')).rejects.toThrow(`${server.url}/w/${ada.team.id}`)

  const page = await ada.context.newPage()
  await page.goto(`${server.url}/w/${ada.team.id}`)
  await expect.poll(() => app.use('get_status').then((s) => (s.documents as unknown[]).length, () => 'no tab')).toBe(0)

  const root = `/${ada.team.name}`, note = await app.use<{ id: string }>('create_document', { kind: 'markdown', path: `${root}/Plan.md`, text: '# From the app' })
  await expect(page.getByRole('tab', { name: 'Plan.md' })).toBeVisible()
  await expect(page.locator('.cm-content')).toContainText('From the app')
  // What the person writes is what the app reads, and the server has it.
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type(' and Ada')
  await expect.poll(async () => JSON.stringify(await app.use('read_text', { document: note.id }))).toContain('From the app and Ada')
  await expect.poll(async () => { const f = (await list(ada)).find((x) => x.name === 'Plan.md'); return f && ada.read(f) }).toBe('# From the app and Ada')

  const board = await app.use<{ id: string }>('create_document', { kind: 'board', path: `${root}/Sketch.board` })
  await app.use('create_elements', { document: board.id, elements: [{ type: 'rectangle', x: 0, y: 0, width: 200, height: 120, text: 'Made by an app' }] })
  await expect(page.locator('.canvas [data-element]')).toHaveCount(1)
  const picture = await app.use<Content>('take_picture', { document: board.id })
  expect([picture.mimeType, Buffer.from(picture.data!, 'base64').subarray(1, 4).toString()]).toEqual(['image/png', 'PNG'])
  await expect.poll(async () => { const f = (await list(ada)).find((x) => x.name === 'Sketch.board'); return f ? await ada.read(f) : '' }).toContain('Made by an app')

  await app.renew()
  expect(await app.status()).toBe(200)

  // The token of an app opens nothing else.
  const token = (app as unknown as { token: string }).token
  expect((await fetch(`${server.url}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401)

  await page.getByRole('button', { name: /^Workspace: / }).click()
  await page.getByRole('menuitem', { name: /^Account…/ }).click()
  const apps = page.getByRole('dialog', { name: 'Account' })
  await expect(apps.getByText('Claude Code').first()).toBeVisible()
  await apps.getByRole('button', { name: /^Disconnect/ }).first().click()
  await apps.getByRole('button', { name: /^Disconnect now/ }).click()
  await expect.poll(() => app.status()).toBe(401)
})

test('an app may never do more than the person, whose role can change', async ({ person, server }) => {
  const ada = await person('Ada'), ben = await person('Ben'), app = await AiApp.arrive(server.url)
  await ada.invite(ben, 'member')
  await ada.add('Shared.md', 'kept')
  await app.signIn(ben, async (page) => { await page.getByLabel('Workspace').selectOption({ label: ada.team.name }); await press('Allow')(page) })
  const page = await ben.context.newPage()
  await page.goto(`${server.url}/w/${ada.team.id}`)
  await expect.poll(() => app.use('get_status').then(() => 'there', () => 'no tab')).toBe('there')
  expect(await app.tools()).toContain('edit_text')

  const members = async () => (await (await ada.request.get(`${server.url}/api/auth/organization/get-full-organization?organizationId=${ada.team.id}`)).json() as { members: { id: string; user: { email: string } }[] }).members
  const memberId = (await members()).find((m) => m.user.email === ben.email)!.id
  await ada.post('/api/auth/organization/update-member-role', { organizationId: ada.team.id, memberId, role: 'viewer' })
  expect(await app.tools()).not.toContain('edit_text')
  const doc = await app.use<{ id: string }>('open_document', { path: `/${ada.team.name}/Shared.md` })
  expect(JSON.stringify(await app.use('read_text', { document: doc.id }))).toContain('kept')
  await expect(app.use('edit_text', { document: doc.id, text: 'gone' })).rejects.toThrow()
  await expect(app.use('create_document', { kind: 'markdown', path: `/${ada.team.name}/New.md` })).rejects.toThrow()

  await ada.post('/api/auth/organization/remove-member', { organizationId: ada.team.id, memberIdOrEmail: ben.email })
  expect(await app.status()).toBe(401)
  expect((await list(ada)).map((f) => f.name)).toEqual(['Shared.md'])
})
