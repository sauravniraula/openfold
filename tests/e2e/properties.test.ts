import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

const rect = (id: string, x: number, more: object = {}) => ({ id, name: id, type: 'shape', shape: 'rect', x, y: 0, w: 100, h: 60, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 8, text: '', fontSize: 16, color: '#111111', align: 'center', ...more })
const LAYOUT = { direction: 'vertical', gap: 10, padding: [20, 20, 20, 20], align: 'start', distribute: 'start', width: 'hug', height: 'hug' }
const frame = (more: object = {}) => ({ id: 'f', name: 'f', type: 'frame', x: 0, y: 200, w: 140, h: 100, fill: '#ffffff', rotation: 0, opacity: 1, layout: LAYOUT, ...more })
const props = () => page.getByRole('complementary', { name: 'Properties' })
const row = (id: string) => page.locator(`[data-layer="${id}"]`)
const field = (name: string) => props().getByLabel(name, { exact: true })
const chip = (name: string) => props().getByRole('button', { name: new RegExp(`^${name}: `) })
const group = (name: string) => props().getByRole('radiogroup', { name, exact: true })
const undo = () => page.keyboard.press('ControlOrMeta+z')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const read = async (): Promise<any> => { const f = await app.saveAs(); return { ...f, by: Object.fromEntries(f.elements.map((e: { id: string }) => [e.id, e])) } }
/** Opens the variables of a number field, the way the pointer finds them. */
const bind = async (name: string) => { await field(name).hover(); await props().getByRole('button', { name: `Use a variable for ${name.toLowerCase()}` }).click() }

