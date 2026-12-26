import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const row = (page: Page, name: string) => page.getByRole('treeitem', { name, exact: true })
// A board has a tree of layers as well.
const tree = (page: Page) => page.locator('.workspace').getByRole('tree')
const names = (page: Page) => page.getByRole('treeitem').evaluateAll((all) => all.sort((a, b) => Number((a as HTMLElement).dataset.index) - Number((b as HTMLElement).dataset.index)).map((e) => e.getAttribute('aria-label')))

/** Uses a temporary folder with a few files as the library. */
async function openFolder(app: Harness, page: Page) {
  const root = join(mkdtempSync(join(tmpdir(), 'canvas-work-')), 'Project')
  mkdirSync(join(root, 'docs/deep'), { recursive: true })
  mkdirSync(join(root, 'assets'))
  for (const f of ['note 10.md', 'note 2.md', 'docs/guide.md', 'docs/deep/end.md', 'data.csv']) writeFileSync(join(root, f), `# ${f}\n`)
  writeFileSync(join(root, 'page.html'), '<h1>Page</h1>')
  writeFileSync(join(root, 'plan.board'), '')
  writeFileSync(join(root, 'photo.png'), PNG)
  await app.openLibrary(root)
  await expect(row(page, 'docs')).toBeVisible()
  return root
}
async function dragTo(page: Page, name: string, x: number, y: number, release = true) {
  const b = (await row(page, name).boundingBox())!
  await page.mouse.move(b.x + 60, b.y + 10)
  await page.mouse.down()
  await page.mouse.move(b.x + 70, b.y + 20, { steps: 3 })
  await page.mouse.move(x, y, { steps: 5 })
  if (release) await page.mouse.up()
}
const centre = async (page: Page, name: string) => { const b = (await row(page, name).boundingBox())!; return [b.x + 60, b.y + b.height / 2] as const }

