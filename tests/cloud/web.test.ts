import type { Page, WebSocketRoute } from '@playwright/test'
import { expect, PASSWORD, test, visitor } from './server'

const text = (page: Page) => page.locator('.cm-content')
const element = (page: Page, id: string) => page.locator(`.canvas [data-element="${id}"]`)
const rect = (id: string, x: number, y = 200) => ({ id, type: 'shape', shape: 'rect', x, y, w: 120, h: 80, rotation: 0, opacity: 1, fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center' })
const board = (...elements: unknown[]) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements })
const placeOf = (content: string, id: string) => (JSON.parse(content).elements as { id: string; x: number }[]).find((e) => e.id === id)?.x
/** Words beside the tabs about the connection. Empty when all is well. */
const state = (page: Page) => page.locator('.live-state')
/** The lines as they are in the document, without the names of others at their cursors. */
const lines = (page: Page) => text(page).evaluate((e) => { const c = e.cloneNode(true) as Element; c.querySelectorAll('.cm-peer').forEach((x) => x.remove()); return [...c.querySelectorAll('.cm-line')].map((l) => l.textContent) })

test('an account is made in the browser, has a workspace, and a wrong password does not get in', async ({ server, browser }) => {
  const context = await visitor(browser), page = await context.newPage(), email = `ada-${Date.now()}@example.com`
  await page.goto(server.url)
  await expect(page).toHaveURL(/\/sign-in/)
  await page.goto(`${server.url}/sign-up`)
  await page.getByLabel('Name').fill('Ada')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.getByRole('button', { name: /^Workspace: Ada/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/sign-in/)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('not the password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Workspace: Ada/ })).toBeVisible()
  await context.close()
})

test('two people write in one note at once, and undo takes back only their own', async ({ person }) => {
  const ada = await person('Ada'), ben = await person('Ben')
  await ada.invite(ben, 'member')
  const file = await ada.add('Plan.md', 'first\n\nlast\n'), [a, b] = await Promise.all([ada.open(file), ben.open(file)])
  for (const p of [a, b]) { await expect(text(p)).toContainText('last'); await expect(state(p)).toHaveText('') }
  await expect(a.locator('.presence')).toContainText('B')
  await text(a).click(); await a.keyboard.press('ControlOrMeta+Home')
  await text(b).click(); await b.keyboard.press('ControlOrMeta+End')
  await Promise.all([a.keyboard.type('AAAA from Ada. ', { delay: 15 }), b.keyboard.type('BBBB from Ben.', { delay: 15 })])
  for (const p of [a, b]) await expect.poll(() => lines(p)).toEqual(['AAAA from Ada. first', '', 'last', 'BBBB from Ben.'])
  await a.keyboard.press('ControlOrMeta+z')
  for (const p of [a, b]) await expect.poll(() => lines(p)).toEqual(['first', '', 'last', 'BBBB from Ben.'])
  await expect.poll(() => ada.read(file)).toBe('first\n\nlast\nBBBB from Ben.')
  await a.reload()
  await expect(text(a)).toContainText('BBBB from Ben.')
})

test('two people move things on one board, and undo takes back only their own', async ({ person }) => {
  const ada = await person('Ada'), ben = await person('Ben')
  await ada.invite(ben, 'member')
  const file = await ada.add('Map.board', board(rect('one', 0), rect('two', 300))), [a, b] = await Promise.all([ada.open(file), ben.open(file)])
  for (const p of [a, b]) { await expect(element(p, 'two')).toBeVisible(); await expect(state(p)).toHaveText('') }
  const drag = async (p: Page, id: string) => {
    const box = (await element(p, id).boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
    await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + 30, y + 90, { steps: 4 }); await p.mouse.move(x + 60, y + 150, { steps: 6 }); await p.mouse.up()
  }
  await Promise.all([drag(a, 'one'), drag(b, 'two')])
  const at = async (id: string) => placeOf(await ada.read(file), id)
  // The server also gets places on the way, so this waits for the last one.
  let last = ''
  await expect.poll(async () => { const was = last; last = JSON.stringify([await at('one'), await at('two')]); return was === last && await at('one') !== 0 && await at('two') !== 300 }, { intervals: [400] }).toBe(true)
  const two = await at('two')
  await a.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => [await at('one'), await at('two')]).toEqual([0, two])
  const boxes = async (p: Page) => { const [x, y] = await Promise.all(['one', 'two'].map(async (id) => (await element(p, id).boundingBox())!)); return [Math.round(x.x - y.x), Math.round(x.y - y.y)] }
  const seen = await boxes(a)
  await expect.poll(() => boxes(b)).toEqual(seen)
})

test('nothing that was saved is lost when the server is killed, and work goes on without it', async ({ person, server }) => {
  const ada = await person('Ada'), file = await ada.add('Note.md', 'start '), page = await ada.open(file)
  await expect(text(page)).toContainText('start'); await expect(state(page)).toHaveText('')
  await text(page).click(); await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('before ')
  await expect.poll(() => ada.read(file)).toBe('start before ')
  await server.stop()
  await page.keyboard.type('offline ')
  // What was typed is only in this tab, so it says so until the server has it.
  await expect(state(page)).toHaveText('Offline, keep this tab open', { timeout: 40_000 })
  await server.start()
  await expect.poll(() => ada.read(file), { timeout: 40_000 }).toBe('start before offline ')
  await expect(state(page)).toHaveText('')
  await page.reload()
  await expect(text(page)).toContainText('start before offline')
})

test('a viewer only looks, someone removed is out at once, and strangers get nothing', async ({ person, server }) => {
  const ada = await person('Ada'), vic = await person('Vic'), eve = await person('Eve')
  await ada.invite(vic, 'viewer')
  const file = await ada.add('Secret.md', 'secret'), page = await vic.open(file)
  await expect(text(page)).toContainText('secret')
  await expect(page.getByText('View only')).toBeVisible()
  await text(page).click(); await page.keyboard.type('nope')
  await expect(text(page)).not.toContainText('nope')
  const at = `${server.url}/api/v1/w/${file.workspace}`, origin = { origin: server.url }
  expect((await vic.request.put(`${at}/files/${file.id}/content`, { data: 'x', headers: { ...origin, 'if-match': `"${file.version}"` } })).status()).toBe(403)
  for (const path of ['/changes', `/files/${file.id}/content`, '/fonts', '/shares']) expect((await eve.request.get(at + path)).status(), path).toBe(404)
  // Through a workspace of her own neither.
  expect((await eve.request.get(`${server.url}/api/v1/w/${eve.team.id}/files/${file.id}/content`)).status()).toBe(404)

  await ada.post('/api/auth/organization/remove-member', { organizationId: ada.team.id, memberIdOrEmail: vic.email })
  await expect(page.getByText(/no longer have access/).first()).toBeVisible()
  expect((await vic.request.get(`${at}/files/${file.id}/content`)).status()).toBe(404)
  expect(await ada.read(file)).toBe('secret')
})

test('anyone with the link sees a shared document until it is turned off', async ({ person, browser }) => {
  const ada = await person('Ada'), file = await ada.add('Launch.board', board(rect('one', 0))), page = await ada.open(file)
  await expect(element(page, 'one')).toBeVisible()
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await page.getByRole('button', { name: 'Create link' }).click()
  const link = await page.getByLabel('Link').inputValue(), context = await visitor(browser), guest = await context.newPage()
  await guest.goto(link)
  await expect(element(guest, 'one')).toBeVisible()
  await expect(guest.getByText('View only')).toBeVisible()
  await page.getByRole('button', { name: 'Turn off link' }).click()
  await expect(page.getByRole('button', { name: 'Create link' })).toBeVisible()
  await guest.reload()
  await expect(guest.getByText(/This link does not work/)).toBeVisible()
  await context.close()
})

test('someone made a viewer while offline is not told that their edits were saved', async ({ person }) => {
  const ada = await person('Ada'), ben = await person('Ben')
  await ada.invite(ben, 'member')
  const file = await ada.add('Note.md', 'start ')
  let cut = false, connection: WebSocketRoute | undefined
  await ben.context.routeWebSocket(/\/live$/, (ws) => { if (cut) void ws.close(); else { connection = ws; ws.connectToServer() } })
  const page = await ben.open(file)
  await expect(text(page)).toContainText('start'); await expect(state(page)).toHaveText('')
  await expect.poll(() => !!connection).toBe(true)
  await expect(page.locator('.presence')).toBeAttached()
  cut = true
  await connection!.close()
  await expect(state(page)).toHaveText('Offline', { timeout: 40_000 })
  await text(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('unseen')
  await expect(text(page)).toContainText('unseen')
  const all = await (await ada.request.get(`${ada.url}/api/auth/organization/get-full-organization?organizationId=${ada.team.id}`)).json() as { members: { id: string; user: { email: string } }[] }
  await ada.post('/api/auth/organization/update-member-role', { organizationId: ada.team.id, memberId: all.members.find((m) => m.user.email === ben.email)!.id, role: 'viewer' })
  cut = false
  await expect(state(page)).toHaveText('View only', { timeout: 40_000 })
  await expect(page.getByRole('tab', { name: /Note\.md/ })).toHaveAccessibleName(/unsaved/i)
  expect(await ada.read(file)).toBe('start ')
})
