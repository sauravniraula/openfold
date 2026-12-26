import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { hashPassword as theirHash, verifyPassword as theirVerify } from 'better-auth/crypto'
import { getMigrations } from 'better-auth/db/migration'
import { expect, it } from 'vitest'
import { authFor, hashPassword, verifyPassword } from '../src/auth'

it('has the tables that Better Auth and its plugins want', async () => {
  const { toBeCreated, toBeAdded } = await getMigrations((await authFor(env)).options)
  expect({ toBeCreated, toBeAdded }).toEqual({ toBeCreated: [], toBeAdded: [] })
  // It would notice a missing one.
  await env.DB.prepare('ALTER TABLE organization DROP COLUMN metadata').run()
  expect((await getMigrations((await authFor(env)).options)).toBeAdded.map((t) => t.table)).toEqual(['organization'])
  await env.DB.prepare('ALTER TABLE organization ADD COLUMN metadata TEXT').run()
})

it('is migrated once', async () => {
  await applyD1Migrations(env.DB, env.MIGRATIONS)
  expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
})

it('hashes what the page made of a password only once, and mixes it up with no other', async () => {
  const secret = `v1.${'a'.repeat(43)}`, mine = await hashPassword(secret)
  expect(mine).toMatch(/^v1:[0-9a-f]{32}:[0-9a-f]{64}$/)
  expect(mine).not.toBe(await hashPassword(secret))
  expect(await verifyPassword({ hash: mine, password: secret })).toBe(true)
  for (const wrong of [`v1.${'b'.repeat(43)}`, 'a'.repeat(43), '', mine]) expect(await verifyPassword({ hash: mine, password: wrong })).toBe(false)
  for (const broken of ['v1:', 'v1::', 'v1:abc:', mine.slice(0, -2)]) expect(await verifyPassword({ hash: broken, password: secret })).toBe(false)
  // Something that only looks like it is a password as any other.
  expect(await hashPassword(`${secret}a`)).not.toMatch(/^v1:/)
  expect(await verifyPassword({ hash: await hashPassword('pässword one'), password: secret })).toBe(false)
})

it('hashes passwords as Better Auth does', async () => {
  const mine = await hashPassword('pässword one'), other = await hashPassword('pässword one')
  expect(mine).not.toBe(other)
  expect(await verifyPassword({ hash: mine, password: 'pässword one'.normalize('NFD') })).toBe(true)
  expect(await verifyPassword({ hash: mine, password: 'pässword two' })).toBe(false)
  for (const broken of ['', ':', 'abc', `abc:${'0'.repeat(10)}`]) expect(await verifyPassword({ hash: broken, password: '' })).toBe(false)
  expect(await theirVerify({ hash: mine, password: 'pässword one' })).toBe(true)
  expect(await verifyPassword({ hash: await theirHash('pässword one'), password: 'pässword one' })).toBe(true)
})
