import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Me, Role } from '../../src/shared/cloud'
import { member, requireSession, roleIn } from '../src/access'
import type { App } from '../src/env'
import { onError } from '../src/http'
import { accessChanged, dropWorkspace } from '../src/store'
import { APP, ask, invite, join, person, post, someAddress, type Person } from './people'

vi.mock('../src/store', async (original) => ({ ...await original<object>(), accessChanged: vi.fn(async () => {}), dropWorkspace: vi.fn(async () => {}) }))
// The Worker is loaded before the tests. This is a second one, with the calls above replaced.
vi.resetModules()
const { default: worker } = await import('../src/index')
beforeEach(() => { vi.mocked(accessChanged).mockClear(); vi.mocked(dropWorkspace).mockClear() })

/** As `post`, but in the Worker that has the calls above replaced. */
async function change(who: Person, path: string, body: unknown): Promise<Response> {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(`${APP}/api/auth/organization/${path}`, {
    method: 'POST', body: JSON.stringify(body), headers: { cookie: who.cookie, origin: APP, 'content-type': 'application/json', 'cf-connecting-ip': someAddress() }
  }), env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}
const memberId = (workspace: string, who: Person) => env.DB.prepare('SELECT id FROM member WHERE organizationId = ? AND userId = ?').bind(workspace, who.user.id).first<string>('id')
const setRole = async (by: Person, workspace: string, who: Person, role: string | string[]) => change(by, 'update-member-role', { organizationId: workspace, memberId: await memberId(workspace, who), role })
const remove = async (by: Person, workspace: string, who: Person) => change(by, 'remove-member', { organizationId: workspace, memberIdOrEmail: await memberId(workspace, who) })

/** Routes as the other parts write them. */
const app = new Hono<App>()
app.onError(onError)
app.use('*', requireSession)
for (const needs of ['read', 'edit', 'manage'] as const) app.on(['GET', 'POST'], `/w/:ws/${needs}`, async (c) => c.json(await member(c, needs)))
const can = async (who: Person, workspace: string) => {
  const ctx = createExecutionContext()
  return Promise.all(['read', 'edit', 'manage'].map(async (needs) => (await app.fetch(new Request(`${APP}/w/${workspace}/${needs}`, { headers: { cookie: who.cookie } }), env, ctx)).status))
}

it('gives every role what it may do, and strangers nothing', async () => {
  const ada = await person('Ada'), ws = ada.workspace.id
  const [admin, editor, viewer, eve] = await Promise.all(['Al', 'Mo', 'Vi', 'Eve'].map(person))
  await join(ada, admin, 'admin'); await join(ada, editor, 'member'); await join(ada, viewer, 'viewer')
  expect(await can(ada, ws)).toEqual([200, 200, 200])
  expect(await can(admin, ws)).toEqual([200, 200, 200])
  expect(await can(editor, ws)).toEqual([200, 200, 403])
  expect(await can(viewer, ws)).toEqual([200, 403, 403])
  expect(await can(eve, ws)).toEqual([404, 404, 404])
  expect(await can(eve, 'no-such-workspace')).toEqual([404, 404, 404])
  expect(((await (await viewer.fetch('/api/v1/me')).json()) as Me).workspaces).toEqual([viewer.workspace, { ...ada.workspace, role: 'viewer' }])

  for (const who of [editor, viewer]) {
    for (const role of ['viewer', 'admin']) expect((await post(who, '/api/auth/organization/invite-member', { organizationId: ws, email: 'x@example.com', role })).status).toBe(403)
    expect((await setRole(who, ws, who, 'admin')).status).toBe(403)
    expect((await remove(who, ws, admin)).ok).toBe(false)
    expect((await change(who, 'update', { organizationId: ws, data: { name: 'Mine' } })).status).toBe(403)
    expect((await who.fetch(`/api/auth/organization/list-invitations?organizationId=${ws}`)).status).toBe(403)
  }
  expect((await change(eve, 'invite-member', { organizationId: ws, email: 'x@example.com', role: 'member' })).ok).toBe(false)
  expect((await eve.fetch(`/api/auth/organization/get-full-organization?organizationId=${ws}`)).ok).toBe(false)
  expect((await eve.fetch(`/api/auth/organization/list-members?organizationId=${ws}`)).ok).toBe(false)
  expect((await change(admin, 'delete', { organizationId: ws })).status).toBe(403)
})

it('does not let an admin touch an owner or become one', async () => {
  const ada = await person('Ada'), al = await person('Al'), ws = ada.workspace.id
  await join(ada, al, 'admin')
  expect((await remove(al, ws, ada)).ok).toBe(false)
  expect((await setRole(al, ws, ada, 'member')).status).toBe(403)
  expect((await setRole(al, ws, al, 'owner')).status).toBe(403)
  expect((await setRole(al, ws, al, ['admin', 'owner'])).status).toBe(403)
  expect((await change(al, 'invite-member', { organizationId: ws, email: 'x@example.com', role: 'owner' })).status).toBe(403)
  expect(await roleIn(env, ada.user.id, ws)).toBe('owner')
  expect(await roleIn(env, al.user.id, ws)).toBe('admin')
})

