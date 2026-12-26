import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vitest'
import type { Me } from '../../src/shared/cloud'
import type { Env } from '../src/env'
import worker from '../src/index'
import { APP, cookiesOf, PASSWORD, person, someAddress } from './people'

// Google itself is not asked. Its answer to the exchange of the code is made here; everything else is the real code.
const withGoogle: Env = { ...env, GOOGLE_CLIENT_ID: 'the-client', GOOGLE_CLIENT_SECRET: 'the-secret' }
interface Profile { sub: string; email: string; email_verified: boolean; name: string }
const profile = (email: string, more: Partial<Profile> = {}): Profile => ({ sub: crypto.randomUUID(), email, email_verified: true, name: 'Ada G.', ...more })
const base64 = (v: object) => btoa(JSON.stringify(v)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

let asked: string[] = []
afterEach(() => { vi.restoreAllMocks(); asked = [] })
function googleSays(who: Profile) {
  const now = Math.floor(Date.now() / 1000)
  const id_token = `${base64({ alg: 'RS256', kid: 'k' })}.${base64({ iss: 'https://accounts.google.com', aud: 'the-client', iat: now, exp: now + 3600, ...who })}.x`
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    asked.push(input instanceof Request ? input.url : String(input))
    return Response.json({ access_token: 'google-access', id_token, token_type: 'Bearer', expires_in: 3600, scope: 'openid email profile' })
  })
}

async function ask(path: string, body?: unknown, cookie = '', on = withGoogle): Promise<Response> {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(APP + path, {
    method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual',
    headers: { origin: APP, 'content-type': 'application/json', 'cf-connecting-ip': someAddress(), ...(cookie ? { cookie } : {}) }
  }), on, ctx)
  await waitOnExecutionContext(ctx)
  return res
}
/** Goes to Google and comes back. Gives where the browser ends up, and the cookie of the new session if there is one. */
async function google(who: Profile, start = '/api/auth/sign-in/social', cookie = '') {
  googleSays(who)
  const res = await ask(start, { provider: 'google', callbackURL: '/', errorCallbackURL: '/sign-in' }, cookie)
  const { url } = await res.json() as { url: string }
  expect(new URL(url).searchParams.get('redirect_uri')).toBe('https://app.test/api/auth/callback/google')
  const state = new URL(url).searchParams.get('state')
  const back = await ask(`/api/auth/callback/google?code=c&state=${state}`, undefined, [cookie, cookiesOf(res)].filter(Boolean).join('; '))
  expect(asked).toEqual(['https://oauth2.googleapis.com/token'])
  return { to: back.headers.get('location'), cookie: cookiesOf(back) }
}
const me = async (cookie: string): Promise<Me> => (await ask('/api/v1/me', undefined, cookie)).json()
const newAddress = () => `${crypto.randomUUID()}@example.com`

it('is offered only when it is set up', async () => {
  expect(await (await ask('/api/v1/config')).json()).toEqual({ google: true, password: true, email: false })
  expect((await ask('/api/auth/sign-in/social', { provider: 'google', callbackURL: '/' }, '', env)).status).toBe(404)
})

it('lets nobody in with a password where only Google is offered', async () => {
  const only: Env = { ...withGoogle, PASSWORDS: undefined }, ada = await person()
  expect(await (await ask('/api/v1/config', undefined, '', only)).json()).toEqual({ google: true, password: false, email: false })
  for (const [path, body] of [['sign-up/email', { name: 'Eve', email: newAddress(), password: PASSWORD }], ['sign-in/email', { email: ada.user.email, password: PASSWORD }]] as const) {
    const res = await ask(`/api/auth/${path}`, body, '', only)
    expect([path, res.status, cookiesOf(res)]).toEqual([path, 400, ''])
  }
  expect((await ask('/api/auth/sign-in/social', { provider: 'google', callbackURL: '/' }, '', only)).status).toBe(200)
})

it('makes an account with a workspace, and knows the person again', async () => {
  const who = profile(newAddress())
  const first = await google(who)
  expect(first.to).toBe('/')
  const { user, workspaces } = await me(first.cookie)
  expect([user.email, workspaces.map((w) => [w.name, w.role])]).toEqual([who.email, [['Ada G.’s workspace', 'owner']]])
  asked = []
  expect((await me((await google(who)).cookie)).user.id).toBe(user.id)
  // Nothing is kept that could be used at Google.
  expect(await env.DB.prepare("SELECT accessToken, refreshToken, idToken FROM account WHERE userId = ? AND providerId = 'google'").bind(user.id).first()).toEqual({ accessToken: null, refreshToken: null, idToken: null })
})

it('does not get into a password account whose address is unproven', async () => {
  // Whoever signed up here may not own the address.
  const first = await person('Mallory')
  const { to, cookie } = await google(profile(first.user.email))
  expect(to).toBe('/sign-in?error=account_not_linked')
  expect(cookie).not.toContain('session_token')
  expect(await env.DB.prepare('SELECT count(*) AS n FROM account WHERE userId = ?').bind(first.user.id).first('n')).toBe(1)
  expect(await env.DB.prepare('SELECT emailVerified FROM "user" WHERE id = ?').bind(first.user.id).first('emailVerified')).toBe(0)
})

it('opens a password account whose address is proven', async () => {
  const ada = await person('Ada')
  await env.DB.prepare('UPDATE "user" SET emailVerified = 1 WHERE id = ?').bind(ada.user.id).run()
  expect((await me((await google(profile(ada.user.email))).cookie)).user.id).toBe(ada.user.id)
})

it('is linked from the settings while signed in, and then opens the account', async () => {
  const ada = await person('Ada'), who = profile(ada.user.email)
  expect((await google(who, '/api/auth/link-social', ada.cookie)).to).toBe('/')
  asked = []
  expect((await me((await google(who)).cookie)).user.id).toBe(ada.user.id)
  // The password goes on working.
  expect((await ask('/api/auth/sign-in/email', { email: ada.user.email, password: PASSWORD })).status).toBe(200)
})

it('is not linked with another address', async () => {
  const ada = await person('Ada'), other = profile(newAddress())
  expect((await google(other, '/api/auth/link-social', ada.cookie)).to).toContain('error=email_does_not_match')
})

it('refuses an address that Google has not confirmed', async () => {
  const { to, cookie } = await google(profile(newAddress(), { email_verified: false }))
  expect(to).toContain('/sign-in?error=email_not_verified')
  expect(cookie).not.toContain('session_token')
})
