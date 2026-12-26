import { pbkdf2Sync } from 'node:crypto'
import { expect, it } from 'vitest'
import { stretched } from '../../src/renderer/src/web/password'

it('makes the same secret for good, or nobody could sign in any more', async () => {
  const expected = pbkdf2Sync('correct horse battery', 'openpleat:mira@example.com', 600_000, 32, 'sha256').toString('base64url')
  expect(await stretched('mira@example.com', 'correct horse battery')).toBe(`v1.${expected}`)
  // However the address and the letters are typed.
  expect(await stretched(' Mira@Example.com ', 'correct horse battery')).toBe(`v1.${expected}`)
  expect(await stretched('mira@example.com', 'p\u00e4ssword one')).toBe(await stretched('mira@example.com', 'pa\u0308ssword one'))
})

it('differs between people and between passwords', async () => {
  const all = await Promise.all([['a@example.com', 'same password'], ['b@example.com', 'same password'], ['a@example.com', 'Same password']].map(([e, p]) => stretched(e, p)))
  expect(new Set(all).size).toBe(3)
  for (const s of all) expect(s).toMatch(/^v1\.[\w-]{43}$/)
})
