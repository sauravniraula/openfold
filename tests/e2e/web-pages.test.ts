import { expect, test as base, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { pbkdf2Sync } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import type { CloudConfig, CloudFile, Me, Role } from '../../src/shared/cloud'

/** What leaves the page instead of a password of mira@example.com. See src/renderer/src/web/password.ts. */
const secretOf = (password: string) => `v1.${pbkdf2Sync(password, 'openpleat:mira@example.com', 600_000, 32, 'sha256').toString('base64url')}`
const SECRET = secretOf('long enough now')

/** The web version as it is built, served with its own headers. The server behind /api is a stand-in here; the real one has its own tests. */

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }

type Answer = { status?: number; json?: unknown }
class Cloud {
  me: Me | null = null
  config: CloudConfig = { google: true, password: true, email: true }
  files: CloudFile[] = []
  /** Everything the page asked for, newest last, without what it only reads to start. */
  readonly calls: { path: string; body: unknown }[] = []
  readonly on: Record<string, (body: Record<string, unknown>, query: URLSearchParams) => Answer> = {}
  constructor(readonly page: Page, readonly url: string) {}
  sent = (path: string) => this.calls.filter((c) => c.path === path).map((c) => c.body)

  async start() {
    await this.page.routeWebSocket(/\/live$/, () => {})
    await this.page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url()), path = url.pathname.replace(/^\/api\/(v1|auth)/, '')
      const body = route.request().headers()['content-type']?.includes('json') ? route.request().postDataJSON() : null
      const known = this.on[path]?.(body, url.searchParams)
      if (route.request().method() !== 'GET') this.calls.push({ path, body })
      if (known) return route.fulfill({ status: known.status ?? 200, json: known.json ?? {} })
      if (path === '/config') return route.fulfill({ json: this.config })
      if (path === '/me') return this.me ? route.fulfill({ json: this.me }) : route.fulfill({ status: 401, json: { error: { code: 'signed-out', message: 'Sign in first.' } } })
      if (path.endsWith('/changes')) return route.fulfill({ json: { files: this.files, seq: 1, more: false } })
      if (path.endsWith('/content')) return route.fulfill({ body: '# Hello', headers: { etag: '"v1"' } })
      if (path.endsWith('/fonts')) return route.fulfill({ json: { added: [] } })
      return route.fulfill({ status: 404, json: { error: { code: 'not-found', message: 'There is nothing here.' } } })
    })
  }
  goto = (path: string) => this.page.goto(this.url + path)
  at = () => { const u = new URL(this.page.url()); return u.pathname + u.search }
}

const test = base.extend<{ cloud: Cloud }, { site: string }>({
  site: [async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'openpleat-web-'))
    execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error', '--outDir', dir], { env: { ...process.env, VITE_TARGET: 'web' } })
    // The rule for every path, as Cloudflare reads it.
    const rule = /^\/\*\n((?: {2}.+\n)+)/m.exec(readFileSync(join(dir, '_headers'), 'utf8'))![1]
    const headers = Object.fromEntries(rule.trim().split('\n').map((l) => /^\s*([^:]+): (.+)$/.exec(l)!.slice(1)))
    const server = createServer((req, res) => {
      const path = new URL(req.url!, 'http://x').pathname, file = path !== '/' && existsSync(join(dir, path)) ? join(dir, path) : join(dir, 'index.html')
      res.writeHead(200, { ...headers, 'content-type': TYPES[extname(file)] ?? 'text/plain' }).end(readFileSync(file))
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    await use(`http://localhost:${(server.address() as AddressInfo).port}`)
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }, { scope: 'worker', timeout: 120_000 }],
  cloud: async ({ page, site }, use) => {
    const errors: string[] = []
    page.on('pageerror', (e) => { if (!e.stack?.includes('expectHitTarget')) errors.push(`${e.message}\n${e.stack}`) })
    page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) errors.push(m.text()) })
    const cloud = new Cloud(page, site)
    await cloud.start()
    await use(cloud)
    expect(errors, 'errors in the page').toEqual([])
  }
})