it('knows only the four roles, one for each person', async () => {
  const ada = await person('Ada'), bob = await person('Bob'), ws = ada.workspace.id
  await join(ada, bob, 'viewer')
  for (const role of ['boss', 'viewer,member', ['viewer', 'admin']]) {
    expect((await setRole(ada, ws, bob, role)).status).toBe(400)
    expect((await change(ada, 'invite-member', { organizationId: ws, email: 'x@example.com', role })).status).toBe(400)
  }
  expect(await roleIn(env, bob.user.id, ws)).toBe('viewer')
})

it('always keeps an owner', async () => {
  const ada = await person('Ada'), bob = await person('Bob'), ws = ada.workspace.id
  await join(ada, bob, 'member')
  expect((await change(ada, 'leave', { organizationId: ws })).ok).toBe(false)
  expect((await setRole(ada, ws, ada, 'admin')).ok).toBe(false)
  expect((await remove(ada, ws, ada)).ok).toBe(false)
  expect((await setRole(ada, ws, bob, 'owner')).status).toBe(200)
  // Both step down at the same moment: each still sees the other one as an owner, and the database decides.
  await Promise.all([setRole(ada, ws, ada, 'member'), setRole(bob, ws, bob, 'member')])
  await Promise.all([change(ada, 'leave', { organizationId: ws }), change(bob, 'leave', { organizationId: ws })])
  expect(await env.DB.prepare("SELECT count(*) AS n FROM member WHERE organizationId = ? AND role = 'owner'").bind(ws).first('n')).toBe(1)
  await expect(env.DB.prepare('DELETE FROM member WHERE organizationId = ?').bind(ws).run()).rejects.toThrow('a workspace needs an owner')
})

it('takes an invitation once, and only from the person it is for', async () => {
  const [ada, bob, eve] = await Promise.all(['Ada', 'Bob', 'Eve'].map(person)), ws = ada.workspace.id
  const invitationId = await invite(ada, bob.user.email, 'member')
  const accept = (who: Person) => post(who, '/api/auth/organization/accept-invitation', { invitationId })
  expect((await accept(eve)).status).toBe(403)
  expect((await eve.fetch(`/api/auth/organization/get-invitation?id=${invitationId}`)).status).toBe(403)
  expect((await ask('/api/auth/organization/accept-invitation', { invitationId })).status).toBe(401)
  expect(await (await bob.fetch(`/api/auth/organization/get-invitation?id=${invitationId}`)).json()).toMatchObject({ organizationName: 'Ada’s workspace', role: 'member', inviterEmail: ada.user.email })
  expect((await Promise.all([accept(bob), accept(bob)])).filter((r) => r.ok)).toHaveLength(1)
  expect((await accept(bob)).status).toBe(400)
  expect(await roleIn(env, bob.user.id, ws)).toBe('member')
  // Nor again after leaving.
  expect((await change(bob, 'leave', { organizationId: ws })).status).toBe(200)
  expect((await accept(bob)).status).toBe(400)
  expect(await roleIn(env, bob.user.id, ws)).toBeNull()
})

it('refuses invitations that ran out or were taken back', async () => {
  const ada = await person('Ada'), bob = await person('Bob')
  const old = await invite(ada, bob.user.email, 'member')
  await env.DB.prepare('UPDATE invitation SET expiresAt = ? WHERE id = ?').bind(new Date(Date.now() - 1000).toISOString(), old).run()
  expect((await change(bob, 'accept-invitation', { invitationId: old })).status).toBe(400)
  const taken = await invite(ada, bob.user.email, 'member')
  expect((await change(ada, 'cancel-invitation', { invitationId: taken })).status).toBe(200)
  expect((await change(bob, 'accept-invitation', { invitationId: taken })).status).toBe(400)
})

it('ends the invitations of someone who may no longer invite', async () => {
  const [ada, al, bob] = await Promise.all(['Ada', 'Al', 'Bob'].map(person)), ws = ada.workspace.id
  const status = (id: string) => env.DB.prepare('SELECT status FROM invitation WHERE id = ?').bind(id).first('status')
  const from = async (who: Person, role: Role) => ((await (await change(who, 'invite-member', { organizationId: ws, email: `${crypto.randomUUID()}@example.com`, role })).json()) as { id: string }).id
  await join(ada, al, 'admin'); await join(ada, bob, 'admin')
  const mine = await from(ada, 'member'), byAl = await from(al, 'admin'), byBob = await from(bob, 'member')
  await setRole(ada, ws, al, 'member')
  await remove(ada, ws, bob)
  expect(await Promise.all([mine, byAl, byBob].map(status))).toEqual(['pending', 'canceled', 'canceled'])
  // An owner who becomes an admin may still invite, but no more owners.
  await setRole(ada, ws, al, 'owner')
  const owner = await from(al, 'owner'), viewer = await from(al, 'viewer')
  await setRole(ada, ws, al, 'admin')
  expect(await Promise.all([owner, viewer].map(status))).toEqual(['canceled', 'pending'])
})

