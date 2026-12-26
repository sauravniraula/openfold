import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import type { CloudError, Me } from '../../src/shared/cloud'
import { tidy } from '../src/auth'
import worker from '../src/index'
import { APP, ask, cookiesOf, join, PASSWORD, person, post, signUp, someAddress, type Person } from './people'

const codeOf = async (res: Response) => ((await res.json()) as CloudError).error.code
const me = async (who: Person): Promise<Me> => (await who.fetch('/api/v1/me')).json()
const signIn = (email: string, password = PASSWORD, headers = {}) => ask('/api/auth/sign-in/email', { email, password }, headers)
const tokenOf = (who: Person) => env.DB.prepare('SELECT token FROM session WHERE userId = ?').bind(who.user.id).first<string>('token')

it('signs up with a workspace of its own, signs in and out', async () => {
  const ada = await person('Ada')
  expect(await me(ada)).toEqual({ user: { id: ada.user.id, name: 'Ada', email: ada.user.email, image: null }, workspaces: [{ id: ada.workspace.id, name: 'Ada’s workspace', role: 'owner' }] })

  const again = await signIn(ada.user.email)
  expect(again.status).toBe(200)
  const cookie = cookiesOf(again)
  expect((await ask('/api/v1/me', undefined, { cookie })).status).toBe(200)

  const out = await ask('/api/auth/sign-out', {}, { cookie })
  expect(out.status).toBe(200)
  // The cookie is still there, but its session is not. The other session goes on.
  const after = await ask('/api/v1/me', undefined, { cookie })
  expect([after.status, await codeOf(after)]).toEqual([401, 'signed-out'])
  expect((await me(ada)).user.id).toBe(ada.user.id)
})

it('keeps the session in a cookie that scripts and other sites cannot use', async () => {
  const cookie = (await signUp('Ada')).headers.getSetCookie().find((c) => c.includes('session_token'))!
  expect(cookie).toMatch(/^__Secure-/)
  for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=2592000', 'Path=/']) expect(cookie).toContain(part)
})

it('takes no cookie that it did not sign', async () => {
  const ada = await person(), bob = await person(), [name, value] = [ada.cookie.slice(0, ada.cookie.indexOf('=')), decodeURIComponent(ada.cookie.slice(ada.cookie.indexOf('=') + 1))]
  const [token, signature] = [value.slice(0, value.lastIndexOf('.')), value.slice(value.lastIndexOf('.') + 1)], bobs = decodeURIComponent(bob.cookie).split('.').at(-1)!
  expect(token).toBe(await tokenOf(ada))
  const status = async (v: string, as = name) => (await ask('/api/v1/me', undefined, { cookie: `${as}=${encodeURIComponent(v)}` })).status
  expect(await status(value)).toBe(200)
  // Whoever could read the database would have the token, but not the key.
  for (const forged of [token, `${token}.`, `${token}.${bobs}`, `${token}.${signature.slice(0, -3)}AA=`, `${token}x.${signature}`, `.${signature}`, '']) expect([forged, await status(forged)]).toEqual([forged, 401])
  expect(await status(value, name.replace('__Secure-', ''))).toBe(401)
  expect((await ask('/api/v1/me')).status).toBe(401)
})

it('makes a session last longer when it is used, and not after it ran out', async () => {
  const ada = await person()
  expect((await ada.fetch('/api/v1/me')).headers.getSetCookie()).toEqual([])
  const until = (days: number) => env.DB.prepare('UPDATE session SET expiresAt = ? WHERE userId = ?').bind(new Date(Date.now() + days * 864e5).toISOString(), ada.user.id).run()
  await until(20)
  // The answer to a WebSocket could not carry the new cookie.
  expect((await ask('/api/v1/me', undefined, { cookie: ada.cookie, upgrade: 'websocket' })).headers.getSetCookie()).toEqual([])
  expect((await ada.fetch('/api/v1/me')).headers.getSetCookie()[0]).toContain('Max-Age=2592000')
  const left = Date.parse((await env.DB.prepare('SELECT expiresAt FROM session WHERE userId = ?').bind(ada.user.id).first<string>('expiresAt'))!) - Date.now()
  expect(left).toBeGreaterThan(29.9 * 864e5)
  await until(-1)
  expect((await ada.fetch('/api/v1/me')).status).toBe(401)
})

