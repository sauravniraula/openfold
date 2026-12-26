import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Env } from '../src/env'
import worker from '../src/index'
import { APP, cookiesOf, PASSWORD, person, someAddress } from './people'

// Resend itself is not asked. `answers` are what it says next, and 200 after those.
interface Sent { to: string[]; subject: string; text: string; html: string; from: string }
let sent: Sent[] = [], keys: string[] = [], answers: number[] = []
beforeEach(() => {
  sent = []; keys = []; answers = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const headers = new Headers(init!.headers)
    expect([url, init!.method, headers.get('authorization')]).toEqual(['https://api.resend.com/emails', 'POST', 'Bearer the-key'])
    keys.push(headers.get('idempotency-key')!)
    const status = answers.shift() ?? 200
    if (status === 200) sent.push(JSON.parse(init!.body as string))
    return Response.json({ message: 'about someone@example.com' }, { status })
  })
})
afterEach(() => { vi.restoreAllMocks() })
const withMail: Env = { ...env, EMAIL_FROM: 'hello@app.test', RESEND_API_KEY: 'the-key' }

/** A request to a server that can send mail. Waits for what is sent after the answer. */
async function ask(path: string, body?: unknown, cookie = ''): Promise<Response> {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(path.startsWith('https:') ? path : APP + path, {
    method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual',
    headers: { origin: APP, 'content-type': 'application/json', 'cf-connecting-ip': someAddress(), ...(cookie ? { cookie } : {}) }
  }), withMail, ctx)
  await waitOnExecutionContext(ctx)
  await new Promise((done) => setTimeout(done, 20))
  return res
}
const newAddress = () => `${crypto.randomUUID()}@example.com`
const signUp = (email: string, password = PASSWORD, name = 'Ada') => ask('/api/auth/sign-up/email', { name, email, password })
const signIn = (email: string, password = PASSWORD) => ask('/api/auth/sign-in/email', { email, password })
const linkIn = (mail: Sent) => /https:\S+/.exec(mail.text)![0]
/** Signs up, confirms and signs in. Gives the cookie. */
async function confirmed(email: string, name = 'Ada'): Promise<string> {
  await signUp(email, PASSWORD, name)
  await ask(linkIn(sent.at(-1)!))
  return cookiesOf(await signIn(email))
}

it('lets a password account in after the address is confirmed', async () => {
  const email = newAddress()
  expect(await (await ask('/api/v1/config')).json()).toEqual({ google: false, password: true, email: true })
  const up = await signUp(email)
  expect([up.status, cookiesOf(up)]).toEqual([200, ''])
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ to: [email], from: 'Openpleat <hello@app.test>', subject: 'Confirm your address for Openpleat' })

  const early = await signIn(email)
  expect([early.status, await early.json()]).toEqual([403, expect.objectContaining({ code: 'EMAIL_NOT_VERIFIED' })])
  expect(sent).toHaveLength(2)

  const confirm = await ask(linkIn(sent[0]))
  // It does not sign in: whoever created the account may be somebody else.
  expect([confirm.status, confirm.headers.get('location'), cookiesOf(confirm)]).toEqual([302, '/', ''])
  const cookie = cookiesOf(await signIn(email))
  expect((await ask('/api/v1/me', undefined, cookie)).status).toBe(200)
})

it('does not tell on sign-up that an address is taken, but tells its owner', async () => {
  const email = newAddress()
  await confirmed(email)
  sent = []
  const shape = async (res: Response) => { const { token, user } = await res.json() as { token: null; user: object }; return [res.status, token, Object.keys(user).sort()] }
  const taken = await shape(await signUp(email, 'another password'))
  expect(sent.map((m) => [m.to, m.subject])).toEqual([[[email], 'You already have an Openpleat account']])
  expect(taken).toEqual(await shape(await signUp(newAddress())))
  expect((await signIn(email, 'another password')).status).toBe(401)
})

