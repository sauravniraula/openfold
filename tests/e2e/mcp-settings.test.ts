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

test('turning the server on shows how to connect', async ({ app }) => {
  await stubClipboard(app)
  const dialog = await open(app)
  await expect(dialog.getByRole('switch', { name: 'Always running' })).toBeDisabled()
  await expect(dialog.getByText('Connect an app')).toHaveCount(0)
  await dialog.getByRole('switch', { name: 'Enable MCP server' }).check()
  await expect(dialog.getByText('http://127.0.0.1:23847/mcp', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Copy URL' }).click()
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await copied(app)).toBe('http://127.0.0.1:23847/mcp')
  await dialog.getByRole('button', { name: 'Copy command' }).click()
  await expect.poll(() => copied(app)).toBe(`claude mcp add --transport http ${APP_NAME.toLowerCase()} http://127.0.0.1:23847/mcp`)
  await dialog.getByRole('switch', { name: 'Always running' }).check()
  expect(app.mcp).toMatchObject({ enabled: true, alwaysOn: true })
  await dialog.getByRole('switch', { name: 'Enable MCP server' }).uncheck()
  await expect(dialog.getByText('Connect an app')).toHaveCount(0)
  await expect(dialog.getByRole('switch', { name: 'Always running' })).toBeEnabled()
  await app.page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('a taken port is explained and can be changed', async ({ app }) => {
  const dialog = await open(app, { enabled: true, error: 'Another program is using port 23847. Close it or choose another port.' })
  await expect(dialog.getByRole('alert')).toContainText('not running. Another program is using port 23847')
  await expect(dialog.getByRole('button', { name: 'Copy URL' })).toHaveCount(0)
  await dialog.getByLabel('Use another port').fill('80')
  await dialog.getByRole('button', { name: 'Change port' }).click()
  expect(app.mcp.url).toContain(':23847/')
  await dialog.getByLabel('Use another port').fill('24000')
  app.mcpFailure = 'Another program is using port 24000.'
  await dialog.getByRole('button', { name: 'Change port' }).click()
  await expect(dialog.getByText('Another program is using port 24000.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Change port' }).click()
  await expect(dialog.getByText('http://127.0.0.1:24000/mcp', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
})

test('lists connected apps, follows changes and disconnects', async ({ app }) => {
  const dialog = await open(app, { enabled: true, clients: [{ id: 'a', name: '<b>Claude</b>', lastUsed: Date.now() - 3 * 3_600_000 }, { id: 'b', name: 'Cursor', lastUsed: null }] })
  await expect(dialog.getByRole('listitem').filter({ hasText: '<b>Claude</b>' })).toContainText('Used 3 hours ago')
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Cursor' })).toContainText('Not used yet')
  await dialog.getByRole('button', { name: 'Disconnect Cursor' }).click()
  await expect(dialog.getByText('Cursor', { exact: true })).toHaveCount(0)
  await app.emit('mcp-status', { ...app.mcp, clients: [] })
  await expect(dialog.getByText('No apps are connected.')).toBeVisible()
})

test('a blocked clipboard says so', async ({ app }) => {
  await stubClipboard(app, false)
  const dialog = await open(app, { enabled: true })
  await dialog.getByRole('button', { name: 'Copy URL' }).click()
  await expect(dialog.getByText('Could not copy. Select the text instead')).toBeVisible()
})

test('an app is allowed only by a deliberate click', async ({ app }) => {
  await app.emit('mcp-approval', request())
  const dialog = app.page.getByRole('dialog', { name: 'Allow “Claude Code” to use ' + APP_NAME + '?' })
  const allow = dialog.getByRole('button', { name: 'Allow', exact: true })
  await expect(allow).toBeDisabled()
  await app.page.keyboard.press('Enter')
  await app.page.keyboard.press('Escape')
  await expect(dialog).toContainText('http://localhost:5123/callback')
  await expect(dialog).toContainText('cannot be checked')
  await expect(allow).toBeEnabled()
  await expect(allow).not.toBeFocused()
  await app.page.keyboard.press('Enter')
  expect(app.mcpAnswers).toEqual([])
  await allow.click()
  await expect(dialog).toHaveCount(0)
  expect(app.mcpAnswers).toEqual([{ id: 1, allow: true }])
})

test('requests wait in line, expire and can be refused', async ({ app }) => {
  await open(app)
  await app.emit('mcp-approval', request())
  await app.emit('mcp-approval', request())
  await app.emit('mcp-approval', request({ id: 2, client: '<img src=x>', redirect: 'https://example.com/cb', site: 'example.com', expires: Date.now() + 9_000 }))
  const { page } = app
  await expect(page.getByText('1 more waiting')).toBeVisible()
  await page.getByRole('button', { name: 'Don’t allow' }).click()
  const second = page.getByRole('dialog', { name: 'Allow “<img src=x>” to use ' + APP_NAME + '?' })
  await expect(second.locator('.mcp-redirect strong')).toHaveText('example.com')
  await expect(second.locator('.mcp-site')).toHaveText('example.com')
  await expect(second).toHaveCount(0, { timeout: 15_000 })
  expect(app.mcpAnswers).toEqual([{ id: 1, allow: false }])
  await expect(page.getByRole('dialog', { name: 'MCP server' })).toBeVisible()
})

test('keys pressed in a dialog leave the board alone', async ({ app }) => {
  await app.newCanvas()
  await app.tool('Rectangle')
  await app.drag(100, 100, 200, 200)
  await app.emit('mcp-approval', request())
  await expect(app.page.getByRole('dialog')).toBeVisible()
  await app.page.keyboard.press('Delete')
  await app.page.getByRole('button', { name: 'Don’t allow' }).click()
  await expect(app.page.getByRole('dialog')).toHaveCount(0)
  expect(await app.board()).toHaveLength(1)
})

test('an answer that comes too late is explained', async ({ app }) => {
  await app.emit('mcp-approval', request())
  app.mcpFailure = 'This request has expired. Start again from the app.'
  await app.page.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(app.page.getByRole('alert')).toContainText('This request has expired')
  await app.page.getByRole('button', { name: 'Close' }).click()
  await expect(app.page.getByRole('dialog')).toHaveCount(0)
})