const user = { id: 'u1', name: 'Mira Chen', email: 'mira@example.com', image: null }
const person = (role: Role = 'owner'): Me => ({ user, workspaces: [{ id: 'w1', name: 'Studio', role }, { id: 'w2', name: 'Client work', role: 'viewer' }] })
const failure = (status: number, code: string, message = code): Answer => ({ status, json: { code, message } })
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })
/** For looking at: SHOTS=folder keeps pictures. */
const shot = async (page: Page, name: string) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`), fullPage: true }) }
const soon = new Date(Date.now() + 6 * 24 * 60 * 60_000).toISOString()

test('signing in leads to the address that was asked for', async ({ cloud, page }) => {
  await cloud.goto('/w/w1/f/abc')
  await expect(heading(page, 'Sign in')).toBeVisible()
  expect(cloud.at()).toBe('/sign-in?next=%2Fw%2Fw1%2Ff%2Fabc')
  const email = page.getByLabel('Email'), password = page.getByLabel('Password')
  await expect(email).toBeFocused()
  await expect(email).toHaveAttribute('autocomplete', 'username')
  await expect(password).toHaveAttribute('autocomplete', 'current-password')

  // What is missing is said at the field, which gets the keyboard.
  await page.keyboard.press('Enter')
  await expect(email).toHaveAccessibleDescription('Enter an email address.')
  await email.fill('mira')
  await page.keyboard.press('Enter')
  await expect(email).toHaveAccessibleDescription('This is not a complete email address.')
  await email.fill('mira@example.com')
  await page.keyboard.press('Enter')
  await expect(password).toBeFocused()
  expect(cloud.calls).toEqual([])

  cloud.on['/sign-in/email'] = () => failure(401, 'INVALID_EMAIL_OR_PASSWORD')
  await password.fill('wrong password')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toHaveText('This address and password don’t match. Check both and try again.')
  await expect(password).toHaveValue('wrong password')
  cloud.on['/sign-in/email'] = () => { cloud.me = person(); return { json: { token: 't', user } } }
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect.poll(cloud.at).toBe('/w/w1/f/abc')
})

test('an address of somebody else is never followed', async ({ cloud, page }) => {
  cloud.me = person()
  for (const next of ['https://evil.example/', '//evil.example', '/\\evil.example', 'javascript:alert(1)']) {
    await cloud.goto(`/sign-in?next=${encodeURIComponent(next)}`)
    await expect(page.getByText('What are you making?')).toBeVisible()
    expect(cloud.at()).toBe('/w/w1')
  }
})

test('a shared document never asks who is looking', async ({ cloud, page }) => {
  const asked: string[] = []
  page.on('request', (r) => asked.push(new URL(r.url()).pathname))
  await page.goto(`${cloud.url}/s/some-token`, { waitUntil: 'networkidle' })
  expect(asked.filter((p) => p === '/api/v1/me' || p === '/api/v1/config' || p.startsWith('/api/auth'))).toEqual([])
  expect(cloud.at()).toBe('/s/some-token')
  await expect(page.getByLabel('Password')).toHaveCount(0)
})

test('offers only what the server can do', async ({ cloud, page }) => {
  await cloud.goto('/sign-in')
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeVisible()
  cloud.config = { google: false, password: true, email: false }
  await page.reload()
  await expect(heading(page, 'Sign in')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Forgot password?' })).toHaveCount(0)
})

test('offers only Google where there are no passwords', async ({ cloud, page }) => {
  cloud.config = { google: true, password: false, email: false }
  for (const path of ['/sign-in', '/sign-up', '/reset']) {
    await cloud.goto(path)
    await expect(heading(page, 'Sign in to Openpleat')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy')
    await expect(page.getByLabel('Password')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Create an account' })).toHaveCount(0)
  }
  await page.getByRole('button', { name: 'Continue with Google' }).click()
  await expect.poll(() => cloud.sent('/sign-in/social')).toEqual([expect.objectContaining({ provider: 'google', callbackURL: '/app' })])
  await cloud.goto('/invite/i1')
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Create an account' })).toHaveCount(0)
})

test('explains what Google came back with', async ({ cloud, page }) => {
  await cloud.goto('/sign-in?next=%2Fw%2Fw2&error=account_not_linked')
  await expect(page.getByRole('alert')).toContainText('This address has a password')
  await expect(page.getByRole('alert')).toContainText('then connect Google under Account')
  await page.getByRole('button', { name: 'Continue with Google' }).click()
  await expect.poll(() => cloud.sent('/sign-in/social')).toEqual([expect.objectContaining({ provider: 'google', callbackURL: '/w/w2', errorCallbackURL: '/sign-in?next=%2Fw%2Fw2' })])
  await cloud.goto('/sign-in?error=state_mismatch')
  await expect(page.getByRole('alert')).toContainText('Google could not sign you in')
})

test('creates an account and waits for the mail', async ({ cloud, page }) => {
  await cloud.goto('/sign-in?next=%2Finvite%2Fi1')
  await page.getByRole('link', { name: 'Create an account' }).click()
  await expect(heading(page, 'Create an account')).toBeVisible()
  await page.getByLabel('Name').fill('Mira Chen')
  await page.getByLabel('Email').fill('mira@example.com')
  const password = page.getByLabel('Password')
  await expect(password).toHaveAttribute('autocomplete', 'new-password')
  await expect(password).toHaveAccessibleDescription('At least 10 characters.')
  await password.pressSequentially('short')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(password).toHaveAccessibleDescription('Use at least 10 characters.')
  expect(cloud.calls).toEqual([])
  cloud.on['/sign-up/email'] = () => ({ json: { token: null, user } })
  cloud.on['/send-verification-email'] = () => ({ json: { status: true } })
  await password.fill('long enough now')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(heading(page, 'Check your mail')).toBeVisible()
  await expect(page.getByText('mira@example.com')).toBeVisible()
  expect(cloud.sent('/sign-up/email')).toEqual([{ name: 'Mira Chen', email: 'mira@example.com', password: SECRET, callbackURL: '/sign-in?confirmed=1&next=%2Finvite%2Fi1' }])
  await page.getByRole('button', { name: 'Send it again' }).click()
  await expect(page.getByRole('button', { name: 'Sent again' })).toBeVisible()

  // The link in the mail comes back here. Confirming does not sign in.
  await cloud.goto('/sign-in?confirmed=1&next=%2Finvite%2Fi1')
  await expect(page.getByText('Your address is confirmed. Sign in to go on.')).toBeVisible()
  await cloud.goto('/sign-in?confirmed=1&next=%2F&error=TOKEN_EXPIRED')
  await expect(page.getByRole('alert')).toContainText('This link does not work any more')
  // Signing in too early leads back to the mail.
  cloud.on['/sign-in/email'] = () => failure(403, 'EMAIL_NOT_VERIFIED')
  await page.getByLabel('Email').fill('mira@example.com')
  await page.getByLabel('Password').fill('long enough now')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Check your mail')).toBeVisible()
})

test('a forgotten password is replaced with the link from a mail', async ({ cloud, page }) => {
  cloud.on['/request-password-reset'] = () => ({ json: { status: true } })
  await cloud.goto('/sign-in')
  await page.getByRole('link', { name: 'Forgot password?' }).click()
  await page.getByLabel('Email').fill('mira@example.com')
  await page.keyboard.press('Enter')
  // Whether there is an account is not said.
  await expect(page.getByText('If there is an account')).toBeVisible()

  await cloud.goto('/reset?token=secret&email=mira%40example.com')
  await expect(heading(page, 'Choose a new password')).toBeVisible()
  await expect.poll(cloud.at).toBe('/reset')
  cloud.on['/reset-password'] = () => failure(400, 'INVALID_TOKEN')
  await page.getByLabel('New password').fill('long enough now')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('This link does not work any more')
  await expect(page.getByRole('button', { name: 'Send link' })).toBeVisible()

  await cloud.goto('/reset?token=secret&email=mira%40example.com')
  cloud.on['/reset-password'] = () => ({ json: { status: true } })
  await page.getByLabel('New password').fill('long enough now')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Password changed')).toBeVisible()
  expect(cloud.sent('/reset-password').at(-1)).toEqual({ newPassword: SECRET, token: 'secret' })
  // A link that was cut off can't work.
  await cloud.goto('/reset?token=secret')
  await expect(page.getByRole('alert')).toContainText('This link does not work any more')
})

test('an invitation says who, where and as what', async ({ cloud, page }) => {
  await cloud.goto('/invite/i1')
  await expect(heading(page, 'You have been invited')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/sign-up?next=%2Finvite%2Fi1')
  cloud.me = person()
  cloud.on['/organization/get-invitation'] = () => failure(403, 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION')
  await page.reload()
  await expect(heading(page, 'This invitation is for another address')).toBeVisible()
  await expect(page.getByText('mira@example.com')).toBeVisible()

  cloud.on['/organization/get-invitation'] = () => ({ json: { id: 'i1', email: user.email, role: 'viewer', status: 'pending', expiresAt: soon, organizationId: 'w2', organizationName: 'Client <b>work</b>', organizationSlug: 'x', inviterId: 'u2', inviterEmail: 'jon@example.com' } })
  cloud.on['/organization/accept-invitation'] = () => ({ json: { invitation: {}, member: {} } })
  await page.reload()
  await expect(heading(page, 'Join Client <b>work</b>?')).toBeVisible()
  cloud.files = [{ id: 'f1', workspace: 'w2', parent: null, name: 'Plan.md', kind: 'markdown', size: 7, version: 'v1', seq: 1, updated: Date.now(), updatedBy: 'u2', deleted: false }]
  await expect(page.locator('.facts')).toContainText('jon@example.com')
  await expect(page.locator('.facts')).toContainText('Reads everything, but can’t change it.')
  await page.getByRole('button', { name: 'Join' }).click()
  await expect.poll(cloud.at).toBe('/w/w2')
  // A viewer finds nothing that makes or changes something.
  await expect(heading(page, 'Client work')).toBeVisible()
  await expect(page.getByRole('button', { name: 'New document' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New file' })).toHaveCount(0)
  await page.getByRole('treeitem', { name: 'Plan.md' }).click({ button: 'right' })
  await expect(page.getByRole('menuitem')).toHaveText(['Open'])
})

test('a computer is connected only by a deliberate click', async ({ cloud, page }) => {
  await cloud.goto('/device?user_code=BCDF2345')
  await expect(heading(page, 'Sign in')).toBeVisible()
  expect(cloud.at()).toBe('/sign-in?next=%2Fdevice%3Fuser_code%3DBCDF2345')
  cloud.me = person()
  const asked: (string | null)[] = []
  cloud.on['/device'] = (_, query) => { asked.push(query.get('user_code')); return { json: { user_code: 'BCDF2345', status: 'pending', client_id: 'openpleat-desktop' } } }
  cloud.on['/device/approve'] = cloud.on['/device/deny'] = () => ({ json: { success: true } })
  await cloud.goto('/device?user_code=BCDF2345')
  await expect(page.locator('.device-code')).toHaveText('BCDF-2345')
  const allow = page.getByRole('button', { name: 'Allow', exact: true }), refuse = page.getByRole('button', { name: 'Don’t allow' })
  await expect(allow).toBeDisabled()
  await expect(allow).toBeEnabled()
  await expect(refuse).toBeFocused()
  const [a, b] = [(await allow.boundingBox())!, (await refuse.boundingBox())!]
  expect(a.width).toBeCloseTo(b.width, 0)
  expect(cloud.calls).toEqual([])
  await allow.click()
  await expect(heading(page, 'This computer is connected')).toBeVisible()
  await expect(page.getByText('Go back to Openpleat on your computer')).toBeVisible()
  expect(cloud.sent('/device/approve')).toEqual([{ userCode: 'BCDF2345' }])
  expect(asked).toEqual(['BCDF2345'])

  // Typed by hand, wrong and then right.
  const right = cloud.on['/device']
  cloud.on['/device'] = () => ({ status: 400, json: { error: 'invalid_request', error_description: 'Invalid user code' } })
  await cloud.goto('/device')
  await page.getByLabel('Code').fill('nope')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toHaveText('This code is not known. Check it against the one in the app.')
  cloud.on['/device'] = right
  await page.getByLabel('Code').fill('bcdf-2345')
  await page.keyboard.press('Enter')
  await expect(refuse).toBeEnabled()
  await refuse.click()
  await expect(heading(page, 'Nothing was allowed')).toBeVisible()
  expect(cloud.sent('/device/approve')).toHaveLength(1)
})

const ASK = `/connect?response_type=code&client_id=abc&redirect_uri=${encodeURIComponent('http://127.0.0.1:5123/callback')}&state=a%2Bb&code_challenge=x&code_challenge_method=S256`
const refused = (code: string, message: string, status = 400): Answer => ({ status, json: { error: { code, message } } })

test('an AI app is connected only by a deliberate click, to one workspace', async ({ cloud, page }) => {
  await cloud.goto(ASK)
  await expect(heading(page, 'Sign in')).toBeVisible()
  await expect(page.getByText('Then you can connect the AI app.')).toBeVisible()
  // The whole request comes back after signing in.
  expect(new URL(page.url()).searchParams.get('next')).toBe(ASK)
  cloud.on['/sign-in/email'] = () => { cloud.me = person(); return { json: { token: 't', user } } }
  let asked = ''
  cloud.on['/mcp/request'] = (_, query) => { asked = `/connect?${query}`; return { json: { name: 'Claude <b>Code</b>', host: '127.0.0.1', local: true } } }
  await page.getByLabel('Email').fill('mira@example.com')
  await page.getByLabel('Password').fill('long enough now')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Connect this AI app?')).toBeVisible()
  expect(cloud.at()).toBe(ASK)
  expect(asked).toBe(ASK)
  const facts = page.locator('.facts')
  await expect(facts).toContainText('Claude <b>Code</b>')
  await expect(facts).toContainText('Openpleat has not checked it.')
  await expect(facts).toContainText('An app on this computer')
  await expect(page.getByText('mira@example.com')).toBeVisible()

  const allow = page.getByRole('button', { name: 'Allow' }), deny = page.getByRole('button', { name: 'Deny' })
  await expect(allow).toBeDisabled()
  await expect(allow).toBeEnabled()
  await expect(deny).toBeFocused()
  const [a, b] = [(await allow.boundingBox())!, (await deny.boundingBox())!]
  expect(a.width).toBeCloseTo(b.width, 0)

  // As a viewer nothing but looking can be allowed.
  const access = page.getByRole('group', { name: 'Access' }), edit = access.getByRole('button', { name: 'Can edit' }), view = access.getByRole('button', { name: 'Can only view' })
  await expect(page.getByLabel('Workspace')).toHaveValue('w1')
  await expect(edit).toHaveAttribute('aria-pressed', 'true')
  await expect(access).toHaveAccessibleDescription(/change and delete documents and files in this workspace, as you can/)
  await page.getByLabel('Workspace').selectOption('Client work')
  await expect(edit).toBeDisabled()
  await expect(view).toHaveAttribute('aria-pressed', 'true')
  await shot(page, 'connect-viewer')
  await expect(access).toHaveAccessibleDescription(/^You can only view this workspace, so the app can’t do more\. .*change nothing/)
  await page.getByLabel('Workspace').selectOption('Studio')
  await expect(edit).toHaveAttribute('aria-pressed', 'true')
  await view.click()

  // The app answers without a page of its own, so this one stays.
  cloud.on['/mcp/decide'] = () => ({ json: { to: 'http://127.0.0.1:5123/callback?code=c1&state=a%2Bb' } })
  const back: string[] = []
  await page.route('http://127.0.0.1:5123/**', (route) => { back.push(route.request().url()); return route.fulfill({ status: 204 }) })
  expect(cloud.sent('/mcp/decide')).toEqual([])
  await allow.click()
  await expect(heading(page, 'The app is connected')).toBeVisible()
  await shot(page, 'connect-done')
  await expect.poll(() => back).toEqual(['http://127.0.0.1:5123/callback?code=c1&state=a%2Bb'])
  expect(cloud.sent('/mcp/decide')).toEqual([{ query: ASK.slice('/connect?'.length), allow: true, workspace: 'w1', access: 'read' }])
  await expect(page.getByRole('link', { name: 'Open Studio' })).toHaveAttribute('href', '/w/w1')
})

test('an AI app is denied, and a website gets its answer', async ({ cloud, page }) => {
  cloud.me = person()
  cloud.on['/mcp/request'] = () => ({ json: { name: 'Claude', host: 'claude.ai', local: false } })
  cloud.on['/mcp/decide'] = (body) => ({ json: { to: `https://claude.ai/back?${body.allow ? 'code=c1' : 'error=access_denied'}` } })
  await page.route('https://claude.ai/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Claude</h1>' }))
  const site = ASK.replace(encodeURIComponent('http://127.0.0.1:5123/callback'), encodeURIComponent('https://claude.ai/back'))
  // The workspace that was open last is chosen.
  await cloud.goto('/w/w2')
  await expect(heading(page, 'Client work')).toBeVisible()
  await cloud.goto(site)
  await expect(page.locator('.facts')).toContainText('A website, not this computer')
  await expect(page.locator('.caution')).toContainText('and trust claude.ai')
  await expect(page.getByLabel('Workspace')).toHaveValue('w2')
  await page.getByRole('button', { name: 'Deny' }).click()
  await expect(heading(page, 'Claude')).toBeVisible()
  expect(page.url()).toBe('https://claude.ai/back?error=access_denied')
  expect(cloud.sent('/mcp/decide')).toEqual([{ query: site.slice('/connect?'.length), allow: false }])

  // Too many apps is said where it can be tried again. A request that is over has a page of its own.
  await cloud.goto(site)
  cloud.on['/mcp/decide'] = () => refused('too-many', 'You can have at most 20 connected apps. Disconnect one first.', 429)
  await page.getByRole('button', { name: 'Allow' }).click()
  await expect(page.getByRole('alert')).toHaveText('You can have at most 20 connected apps. Disconnect one first.')
  cloud.on['/mcp/decide'] = () => refused('not-found', 'Openpleat does not know this app.', 404)
  await page.getByRole('button', { name: 'Allow' }).click()
  await expect(heading(page, 'This request does not work')).toBeVisible()
  await expect(page.getByText('Nothing was allowed.')).toBeVisible()

  // An address that runs something is never opened, whoever sent it.
  await cloud.goto(site)
  cloud.on['/mcp/decide'] = () => ({ json: { to: 'javascript:document.title="run"' } })
  await page.getByRole('button', { name: 'Allow' }).click()
  await expect(page.getByRole('alert')).toContainText('can’t be opened')

  // An app with a scheme of its own opens, and the page stays.
  await cloud.goto(ASK.replace(encodeURIComponent('http://127.0.0.1:5123/callback'), encodeURIComponent('cursor://anysphere/back')))
  await expect(page.locator('.facts')).toContainText('An app on this computer')
  cloud.on['/mcp/decide'] = () => ({ json: { to: 'cursor://anysphere/back?error=access_denied' } })
  await page.getByRole('button', { name: 'Deny' }).click()
  await expect(heading(page, 'Nothing was allowed')).toBeVisible()
})

