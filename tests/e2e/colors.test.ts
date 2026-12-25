import { expect, test, type Harness } from './harness'

const rect = (id: string, x: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y: 20, w: 80, h: 60, rotation: 0, opacity: 1, fill: '#111111', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center', ...more })
const frame = (id: string, x: number, more: object = {}) => ({ id, type: 'frame', x, y: 0, w: 220, h: 200, rotation: 0, opacity: 1, fill: '#ffffff', ...more })
const props = (app: Harness) => app.page.getByRole('complementary', { name: 'Properties' })
const click = async (app: Harness, x: number, y = 50) => { const p = await app.at(x, y); await app.page.mouse.click(p.x, p.y) }
const board = async (app: Harness) => { const f = await app.saveAs(); return { ...f, by: Object.fromEntries(f.elements.map((e: { id: string }) => [e.id, e])) } }
const fillOf = (app: Harness, id: string) => app.page.locator(`[data-element=${id}] svg [fill]:not([fill=none])`).first().getAttribute('fill')

test('a color is named, used, changed once for all and made dark on a frame', async ({ app, page }) => {
  await app.openBoard([frame('f', 0), rect('a', 20), rect('b', 300), rect('c', 450, { fill: '#00aa00' })])
  await click(app, 60)
  await props(app).getByRole('button', { name: /^Fill color/ }).click()
  await props(app).getByRole('radio', { name: 'Variables' }).click()
  await props(app).getByRole('button', { name: 'New from #111111' }).click()
  await expect(props(app).getByRole('button', { name: 'Fill color: Color 1' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // Naming and using it is one step.
  await app.menu('undo')
  expect(await board(app)).not.toHaveProperty('colors')
  await app.menu('redo')

  await click(app, 490)
  await props(app).getByRole('button', { name: /^Fill color/ }).click()
  await props(app).getByRole('radio', { name: 'Variables' }).click()
  await props(app).getByRole('option', { name: 'Color 1' }).click()
  const [{ id }] = (await board(app)).colors
  expect((await board(app)).by).toMatchObject({ a: { refs: { fill: id } }, c: { fill: '#111111', refs: { fill: id } } })

  await click(app, 700, 400)
  await props(app).getByRole('button', { name: 'Edit variables' }).click()
  const list = page.getByRole('dialog', { name: 'Variables', exact: true }), name = list.getByLabel('Variable name')
  await list.getByRole('button', { name: 'Rename Color 1' }).dblclick()
  await name.fill('Ink')
  await name.press('Enter')
  await list.getByRole('button', { name: /^Ink light color/ }).click()
  await page.getByRole('textbox', { name: 'Ink light hex' }).fill('#2f5bea')
  await page.getByRole('textbox', { name: 'Ink light hex' }).press('Enter')
  await page.keyboard.press('Escape')
  await list.getByRole('button', { name: /^Ink dark color/ }).click()
  await page.getByRole('textbox', { name: 'Ink dark hex' }).fill('#ffd9d6')
  await page.getByRole('textbox', { name: 'Ink dark hex' }).press('Enter')
  await page.keyboard.press('Escape')
  expect(await board(app)).toMatchObject({ colors: [{ id, name: 'Ink', light: '#2f5bea', dark: '#ffd9d6' }], by: { a: { fill: '#2f5bea' }, b: { fill: '#111111' }, c: { fill: '#2f5bea' } } })

  await list.getByRole('button', { name: 'Close' }).click()
  await click(app, 60, 150)
  await props(app).getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: 'Dark' }).click()
  expect(await fillOf(app, 'a')).toBe('#ffd9d6')
  expect(await fillOf(app, 'c')).toBe('#2f5bea')
  // Files have what is on screen.
  await app.exportAs('png')
  expect(app.converted.at(-1)!.svg).toContain('#ffd9d6')

  await click(app, 700, 400)
  await props(app).getByRole('button', { name: 'Edit variables' }).click()
  await list.getByRole('button', { name: 'Remove Ink' }).click({ force: true })
  const after = await board(app)
  expect(after).not.toHaveProperty('colors')
  expect(after.by.a.fill).toBe('#ffd9d6')
  expect(after.by.a).not.toHaveProperty('refs')
})

test('an app can keep and use named colors', async ({ app }) => {
  await app.newCanvas()
  expect(await app.call('change_variables', { kind: 'color', set: [{ name: 'Ink', light: '#111111', dark: '#eeeeee' }, { name: 'Accent / Hover', light: '#2f5bea' }] })).toEqual({ changed: 0, colors: [{ name: 'Ink', light: '#111111', dark: '#eeeeee', uses: 0 }, { name: 'Accent / Hover', light: '#2f5bea', uses: 0 }] })
  const { created } = await app.call('create_elements', { elements: [
    { type: 'frame', x: 0, y: 0, width: 400, height: 300, theme: 'dark' },
    { type: 'rectangle', x: 20, y: 20, fill: '$ink', stroke: '$Accent / Hover', effects: [{ type: 'drop_shadow', color: '$Ink' }] },
    { type: 'text', x: 20, y: 200, text_color: '$Ink', text_runs: [{ text: 'Read ' }, { text: 'more', text_color: '$Accent / Hover' }] },
    { type: 'rectangle', x: 600, y: 20, gradient: { stops: [{ at: 0, color: '$Ink' }, { at: 1, color: '#ffffff' }] } }
  ] })
  const ids: string[] = created.map((e: { id: string }) => e.id), full = async () => (await app.call('read_elements', { ids, detail: 'full' })).elements
  expect(await full()).toMatchObject([{ theme: 'dark' }, { fill: '$Ink', stroke: '$Accent / Hover', effects: [{ color: '$Ink' }] }, { text_color: '$Ink', text_runs: [{ text: 'Read ' }, { text: 'more', text_color: '$Accent / Hover' }] }, { gradient: { stops: [{ color: '$Ink' }, { color: '#ffffff' }] } }])
  const saved = async () => (await app.saveAs()).elements
  expect(await saved()).toMatchObject([{}, { fill: '#eeeeee', effects: [{ color: '#eeeeee' }] }, { color: '#eeeeee' }, { gradient: { stops: [{ color: '#111111' }, {}] } }])
  // Writing back what was read changes nothing.
  const [, box] = await full()
  expect((await app.call('update_elements', { updates: [{ ids: [box.id], fill: box.fill, stroke: box.stroke }] })).count).toBe(0)

  expect((await app.call('change_variables', { kind: 'color', set: [{ name: 'ink', dark: '#dddddd', new_name: 'Text' }] })).changed).toBe(2)
  expect((await full())[1].fill).toBe('$Text')
  await app.call('update_elements', { updates: [{ ids: [ids[1]], fill: '#ff0000' }, { ids: [ids[0]], theme: 'inherit' }] })
  expect((await full())[1].fill).toBe('#ff0000')
  expect((await saved())[2].color).toBe('#111111')
  expect((await app.call('change_variables', { kind: 'color', remove: ['Text'] })).colors).toHaveLength(1)
  expect((await full())[2].text_color).toBe('#111111')

  await expect(app.call('update_elements', { updates: [{ ids: [ids[1]], fill: '$Nope' }] })).rejects.toThrow('has no color named "Nope". It has: Accent / Hover.')
  await expect(app.call('change_variables', { kind: 'color', set: [{ name: 'New' }] })).rejects.toThrow('light is required')
  await expect(app.call('change_variables', { kind: 'color', set: [{ name: 'New', light: '$Accent / Hover' }] })).rejects.toThrow('plain color')
  await expect(app.call('change_variables', { kind: 'color', remove: ['Text'] })).rejects.toThrow('no color named')
})