it('resets a password once, and ends all sessions', async () => {
  const email = newAddress(), old = await confirmed(email)
  sent = []
  const known = await ask('/api/auth/request-password-reset', { email }), unknown = await ask('/api/auth/request-password-reset', { email: newAddress() })
  expect([known.status, await known.text()]).toEqual([unknown.status, await unknown.text()])
  expect(sent).toHaveLength(1)
  const link = new URL(linkIn(sent[0]))
  expect(link.origin + link.pathname).toBe('https://app.test/reset')
  expect(link.searchParams.get('email')).toBe(email)
  const token = link.searchParams.get('token')
  const reset = (newPassword: string) => ask('/api/auth/reset-password', { token, newPassword })
  expect((await reset('short')).status).toBe(400)
  expect((await reset('a whole new password')).status).toBe(200)
  expect((await reset('yet another password')).status).toBe(400)
  expect((await ask('/api/v1/me', undefined, old)).status).toBe(401)
  expect((await signIn(email)).status).toBe(401)
  expect((await signIn(email, 'a whole new password')).status).toBe(200)
})

it('forgets a link to reset after an hour', async () => {
  const email = newAddress()
  await confirmed(email)
  await ask('/api/auth/request-password-reset', { email })
  const token = new URL(linkIn(sent.at(-1)!)).searchParams.get('token')
  const row = await env.DB.prepare('SELECT id, expiresAt FROM verification WHERE identifier = ?').bind(`reset-password:${token}`).first<{ id: string; expiresAt: string }>()
  expect(Math.round((Date.parse(row!.expiresAt) - Date.now()) / 60_000)).toBe(60)
  await env.DB.prepare('UPDATE verification SET expiresAt = ? WHERE id = ?').bind(new Date(Date.now() - 1000).toISOString(), row!.id).run()
  expect((await ask('/api/auth/reset-password', { token, newPassword: 'a whole new password' })).status).toBe(400)
})

it('gives an address back to its owner when somebody else registered it first', async () => {
  const email = newAddress()
  await signUp(email, 'known to the attacker')
  await signUp(email, 'chosen by the owner')
  await ask('/api/auth/request-password-reset', { email })
  const token = new URL(linkIn(sent.at(-1)!)).searchParams.get('token')
  await ask('/api/auth/reset-password', { token, newPassword: 'chosen by the owner' })
  // The link proved the address, so nothing else has to be confirmed.
  expect((await signIn(email, 'chosen by the owner')).status).toBe(200)
  expect((await signIn(email, 'known to the attacker')).status).toBe(401)
})

it('mails invitations, with the names of people as text only', async () => {
  const ada = await confirmed(newAddress(), 'Ada <b>&"\r\nBcc: all@example.com')
  const { workspaces: [{ id }] } = await (await ask('/api/v1/me', undefined, ada)).json() as { workspaces: { id: string }[] }
  await ask('/api/auth/organization/update', { organizationId: id, data: { name: '<img src=x>' } }, ada)
  sent = []
  const email = newAddress()
  const { id: invitationId } = await (await ask('/api/auth/organization/invite-member', { organizationId: id, email, role: 'viewer' }, ada)).json() as { id: string }
  expect(sent).toHaveLength(1)
  expect(sent[0].to).toEqual([email])
  expect(linkIn(sent[0])).toBe(`https://app.test/invite/${invitationId}`)
  expect(sent[0].subject).not.toMatch(/[\r\n]/)
  expect(sent[0].html).toContain('&#60;img src=x&#62;')
  expect(sent[0].html).not.toMatch(/<img|<b>/)

  const bob = await confirmed(email, 'Bob')
  expect((await ask('/api/auth/organization/accept-invitation', { invitationId }, bob)).status).toBe(200)
})

it('does not take an unproven address for an invitation once mail works', async () => {
  // Signed up while the server could not send mail.
  const eve = await person('Eve'), ada = await confirmed(newAddress())
  const { workspaces: [{ id }] } = await (await ask('/api/v1/me', undefined, ada)).json() as { workspaces: { id: string }[] }
  const { id: invitationId } = await (await ask('/api/auth/organization/invite-member', { organizationId: id, email: eve.user.email, role: 'viewer' }, ada)).json() as { id: string }
  expect((await ask('/api/auth/organization/accept-invitation', { invitationId }, eve.cookie)).status).toBe(403)
})

it('stands by the answer when a mail cannot be sent, and logs no address', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {}), email = newAddress()
  answers = [403]
  expect((await signUp(email)).status).toBe(200)
  // Trying again does not help against a refusal.
  expect([keys.length, sent.length]).toEqual([1, 0])
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/@/)
})

it('tries once more when Resend is busy, without sending twice', async () => {
  answers = [429]
  await signUp(newAddress())
  await vi.waitFor(() => expect(sent).toHaveLength(1), 3000)
  expect([keys.length, new Set(keys).size]).toEqual([2, 1])
})
