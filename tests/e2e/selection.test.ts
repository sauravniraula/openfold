import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Harness } from './harness'

const rect = (id: string, x: number, y: number, extra: object = {}) => ({
  id, type: 'shape', shape: 'rect', x, y, w: 100, h: 60, rotation: 0, opacity: 1, fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...extra
})
const ELEMENTS = [
  { id: 'f', type: 'frame', name: 'Checkout', x: 0, y: 0, w: 400, h: 300, rotation: 0, opacity: 1, fill: '#ffffff' },
  rect('a', 20, 20, { groupId: 'i' }), rect('b', 140, 20, { groupId: 'i' }), rect('c', 20, 120, { groupId: 'o', name: 'Pay "now"' }), rect('x', 500, 0), rect('k', 700, 0, { locked: true })
]
const GROUPS = [{ id: 'o', name: 'Form' }, { id: 'i', name: 'Names', parentId: 'o' }]

/** Records copied text, so the test leaves the real clipboard alone. */
const stubClipboard = (app: Harness, works = true) => app.page.evaluate((ok) => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { if (!ok) throw new Error('blocked'); (window as unknown as { copied: string }).copied = t } } })
}, works)
const copied = (app: Harness) => app.page.evaluate(() => (window as unknown as { copied?: string }).copied)

async function open(app: Harness) {
  const path = join(app.dir, 'shop.board')
  writeFileSync(path, JSON.stringify({ type: 'canvas-board', version: 1, background: '#f6f7f9', groups: GROUPS, elements: ELEMENTS }))
  await app.openFile(path)
  await expect(app.page.locator('[data-element]').first()).toBeAttached()
  await stubClipboard(app)
  return path
}

test('copies what is selected in words an AI app can look up', async ({ app, page }) => {
  const path = await open(app), choose = () => page.getByRole('menuitem', { name: 'Copy for AI' }).click()
  app.mcp.enabled = true
  // A click selects the whole folder, which counts as one thing.
  await page.locator('[data-element=a]').click({ button: 'right' })
  await choose()
  await expect(page.getByText('Copied. Paste it into a chat with your AI app.')).toBeVisible()
  expect(await copied(app)).toBe(`Selected on the page "Page 1" of the Openpleat board "shop.board" (${path}):
- folder "Form", id o, 3 elements, on frame "Checkout", at 20, 20, 220 x 160
To look at it, use the Openpleat MCP tools: open_document with the path above, then read_elements with these ids.`)
  // The id leads an AI app to the same elements.
  expect((await app.call('read_elements', { ids: ['o'] })).elements.map((e: { id: string }) => e.id)).toEqual(['a', 'b', 'c'])

  // The row of a folder inside it names that folder, and the shortcut takes several things.
  await page.locator('[data-layer=i]').click()
  await page.locator('[data-layer=i]').click({ button: 'right' })
  await choose()
  await expect.poll(() => copied(app)).toContain('- folder "Names", id i, 2 elements, in folder "Form", on frame "Checkout", at 20, 20, 220 x 60\n')
  await app.call('select_elements', { ids: ['c', 'x'] })
  await page.keyboard.press('ControlOrMeta+Shift+c')
  await expect.poll(() => copied(app)).toContain('- rectangle "Pay \\"now\\"", id c, in folder "Form", on frame "Checkout", at 20, 120, 100 x 60\n- rectangle "Rectangle", id x, at 500, 0, 100 x 60\n')
  // Copying changes nothing.
  expect((await app.call('get_status')).documents[0].unsaved).toBe(false)
})

test('says when the copy cannot be used or made', async ({ app, page }) => {
  await open(app)
  // Locked elements too: looking is allowed.
  await page.locator('[data-element=k]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy for AI' }).click()
  await expect(page.getByText('switch on the MCP server')).toBeVisible()
  expect(await copied(app)).toContain('id k,')
  await stubClipboard(app, false)
  await page.keyboard.press('ControlOrMeta+Shift+c')
  await expect(page.getByText('Could not copy. Try again.')).toBeVisible()
})

test('a board without a file is named by its document id, and long selections are cut', async ({ app, page }) => {
  const { id } = await app.call('create_document', { kind: 'board' })
  await expect(page.locator('.canvas')).toBeVisible()
  await stubClipboard(app)
  // Nothing selected, nothing to copy.
  await page.keyboard.press('ControlOrMeta+Shift+c')
  expect(await copied(app)).toBeUndefined()
  const { created } = await app.call('create_elements', { elements: Array.from({ length: 130 }, (_, i) => ({ type: 'ellipse', x: i * 20, y: 0, width: 10, height: 10 })) })
  await app.call('select_elements', { ids: created.map((e: { id: string }) => e.id) })
  await page.keyboard.press('ControlOrMeta+Shift+c')
  await expect.poll(() => copied(app)).toContain('- and 30 more, not listed here')
  const text = (await copied(app))!
  expect(text).toContain('(not saved yet)')
  expect(text).toContain(`read_elements with document "${id}" and these ids`)
  expect(text.match(/^- ellipse/gm)).toHaveLength(100)
})

test('get_status tells what the person means by "this"', async ({ app }) => {
  await open(app)
  expect(await app.call('get_status')).not.toHaveProperty('selection')
  await app.call('select_elements', { ids: ['i', 'x'] })
  const { documents, selection } = await app.call('get_status')
  expect(selection).toEqual({ document: documents[0].id, page: { id: 'page-1', name: 'Page 1' }, count: 2, items: [
    { id: 'i', type: 'folder', name: 'Names', elements: 2, folder: 'Form', frame: 'Checkout', x: 20, y: 20, width: 220, height: 60 },
    { id: 'x', type: 'rectangle', name: 'Rectangle', x: 500, y: 0, width: 100, height: 60 }
  ] })
  // Only for the board in front.
  await app.call('create_document', { kind: 'markdown', text: '# Notes' })
  expect(await app.call('get_status')).not.toHaveProperty('selection')
})
