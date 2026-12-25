import { join } from 'node:path'
import { expect, test, type Harness } from './harness'

const LONG = 'The quick brown fox jumps over the lazy dog'
const words = (id: string, x: number, more: object = {}) => ({ id, type: 'text', x, y: 0, w: 400, h: 27, text: LONG, fontSize: 20, align: 'left', color: '#1f2430', rotation: 0, opacity: 1, ...more })
const select = async (app: Harness, x: number, y = 12) => { const p = await app.at(x, y); await app.page.mouse.click(p.x, p.y) }
const trigger = (app: Harness) => app.page.getByRole('button', { name: /^Font: / })
const search = async (app: Harness, text: string) => { await trigger(app).click(); await app.page.getByRole('combobox', { name: 'Search fonts' }).fill(text) }
const options = (app: Harness) => app.page.getByRole('listbox', { name: 'Fonts' }).getByRole('option')
const option = (app: Harness, name: string) => app.page.getByRole('option', { name, exact: true })
const family = (app: Harness, id: string) => app.page.locator(`[data-element=${id}] text`).getAttribute('font-family')

test('sets text in an installed font, refits it, and undoes that in one step', async ({ app, page }) => {
  await app.openBoard([words('a', 0)])
  await select(app, 20)
  await expect(trigger(app)).toHaveAccessibleName('Font: System default')
  const before = (await app.saveAs()).elements[0]
  await search(app, 'cour')
  // The first result is ready for Enter.
  await expect(options(app)).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(trigger(app)).toHaveAccessibleName('Font: Courier New')
  await expect(trigger(app)).toBeFocused()
  expect(await family(app, 'a')).toMatch(/^'Courier New', /)
  const after = (await app.saveAs()).elements[0]
  expect(after.font).toBe('Courier New')
  expect(after.w).not.toBe(before.w)
  await app.menu('undo')
  expect((await app.saveAs()).elements[0]).toEqual(before)
  await app.menu('redo')
  await trigger(app).click()
  await expect(option(app, 'Courier New')).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('combobox', { name: 'Search fonts' }).fill('system')
  await option(app, 'System default').click()
  expect((await app.saveAs()).elements[0].font).toBeUndefined()
})

test('downloads a Google font when it is picked and puts it into exported files', async ({ app, page }) => {
  await app.openBoard([words('a', 0), words('b', 600, { font: 'Georgia' })])
  await select(app, 20)
  await search(app, 'lobster')
  await expect(options(app)).toHaveText(['Lobster', 'Lobster Two'])
  await option(app, 'Lobster').click()
  await expect(trigger(app)).toHaveAccessibleName('Font: Lobster')
  expect(app.addedFonts.map((f) => [f.family, f.source])).toEqual([['Lobster', 'google']])
  // Measured with the font itself: as wide as the text on screen.
  const wide = await page.locator('[data-element=a] text').evaluate((t: SVGTextElement) => t.getBBox().width)
  const { w } = (await app.saveAs()).elements[0]
  expect(Math.abs(w - 2 - wide)).toBeLessThan(3)
  await page.keyboard.press('Escape')
  for (const format of ['svg', 'html'] as const) {
    const file = (await app.exportAs(format)).toString()
    const faces = file.match(/@font-face\{font-family:'[^']+';font-weight:\d+/g)
    // Only added fonts, and not the bold file without bold text.
    expect(faces, format).toEqual(["@font-face{font-family:'Lobster';font-weight:400"])
  }
})

test('adds font files, removes them again, and says when a font is missing', async ({ app, page }) => {
  await app.openBoard([words('a', 0), words('b', 600, { font: 'Not Here' })])
  await select(app, 620)
  await expect(trigger(app)).toHaveText('Not HereMissing')
  await select(app, 20)
  app.pickedFonts = ['My Hand']
  await trigger(app).click()
  await page.getByRole('button', { name: 'Add font files…' }).click()
  await expect(trigger(app)).toHaveText('My Hand')
  const { w } = (await app.saveAs()).elements[0]
  await trigger(app).click()
  await page.getByRole('button', { name: 'Remove My Hand' }).click()
  await expect(option(app, 'My Hand')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(trigger(app)).toHaveText('My HandMissing')
  // The text keeps its font for when it comes back.
  expect((await app.saveAs()).elements[0]).toMatchObject({ font: 'My Hand', w })
})

test('stays quick with thousands of fonts, and useful without a connection', async ({ app, page }) => {
  await app.openBoard([words('a', 0)])
  await select(app, 20)
  await trigger(app).click()
  await expect(page.getByText('On this computer', { exact: true })).toBeVisible()
  expect(await options(app).count()).toBeLessThan(40)
  await page.getByRole('listbox', { name: 'Fonts' }).evaluate((l) => { l.scrollTop = l.scrollHeight })
  await expect(option(app, 'Family 1499')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Font' })).toHaveCount(0)
  // Escape closed the list only.
  await expect(trigger(app)).toBeFocused()
  app.fontFailure = 'Google Fonts could not be reached.'
  await search(app, 'Family 7')
  await option(app, 'Family 7').click()
  await expect(page.getByText('Google Fonts could not be reached.')).toBeVisible()
  expect((await app.saveAs()).elements[0].font).toBeUndefined()
})

test('offers the same to AI apps', async ({ app }) => {
  await app.newCanvas()
  expect(await app.call('list_fonts', { search: 'geo' })).toEqual({ total: 1, fonts: [{ font: 'Georgia' }], next_offset: null })
  expect(await app.call('list_fonts', { from: 'google', limit: 1 })).toMatchObject({ total: 1503, fonts: [{ font: 'Roboto', category: 'Sans Serif' }], next_offset: 1 })
  const make = (font: string) => app.call('create_elements', { elements: [{ type: 'text', x: 0, y: 0, text: LONG, font }] })
  await expect(make('Lobster')).rejects.toThrow('change_fonts')
  expect(await app.call('change_fonts', { action: 'add_google', font: 'Lobster' })).toEqual({ added: ['Lobster'] })
  await make('lobster')
  expect((await app.call('read_elements', { detail: 'full' })).elements[0].font).toBe('Lobster')
  expect(await app.call('change_fonts', { action: 'add_file', path: join(app.dir, 'Own.ttf') })).toEqual({ added: ['Own'] })
  expect((await app.call('list_fonts')).fonts.slice(0, 2)).toEqual([{ font: 'Lobster', added_from: 'google' }, { font: 'Own', added_from: 'file' }])
  expect(await app.call('change_fonts', { action: 'remove', font: 'own' })).toEqual({ removed: 'Own' })
  await expect(app.call('change_fonts', { action: 'remove', font: 'Georgia' })).rejects.toThrow('was not added')
  await expect(app.call('change_fonts', { action: 'add_file', font: 'x' })).rejects.toThrow('font does not apply')
})
