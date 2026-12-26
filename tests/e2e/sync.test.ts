import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SyncStatus } from '../../src/shared/cloud'
import { expect, test, type Harness } from './harness'

const user = { id: 'u1', name: 'Mira Chen', email: 'mira@example.com', image: null }
const inside: Partial<SyncStatus> = {
  state: 'idle', user, lastSynced: Date.now() - 3 * 60_000,
  workspaces: [{ id: 'a', name: 'Studio', role: 'owner', synced: true, folder: '/Users/mira/Documents/Openpleat/Studio' }, { id: 'b', name: 'Client <b>work</b>', role: 'viewer', synced: false, folder: null }]
}
const button = (app: Harness) => app.page.getByRole('button', { name: /^Sync:/ })
const open = async (app: Harness, status: Partial<SyncStatus> = {}) => {
  await app.startSync(status)
  await button(app).click()
  const dialog = app.page.getByRole('dialog', { name: 'Sync' })
  await expect(dialog).toBeVisible()
  return dialog
}

test('an app without sync has no button for it', async ({ app, page }) => {
  await expect(page.getByRole('button', { name: /^MCP server/ })).toBeVisible()
  await expect(button(app)).toHaveCount(0)
})

test('signing in shows the code to compare and ends in the list of workspaces', async ({ app, page }) => {
  const dialog = await open(app)
  await expect(button(app)).toHaveAccessibleName('Sync: off')
  await expect(dialog.getByRole('heading', { name: 'Keep your workspaces on this computer' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Sign in' }).click()
  await expect(dialog.locator('.device-code')).toHaveText('BCDF-2345')
  await dialog.getByRole('button', { name: 'Open the page again' }).click()
  await expect.poll(() => app.opened).toEqual(['https://app.example.com/device?user_code=BCDF2345'])
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog.getByRole('button', { name: 'Sign in' })).toBeVisible()

  await dialog.getByRole('button', { name: 'Sign in' }).click()
  await expect(dialog.locator('.device-code')).toBeVisible()
  // The dialog can be closed while the browser is in front. The button says what is going on.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(button(app)).toHaveAccessibleName('Sync: waiting for your browser')
  await app.setSync({ code: undefined, link: undefined, ...inside })
  await expect(button(app)).toHaveAccessibleName('Sync: up to date')
  await button(app).click()
  await expect(dialog).toContainText('Last synced 3 minutes ago.')
  await expect(dialog).toContainText('mira@example.com')
  expect(app.syncCalls).toEqual(['signIn', 'cancelSignIn', 'signIn'])
})

test('keeps chosen workspaces on this computer, syncs now and signs out', async ({ app }) => {
  const dialog = await open(app, inside)
  const studio = dialog.getByRole('switch', { name: 'Keep Studio on this computer' }), work = dialog.getByRole('switch', { name: 'Keep Client <b>work</b> on this computer' })
  await expect(studio).toBeChecked()
  await expect(studio).toHaveAccessibleDescription('~/Documents/Openpleat/Studio')
  await expect(work).not.toBeChecked()
  // Two changes at once are both made.
  await work.click()
  await studio.click()
  await expect(work).toBeChecked()
  await expect(work).toHaveAccessibleDescription(/View only\. What you change here is not sent\./)
  await expect(studio).not.toBeChecked()
  await expect(studio).toHaveAccessibleDescription('Not synced any more. The folder is still there.')
  await dialog.getByRole('button', { name: 'Sync now' }).click()
  await expect(dialog).toContainText('Last synced just now.')
  await expect(dialog).toContainText('Your files stay on this computer.')
  await dialog.getByRole('button', { name: 'Sign out' }).click()
  await expect(dialog.getByRole('button', { name: 'Sign in' })).toBeVisible()
  expect(app.syncCalls).toEqual(['setWorkspace b true', 'setWorkspace a false', 'now', 'signOut'])
})

test('says what is wrong in words and by shape', async ({ app }) => {
  const dialog = await open(app, { ...inside, state: 'offline' })
  await expect(dialog).toContainText('Your changes are sent once the connection is back.')
  await expect(button(app)).toHaveAccessibleName('Sync: offline')
  await expect(button(app)).toHaveAttribute('data-state', 'offline')
  await app.setSync({ state: 'error', error: 'The disk is full. Make some room, then try again.' })
  await expect(dialog.getByRole('alert').locator('strong')).toHaveText('The disk is full')
  await expect(button(app)).toHaveAttribute('data-state', 'error')
  // A failed answer is shown too, and what is on screen stays.
  app.syncFailure = 'The server can’t be reached.'
  await dialog.getByRole('button', { name: 'Sync now' }).click()
  await expect(dialog).toContainText('The server can’t be reached.')
  await dialog.getByRole('button', { name: 'Try again' }).click()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(button(app)).toHaveAccessibleName('Sync: up to date')
})

test('opens the copy of a file that was changed in two places', async ({ app, page }) => {
  const dir = join(app.dir, 'Studio'), path = join(dir, 'Plan (Mira’s Mac).md')
  mkdirSync(dir)
  writeFileSync(path, '# Mine')
  const dialog = await open(app, { ...inside, conflicts: [{ path, at: Date.now() - 60 * 60_000 }, { path: join(dir, 'gone.md'), at: Date.now() - 2 * 60 * 60_000 }] })
  await expect(button(app)).toHaveAccessibleName('Sync: up to date, 2 files changed in two places')
  await dialog.getByRole('button', { name: 'Open gone.md' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByRole('button', { name: 'Open Plan (Mira’s Mac).md' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'Plan (Mira’s Mac).md' })).toBeVisible()
})
