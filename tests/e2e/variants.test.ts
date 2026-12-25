import { expect, test, type Harness } from './harness'

const rect = (id: string, x: number, y: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w: 100, h: 40, rotation: 0, opacity: 1, fill: '#111111', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#ffffff', align: 'center', ...more })
const els = [
  rect('d', 0, 0, { groupId: 'gd', text: 'Save' }), rect('h', 0, 100, { groupId: 'gh', text: 'Save', fill: '#2f5bea' }), rect('p', 0, 200, { groupId: 'gp', text: 'Save', fill: '#1e9e62' }),
  rect('i', 300, 0, { groupId: 'gi', text: 'Send', source: 'd', overrides: ['text'] })
]
const groups = [['gd', 'Default'], ['gh', 'Hover'], ['gp', 'Pressed']].map(([id, name]): object => ({ id, name: `Buttons / ${name}`, component: true })).concat({ id: 'gi', name: 'Buttons / Default', instance: 'gd' })
const props = (app: Harness) => app.page.getByRole('complementary', { name: 'Properties' })
const click = async (app: Harness, x: number, y: number, more: object = {}) => { const p = await app.at(x, y); await app.page.mouse.click(p.x, p.y, more) }
const instance = async (app: Harness) => { const f = await app.saveAs(), g = f.groups.find((g: { id: string }) => g.id === 'gi'); return { of: g.instance, parts: f.elements.filter((e: { groupId: string }) => e.groupId === 'gi') } }

test('components are combined as variants, and an instance switches between them', async ({ app, page }) => {
  await app.openBoard(els, groups)
  await click(app, 50, 10)
  await page.keyboard.down('Shift')
  await click(app, 50, 110)
  await click(app, 50, 210)
  await page.keyboard.up('Shift')
  await props(app).getByRole('button', { name: 'Combine as variants' }).click()
  await expect(page.getByRole('treeitem', { name: 'Buttons', exact: true })).toBeVisible()

  await click(app, 350, 10)
  const variant = props(app).getByLabel('Variant')
  await expect(variant.locator('option:not([hidden])')).toHaveText(['Default', 'Hover', 'Pressed'])
  await variant.selectOption('Hover')
  await expect(page.locator('[data-element=i]')).toContainText('Send')
  expect(await instance(app)).toMatchObject({ of: 'gh', parts: [{ id: 'i', x: 300, y: 0, fill: '#2f5bea', text: 'Send', overrides: ['text'] }] })
  await expect(variant).toHaveValue('gh')
  await variant.selectOption('Pressed')
  await app.menu('undo')
  expect(await instance(app)).toMatchObject({ of: 'gh' })
  await click(app, 50, 10)
  await expect(props(app)).toContainText('Default, one of 3 variants')
})

test('an app can combine variants and switch between them', async ({ app }) => {
  await app.openBoard(els, groups)
  const { folder } = await app.call('arrange_elements', { ids: ['gd', 'gh'], action: 'combine_variants' })
  expect((await app.call('get_board')).folders).toEqual(expect.arrayContaining([expect.objectContaining({ id: folder, name: 'Buttons', variants: true }), expect.objectContaining({ id: 'gh', parent: folder, component: true })]))
  expect(await app.call('arrange_elements', { ids: ['gi'], action: 'switch_variant', variant: 'hover' })).toMatchObject({ done: true })
  expect(await instance(app)).toMatchObject({ of: 'gh', parts: [{ text: 'Send' }] })
  const act = (args: object) => app.call('arrange_elements', { ids: ['gi'], action: 'switch_variant', ...args })
  await expect(act({ variant: 'Pressed' })).rejects.toThrow('It has: Default, Hover.')
  await expect(act({})).rejects.toThrow('variant is required')
  await expect(act({ ids: ['gp'], variant: 'Hover' })).rejects.toThrow('needs an instance')
  await expect(act({ action: 'combine_variants' })).rejects.toThrow('at least two main components')
  await expect(act({ action: 'align_left', variant: 'Hover' })).rejects.toThrow('variant does not apply')
})