test('shows the library lazily and opens documents from it', async ({ app, page }) => {
  const root = await openFolder(app, page)
  await expect(page.getByRole('heading', { name: 'Project' })).toBeVisible()
  expect(await names(page)).toEqual(['assets', 'docs', 'data.csv', 'note 2.md', 'note 10.md', 'page.html', 'photo.png', 'plan.board'])
  await expect(row(page, 'data.csv')).toHaveClass(/is-unsupported/)
  await expect(row(page, 'note 2.md')).not.toHaveClass(/is-unsupported/)
  // Listed again whenever the window gets the focus, but only what shows.
  expect(new Set(app.listed)).toEqual(new Set([root]))

  await row(page, 'docs').click()
  await row(page, 'deep').click()
  await expect(row(page, 'end.md')).toHaveAttribute('aria-level', '3')
  expect([...new Set(app.listed)]).toEqual([root, join(root, 'docs'), join(root, 'docs/deep')])

  await row(page, 'guide.md').click()
  await expect(page.getByRole('tab', { name: 'guide.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'guide.md')).toHaveAttribute('aria-current', 'true')
  await row(page, 'plan.board').click()
  await expect(page.getByTestId('canvas')).toBeVisible()
  await row(page, 'guide.md').click()
  await row(page, 'data.csv').click()
  await expect(page.getByRole('tab')).toHaveCount(2)
})

test('creates files and folders in place', async ({ app, page }) => {
  const root = await openFolder(app, page)
  await row(page, 'docs').click()
  await page.getByRole('button', { name: 'New file' }).click()
  await page.getByRole('menuitem', { name: 'New Markdown document' }).click()
  const input = page.getByRole('textbox', { name: 'New Markdown document name' })
  await input.fill('guide')
  await input.press('Enter')
  await expect(page.getByRole('alert')).toContainText('already exists')
  await input.fill('ideas')
  await input.press('Enter')
  await expect(page.getByRole('tab', { name: 'ideas.md' })).toBeVisible()
  await expect(row(page, 'ideas.md')).toHaveAttribute('aria-selected', 'true')
  expect(existsSync(join(root, 'docs/ideas.md'))).toBe(true)

  for (const [item, name, file] of [['New canvas', 'board', 'board.board'], ['New HTML document', 'site.htm', 'site.htm'], ['New folder', 'v1.2', 'v1.2']]) {
    await row(page, 'assets').click({ button: 'right' })
    await page.getByRole('menuitem', { name: item }).click()
    await page.getByRole('textbox', { name: `${item} name` }).fill(name)
    await page.keyboard.press('Enter')
    await expect(row(page, file)).toBeVisible()
    expect(existsSync(join(root, 'assets', file))).toBe(true)
  }
  // Escape leaves nothing behind.
  await page.getByRole('button', { name: 'New folder' }).click()
  await page.keyboard.type('nope')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('textbox', { name: 'New folder name' })).toHaveCount(0)
  await expect(tree(page)).toBeFocused()
  expect(existsSync(join(root, 'assets/v1.2/nope'))).toBe(false)
})

test('open tabs follow renames and moves, and save to the new place', async ({ app, page }) => {
  const root = await openFolder(app, page)
  await row(page, 'docs').click()
  await row(page, 'guide.md').click()
  await page.locator('.cm-content').click()
  await page.keyboard.type('unsaved ')
  await expect(page.getByLabel('Unsaved changes')).toBeVisible()

  await row(page, 'guide.md').click()
  await page.keyboard.press('F2')
  const input = page.getByRole('textbox', { name: 'New name for guide.md' })
  // Only the stem is selected, so typing keeps the ending.
  await expect(input).toBeFocused()
  await page.keyboard.type('Manual')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { name: 'Manual.md' })).toBeVisible()
  await expect(tree(page)).toBeFocused()

  // The folder around it moves too.
  await dragTo(page, 'docs', ...(await centre(page, 'assets')))
  await expect.poll(() => existsSync(join(root, 'assets/docs/Manual.md'))).toBe(true)
  await expect(row(page, 'docs')).toHaveAttribute('aria-level', '2')
  await expect(row(page, 'Manual.md')).toHaveAttribute('aria-level', '3')
  await app.menu('save')
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)
  expect(readFileSync(join(root, 'assets/docs/Manual.md'), 'utf8')).toContain('unsaved')
  expect(existsSync(join(root, 'docs'))).toBe(false)
  // Still the same tab.
  await row(page, 'Manual.md').click()
  await expect(page.getByRole('tab')).toHaveCount(1)
})

test('drags files between folders, and refuses what makes no sense', async ({ app, page }) => {
  const root = await openFolder(app, page)
  // Resting on a closed folder opens it.
  await dragTo(page, 'note 2.md', ...(await centre(page, 'docs')), false)
  await expect(row(page, 'docs')).toHaveClass(/is-drop-target/)
  await expect(row(page, 'deep')).toBeVisible()
  await page.mouse.move(...(await centre(page, 'deep')))
  await page.mouse.up()
  await expect.poll(() => existsSync(join(root, 'docs/deep/note 2.md'))).toBe(true)
  // A drag does not open the file.
  await expect(page.getByRole('tab')).toHaveCount(0)

  await dragTo(page, 'docs', ...(await centre(page, 'deep')))
  expect(existsSync(join(root, 'docs/deep'))).toBe(true)

  await dragTo(page, 'note 10.md', ...(await centre(page, 'docs')), false)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  expect(existsSync(join(root, 'note 10.md'))).toBe(true)

  // Empty space is the folder itself.
  const box = (await tree(page).boundingBox())!
  await dragTo(page, 'note 2.md', box.x + 80, box.y + box.height - 20)
  await expect.poll(() => existsSync(join(root, 'note 2.md'))).toBe(true)

  writeFileSync(join(root, 'docs/note 2.md'), 'other')
  await dragTo(page, 'note 2.md', ...(await centre(page, 'docs')))
  await expect(page.getByRole('status')).toContainText('already exists')
  expect(readFileSync(join(root, 'docs/note 2.md'), 'utf8')).toBe('other')
})

