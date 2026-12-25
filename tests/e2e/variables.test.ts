import type { Locator } from '@playwright/test'
import { expect, test, type Harness } from './harness'

const rect = (id: string, x: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y: 20, w: 80, h: 60, rotation: 0, opacity: 1, fill: '#111111', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center', ...more })
const words = (id: string, x: number, more: object = {}) => ({ id, type: 'text', x, y: 200, w: 200, h: 27, text: 'Good night', fontSize: 20, align: 'left', color: '#111111', rotation: 0, opacity: 1, ...more })
const NAMED = {
  colors: [{ id: 'ink', name: 'Text / Ink', light: '#0b2b33', dark: '#fff7ec' }, { id: 'paper', name: 'Surface / Paper', light: '#fff7ec' }, { id: 'plain', name: 'Plain', light: '#e8442a' }],
  sizes: [{ id: 'small', name: 'Space / Small', value: 8 }, { id: 'card', name: 'Radius / Card', value: 14 }],
  fonts: [{ id: 'head', name: 'Heading', font: 'Georgia' }]
}
const props = (app: Harness) => app.page.getByRole('complementary', { name: 'Properties' })
const editor = (app: Harness) => app.page.getByRole('dialog', { name: 'Variables', exact: true })
const row = (app: Harness, name: string) => editor(app).getByRole('group', { name, exact: true })
const open = async (app: Harness, kind: 'Colors' | 'Sizes' | 'Fonts') => { await props(app).getByRole('button', { name: new RegExp(`^${kind}, `) }).click(); await expect(editor(app)).toBeVisible() }
const click = async (app: Harness, x: number, y = 50) => { const p = await app.at(x, y); await app.page.mouse.click(p.x, p.y) }
const board = async (app: Harness) => { const f = await app.saveAs(); return { ...f, by: Object.fromEntries(f.elements.map((e: { id: string }) => [e.id, e])) } }
const type = async (field: Locator, text: string) => { await field.fill(text); await field.press('Enter') }

test('variables are listed by group, searched, and changed for everything that follows them', async ({ app, page }) => {
  await app.openBoard([rect('a', 0, { fill: '#0b2b33', refs: { fill: 'ink', radius: 'card' }, radius: 14 }), rect('b', 200, { radius: 14, refs: { radius: 'card' } }), rect('c', 400, { radius: 14 })], [], NAMED)
  await expect(props(app).getByRole('button', { name: 'Colors, 3' })).toBeVisible()
  await open(app, 'Colors')
  await expect(editor(app)).toBeFocused()
  // What has no group is first, and has no heading.
  await expect(editor(app).locator('.variable-body h3')).toHaveText(['Text', 'Surface'])
  expect(await editor(app).locator('.variable-row[role=group]').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')))).toEqual(['Plain', 'Text / Ink', 'Surface / Paper'])
  await expect(row(app, 'Text / Ink').locator('.uses .muted')).toHaveText('1')
  await editor(app).getByRole('button', { name: 'Surface', exact: true }).click()
  await expect(editor(app).locator('.variable-row[role=group]')).toHaveCount(1)
  // A search goes through every group.
  await editor(app).getByLabel('Search variables').fill('ink')
  await expect(row(app, 'Text / Ink')).toBeVisible()
  await expect(editor(app).locator('.variable-row[role=group]')).toHaveCount(1)
  await editor(app).getByLabel('Search variables').fill('nothing')
  await expect(editor(app)).toContainText('No color with that name.')
  await page.keyboard.press('Escape')
  await expect(editor(app).getByLabel('Search variables')).toHaveValue('')

  await editor(app).getByRole('button', { name: /^Sizes/ }).click()
  await expect(row(app, 'Radius / Card').locator('.uses .muted')).toHaveText('2')
  await type(row(app, 'Radius / Card').getByLabel('Card size'), '20')
  expect(await board(app)).toMatchObject({ sizes: [{ id: 'small', value: 8 }, { id: 'card', value: 20 }], by: { a: { radius: 20, refs: { radius: 'card' } }, b: { radius: 20 }, c: { radius: 14 } } })
  // The focus stays in the editor, where undo is for the board.
  await expect(editor(app)).toBeFocused()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(row(app, 'Radius / Card').getByLabel('Card size')).toHaveValue('14')
  expect((await board(app)).by).toMatchObject({ a: { radius: 14 }, b: { radius: 14, refs: { radius: 'card' } } })
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(row(app, 'Radius / Card').getByLabel('Card size')).toHaveValue('20')
  await row(app, 'Radius / Card').getByLabel('Card size').press('ArrowUp')
  expect((await board(app)).by.a.radius).toBe(21)
  // Nonsense changes nothing, and nothing is below zero.
  await type(row(app, 'Radius / Card').getByLabel('Card size'), 'wide')
  await expect(row(app, 'Radius / Card').getByLabel('Card size')).toHaveValue('21')
  await type(row(app, 'Radius / Card').getByLabel('Card size'), '-5')
  await expect(row(app, 'Radius / Card').getByLabel('Card size')).toHaveValue('0')
})

test('a color has a value for dark frames, and a drag in the picker is one step', async ({ app, page }) => {
  const night = { id: 'f', type: 'frame', x: 0, y: 0, w: 200, h: 200, rotation: 0, opacity: 1, fill: '#ffffff', theme: 'dark' }
  await app.openBoard([night, rect('a', 20, { fill: '#e8442a', refs: { fill: 'plain' } }), rect('b', 300, { fill: '#e8442a', refs: { fill: 'plain' } })], [], NAMED)
  const fill = (id: string) => page.locator(`[data-element=${id}] svg [fill]:not([fill=none])`).first().getAttribute('fill')
  await open(app, 'Colors')
  const plain = row(app, 'Plain')
  await plain.getByRole('button', { name: /^Plain dark color/ }).click()
  const hex = page.getByRole('textbox', { name: 'Plain dark hex' })
  await expect(hex).toBeVisible()
  // The picker is beside the editor and all of it can be reached.
  const box = (await page.getByRole('dialog', { name: 'Plain dark color' }).boundingBox())!, own = (await editor(app).boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(own.x)
  await type(hex, '#ffd9d6')
  expect([await fill('a'), await fill('b')]).toEqual(['#ffd9d6', '#e8442a'])
  await page.getByRole('button', { name: 'Plain dark none' }).click()
  expect(await fill('a')).toBe('#e8442a')
  // Escape closes one thing at a time.
  await page.keyboard.press('Escape')
  await expect(hex).toBeHidden()
  await expect(editor(app)).toBeVisible()
  expect((await board(app)).colors[2]).toEqual({ id: 'plain', name: 'Plain', light: '#e8442a' })

  await plain.getByRole('button', { name: /^Plain light color/ }).click()
  const custom = page.getByLabel('Plain light custom')
  if (await custom.count()) {
    await custom.evaluate((el: HTMLInputElement) => { for (const v of ['#101010', '#202020', '#303030']) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) } })
    expect([await fill('a'), await fill('b')]).toEqual(['#303030', '#303030'])
    await app.menu('undo')
    expect([await fill('a'), await fill('b')]).toEqual(['#e8442a', '#e8442a'])
  }
})

test('variables are added, named, moved to a group and removed', async ({ app, page }) => {
  await app.openBoard([rect('a', 0), words('t', 0)])
  await open(app, 'Sizes')
  await editor(app).getByRole('button', { name: 'New size' }).last().click()
  const name = editor(app).getByLabel('Variable name')
  await expect(name).toBeFocused()
  await type(name, 'Space / Small')
  await expect(row(app, 'Space / Small').getByLabel('Small size')).toHaveValue('8')
  await expect(editor(app)).toBeFocused()
  // A taken name gets a number.
  await editor(app).getByRole('button', { name: 'New size' }).click()
  await type(name, 'space / small')
  await expect(row(app, 'space / small 2')).toBeVisible()
  await row(app, 'space / small 2').getByRole('button', { name: 'Rename small 2' }).dblclick()
  await expect(name).toHaveValue('small 2')
  await type(name, 'Radius / Card')
  // Without a slash it stays in its group, and with one in front it leaves it.
  await row(app, 'Radius / Card').getByRole('button', { name: 'Rename Card' }).press('Enter')
  await type(name, 'Sheet')
  await expect(row(app, 'Radius / Sheet')).toBeVisible()
  await row(app, 'Radius / Sheet').getByRole('button', { name: 'Rename Sheet' }).dblclick()
  await type(name, '/ Sheet')
  await expect(row(app, 'Sheet')).toBeVisible()
  await row(app, 'Sheet').getByRole('button', { name: 'Rename Sheet' }).dblclick()
  await name.fill('Other')
  await name.press('Escape')
  await expect(row(app, 'Sheet')).toBeVisible()
  await expect(editor(app)).toBeVisible()

  await editor(app).getByRole('button', { name: /^Fonts/ }).click()
  await editor(app).getByRole('button', { name: 'New font' }).last().click()
  await type(name, 'Heading')
  await row(app, 'Heading').getByRole('button', { name: /^Font: / }).click()
  await page.getByRole('combobox', { name: 'Search fonts' }).fill('georgia')
  await page.keyboard.press('Enter')
  await editor(app).getByRole('button', { name: /^Colors/ }).click()
  await editor(app).getByRole('button', { name: 'New color' }).last().click()
  await type(name, 'Ink')
  const file = await board(app)
  expect(file).toMatchObject({ version: 1, colors: [{ name: 'Ink', light: '#1f2430' }], sizes: [{ name: 'Space / Small', value: 8 }, { name: 'Sheet', value: 8 }], fonts: [{ name: 'Heading', font: 'Georgia' }] })

  await editor(app).getByRole('button', { name: /^Sizes/ }).click()
  const remove = row(app, 'Sheet').getByRole('button', { name: 'Remove Sheet' })
  await expect(remove).toHaveCSS('opacity', '0')
  await row(app, 'Sheet').getByLabel('Sheet size').focus()
  await page.keyboard.press(app.nextControl)
  await expect(remove).toBeFocused()
  await expect(remove).toHaveCSS('opacity', '1')
  await page.keyboard.press('Enter')
  await expect(row(app, 'Sheet')).toHaveCount(0)
  await expect(editor(app)).toBeFocused()
  await app.menu('undo')
  await expect(row(app, 'Sheet')).toBeVisible()
})

test('a field follows a variable, a new one is made from its value, and removing one keeps the look', async ({ app, page }) => {
  await app.openBoard([rect('a', 0, { radius: 5 }), rect('b', 900)], [], NAMED)
  await click(app, 40)
  const field = props(app).locator('.field', { has: page.getByLabel('Radius', { exact: true }) })
  await field.hover()
  await props(app).getByRole('button', { name: 'Use a variable for radius' }).click()
  const list = page.getByRole('dialog', { name: 'Variables for radius' })
  await list.getByLabel('Search variables').fill('card')
  await expect(list.getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  const chip = props(app).getByRole('button', { name: 'Radius: Radius / Card' })
  await expect(chip).toBeVisible()
  expect((await board(app)).by.a).toMatchObject({ radius: 14, refs: { radius: 'card' } })
  await app.menu('undo')
  expect((await board(app)).by.a).toMatchObject({ radius: 5 })
  await props(app).getByRole('button', { name: 'Use a variable for radius' }).click()
  await list.getByRole('button', { name: 'New from 5' }).click()
  await expect(props(app).getByRole('button', { name: /^Radius: / })).toBeVisible()
  const made = await board(app), { id } = made.sizes[2]
  expect(made).toMatchObject({ sizes: [{}, {}, { value: 5 }], by: { a: { radius: 5, refs: { radius: id } } } })
  await props(app).getByRole('button', { name: /^Radius: / }).click()
  await expect(list.getByRole('option', { selected: true })).toHaveCount(1)
  await list.getByRole('button', { name: 'Detach' }).click()
  expect((await board(app)).by.a).not.toHaveProperty('refs')
  await props(app).getByRole('button', { name: 'Use a variable for radius' }).click()
  await list.getByRole('option', { name: /Card/ }).click()

  // The canvas stays in use while the editor is open.
  await page.keyboard.press('Escape')
  await open(app, 'Sizes')
  await click(app, 40)
  await expect(chip).toBeVisible()
  await expect(editor(app)).toBeVisible()
  await row(app, 'Radius / Card').hover()
  await row(app, 'Radius / Card').getByRole('button', { name: 'Remove Card' }).click()
  const after = await board(app)
  expect(after.by.a.radius).toBe(14)
  expect(after.by.a).not.toHaveProperty('refs')
})

test('text grows with the size and the font it follows', async ({ app, page }) => {
  const follows = { fontSize: 'small', font: 'head' }, text = 'Wake up somewhere else'
  await app.openBoard([words('t', 0, { text, fontSize: 8, font: 'Georgia', refs: follows, w: 90, h: 11 }), words('narrow', 900, { text, fontSize: 8, w: 60, h: 22, refs: { fontSize: 'small' } }), rect('box', 0, { text: 'Hi', fontSize: 8, refs: { fontSize: 'small' } })], [], NAMED)
  const of = async () => (await board(app)).by, before = await of()
  await open(app, 'Sizes')
  await type(row(app, 'Space / Small').getByLabel('Small size'), '24')
  const large = await of()
  expect(large).toMatchObject({ t: { fontSize: 24, refs: follows }, narrow: { fontSize: 24, refs: { fontSize: 'small' } }, box: { fontSize: 24, w: 80, h: 60 } })
  expect(large.t.w).toBeGreaterThan(before.t.w * 2)
  expect(large.t.h).toBeGreaterThan(before.t.h * 2)
  // One that was made narrow keeps its line breaks, as when its size is typed in.
  expect(large.narrow.w).toBe(180)
  expect(large.narrow.h).toBeGreaterThan(before.narrow.h * 2)
  // As wide as the letters on screen.
  const wide = await page.locator('[data-element=t] text').evaluate((t: SVGTextElement) => t.getBBox().width)
  expect(Math.abs(large.t.w - 2 - wide)).toBeLessThan(3)
  await editor(app).getByRole('button', { name: /^Fonts/ }).click()
  await row(app, 'Heading').getByRole('button', { name: /^Font: / }).click()
  await page.getByRole('combobox', { name: 'Search fonts' }).fill('courier')
  await page.keyboard.press('Enter')
  const mono = await of()
  expect(mono.t).toMatchObject({ font: 'Courier New', refs: follows })
  expect(mono.t.w).toBeGreaterThan(large.t.w * 1.1)
  expect(mono.narrow).toEqual(large.narrow)
  await app.menu('undo')
  await app.menu('undo')
  expect(await of()).toEqual(before)
})

test('keys in the editor stay there, and the focus goes back where it was', async ({ app, page }) => {
  // Wide enough for the first shape to be beside the editor.
  await app.openBoard([rect('a', 0), rect('b', 900)], [], NAMED)
  await props(app).getByRole('button', { name: 'Sizes, 2' }).focus()
  await page.keyboard.press('Enter')
  await expect(editor(app)).toBeFocused()
  // Select the shape behind, then return to the editor.
  await click(app, 40)
  await editor(app).getByRole('heading', { name: 'Variables' }).click()
  for (const key of ['Delete', 'Backspace', 'ArrowRight', 'r', 'ControlOrMeta+d', 'ControlOrMeta+a', 'Enter']) await page.keyboard.press(key)
  expect(await app.cut()).toBeNull()
  await expect(props(app).getByRole('heading', { level: 2 })).toHaveText('Rectangle')
  await page.keyboard.press('Escape')
  await expect(editor(app)).toBeHidden()
  await expect(props(app).getByRole('heading', { level: 2 })).toHaveText('Rectangle')
  expect((await board(app)).elements).toMatchObject([{ id: 'a', x: 0 }, { id: 'b', x: 900 }])

  await click(app, 40, 300)
  const sizes = props(app).getByRole('button', { name: 'Sizes, 2' })
  await sizes.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(sizes).toBeFocused()
})

test('the editor belongs to one board and fits the smallest window', async ({ app, page }) => {
  await app.openBoard([rect('a', 0)], [], NAMED)
  await app.openBoard([rect('b', 0)])
  await expect(props(app).getByRole('button', { name: 'Colors, 0' })).toBeVisible()
  await page.getByRole('tab').first().click()
  await open(app, 'Colors')
  await page.getByRole('tab').last().click()
  await expect(editor(app)).toHaveCount(0)
  await page.getByRole('tab').first().click()
  await expect(editor(app)).toBeVisible()
  await app.resize(820, 520)
  const canvas = (await page.locator('section:not([hidden])').getByTestId('canvas').boundingBox())!, box = (await editor(app).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(canvas.x)
  expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width)
  expect(box.y + box.height).toBeLessThanOrEqual(canvas.y + canvas.height)
  await expect(row(app, 'Text / Ink')).toBeInViewport()
  expect(await editor(app).locator('.variable-body').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
  await row(app, 'Text / Ink').getByRole('button', { name: /^Ink dark color/ }).click()
  await type(page.getByRole('textbox', { name: 'Ink dark hex' }), '#ffffff')
  expect((await board(app)).colors[0].dark).toBe('#ffffff')
  await page.keyboard.press('Escape')
  await editor(app).getByRole('button', { name: /^Fonts/ }).click()
  await expect(row(app, 'Heading')).toBeVisible()
})