it('answers the same to a wrong password and an unknown address', async () => {
  const ada = await person()
  const answers = await Promise.all([signIn(ada.user.email, 'not the password'), signIn(`${crypto.randomUUID()}@example.com`)])
  expect(answers.map((r) => r.status)).toEqual([401, 401])
  const [wrong, unknown] = await Promise.all(answers.map((r) => r.text()))
  expect(wrong).toBe(unknown)
})

it('wants passwords of 10 to 128 characters', async () => {
  const status = async (password: string) => (await ask('/api/auth/sign-up/email', { name: 'Ada', email: `${crypto.randomUUID()}@example.com`, password })).status
  expect(await status('123456789')).toBe(400)
  expect(await status('x'.repeat(129))).toBe(400)
  expect(await status('x'.repeat(128))).toBe(200)
})

it('refuses changes that come from another site', async () => {
  const { cookie, workspace } = await person()
  const change = async (path: string, headers: Record<string, string>) => {
    const ctx = createExecutionContext()
    const res = await worker.fetch(new Request(APP + path, { method: 'POST', body: '{}', headers: { cookie, 'content-type': 'application/json', 'cf-connecting-ip': someAddress(), ...headers } }), env, ctx)
    await waitOnExecutionContext(ctx)
    return res
  }
  for (const headers of [{ origin: 'https://evil.test' }, { origin: 'null' }, {}] as Record<string, string>[]) {
    const res = await change(`/api/v1/w/${workspace.id}/nothing`, headers)
    expect([res.status, await codeOf(res)]).toEqual([403, 'forbidden'])
    expect((await change('/api/auth/sign-out', headers)).status).toBe(403)
  }
  expect(await codeOf(await change(`/api/v1/w/${workspace.id}/nothing`, { origin: APP }))).toBe('not-found')
  // Reading is fine: another site cannot see the answer.
  expect((await ask('/api/v1/me', undefined, { cookie, origin: 'https://evil.test' })).status).toBe(200)
})

it('takes a bearer token, but not as a way around the check of the origin', async () => {
  const ada = await person('Ada'), bob = await person('Bob')
  const authorization = `Bearer ${await tokenOf(ada)}`
  expect(((await (await ask('/api/v1/me', undefined, { authorization, origin: '' })).json()) as Me).user.id).toBe(ada.user.id)
  // With both, only the token counts, also when it is wrong.
  expect(((await (await ask('/api/v1/me', undefined, { authorization, cookie: bob.cookie })).json()) as Me).user.id).toBe(ada.user.id)
  for (const wrong of ['Bearer wrong', 'bearer a.b', 'BEARER  x']) {
    expect((await ask('/api/v1/me', undefined, { authorization: wrong, cookie: bob.cookie })).status).toBe(401)
    expect((await ask('/api/v1/nothing', {}, { authorization: wrong, cookie: bob.cookie, origin: 'https://evil.test' })).status).toBe(401)
    expect((await ask('/api/auth/update-user', { name: 'Eve' }, { authorization: wrong, cookie: bob.cookie, origin: 'https://evil.test' })).status).toBe(401)
  }
  // What is not a bearer token is no token at all.
  for (const other of ['Basic eDp5', 'Bearer', 'Bearer '])
    expect((await ask('/api/v1/nothing', {}, { authorization: other, cookie: bob.cookie, origin: 'https://evil.test' })).status).toBe(403)
  expect((await me(bob)).user.name).toBe('Bob')
})

it('makes the workspace on the first look when that failed on sign-up, and only one', async () => {
  const ada = await person('A/da')
  expect(ada.workspace.name).toBe('A da’s workspace')
  await env.DB.prepare('DELETE FROM organization WHERE id = ?').bind(ada.workspace.id).run()
  const looks = await Promise.all([me(ada), me(ada), me(ada)])
  expect(new Set(looks.map((m) => m.workspaces[0].id)).size).toBe(1)
  expect((await me(ada)).workspaces).toHaveLength(1)
})