test('arrow keys choose in a row of options, also when that changes the panel', async () => {
  await app.openBoard([rect('a', 0)])
  await row('a').click()
  const kinds = group('Fill type'), dash = group('Stroke style')
  // One Tab stop for all of them.
  await expect(dash.locator('[tabindex="0"]')).toHaveCount(1)
  await dash.getByRole('radio', { name: 'Solid' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(dash.getByRole('radio', { name: 'Dashed' })).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await expect(dash.getByRole('radio', { name: 'Dotted' })).toBeFocused()
  await expect(dash.getByRole('radio', { name: 'Dotted' })).toBeChecked()
  // The row for gradients is another one.
  await kinds.getByRole('radio', { name: 'Solid' }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(kinds.getByRole('radio', { name: 'Linear gradient' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(kinds.getByRole('radio', { name: 'Radial gradient' })).toBeFocused()
  const { a } = (await read()).by
  // The arrow keys did not reach the board.
  expect(a).toMatchObject({ x: 0, y: 0, dash: 'dotted', gradient: { type: 'radial' } })
})

test('what only a part of the selection has shows as mixed, and one click gives it to all', async () => {
  const line = (id: string, y: number, more: object) => ({ id, name: id, type: 'line', x: 0, y, w: 100, h: 0, a: { x: 0, y }, b: { x: 100, y }, stroke: '#111111', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: false, rotation: 0, opacity: 1, ...more })
  await app.openBoard([line('a', 0, { endArrow: true }), line('b', 50, { dash: 'dashed' })])
  await page.keyboard.press('ControlOrMeta+a')
  const end = props().getByRole('button', { name: 'End arrow' })
  await expect(end).toHaveAttribute('aria-pressed', 'mixed')
  await expect(group('Stroke style').locator('[aria-checked=true]')).toHaveCount(0)
  await end.click()
  await expect(end).toHaveAttribute('aria-pressed', 'true')
  expect((await read()).elements.map((e: { endArrow: boolean }) => e.endArrow)).toEqual([true, true])
})

test('gradients that differ say so, and a named fill stays named in its gradient', async () => {
  await app.openBoard([rect('a', 0), rect('b', 200)])
  await row('a').click()
  await props().getByRole('button', { name: /^Fill color/ }).click()
  await props().getByRole('radio', { name: 'Variables' }).click()
  await props().getByRole('button', { name: 'New from #ffffff' }).click()
  await group('Fill type').getByRole('radio', { name: 'Linear gradient' }).click()
  const { colors: [{ id }], by } = await read()
  expect(by.a.gradient.stops[0]).toMatchObject({ color: '#ffffff', ref: id })
  await expect(props().getByRole('button', { name: 'Color 1 color: Color 1' })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+a')
  await expect(group('Fill type').locator('[aria-checked=true]')).toHaveCount(0)
  await row('b').click()
  await group('Fill type').getByRole('radio', { name: 'Linear gradient' }).click()
  await field('Gradient angle').fill('90')
  await field('Gradient angle').press('Enter')
  await page.keyboard.press('ControlOrMeta+a')
  await expect(props().getByText('Different gradients.')).toBeVisible()
})

test('a number becomes a variable, others follow it, and it lets go', async () => {
  await app.openBoard([rect('a', 0), rect('b', 200, { radius: 3 })])
  await row('a').click()
  await bind('Radius')
  await expect(props().getByLabel('Search variables')).toBeFocused()
  await props().getByRole('button', { name: 'New from 8' }).click()
  await expect(chip('Radius')).toHaveText('Size 1')
  // Its name takes the place of the number.
  await expect(field('Radius')).toHaveCount(0)
  const { sizes: [{ id }] } = await read()
  expect((await read()).by).toMatchObject({ a: { radius: 8, refs: { radius: id } }, b: { radius: 3 } })
  // Naming it and following it is one step.
  await undo()
  expect(await read()).not.toHaveProperty('sizes')
  await app.menu('redo')

  // Only some follow it, so there is no chip.
  await page.keyboard.press('ControlOrMeta+a')
  await expect(field('Radius')).toHaveAttribute('placeholder', 'Mixed')
  await bind('Radius')
  await expect(props().getByRole('button', { name: /^New from/ })).toBeDisabled()
  await props().getByRole('option', { name: 'Size 1' }).click()
  await expect(chip('Radius')).toHaveText('Size 1')
  expect((await read()).by.b).toMatchObject({ radius: 8, refs: { radius: id } })

  await chip('Radius').click()
  await props().getByRole('button', { name: 'Detach' }).click()
  await expect(field('Radius')).toHaveValue('8')
  expect((await read()).by.a).not.toHaveProperty('refs')
})

test('every size of an element can follow a variable, by keyboard too', async () => {
  await app.openBoard([frame(), rect('a', 20, { y: 220, frameId: 'f' })])
  await row('f').click()
  for (const [name, value] of [['Gap', '10'], ['Padding', '20'], ['Radius', '0'], ['Stroke width', '1']] as const) {
    await bind(name)
    await props().getByRole('button', { name: `New from ${value}` }).click()
    await expect(chip(name)).toBeVisible()
  }
  await row('a').click()
  for (const [name, value] of [['Width', '100'], ['Height', '60'], ['Text size', '16']] as const) {
    await props().getByRole('button', { name: `Use a variable for ${name.toLowerCase()}` }).focus()
    await page.keyboard.press('Enter')
    await props().getByRole('button', { name: `New from ${value}` }).focus()
    await page.keyboard.press('Enter')
    // The keyboard stays at the field.
    await expect(chip(name)).toBeFocused()
  }
  const { by, sizes } = await read()
  expect(sizes).toHaveLength(7)
  expect(Object.keys(by.f.refs).sort()).toEqual(['gap', 'padding', 'radius', 'strokeWidth'])
  expect(Object.keys(by.a.refs).sort()).toEqual(['fontSize', 'h', 'w'])
  // What is not a size has no variables.
  await expect(props().getByRole('button', { name: /^Use a variable for (x|y|rotation|text weight|opacity)$/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('several elements name their own size, not that of the box around them', async () => {
  await app.openBoard([rect('a', 0), rect('b', 200)])
  await page.keyboard.press('ControlOrMeta+a')
  await expect(field('Width')).toHaveValue('300')
  await bind('Width')
  await props().getByRole('button', { name: 'New from 100' }).click()
  expect((await read()).by).toMatchObject({ a: { x: 0, w: 100, refs: { w: /./ } }, b: { x: 200, w: 100, refs: { w: /./ } } })
})

test('a font can follow a variable', async () => {
  await app.openBoard([rect('a', 0, { text: 'Hello', font: 'Georgia' }), rect('b', 200, { text: 'Hello' })])
  const font = props().getByRole('button', { name: /^Font: / })
  await row('a').click()
  await font.click()
  await props().getByRole('radio', { name: 'Variables' }).click()
  await props().getByRole('button', { name: 'New from Georgia' }).click()
  await expect(font).toHaveAccessibleName('Font: Font 1')
  await row('b').click()
  await font.click()
  await props().getByRole('radio', { name: 'Variables' }).click()
  await props().getByRole('option', { name: 'Font 1' }).click()
  const { by, fonts: [{ id }] } = await read()
  expect(by).toMatchObject({ a: { font: 'Georgia', refs: { font: id } }, b: { font: 'Georgia', refs: { font: id } } })
  // The same font picked by itself ends it.
  await font.click()
  await props().getByRole('radio', { name: 'Any font' }).click()
  await props().getByLabel('Search fonts').fill('georgia')
  await page.keyboard.press('Enter')
  await expect(font).toHaveAccessibleName('Font: Georgia')
  expect((await read()).by.b).not.toHaveProperty('refs')
})

test('a selected part of a text can follow a named color', async () => {
  await app.openBoard([{ id: 't', type: 'text', x: 0, y: 0, w: 300, h: 27, text: 'Read the guide', fontSize: 20, align: 'left', color: '#1f2430', rotation: 0, opacity: 1 }], [], { colors: [{ id: 'accent', name: 'Text / Accent', light: '#2f5bea' }] })
  await page.locator('[data-element=t]').dblclick()
  await expect(page.getByLabel('Element text')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
  const color = props().getByRole('button', { name: /^Text color/ })
  await color.click()
  await props().getByRole('radio', { name: 'Variables' }).click()
  await props().getByRole('option', { name: 'Accent' }).click()
  // Without its group on the chip, and with it for whoever cannot see the panel.
  await expect(color).toHaveText('Accent')
  await expect(color).toHaveAccessibleName('Text color: Text / Accent')
  expect((await read()).by.t).toMatchObject({ color: '#1f2430', spans: [{ from: 0, to: 4, color: '#2f5bea', ref: 'accent' }] })
})

test('icons say their name after a moment, and their keys', async () => {
  await app.openBoard([rect('a', 0), rect('b', 200)])
  await page.keyboard.press('ControlOrMeta+a')
  const tip = page.getByRole('tooltip'), button = props().getByRole('button', { name: 'Group', exact: true })
  await button.hover()
  await expect(tip).toContainText('Group')
  await expect(tip.locator('kbd')).toHaveText(/G$/)
  // The next one follows at once, and the title is back where it was.
  await field('Rotation').or(field('Radius')).hover()
  await expect(tip).toHaveText('Radius')
  await expect(button).toHaveAttribute('title', /^Group \(/)
  await page.keyboard.press('Shift')
  await expect(tip).toHaveCount(0)
})
