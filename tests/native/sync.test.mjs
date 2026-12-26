// The sync of the real app with a real server, which has to run already: see cloud/README.md.
// OPENPLEAT_CLOUD_URL=http://localhost:8787 node --test tests/native/sync.test.mjs
// The browser is played by this test. The session is in a file of the test and not in the keychain.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { App, scratch, sleep, until } from './app.mjs'

const SERVER = process.env.OPENPLEAT_CLOUD_URL?.replace(/\/$/, '')

/** Somebody in the browser, with a new account. */
async function person(name) {
  const headers = { origin: SERVER, 'content-type': 'application/json' }
  const signUp = await fetch(`${SERVER}/api/auth/sign-up/email`, { method: 'POST', headers, body: JSON.stringify({ name, email: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`, password: 'a long test password' }) })
  assert.equal(signUp.status, 200, await signUp.clone().text())
  headers.cookie = signUp.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const ask = async (method, path, body, more = {}) => {
    const r = await fetch(SERVER + path, { method, headers: { ...headers, ...more }, body })
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`)
    return r
  }
  const [team] = (await (await ask('GET', '/api/v1/me')).json()).workspaces, at = `/api/v1/w/${team.id}`
  const files = async () => (await (await ask('GET', `${at}/changes?since=0`)).json()).files
  const find = async (name) => (await files()).find((f) => f.name === name)
  return {
    team, files, find,
    allow: async (code) => { await ask('GET', `/api/auth/device?user_code=${code}`); await ask('POST', '/api/auth/device/approve', JSON.stringify({ userCode: code })) },
    add: async (name, text) => (await ask('POST', `${at}/files?name=${encodeURIComponent(name)}`, text)).json(),
    write: async (name, text) => { const f = await find(name); await ask('PUT', `${at}/files/${f.id}/content`, text, { 'if-match': `"${f.version}"` }) },
    remove: async (name) => ask('DELETE', `${at}/files/${(await find(name)).id}`),
    read: async (name) => { const f = await find(name); return f && (await ask('GET', `${at}/files/${f.id}/content`)).text() }
  }
}

const everything = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))

test('signs in through the browser and syncs both ways', { skip: !SERVER && 'OPENPLEAT_CLOUD_URL is not set', timeout: 300_000 }, async () => {
  const maya = await person('Maya'), data = scratch()
  mkdirSync(join(data, 'Library'), { recursive: true })
  await maya.add('From the web.md', '# Web')
  let app = await App.start({ data })
  const status = () => app.run('return window.api.sync.status()')
  const state = (want) => until(`the state ${want}`, async () => { const s = await status(); return s.state === want && s }).catch(async (e) => { throw new Error(`${e.message}, found ${JSON.stringify(await status())}`) })
  try {
    assert.equal((await status()).state, 'signed-out')
    const asked = await app.run('return window.api.sync.signIn()')
    assert.equal(asked.state, 'signing-in')
    assert.equal(new URL(asked.link).origin, new URL(SERVER).origin)
    await maya.allow(asked.code)
    const { user, workspaces } = await state('idle')
    assert.deepEqual([user.name, workspaces.map((w) => [w.id, w.synced])], ['Maya', [[maya.team.id, false]]])
    // The token is only in its own place, and the page never has it.
    const { token } = JSON.parse(readFileSync(join(data, 'session'), 'utf8'))
    assert.ok(token.length > 20 && !JSON.stringify(await status()).includes(token))

    const { workspaces: [{ folder }] } = await app.run(`return window.api.sync.setWorkspace(${JSON.stringify(maya.team.id)}, true)`)
    const here = (name) => join(folder, name), read = (name) => existsSync(here(name)) && readFileSync(here(name), 'utf8')
    await until('the download', () => read('From the web.md') === '# Web')
    mkdirSync(here('Notes'))
    writeFileSync(here('Notes/Desk.md'), '# Desk')
    await until('the upload', async () => await maya.read('Desk.md') === '# Desk')
    assert.equal((await maya.find('Desk.md')).parent, (await maya.find('Notes')).id)
    await maya.write('Desk.md', '# Desk, from the web')
    await until('the change of the browser', () => read('Notes/Desk.md') === '# Desk, from the web')

    // Changed on both sides while the app is not running.
    await sleep(1000)
    await app.stop()
    await maya.write('Desk.md', 'theirs')
    writeFileSync(here('Notes/Desk.md'), 'mine')
    await maya.remove('From the web.md')
    app = await App.start({ data })
    await until('a conflict', async () => (await status()).conflicts.length === 1)
    const [{ path }] = (await status()).conflicts
    assert.ok(path.startsWith(here('Notes/Desk (conflict, Maya ')) && readFileSync(path, 'utf8') === 'mine' && read('Notes/Desk.md') === 'theirs', path)
    await until('the copy in the cloud', async () => (await maya.files()).length === 3)
    await until('the deletion', () => !existsSync(here('From the web.md')))
    assert.ok(readdirSync(join(data, 'Trash')).some((n) => n.endsWith('From the web.md')))

    const out = await app.run('return window.api.sync.signOut()')
    assert.deepEqual([out.state, out.user, out.workspaces], ['signed-out', null, []])
    assert.ok(!existsSync(join(data, 'session')) && read('Notes/Desk.md') === 'theirs')
    assert.equal((await fetch(`${SERVER}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } })).status, 401)
    assert.deepEqual(everything(data).filter((f) => /\.json$/.test(f) && readFileSync(f, 'utf8').includes(token)), [])
  } finally { await app.stop(); rmSync(data, { recursive: true, force: true }) }
})