it('shuts out a removed person at once and tells the rooms after the change', async () => {
  const [ada, bob, vi_] = await Promise.all(['Ada', 'Bob', 'Vi'].map(person)), ws = ada.workspace.id
  await join(ada, bob, 'member'); await join(ada, vi_, 'member')
  const seen: (Role | null)[] = []
  vi.mocked(accessChanged).mockImplementation(async (e, w, user) => { seen.push(await roleIn(e, user, w)) })

  expect((await setRole(ada, ws, vi_, 'viewer')).status).toBe(200)
  expect((await remove(ada, ws, bob)).status).toBe(200)
  expect(await can(bob, ws)).toEqual([404, 404, 404])
  expect((await change(vi_, 'leave', { organizationId: ws })).status).toBe(200)
  expect(vi.mocked(accessChanged).mock.calls.map((c) => c.slice(1))).toEqual([[ws, vi_.user.id], [ws, bob.user.id], [ws, vi_.user.id]])
  expect(seen).toEqual(['viewer', null, null])
  // A refused change tells nobody anything.
  expect((await change(vi_, 'leave', { organizationId: ws })).ok).toBe(false)
  expect(accessChanged).toHaveBeenCalledTimes(3)
})

it('deletes a workspace with everything in it, then its files', async () => {
  const ada = await person('Ada'), bob = await person('Bob'), ws = ada.workspace.id
  await join(ada, bob, 'admin')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO file (id, workspace, name, name_key, kind, seq, updated) VALUES (?1, ?2, 'a', 'a', 'folder', 1, 0)").bind(`${ws}-a`, ws),
    env.DB.prepare("INSERT INTO file (id, workspace, parent, name, name_key, kind, seq, updated) VALUES (?1, ?2, ?3, 'b', 'b', 'folder', 2, 0)").bind(`${ws}-b`, ws, `${ws}-a`)
  ])
  vi.mocked(dropWorkspace).mockImplementation(async (e, w) => { expect(await e.DB.prepare('SELECT id FROM organization WHERE id = ?').bind(w).first()).toBeNull() })
  expect((await change(ada, 'delete', { organizationId: ws })).status).toBe(200)
  expect(vi.mocked(dropWorkspace).mock.calls.map((c) => c[1])).toEqual([ws])
  expect(await can(bob, ws)).toEqual([404, 404, 404])
  for (const [table, column] of [['member', 'organizationId'], ['invitation', 'organizationId'], ['file', 'workspace']])
    expect(await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`).bind(ws).first('n')).toBe(0)
})

it('answers well when telling the rooms fails, and logs no private data', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const ada = await person('Ada'), bob = await person('Bob')
  await join(ada, bob, 'member')
  vi.mocked(accessChanged).mockRejectedValueOnce(new Error('Not written yet'))
  expect((await remove(ada, ada.workspace.id, bob)).status).toBe(200)
  const said = log.mock.calls.flat().join(' ')
  log.mockRestore()
  expect(said).toContain('Not written yet')
  for (const secret of [bob.user.email, bob.user.id, bob.cookie]) expect(said).not.toContain(secret)
})

it('tells rooms and files about a deleted account', async () => {
  const ada = await person('Ada'), bob = await person('Bob')
  await join(ada, bob, 'member')
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(`${APP}/api/auth/delete-user`, { method: 'POST', body: '{}', headers: { cookie: bob.cookie, origin: APP, 'content-type': 'application/json', 'cf-connecting-ip': someAddress() } }), env, ctx)
  expect(res.status).toBe(200)
  expect(vi.mocked(accessChanged).mock.calls.map((c) => c.slice(1))).toEqual([[ada.workspace.id, bob.user.id]])
  expect(vi.mocked(dropWorkspace).mock.calls.map((c) => c[1])).toEqual([bob.workspace.id])
})

it('makes more workspaces, up to 20, with names that work as folders', async () => {
  const ada = await person('Ada')
  const make = (name: string) => post(ada, '/api/auth/organization/create', { name, slug: crypto.randomUUID() })
  for (const bad of ['a/b', 'a\\b', '..', '  ', 'x'.repeat(81), 'a\nb']) expect((await make(bad)).status).toBe(400)
  expect((await change(ada, 'update', { organizationId: ada.workspace.id, data: { name: 'a/b' } })).status).toBe(400)
  expect((await change(ada, 'update', { organizationId: ada.workspace.id, data: { name: 'Team' } })).status).toBe(200)
  for (let i = 1; i < 20; i++) expect((await make(`Team ${i}`)).status).toBe(200)
  expect((await make('One more')).status).toBe(403)
  const mine = ((await (await ada.fetch('/api/v1/me')).json()) as Me).workspaces
  expect([mine.length, mine[0].name, new Set(mine.map((w) => w.role)).size]).toEqual([20, 'Team', 1])
  const bob = await person('Bob')
  const invitationId = await invite(bob, ada.user.email, 'member')
  expect((await post(ada, '/api/auth/organization/accept-invitation', { invitationId })).status).toBe(403)
})