test('a request that is not valid, and a server that is away, say so', async ({ cloud, page }) => {
  cloud.me = person()
  cloud.on['/mcp/request'] = () => refused('bad-request', 'The app did not say who it is.')
  await cloud.goto('/connect')
  await expect(heading(page, 'This request does not work')).toBeVisible()
  await expect(page.getByText('The app did not say who it is.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0)
  cloud.on['/mcp/request'] = () => refused('unavailable', 'The server had a problem.', 503)
  await cloud.goto('/connect')
  await expect(heading(page, 'Openpleat could not be loaded')).toBeVisible()
  cloud.on['/mcp/request'] = () => ({ json: { name: 'Claude', host: 'claude.ai', local: false } })
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(heading(page, 'Connect this AI app?')).toBeVisible()
  // Another account comes back to the same request.
  cloud.on['/sign-out'] = () => { cloud.me = null; return { json: { success: true } } }
  await cloud.goto(ASK)
  await page.getByRole('button', { name: 'Switch account' }).click()
  await expect(heading(page, 'Sign in')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('next')).toBe(ASK)
})

test('a workspace of others is not opened, and the last one is remembered', async ({ cloud, page }) => {
  cloud.me = person()
  await cloud.goto('/w/other')
  await expect(heading(page, 'You can’t open this workspace')).toBeVisible()
  await page.getByRole('link', { name: 'Open Studio' }).click()
  await expect(page.getByText('What are you making?')).toBeVisible()
  await page.getByRole('button', { name: 'Workspace: Studio' }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitemradio')).toHaveText([/Studio.*Owner/, /Client work.*Viewer/])
  await menu.getByRole('menuitemradio', { name: /Client work/ }).click()
  await expect.poll(cloud.at).toBe('/w/w2')
  await expect(heading(page, 'Client work')).toBeVisible()
  for (const start of ['/', '/app']) { await cloud.goto(start); await expect.poll(cloud.at).toBe('/w/w2') }
})

test('the app in the browser has only what works there', async ({ cloud, page }) => {
  cloud.me = person()
  cloud.files = [{ id: 'f1', workspace: 'w1', parent: null, name: 'Plan.md', kind: 'markdown', size: 7, version: 'v1', seq: 1, updated: Date.now(), updatedBy: 'u1', deleted: false }]
  await cloud.goto('/w/w1')
  const row = page.getByRole('treeitem', { name: 'Plan.md' })
  await expect(row).toBeVisible()
  await expect(page.getByRole('button', { name: /^(MCP server|Sync):/ })).toHaveCount(0)
  await row.click({ button: 'right' })
  await expect(page.getByRole('menuitem')).toHaveText(['Open', 'Share…', 'Rename', 'Cut', 'Paste', 'Move to trash'])
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Workspace actions' }).click()
  await expect(page.getByRole('menuitem').last()).toHaveText('Refresh')
  await page.keyboard.press('Escape')
  await row.click()
  await expect(page.getByRole('tab', { name: 'Plan.md' })).toBeVisible()
  await expect.poll(cloud.at).toBe('/w/w1/f/f1')
  await page.getByRole('button', { name: 'Close Plan.md' }).click()
  await expect.poll(cloud.at).toBe('/w/w1')
})

const members = (role: Role) => [
  { id: 'm1', userId: 'u1', organizationId: 'w1', role, createdAt: soon, user }, { id: 'm2', userId: 'u2', organizationId: 'w1', role: 'member', createdAt: soon, user: { id: 'u2', name: 'Jon Reyes', email: 'jon@example.com' } }
]
const openPeople = async (cloud: Cloud, role: Role) => {
  cloud.me = person(role)
  cloud.on['/organization/list-members'] = () => ({ json: { members: members(role), total: 2 } })
  cloud.on['/organization/list-invitations'] = () => ({ json: [{ id: 'i1', email: 'ana@example.com', role: 'admin', status: 'pending', expiresAt: soon }, { id: 'i0', email: 'old@example.com', role: 'member', status: 'canceled', expiresAt: soon }] })
  await cloud.goto('/w/w1')
  await cloud.page.getByRole('button', { name: 'Workspace: Studio' }).click()
  await cloud.page.getByRole('menuitem', { name: 'People in Studio…' }).click()
  const dialog = cloud.page.getByRole('dialog', { name: 'People' })
  await expect(dialog.getByText('Jon Reyes')).toBeVisible()
  return dialog
}

test('an owner invites, changes roles and removes people', async ({ cloud, page }) => {
  const dialog = await openPeople(cloud, 'owner')
  await expect(dialog.getByText('ana@example.com')).toBeVisible()
  await expect(dialog.getByText('old@example.com')).toHaveCount(0)
  cloud.on['/organization/invite-member'] = () => failure(400, 'USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION')
  await dialog.getByLabel('Email').fill('jon@example.com')
  await dialog.getByRole('button', { name: 'Invite' }).click()
  await expect(dialog.getByLabel('Email')).toHaveAccessibleDescription('This person already is in the workspace.')
  cloud.on['/organization/invite-member'] = () => ({ json: { id: 'i2' } })
  await dialog.getByLabel('Email').fill('lee@example.com')
  await dialog.getByRole('button', { name: 'Role: Member' }).click()
  await dialog.getByRole('menuitemradio', { name: /^Viewer/ }).click()
  await dialog.getByRole('button', { name: 'Invite' }).click()
  await expect(dialog.locator('.invited')).toContainText('We sent an invitation to lee@example.com')
  await expect(dialog.locator('.block code')).toHaveText(`${cloud.url}/invite/i2`)
  expect(cloud.sent('/organization/invite-member').at(-1)).toEqual({ email: 'lee@example.com', role: 'viewer', organizationId: 'w1' })

  cloud.on['/organization/update-member-role'] = cloud.on['/organization/remove-member'] = cloud.on['/organization/cancel-invitation'] = () => ({ json: {} })
  await dialog.getByRole('button', { name: 'Role of Jon Reyes: Member' }).click()
  await dialog.getByRole('menuitemradio', { name: /^Admin/ }).click()
  await expect.poll(() => cloud.sent('/organization/update-member-role')).toEqual([{ memberId: 'm2', role: 'admin', organizationId: 'w1' }])
  await dialog.getByRole('button', { name: 'Cancel invitation of ana@example.com' }).click()
  await expect.poll(() => cloud.sent('/organization/cancel-invitation')).toEqual([{ invitationId: 'i1' }])
  await dialog.getByRole('button', { name: /^Role of Jon Reyes/ }).click()
  await dialog.getByRole('menuitem', { name: 'Remove from Studio…' }).click()
  expect(cloud.sent('/organization/remove-member')).toEqual([])
  await dialog.getByRole('button', { name: 'Remove now' }).click()
  await expect.poll(() => cloud.sent('/organization/remove-member')).toEqual([{ memberIdOrEmail: 'm2', organizationId: 'w1' }])
  // The only owner can't leave, and deleting asks for the name.
  await expect(dialog.getByRole('button', { name: 'Leave' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Delete workspace…' }).click()
  await dialog.getByLabel('Type “Studio” to confirm').fill('studio')
  await page.keyboard.press('Enter')
  await expect(dialog.getByText('This is not the name of the workspace.')).toBeVisible()
  expect(cloud.sent('/organization/delete')).toEqual([])
  cloud.on['/organization/delete'] = () => { cloud.me = { user, workspaces: person().workspaces.slice(1) }; return { json: {} } }
  await dialog.getByLabel('Type “Studio” to confirm').fill('Studio')
  await page.keyboard.press('Enter')
  await expect.poll(cloud.at).toBe('/w/w2')
})

test('says when no mail was sent, and shows others only what they may do', async ({ cloud }) => {
  cloud.config = { google: false, password: true, email: false }
  let dialog = await openPeople(cloud, 'admin')
  await expect(dialog.getByRole('button', { name: 'Delete workspace…' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Role: Member' }).click()
  await expect(dialog.getByRole('menuitemradio').locator('span')).toHaveText([/^Admin/, /^Member/, /^Viewer/])
  await cloud.page.keyboard.press('Escape')
  await expect(dialog.getByRole('menuitemradio')).toHaveCount(0)
  await expect(dialog).toBeVisible()
  cloud.on['/organization/invite-member'] = () => ({ json: { id: 'i2' } })
  await dialog.getByLabel('Email').fill('lee@example.com')
  await dialog.getByRole('button', { name: 'Invite' }).click()
  await expect(dialog.locator('.invited')).toContainText('yourself, because Openpleat sends no mail.')
  dialog = await openPeople(cloud, 'viewer')
  await expect(dialog.getByRole('button', { name: 'Invite' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /Remove/ })).toHaveCount(0)
  cloud.on['/organization/leave'] = () => ({ json: {} })
  await dialog.getByRole('button', { name: 'Leave' }).click()
  await dialog.getByRole('button', { name: 'Leave now' }).click()
  await expect.poll(() => cloud.sent('/organization/leave')).toEqual([{ organizationId: 'w1' }])
})

const openAccount = async (cloud: Cloud, providers: string[]) => {
  cloud.me = person()
  cloud.on['/list-accounts'] = () => ({ json: providers.map((providerId) => ({ id: `a-${providerId}`, providerId, accountId: '1', userId: 'u1', scopes: [], createdAt: soon, updatedAt: soon })) })
  const session = (id: string, userAgent: string) => ({ id, token: `t-${id}`, userId: 'u1', userAgent, ipAddress: '', createdAt: soon, updatedAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(), expiresAt: soon })
  const all = [session('s2', 'Openpleat/0.5.0 (macOS)'), session('s1', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15')]
  cloud.on['/list-sessions'] = () => ({ json: all })
  cloud.on['/get-session'] = () => ({ json: { session: all[1], user } })
  await cloud.goto('/w/w1')
  await cloud.page.getByRole('button', { name: 'Workspace: Studio' }).click()
  await cloud.page.getByRole('menuitem', { name: 'Account…' }).click()
  const dialog = cloud.page.getByRole('dialog', { name: 'Account' })
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeVisible()
  return dialog
}

test('the account: name, password, Google and devices', async ({ cloud }) => {
  const dialog = await openAccount(cloud, ['credential', 'google'])
  cloud.on['/update-user'] = cloud.on['/unlink-account'] = cloud.on['/revoke-session'] = () => ({ json: { status: true } })
  await dialog.getByLabel('Name').fill('Mira C.')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByLabel('Name')).toHaveAccessibleDescription(/^Saved\./)

  cloud.on['/change-password'] = () => failure(400, 'INVALID_PASSWORD')
  await dialog.getByLabel('Current password').fill('not this one')
  await dialog.getByLabel('New password').fill('long enough now')
  await dialog.getByRole('button', { name: 'Change password' }).click()
  await expect(dialog.getByLabel('Current password')).toHaveAccessibleDescription('This is not your password.')
  cloud.on['/change-password'] = () => ({ json: { token: 't', user } })
  await dialog.getByRole('button', { name: 'Change password' }).click()
  await expect(dialog.getByText('Changed. Every other device has been signed out.')).toBeVisible()
  expect(cloud.sent('/change-password').at(-1)).toEqual({ currentPassword: secretOf('not this one'), newPassword: SECRET, revokeOtherSessions: true })

  await dialog.getByRole('button', { name: 'Disconnect Google' }).click()
  await expect.poll(() => cloud.sent('/unlink-account')).toEqual([{ accountId: 'a-google' }])
  await expect(dialog.getByRole('listitem')).toHaveText([/Safari on Mac.*This browser/, /Openpleat app on Mac.*3 hours ago/])
  await dialog.getByRole('button', { name: 'Sign out Openpleat app on Mac' }).click()
  await expect.poll(() => cloud.sent('/revoke-session')).toEqual([{ token: 't-s2' }])
})

test('the account lists AI apps, disconnects them after asking, and says how to connect one', async ({ cloud, page }) => {
  let list = [{ id: 'g1', name: 'Claude <b>Code</b>', host: '127.0.0.1', workspace: 'w1', access: 'edit', created: 1, used: Date.now() - 3 * 60 * 60_000 }, { id: 'g2', name: 'Cursor', host: 'cursor', workspace: 'w2', access: 'read', created: 1, used: null }]
  cloud.on['/mcp/apps'] = () => ({ json: list })
  const apps = (await openAccount(cloud, ['credential'])).getByRole('region', { name: 'AI apps' })
  await expect(apps.getByRole('listitem')).toHaveText([/Claude <b>Code<\/b>.*Studio, can edit, used 3 hours ago/, /Cursor.*Client work, can only view, not used yet/])
  await apps.getByRole('button', { name: 'Disconnect Cursor' }).click()
  await expect(apps.getByRole('button', { name: 'Disconnect now' })).toBeFocused()
  await shot(page, 'apps')
  await apps.getByRole('button', { name: 'Keep' }).click()
  await expect(apps.getByRole('button', { name: 'Disconnect now' })).toHaveCount(0)
  expect(cloud.calls.filter((c) => c.path.startsWith('/mcp/'))).toEqual([])
  // It was disconnected elsewhere meanwhile: the list is right again, and says why nothing was done.
  cloud.on['/mcp/apps/g2'] = () => { list = list.slice(0, 1); return refused('not-found', 'This app is not connected any more.', 404) }
  await apps.getByRole('button', { name: 'Disconnect Cursor' }).click()
  await apps.getByRole('button', { name: 'Disconnect now' }).click()
  await expect(apps.getByRole('alert')).toHaveText('This app is not connected any more.')
  await expect(apps.getByRole('listitem')).toHaveCount(1)

  await apps.getByRole('button', { name: 'Connect an app' }).click()
  await expect(apps.locator('.block code')).toHaveText(new RegExp(`claude mcp add --scope user .*--transport http .*openpleat ${cloud.url}/mcp`, 's'))
  cloud.on['/mcp/apps/g1'] = () => { list = []; return { json: null } }
  await apps.getByRole('button', { name: /^Disconnect Claude/ }).click()
  await apps.getByRole('button', { name: 'Disconnect now' }).click()
  await expect(apps.getByRole('button', { name: /^Disconnect/ })).toHaveCount(0)
  // With none, the steps are there right away.
  await apps.scrollIntoViewIfNeeded()
  await shot(page, 'apps-none')
  await apps.getByRole('button', { name: 'Cursor' }).click()
  expect(JSON.parse(await apps.locator('.block code').innerText())).toEqual({ mcpServers: { openpleat: { url: `${cloud.url}/mcp` } } })
  await apps.getByRole('button', { name: 'Another app' }).click()
  await expect(apps.locator('.block code')).toHaveText(`${cloud.url}/mcp`)
})

test('an old session signs in again for its devices, and deleting needs the password', async ({ cloud, page }) => {
  const dialog = await openAccount(cloud, ['credential'])
  await expect(dialog.getByRole('button', { name: 'Connect Google' })).toBeVisible()
  const list = cloud.on['/list-sessions']
  cloud.on['/list-sessions'] = () => failure(403, 'SESSION_NOT_FRESH')
  await page.reload()
  await page.getByRole('button', { name: 'Workspace: Studio' }).click()
  await page.getByRole('menuitem', { name: 'Account…' }).click()
  cloud.on['/sign-in/email'] = () => { cloud.on['/list-sessions'] = list; return { json: { token: 't', user } } }
  const devices = dialog.getByRole('region', { name: 'Where you are signed in' })
  await devices.getByLabel('Password').fill('my password is')
  await devices.getByRole('button', { name: 'Sign in again' }).click()
  await expect(devices.getByText('This browser')).toBeVisible()

  await dialog.getByRole('button', { name: 'Delete account…' }).click()
  await expect(dialog).toContainText('Workspaces that only you are in are deleted')
  cloud.on['/delete-user'] = () => failure(400, 'ONLY_OWNER', 'You are the only owner of “Studio”. Make someone else an owner or delete the workspace first.')
  const end = dialog.getByRole('region', { name: 'Delete account' })
  await end.getByLabel('Password').fill('my password is')
  await end.getByRole('button', { name: 'Delete for good' }).click()
  await expect(end.getByRole('alert')).toContainText('You are the only owner of “Studio”.')
  cloud.on['/delete-user'] = () => { cloud.me = null; return { json: { success: true, message: 'User deleted' } } }
  await end.getByRole('button', { name: 'Delete for good' }).click()
  await expect(heading(page, 'Sign in')).toBeVisible()
})

test('comes back from connecting Google with what went wrong', async ({ cloud, page }) => {
  cloud.me = person()
  await cloud.goto('/w/w1?account=1&error=email_does_not_match')
  await expect(page.getByRole('dialog', { name: 'Account' }).getByText('This is another address')).toBeVisible()
  expect(cloud.at()).toBe('/w/w1')
})

test('a session that ends asks to sign in above the open work', async ({ cloud, page }) => {
  cloud.me = person()
  cloud.files = [{ id: 'f1', workspace: 'w1', parent: null, name: 'Plan.md', kind: 'markdown', size: 7, version: 'v1', seq: 1, updated: Date.now(), updatedBy: 'u1', deleted: false }]
  await cloud.goto('/w/w1/f/f1')
  await expect(page.getByRole('tab', { name: 'Plan.md' })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('openpleat:signed-out')))
  const dialog = page.getByRole('dialog', { name: 'Sign in again' })
  await expect(dialog.getByLabel('Email')).toHaveValue('mira@example.com')
  await expect(dialog.getByLabel('Password')).toBeFocused()
  cloud.on['/sign-in/email'] = () => ({ json: { token: 't', user } })
  await dialog.getByLabel('Password').fill('my password is')
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'Plan.md' })).toBeVisible()
})

test('edits that can’t be saved are only given up on purpose', async ({ cloud, page }) => {
  cloud.me = person()
  const down = () => ({ status: 503, json: { error: { code: 'unavailable', message: 'The server had a problem.' } } })
  cloud.on['/w/w1/changes'] = cloud.on['/w/w1/files'] = down
  await cloud.goto('/w/w1')
  await expect(page.getByText('This workspace can’t be shown')).toBeVisible()
  await page.getByRole('button', { name: /^Markdown/ }).click()
  await page.locator('.cm-content').click()
  await page.keyboard.type('precious ')
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(1)
  const go = async () => {
    await page.getByRole('button', { name: 'Workspace: Studio' }).click()
    await page.getByRole('menuitemradio', { name: /Client work/ }).click()
  }
  await go()
  const dialog = page.getByRole('dialog', { name: 'Some edits are not saved' })
  await expect(dialog.getByRole('button', { name: 'Stay here' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  expect(cloud.at()).toBe('/w/w1')
  await expect(page.locator('.cm-content')).toContainText('precious')
  await go()
  await dialog.getByRole('button', { name: 'Leave without them' }).click()
  await expect.poll(cloud.at).toBe('/w/w2')
})

test('makes a workspace and signs out', async ({ cloud, page }) => {
  cloud.me = person()
  await cloud.goto('/w/w1')
  await page.getByRole('button', { name: 'Workspace: Studio' }).click()
  await page.getByRole('menuitem', { name: 'New workspace…' }).click()
  cloud.on['/organization/create'] = () => { cloud.me!.workspaces.push({ id: 'w3', name: 'Garden', role: 'owner' }); return { json: { id: 'w3' } } }
  await page.getByLabel('Name').fill('Garden')
  await page.keyboard.press('Enter')
  await expect.poll(cloud.at).toBe('/w/w3')
  await page.getByRole('button', { name: 'Workspace: Garden' }).click()
  cloud.on['/sign-out'] = () => { cloud.me = null; return { json: { success: true } } }
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(heading(page, 'Sign in')).toBeVisible()
  expect(cloud.at()).toBe('/sign-in')
})

test('says when the server can’t be reached', async ({ cloud, page }) => {
  cloud.on['/config'] = () => ({ status: 503, json: { error: { code: 'unavailable', message: 'Something went wrong on the server.' } } })
  await cloud.goto('/')
  await expect(heading(page, 'Openpleat could not be loaded')).toBeVisible()
  delete cloud.on['/config']
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(heading(page, 'Sign in')).toBeVisible()
})

test('pages fit a narrow screen in both themes', async ({ cloud, page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  cloud.on['/mcp/request'] = () => ({ json: { name: 'An app with quite a long name that goes on and on and on', host: 'a-very-long-name-of-a-website.example.com', local: false } })
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const path of ['/sign-in?error=account_not_linked', '/sign-up', '/reset', '/invite/i1']) {
      await cloud.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
      expect(await page.locator('.gate').evaluate((e) => e.scrollWidth <= e.clientWidth), path).toBe(true)
    }
    cloud.me = person()
    await cloud.goto(ASK)
    await expect(heading(page, 'Connect this AI app?')).toBeVisible()
    expect(await page.locator('.gate').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    await shot(page, `connect-narrow-${scheme}`)
    cloud.me = null
  }
})
