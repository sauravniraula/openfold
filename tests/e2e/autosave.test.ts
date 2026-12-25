import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Harness } from './harness'

const file = (name: string, text: string) => { const path = join(mkdtempSync(join(tmpdir(), 'canvas-auto-')), name); writeFileSync(path, text); return path }
const type = async (app: Harness, text: string) => { await app.page.locator('section:not([hidden]) .cm-content').click(); await app.page.keyboard.type(text) }
const unsaved = (app: Harness) => app.page.getByLabel('Unsaved changes')

test('documents save themselves soon after a change, without a question', async ({ app, page }) => {
  await app.menu('auto-save')
  const note = file('note.md', 'one'), board = file('plan.board', '')
  await app.openFile(note)
  await type(app, 'two ')
  await expect.poll(() => readFileSync(note, 'utf8')).toContain('two ')
  await expect(unsaved(app)).toHaveCount(0)
  await app.openFile(board)
  await app.tool('Rectangle')
  await app.drag(0, 0, 120, 80)
  await expect.poll(() => readFileSync(board, 'utf8')).toContain('"rect"')
  await expect(unsaved(app)).toHaveCount(0)
  expect(app.saves.every((s) => s.quiet)).toBe(true)

  // Panning and selecting are no changes. Undo is one.
  const n = app.saves.length
  await page.mouse.wheel(0, 200)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1500)
  expect(app.saves).toHaveLength(n)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => readFileSync(board, 'utf8')).not.toContain('"rect"')
})

test('leaving the window saves at once, and so does closing a tab', async ({ app, page }) => {
  await app.menu('auto-save')
  const a = file('a.md', ''), b = file('b.md', '')
  await app.openFile(a)
  await type(app, 'left')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect.poll(() => readFileSync(a, 'utf8'), { timeout: 700 }).toBe('left')
  await app.openFile(b)
  await type(app, 'closed')
  await app.menu('close-tab')
  await expect(page.getByRole('tab')).toHaveCount(1)
  expect(readFileSync(b, 'utf8')).toBe('closed')
  expect(app.prompts).toBe(0)
})

test('a path that is still being drawn is not cut short', async ({ app, page }) => {
  await app.menu('auto-save')
  await app.openFile(file('pen.board', ''))
  await app.tool('Rectangle')
  await app.drag(0, 0, 60, 60)
  await app.tool('Pen')
  const o = await app.origin()
  await page.mouse.click(o.x + 200, o.y + 100)
  await page.mouse.click(o.x + 300, o.y + 200)
  await expect.poll(() => app.saves.length).toBeGreaterThan(0)
  await page.waitForTimeout(300)
  await expect(page.getByTestId('pen-preview')).toBeVisible()
})

test('says once why it cannot save, and leaves the decision to a person', async ({ app, page }) => {
  await app.menu('auto-save')
  const path = file('shared.md', 'theirs'), toast = page.getByText('Auto save stopped')
  await app.openFile(path)
  app.quietError = '“shared.md” was changed by another app.'
  await type(app, 'mine ')
  await expect(toast).toBeVisible()
  await expect(toast).toHaveCount(0, { timeout: 9000 })
  await type(app, 'more ')
  await expect.poll(() => app.saves.length).toBeGreaterThan(1)
  await page.waitForTimeout(300)
  await expect(toast).toHaveCount(0)
  await expect(unsaved(app)).toBeVisible()
  expect(readFileSync(path, 'utf8')).toBe('theirs')
  await app.menu('save')
  await expect(unsaved(app)).toHaveCount(0)
  expect(readFileSync(path, 'utf8')).toContain('mine')
})

test('can be turned off, which is remembered', async ({ app, page }) => {
  expect(await app.call('set_auto_save', { on: true })).toEqual({ auto_save: true })
  await app.menu('auto-save')
  app.tools = []
  await page.reload()
  // A call before the page offers its tools would never be answered.
  await expect.poll(() => app.tools.length).toBeGreaterThan(0)
  expect((await app.call('get_status')).auto_save).toBe(false)
  const path = file('quiet.md', '')
  // The page may not listen for files yet.
  await expect.poll(async () => { await app.openFile(path); return page.getByRole('tab').count() }).toBe(1)
  await type(app, 'x')
  await page.waitForTimeout(1500)
  expect(readFileSync(path, 'utf8')).toBe('')
  await expect(unsaved(app)).toBeVisible()
})
