import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import type { Me } from '../../src/shared/cloud'
import { tidy } from '../src/auth'
import { ask, person, post, type Person } from './people'

const CLIENT = 'openpleat-desktop', AGENT = 'Openpleat/0.5 (macOS)'
interface Code { device_code: string; user_code: string; verification_uri: string; verification_uri_complete: string; expires_in: number; interval: number }

const start = async (): Promise<Code> => (await ask('/api/auth/device/code', { client_id: CLIENT }, { origin: '' })).json()
/** As if the 5 seconds between two questions had passed. */
async function poll(code: Code, client_id = CLIENT) {
  await env.DB.prepare('UPDATE deviceCode SET lastPolledAt = NULL WHERE deviceCode = ?').bind(code.device_code).run()
  const res = await ask('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id }, { origin: '', 'user-agent': AGENT })
  return { status: res.status, cookies: res.headers.getSetCookie(), ...(await res.json()) as { error?: string; access_token?: string; token_type?: string; expires_in?: number } }
}
const look = (who: Person, code: Code) => who.fetch(`/api/auth/device?user_code=${code.user_code}`)
const answer = (who: Person, code: Code, what: 'approve' | 'deny') => post(who, `/api/auth/device/${what}`, { userCode: code.user_code })

it('signs the desktop app in once it is approved in the browser', async () => {
  const ada = await person('Ada'), code = await start()
  expect(code).toMatchObject({ verification_uri: 'https://app.test/device', verification_uri_complete: `https://app.test/device?user_code=${code.user_code}`, expires_in: 600, interval: 5 })
  expect(code.user_code).toMatch(/^[A-Z2-9]{8}$/)
  expect(await poll(code)).toMatchObject({ status: 400, error: 'authorization_pending' })

  expect(await (await look(ada, code)).json()).toMatchObject({ status: 'pending', client_id: CLIENT })
  expect(await poll(code)).toMatchObject({ status: 400, error: 'authorization_pending' })
  expect((await answer(ada, code, 'approve')).status).toBe(200)

  const { access_token, token_type, expires_in, status, cookies } = await poll(code)
  expect([status, token_type, cookies]).toEqual([200, 'Bearer', []])
  expect(expires_in).toBeGreaterThan(29 * 86400)
  const authorization = `Bearer ${access_token}`
  expect(((await (await ask('/api/v1/me', undefined, { authorization, origin: '' })).json()) as Me).user.email).toBe(ada.user.email)

  // The code works once.
  expect(await poll(code)).toMatchObject({ status: 400, error: 'invalid_grant' })
  // The person recognises the session in the list, and can end it there.
  const sessions = await (await ada.fetch('/api/auth/list-sessions')).json() as { userAgent: string }[]
  expect(sessions.map((s) => s.userAgent)).toContain(AGENT)

  expect((await ask('/api/auth/sign-out', {}, { authorization, origin: '' })).status).toBe(200)
  expect((await ask('/api/v1/me', undefined, { authorization, origin: '' })).status).toBe(401)
  expect((await ada.fetch('/api/v1/me')).status).toBe(200)
})

it('gives a code away only once when it is asked for twice at the same moment', async () => {
  const ada = await person(), code = await start()
  await look(ada, code); await answer(ada, code, 'approve')
  expect((await Promise.all([poll(code), poll(code), poll(code)])).filter((r) => r.access_token)).toHaveLength(1)
})

it('stays out when it is denied', async () => {
  const ada = await person(), code = await start()
  await look(ada, code)
  expect((await answer(ada, code, 'deny')).status).toBe(200)
  expect(await poll(code)).toMatchObject({ status: 400, error: 'access_denied' })
  expect((await answer(ada, code, 'approve')).status).toBe(400)
})

it('stays out after 10 minutes', async () => {
  const ada = await person(), code = await start(), approved = await start()
  await look(ada, approved); await answer(ada, approved, 'approve')
  await env.DB.prepare('UPDATE deviceCode SET expiresAt = ? WHERE deviceCode IN (?, ?)').bind(new Date(Date.now() - 1000).toISOString(), code.device_code, approved.device_code).run()
  // This runs now and then beside other requests.
  await tidy(env)
  expect((await look(ada, code)).status).toBe(400)
  expect((await answer(ada, code, 'approve')).status).toBe(400)
  expect(await poll(code)).toMatchObject({ status: 400, error: 'expired_token' })
  expect(await poll(approved)).toMatchObject({ status: 400, error: 'expired_token' })
})

it('knows only the desktop app', async () => {
  expect(await (await ask('/api/auth/device/code', { client_id: 'something-else' })).json()).toMatchObject({ error: 'invalid_client' })
  expect(await poll(await start(), 'something-else')).toMatchObject({ status: 400, error: 'invalid_client' })
})

it('asks an app that is too quick to slow down', async () => {
  const code = await start()
  const now = () => ask('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: CLIENT })
  expect(await (await now()).json()).toMatchObject({ error: 'authorization_pending' })
  expect(await (await now()).json()).toMatchObject({ error: 'slow_down' })
})

it('is approved only by the person who looked at it, in a browser', async () => {
  const ada = await person('Ada'), eve = await person('Eve'), code = await start()
  expect((await ask('/api/auth/device/approve', { userCode: code.user_code })).status).toBe(401)
  // Not before the person saw what it is about.
  expect((await answer(ada, code, 'approve')).status).toBe(400)
  await look(ada, code)
  expect((await answer(eve, code, 'approve')).status).toBe(403)
  const authorization = `Bearer ${await env.DB.prepare('SELECT token FROM session WHERE userId = ?').bind(ada.user.id).first('token')}`
  expect((await ask('/api/auth/device/approve', { userCode: code.user_code }, { authorization, origin: '' })).status).toBe(403)
  expect((await ask('/api/auth/device/approve', { userCode: code.user_code }, { cookie: ada.cookie, origin: 'https://evil.test' })).status).toBe(403)
  expect(await poll(code)).toMatchObject({ error: 'authorization_pending' })
})
