import type { Locator } from '@playwright/test'
import { APP_NAME, type McpApprovalRequest, type McpStatus } from '../../src/shared/api'
import { expect, test, type Harness } from './harness'

const open = async (app: Harness, status: Partial<McpStatus> = {}) => {
  Object.assign(app.mcp, status)
  await app.menu('mcp-settings')
  const dialog = app.page.getByRole('dialog', { name: 'MCP server' })
  await expect(dialog.getByRole('switch', { name: 'Enable MCP server' })).toBeVisible()
  return dialog
}
/** Records copied text, so the test leaves the real clipboard alone. */
const stubClipboard = (app: Harness, works = true) => app.page.evaluate((ok) => {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { if (!ok) throw new Error('blocked'); (window as unknown as { copied: string }).copied = t } } })
}, works)
const copied = (app: Harness) => app.page.evaluate(() => (window as unknown as { copied: string }).copied)
const request = (more: Partial<McpApprovalRequest> = {}): McpApprovalRequest => ({ id: 1, client: 'Claude Code', redirect: 'http://localhost:5123/callback', site: null, expires: Date.now() + 60_000, ...more })
const ask = (app: Harness) => app.page.getByRole('alertdialog', { name: `Allow this app to use ${APP_NAME}?` })

const block = (dialog: Locator) => dialog.locator('.block code')
const clients = [{ id: 'a', name: '<b>Claude</b>', lastUsed: Date.now() - 3 * 3_600_000 }, { id: 'b', name: 'Cursor', lastUsed: null }]
const TAKEN = 'Port 23847 is already in use. Another program has it. Close that program and try again, or give Openpleat another port.'

test('turning the server on shows how to connect', async ({ app }) => {
  await stubClipboard(app)
  const dialog = await open(app)
  await expect(dialog).toContainText('An app you allow can do everything you can')
  await expect(dialog.getByRole('switch', { name: 'Always running' })).toHaveCount(0)
  await expect(block(dialog)).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Turn on' }).click()
  await expect(dialog).toContainText('Running on this computer')
  await expect(dialog.getByRole('heading', { name: 'Connect your first app' })).toBeVisible()
  await expect(block(dialog)).toHaveText('claude mcp add --scope user \\\n  --transport http \\\n  openpleat http://127.0.0.1:23847/mcp')
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await copied(app)).toBe(`claude mcp add --scope user --transport http ${APP_NAME.toLowerCase()} http://127.0.0.1:23847/mcp`)
  // The browser only opens once the person starts the sign-in, so each app says where.
  await expect(dialog.getByRole('listitem').nth(1)).toHaveText('In Claude Code, run /mcp, pick openpleat and choose Authenticate.')
  // The whole command can be read without scrolling.
  expect(await block(dialog).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: 'Cursor' }).click()
  await expect(dialog.getByRole('listitem').nth(1)).toHaveText('In Cursor, open Customize, then MCPs, and click Sign In on openpleat.')
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect.poll(async () => { try { return JSON.parse(await copied(app)) } catch { return null } }).toEqual({ mcpServers: { [APP_NAME.toLowerCase()]: { url: 'http://127.0.0.1:23847/mcp' } } })
  await dialog.getByRole('button', { name: 'Another app' }).click()
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect.poll(() => copied(app)).toBe('http://127.0.0.1:23847/mcp')
  // The second change does not wait for the first and is not lost.
  await dialog.getByRole('switch', { name: 'Always running' }).click()
  await dialog.getByRole('switch', { name: 'Enable MCP server' }).click()
  await expect(dialog.getByRole('button', { name: 'Turn on' })).toBeVisible()
  expect(app.mcp).toMatchObject({ enabled: false, alwaysOn: true })
  await dialog.getByRole('button', { name: 'Turn on' }).click()
  await expect(dialog.getByRole('switch', { name: 'Always running' })).toBeChecked()
  expect(app.mcp).toMatchObject({ enabled: true, alwaysOn: true })
  await dialog.getByRole('switch', { name: 'Enable MCP server' }).click()
  await expect(block(dialog)).toHaveCount(0)
  // It would still start with the computer, so it can still be switched off.
  await dialog.getByRole('switch', { name: 'Always running' }).click()
  await expect(dialog.getByRole('switch', { name: 'Always running' })).toHaveCount(0)
  expect(app.mcp).toMatchObject({ enabled: false, alwaysOn: false })
  await app.page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('a taken port is explained and can be changed', async ({ app }) => {
  const dialog = await open(app, { enabled: true, error: TAKEN })
  await expect(dialog).toContainText('Not running')
  const alert = dialog.getByRole('alert')
  await expect(alert.locator('strong')).toHaveText('Port 23847 is already in use')
  await expect(alert.locator('p')).toHaveText('Another program has it. Close that program and try again, or give Openpleat another port.')
  await expect(block(dialog)).toHaveCount(0)
  const port = dialog.getByLabel('Use port')
  await expect(port).toHaveValue('23848')
  await port.fill('80')
  await dialog.getByRole('button', { name: 'Change port' }).click()
  expect(app.mcp.url).toContain(':23847/')
  await port.fill('24000')
  app.mcpFailure = 'Port 24000 is already in use.'
  await dialog.getByRole('button', { name: 'Change port' }).click()
  await expect(dialog.getByText('Port 24000 is already in use.')).toBeVisible()
  await expect(port).toHaveValue('24000')
  await dialog.getByRole('button', { name: 'Change port' }).click()
  await expect(block(dialog)).toContainText('http://127.0.0.1:24000/mcp')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
})