test('dragging onto a canvas embeds documents and images', async ({ app, page }) => {
  await openFolder(app, page)
  await row(page, 'plan.board').click()
  const canvas = (await page.getByTestId('canvas').boundingBox())!
  await dragTo(page, 'note 2.md', canvas.x + 80, canvas.y + 80)
  await expect(page.locator('[data-element] .markdown-body')).toContainText('note 2.md')
  await dragTo(page, 'photo.png', canvas.x + 300, canvas.y + 500)
  await expect(page.locator('[data-element]')).toHaveCount(2)
  await dragTo(page, 'page.html', canvas.x + 200, canvas.y + 200)
  await expect(page.locator('[data-element]')).toHaveCount(3)
  // The pointer passes over the page that was just added.
  await dragTo(page, 'note 10.md', canvas.x + 240, canvas.y + 300)
  await expect(page.locator('[data-element]')).toHaveCount(4)
  await dragTo(page, 'data.csv', canvas.x + 100, canvas.y + 100)
  await expect(page.locator('[data-element]')).toHaveCount(4)
  // The same without a pointer.
  await row(page, 'photo.png').click()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Add to canvas' }).click()
  await expect(page.locator('[data-element]')).toHaveCount(5)
  await expect(page.getByRole('tab')).toHaveCount(1)
})

test('trash asks first and keeps unsaved edits', async ({ app, page }) => {
  const root = await openFolder(app, page)
  await row(page, 'note 2.md').click()
  await row(page, 'docs').click()
  await row(page, 'guide.md').click()
  await page.locator('.cm-content:visible').click()
  await page.keyboard.type('precious ')
  await row(page, 'docs').click({ button: 'right' })
  app.trashAnswer = false
  await page.getByRole('menuitem', { name: 'Move to trash' }).click()
  await expect.poll(() => app.trashPrompts).toEqual([{ name: 'docs', unsaved: true }])
  await expect(row(page, 'docs')).toBeVisible()

  app.trashAnswer = true
  await row(page, 'docs').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move to trash' }).click()
  await expect(row(page, 'docs')).toHaveCount(0)
  await expect(row(page, 'guide.md')).toHaveCount(0)
  expect(existsSync(join(app.trashDir, 'docs/guide.md'))).toBe(true)
  // The edits are still there, and saving puts them back in the library.
  await expect(page.getByRole('tab', { name: 'guide.md' })).toBeVisible()
  await expect(page.getByLabel('Unsaved changes')).toBeVisible()
  await app.menu('save')
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)
  expect(readFileSync(join(root, 'guide.md'), 'utf8')).toContain('precious')
  expect(existsSync(join(root, 'docs'))).toBe(false)

  // A tab without edits goes with its file.
  await row(page, 'note 2.md').click()
  await page.keyboard.press('ControlOrMeta+Backspace')
  await expect(page.getByRole('tab', { name: 'note 2.md' })).toHaveCount(0)
  expect(app.trashPrompts.at(-1)).toEqual({ name: 'note 2.md', unsaved: false })
})

test('works from the keyboard without touching the canvas', async ({ app, page }) => {
  const root = await openFolder(app, page)
  await row(page, 'plan.board').click()
  await app.tool('Rectangle')
  await app.drag(300, 100, 400, 200)
  await expect(page.locator('[data-element]')).toHaveCount(1)
  app.trashAnswer = false

  await tree(page).focus()
  const active = () => tree(page).evaluate((t) => document.getElementById(t.getAttribute('aria-activedescendant')!)?.getAttribute('aria-label'))
  await page.keyboard.press('Home')
  expect(await active()).toBe('assets')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await expect(row(page, 'docs')).toHaveAttribute('aria-expanded', 'true')
  await expect(row(page, 'deep')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  expect(await active()).toBe('deep')
  await page.keyboard.press('ArrowLeft')
  expect(await active()).toBe('docs')
  await page.keyboard.press('ArrowLeft')
  await expect(row(page, 'docs')).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.type('note 1')
  expect(await active()).toBe('note 10.md')
  await page.keyboard.press('Delete')
  await expect.poll(() => app.trashPrompts.length).toBe(1)

  // Cut and paste moves without a pointer.
  await page.keyboard.press('ControlOrMeta+x')
  await expect(row(page, 'note 10.md')).toHaveClass(/is-cut/)
  await page.keyboard.press('Home')
  await page.keyboard.press('ControlOrMeta+v')
  await expect.poll(() => existsSync(join(root, 'assets/note 10.md'))).toBe(true)
  await expect(row(page, 'note 10.md')).toHaveAttribute('aria-level', '2')

  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menuitem', { name: 'Open', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(tree(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { name: 'note 10.md' })).toBeVisible()

  // None of those keys moved, deleted or duplicated the rectangle.
  await row(page, 'plan.board').click()
  await app.menu('save')
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)
  const [r, ...rest] = JSON.parse(readFileSync(join(root, 'plan.board'), 'utf8')).elements
  expect(rest).toEqual([])
  expect(r).toMatchObject({ w: 100, h: 100 })
})