it('limits how often an address can try, and lets it try again later', async () => {
  const headers = { 'cf-connecting-ip': someAddress() }
  const email = `${crypto.randomUUID()}@example.com`
  const statuses = (await Promise.all(Array.from({ length: 13 }, () => signIn(email, 'a wrong password', headers)))).map((r) => r.status)
  expect(statuses.filter((s) => s === 401)).toHaveLength(10)
  expect(statuses.filter((s) => s === 429)).toHaveLength(3)
  const refused = await signIn(email, 'a wrong password', headers)
  expect(Number(refused.headers.get('x-retry-after'))).toBeGreaterThan(290)
  expect((await signIn(email, 'a wrong password')).status).toBe(401)
  await env.DB.prepare('UPDATE rate_limit SET since = since - 300000 WHERE key LIKE ?').bind(`${headers['cf-connecting-ip']}|%`).run()
  expect((await signIn(email, 'a wrong password', headers)).status).toBe(401)
})

it.each([['/sign-up/email', 10], ['/request-password-reset', 5], ['/device/code', 10], ['/organization/invite-member', 30]])('limits %s to %i', async (path, max) => {
  const headers = { 'cf-connecting-ip': someAddress() }
  const statuses: number[] = []
  for (let i = 0; i <= max; i++) statuses.push((await ask(`/api/auth${path}`, {}, headers)).status)
  expect(statuses.indexOf(429)).toBe(max)
})

it('removes what has run out, and nothing else', async () => {
  const ada = await person(), bob = await person()
  await env.DB.prepare('UPDATE session SET expiresAt = ? WHERE userId = ?').bind(new Date(Date.now() - 1000).toISOString(), bob.user.id).run()
  await tidy(env)
  expect(await tokenOf(ada)).not.toBeNull()
  expect(await tokenOf(bob)).toBeNull()
})

it('keeps names and pictures within bounds', async () => {
  const ada = await person('x'.repeat(5000))
  expect(ada.user.name).toHaveLength(100)
  await post(ada, '/api/auth/update-user', { name: '  Ada L. ', image: 'javascript:alert(1)' })
  expect((await me(ada)).user).toMatchObject({ name: 'Ada L.', image: null })
  await post(ada, '/api/auth/update-user', { image: 'https://example.com/ada.png' })
  expect((await me(ada)).user).toMatchObject({ name: 'Ada L.', image: 'https://example.com/ada.png' })
})

it('tells what the sign-in page can offer', async () => {
  expect(await (await ask('/api/v1/config')).json()).toEqual({ google: false, password: true, email: false })
})

it('says plainly that there is no reset without mail', async () => {
  const res = await ask('/api/auth/request-password-reset', { email: 'ada@example.com' })
  expect(res.status).toBe(400)
  expect(await res.json()).toMatchObject({ code: 'RESET_PASSWORD_DISABLED', message: expect.stringContaining('cannot send mail') })
})

it('deletes an account with its own workspace, and no other', async () => {
  const ada = await person('Ada'), bob = await person('Bob')
  await join(ada, bob, 'member')

  const stuck = await post(ada, '/api/auth/delete-user', { password: PASSWORD })
  expect([stuck.status, await stuck.json()]).toEqual([400, { code: 'ONLY_OWNER', message: expect.stringContaining('Ada’s workspace') }])
  expect((await me(ada)).workspaces).toHaveLength(1)

  expect((await post(bob, '/api/auth/delete-user', { password: 'not the password' })).status).toBe(400)
  expect((await post(bob, '/api/auth/delete-user', { password: PASSWORD })).status).toBe(200)
  expect((await bob.fetch('/api/v1/me')).status).toBe(401)
  const left = async (table: string, column: string, id: string) => env.DB.prepare(`SELECT count(*) AS n FROM "${table}" WHERE ${column} = ?`).bind(id).first('n')
  expect(await left('user', 'id', bob.user.id)).toBe(0)
  for (const table of ['session', 'account', 'member']) expect(await left(table, 'userId', bob.user.id)).toBe(0)
  expect(await left('organization', 'id', bob.workspace.id)).toBe(0)
  expect(await left('organization', 'id', ada.workspace.id)).toBe(1)

  expect((await post(ada, '/api/auth/delete-user', {})).status).toBe(200)
  expect(await left('organization', 'id', ada.workspace.id)).toBe(0)
})

it('wants the password to delete an account from an old session', async () => {
  const ada = await person()
  await env.DB.prepare('UPDATE session SET createdAt = ? WHERE userId = ?').bind(new Date(Date.now() - 2 * 864e5).toISOString(), ada.user.id).run()
  expect((await post(ada, '/api/auth/delete-user', {})).status).toBe(400)
  expect((await post(ada, '/api/auth/delete-user', { password: PASSWORD })).status).toBe(200)
})