test('lists connected apps, follows changes and disconnects', async ({ app }) => {
  const dialog = await open(app, { enabled: true, clients })
  await expect(dialog.getByRole('listitem').filter({ hasText: '<b>Claude</b>' })).toContainText('Used 3 hours ago')
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Cursor' })).toContainText('Not used yet')
  await dialog.getByRole('button', { name: 'Disconnect Cursor' }).click()
  await expect(dialog.getByText('Cursor', { exact: true })).toHaveCount(0)
  await app.emit('mcp-status', { ...app.mcp, clients: [] })
  await expect(dialog.getByRole('heading', { name: 'Connect your first app' })).toBeVisible()
})

test('another app is connected on a page of its own', async ({ app }) => {
  await app.newCanvas()
  await app.tool('Rectangle')
  await app.drag(100, 100, 200, 200)
  const dialog = await open(app, { enabled: true, clients: clients.slice(1) })
  await expect(block(dialog)).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Connect an app' }).click()
  const steps = app.page.getByRole('dialog', { name: 'Connect an app' })
  await expect(block(steps)).toBeVisible()
  // The button that was pressed is gone, and the keyboard must not fall through to the board.
  await app.page.keyboard.press('Delete')
  expect(await app.board()).toHaveLength(1)
  await steps.getByRole('button', { name: 'Back' }).click()
  await expect(dialog.getByRole('button', { name: 'Disconnect Cursor' })).toBeVisible()
  // Once the app is in, the list shows it.
  await dialog.getByRole('button', { name: 'Connect an app' }).click()
  await app.emit('mcp-status', { ...app.mcp, clients })
  await expect(dialog.getByRole('button', { name: 'Disconnect <b>Claude</b>' })).toBeVisible()
})

test('connected apps can be removed while the server is off', async ({ app }) => {
  const dialog = await open(app, { clients })
  await dialog.getByRole('button', { name: 'Disconnect Cursor' }).click()
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Cursor' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Connect an app' })).toHaveCount(0)
  expect(app.mcp.clients).toHaveLength(1)
})

test('a blocked clipboard says so', async ({ app }) => {
  await stubClipboard(app, false)
  const dialog = await open(app, { enabled: true })
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect(dialog.getByText('Could not copy. Select the text instead.')).toBeVisible()
})

test('an app is allowed only by a deliberate click', async ({ app }) => {
  await app.emit('mcp-approval', request())
  const dialog = ask(app), allow = dialog.getByRole('button', { name: 'Allow', exact: true }), refuse = dialog.getByRole('button', { name: 'Don’t allow' })
  await expect(allow).toBeDisabled()
  await expect(refuse).toBeDisabled()
  await app.page.keyboard.press('Enter')
  await app.page.keyboard.press('Escape')
  await expect(dialog.locator('.facts')).toContainText('Claude Code')
  await expect(dialog.locator('.address')).toHaveText('localhost:5123')
  await expect(dialog).toContainText('An app on this computer')
  await expect(dialog).toContainText('It can’t be checked')
  await expect(allow).toBeEnabled()
  // The keyboard starts on the answer that changes nothing.
  await expect(refuse).toBeFocused()
  expect(app.mcpAnswers).toEqual([])
  await allow.click()
  await expect(dialog).toHaveCount(0)
  expect(app.mcpAnswers).toEqual([{ id: 1, allow: true }])
})

test('requests wait in line, expire and can be refused', async ({ app }) => {
  await open(app)
  await app.emit('mcp-approval', request())
  await app.emit('mcp-approval', request())
  await app.emit('mcp-approval', request({ id: 2, client: '<img src=x>', redirect: 'https://example.com:8443/cb', site: 'example.com', expires: Date.now() + 9_000 }))
  const { page } = app, dialog = ask(app)
  await expect(page.getByText('1 more waiting')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Don’t allow' })).toBeEnabled()
  await page.keyboard.press('Escape')
  // What the app calls itself is a fact, never part of the question.
  await expect(dialog.locator('.facts')).toContainText('<img src=x>')
  await expect(dialog.locator('.facts')).toContainText('Described by example.com')
  await expect(dialog.locator('.address')).toHaveText('example.com:8443')
  await expect(dialog).toContainText('A website, not this computer')
  await expect(dialog.locator('.caution')).toContainText('and trust example.com:8443.')
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
  expect(app.mcpAnswers).toEqual([{ id: 1, allow: false }])
  await expect(page.getByRole('dialog', { name: 'MCP server' })).toBeVisible()
})

test('an address that only looks local is called a website', async ({ app }) => {
  await app.emit('mcp-approval', request({ redirect: 'https://127.0.0.1.example.com/cb' }))
  await expect(ask(app)).toContainText('A website, not this computer')
  await expect(ask(app).locator('.address')).toHaveText('127.0.0.1.example.com')
})

test('keys pressed in a dialog leave the board alone', async ({ app }) => {
  await app.newCanvas()
  await app.tool('Rectangle')
  await app.drag(100, 100, 200, 200)
  await app.emit('mcp-approval', request())
  await expect(ask(app)).toBeVisible()
  await app.page.keyboard.press('Delete')
  await app.page.getByRole('button', { name: 'Don’t allow' }).click()
  await expect(ask(app)).toHaveCount(0)
  expect(await app.board()).toHaveLength(1)
})

test('an answer that comes too late is explained', async ({ app }) => {
  await app.emit('mcp-approval', request())
  app.mcpFailure = 'This request has expired. Start again from the app.'
  await app.page.getByRole('button', { name: 'Allow', exact: true }).click()
  const late = app.page.getByRole('alertdialog', { name: 'This request has expired' })
  await expect(late).toContainText('Nothing was allowed')
  await late.getByRole('button', { name: 'Close' }).click()
  await expect(late).toHaveCount(0)
})