test('follows changes made outside the app and survives losing the library', async ({ app, page }) => {
  const root = await openFolder(app, page)
  await row(page, 'docs').click()
  await expect(row(page, 'guide.md')).toBeVisible()
  writeFileSync(join(root, 'docs/new.md'), '')
  rmSync(join(root, 'docs/guide.md'))
  await app.emit('workspace-change', [join(root, 'docs')])
  await expect(row(page, 'new.md')).toBeVisible()
  await expect(row(page, 'guide.md')).toHaveCount(0)

  // A name being typed is not disturbed.
  await row(page, 'page.html').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await page.keyboard.type('half')
  writeFileSync(join(root, 'a first file.md'), '')
  await app.emit('workspace-change', [root])
  await expect(row(page, 'a first file.md')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'New name for page.html' })).toHaveValue('half.html')
  await expect(page.getByRole('textbox', { name: 'New name for page.html' })).toBeFocused()
  await page.keyboard.press('Escape')

  rmSync(join(root, 'docs'), { recursive: true })
  await app.emit('workspace-change', [root, join(root, 'docs')])
  await expect(row(page, 'docs')).toHaveCount(0)
  rmSync(root, { recursive: true })
  await app.emit('workspace-change', [root])
  await expect(page.getByRole('alert')).toContainText('can’t be shown')
  // The folder is made again.
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('Nothing here yet')).toBeVisible()
})

test('open tabs show what the sync changed, unless they have unsaved edits', async ({ app, page }) => {
  const root = await openFolder(app, page), note = join(root, 'note 2.md'), other = join(root, 'note 10.md'), plan = join(root, 'plan.board')
  const text = page.locator('.cm-content'), tab = (name: string) => page.getByRole('tab', { name })
  const el = (id: string, x: number) => ({ id, type: 'shape', shape: 'rect', x, y: 100, w: 120, h: 80, rotation: 0, opacity: 1, fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center' })
  await row(page, 'note 2.md').click()
  await expect(text).toContainText('note 2.md')
  await row(page, 'plan.board').click()
  await expect(page.getByTestId('canvas')).toBeVisible()
  writeFileSync(note, '# From the cloud\n')
  writeFileSync(plan, JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements: [el('a', 100)] }))
  await app.emit('workspace-change', [root])
  await expect(page.locator('[data-element="a"]')).toHaveCount(1)
  // It stays in front, and nothing is unsaved.
  await expect(tab('plan.board')).toHaveAttribute('aria-selected', 'true')
  await tab('note 2.md').click()
  await expect(text).toContainText('From the cloud')

  await page.evaluate(() => localStorage.setItem('auto-save', 'off'))
  await page.reload()
  await row(page, 'note 10.md').click()
  await text.click()
  await page.keyboard.type('mine ')
  writeFileSync(other, '# Theirs\n')
  await app.emit('workspace-change', [root])
  await page.waitForTimeout(300)
  await expect(text).toContainText('mine')
  await expect(text).not.toContainText('Theirs')
})

test('remembers what was expanded and whether it was hidden', async ({ app, page }) => {
  await openFolder(app, page)
  await row(page, 'docs').click()
  await row(page, 'deep').click()
  await expect(row(page, 'end.md')).toBeVisible()
  await page.reload()
  await expect(row(page, 'end.md')).toBeVisible()
  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  await expect(tree(page)).toHaveCount(0)
  const before = app.listed.length
  await page.reload()
  await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible()
  // The page listens for menu commands once it has asked for the files.
  await expect.poll(() => app.listed.length).toBeGreaterThan(before)
  await app.emit('command', 'toggle-sidebar')
  await expect(row(page, 'end.md')).toBeVisible()

  // Also when it is shown before the library is open.
  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  await page.reload()
  await page.getByRole('button', { name: 'Show sidebar' }).click()
  await expect(row(page, 'end.md')).toBeVisible()
})

test('moves to another folder and back, with or without the files', async ({ app, page }) => {
  const root = await openFolder(app, page), other = join(app.dir, 'Synced')
  const menu = async (name: string) => { await page.getByRole('button', { name: 'Library actions' }).click(); await page.getByRole('menuitem', { name }).click() }
  await row(page, 'docs').click()
  await row(page, 'deep').click()
  await row(page, 'end.md').click()
  await expect(page.getByRole('tab', { name: 'end.md' })).toBeVisible()

  // Cancelled: nothing changes.
  await menu('Change folder…')
  await expect(row(page, 'end.md')).toBeVisible()
  await page.getByRole('button', { name: 'Library actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Use default folder' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // With the files: what was unfolded stays so, and the open tab saves to the new place.
  app.nextLibrary = { path: other, move: true }
  await menu('Change folder…')
  await expect(tree(page)).toHaveAccessibleName('Synced')
  await expect(row(page, 'end.md')).toBeVisible()
  await page.locator('section:not([hidden]) .cm-content').click()
  await page.keyboard.type('moved ')
  await app.menu('save')
  await expect.poll(() => readFileSync(join(other, 'docs/deep/end.md'), 'utf8')).toContain('moved')
  expect(existsSync(join(root, 'docs'))).toBe(false)
  await page.reload()
  await expect(row(page, 'end.md')).toBeVisible()

  // Back without them.
  app.nextLibrary = { path: '', move: false }
  await menu('Use default folder')
  await expect(page.getByText('Nothing here yet')).toBeVisible()
  expect(existsSync(join(other, 'docs/deep/end.md'))).toBe(true)

  // From the File menu, and refused where it would replace something.
  writeFileSync(join(root, 'docs'), '')
  await app.emit('workspace-change', [root])
  await expect(row(page, 'docs')).toBeVisible()
  app.nextLibrary = { path: other, move: true }
  await app.menu('change-library')
  await expect(page.getByText('nothing was moved')).toBeVisible()
  await expect(row(page, 'docs')).toBeVisible()

  // AI apps can do it too.
  expect(await app.call('set_library', { path: join(app.dir, 'By agent'), move_files: true })).toMatchObject({ library: { name: 'By agent', isDefault: false } })
  await expect(row(page, 'docs')).toBeVisible()
  expect((await app.call('get_status')).library.name).toBe('By agent')
})

test('new documents are files in the selected folder at once', async ({ app, page }) => {
  const root = await openFolder(app, page)
  await app.menu('new-markdown')
  await expect(page.getByRole('tab', { name: 'Untitled note.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'Untitled note.md')).toHaveAttribute('aria-selected', 'true')
  expect(readFileSync(join(root, 'Untitled note.md'), 'utf8')).toContain('Start writing.')
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)

  // In the folder that is selected, and beside a file that is.
  await row(page, 'docs').click()
  await page.getByRole('button', { name: 'New document' }).click()
  await page.getByRole('menuitem', { name: 'New HTML document' }).click()
  await expect(row(page, 'Untitled page.html')).toHaveAttribute('aria-level', '2')
  await app.menu('new-html')
  await expect(row(page, 'Untitled page 2.html')).toHaveAttribute('aria-level', '2')
  await app.menu('new-canvas')
  await expect(row(page, 'Untitled canvas.board')).toHaveAttribute('aria-level', '2')

  // Saving asks nothing.
  await app.tool('Rectangle')
  await app.drag(200, 100, 300, 200)
  await expect(page.getByLabel('Unsaved changes')).toBeVisible()
  await app.menu('save')
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)
  expect(JSON.parse(readFileSync(join(root, 'docs/Untitled canvas.board'), 'utf8')).elements).toHaveLength(1)

  // A click on the empty part goes back to the top.
  const box = (await tree(page).boundingBox())!
  await page.mouse.click(box.x + 80, box.y + box.height - 20)
  await expect(page.locator('.workspace [aria-selected=true]')).toHaveCount(0)
  await app.menu('new-html')
  await expect.poll(() => existsSync(join(root, 'Untitled page.html'))).toBe(true)
})

test('a document without a file is saved in the library, and Save As asks for a place', async ({ app, page }) => {
  const root = await openFolder(app, page)
  writeFileSync(join(root, 'Untitled note.md'), 'mine')
  await app.call('create_document', { kind: 'markdown', text: 'From an AI app' })
  await app.menu('save')
  await expect(page.getByRole('tab', { name: 'Untitled note 2.md' })).toBeVisible()
  expect(readFileSync(join(root, 'Untitled note 2.md'), 'utf8')).toBe('From an AI app')
  expect(readFileSync(join(root, 'Untitled note.md'), 'utf8')).toBe('mine')

  app.savePath = join(app.dir, 'elsewhere.md')
  await app.menu('save-as')
  await expect(page.getByRole('tab', { name: 'elsewhere.md' })).toBeVisible()
  expect(readFileSync(app.savePath, 'utf8')).toBe('From an AI app')
})

test('says why there is no library, and work goes on', async ({ app, page }) => {
  await page.getByRole('button', { name: 'Show sidebar' }).click()
  await expect(page.getByRole('alert')).toContainText('This test has no library.')
  await app.menu('new-markdown')
  await expect(page.getByRole('tab', { name: 'Untitled note' })).toBeVisible()
  app.library = join(app.dir, 'Openpleat')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('Nothing here yet')).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Untitled note' })).toBeVisible()
})

test('stays fast with thousands of files', async ({ app, page }) => {
  const root = await openFolder(app, page)
  for (let i = 0; i < 5000; i++) writeFileSync(join(root, 'assets', `file ${i}.md`), '')
  await row(page, 'assets').click()
  await expect(row(page, 'file 0.md')).toBeVisible()
  expect(await page.getByRole('treeitem').count()).toBeLessThan(80)
  await expect(row(page, 'file 1.md')).toHaveAttribute('aria-setsize', '5000')
  await page.keyboard.press('End')
  await expect(row(page, 'plan.board')).toBeInViewport()
  await page.keyboard.type('file 42')
  await expect(row(page, 'file 42.md')).toBeInViewport()
  // Scrolling away keeps the focus and the current row.
  await tree(page).hover()
  await page.mouse.wheel(0, 60_000)
  await expect(row(page, 'file 42.md')).not.toBeInViewport()
  await expect(tree(page)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(row(page, 'file 43.md')).toBeInViewport()
})

test('says when a slow folder is still loading', async ({ app, page }) => {
  app.listDelay = 1200
  const root = mkdtempSync(join(tmpdir(), 'canvas-work-'))
  mkdirSync(join(root, 'slow'))
  await app.openLibrary(root)
  await expect(page.getByText('Loading…')).toBeVisible()
  await expect(tree(page)).toHaveAttribute('aria-busy', 'true')
  await row(page, 'slow').click()
  await expect(row(page, 'slow')).toHaveAttribute('aria-busy', 'true')
  await expect(row(page, 'slow')).not.toHaveAttribute('aria-busy', 'true')
  await expect(tree(page)).toHaveAttribute('aria-busy', 'false')
})
