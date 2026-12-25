import { expect, test } from './harness'

const rect = (id: string, x: number, y: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w: 160, h: 110, fill: '#ffffff', text: '', fontSize: 16, align: 'center', color: '#1f2430', radius: 0, stroke: '#1f2430', strokeWidth: 2, dash: 'solid', rotation: 0, opacity: 1, ...more })

test('new shapes are outlines, also after another one was filled', async ({ app, page }) => {
  await app.newCanvas()
  await app.tool('Rectangle')
  await app.drag(0, 0, 100, 80)
  expect((await app.board())[0]).toMatchObject({ fill: 'none', strokeWidth: 2 })
  await page.getByRole('button', { name: /^Fill color/ }).click()
  await page.getByRole('button', { name: 'Fill #ffe58a' }).click()
  await app.tool('Rectangle')
  await app.drag(150, 0, 250, 80)
  expect((await app.board()).map((e: { fill: string }) => e.fill)).toEqual(['#ffe58a', 'none'])
})

test('adds, changes and removes effects, corners, gradients, stroke position and blending', async ({ app, page }) => {
  await app.openBoard([rect('a', 0, 0), rect('b', 220, 0)])
  const read = async () => (await app.saveAs()).elements[0], props = page.getByRole('complementary', { name: 'Properties' })
  const choose = (label: string, name: string) => props.getByRole('radiogroup', { name: label }).getByRole('radio', { name }).click()
  const p = await app.at(80, 55)
  await page.mouse.click(p.x, p.y)
  await props.getByLabel('Add effect').selectOption('drop-shadow')
  await props.getByLabel('Drop shadow Y').fill('10')
  await props.getByLabel('Drop shadow Y').press('Enter')
  await props.getByLabel('Add effect').selectOption('background-blur')
  await props.getByLabel('Blend mode').selectOption('multiply')
  await choose('Stroke position', 'Outside')
  await props.getByRole('button', { name: 'Round each corner' }).click()
  await props.getByLabel('Top left radius').fill('30')
  await props.getByLabel('Top left radius').press('Enter')
  await choose('Fill type', 'Linear gradient')
  await props.getByRole('button', { name: 'Add color' }).click()
  const e = await read()
  expect(e).toMatchObject({ effects: [{ type: 'drop-shadow', y: 10, blur: 12, color: '#000000', opacity: 0.25 }, { type: 'background-blur', blur: 16 }], blend: 'multiply', strokeAlign: 'outside', radii: [30, 0, 0, 0], gradient: { type: 'linear', stops: { length: 3 } } })
  const el = page.locator('[data-element=a]')
  await expect(el).toHaveCSS('mix-blend-mode', 'multiply')
  await expect(el.locator('.backdrop')).toHaveCount(1)
  // Everything the markup refers to is there, once in the whole page.
  const broken = await page.evaluate(() => [...document.querySelectorAll('.world *')].flatMap((n) => [...n.attributes].flatMap((a) => [...a.value.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]))).filter((id) => document.querySelectorAll('[id="' + id + '"]').length !== 1))
  expect(broken).toEqual([])
  await props.getByRole('button', { name: 'Remove drop shadow' }).click()
  await choose('Fill type', 'Solid')
  await props.getByRole('button', { name: 'Same radius for all corners' }).click()
  const back = await read()
  expect(back).toMatchObject({ radius: 30, effects: [{ type: 'background-blur' }] })
  expect(back).not.toHaveProperty('gradient')
  expect(back).not.toHaveProperty('radii')
  // Several at once.
  await page.keyboard.press('ControlOrMeta+a')
  await expect(props.getByText('Different effects.')).toBeVisible()
  await props.getByRole('button', { name: 'Remove all' }).click()
  await props.getByLabel('Add effect').selectOption('inner-shadow')
  expect((await app.saveAs()).elements.map((x: { effects: { type: string }[] }) => x.effects.map((f) => f.type))).toEqual([['inner-shadow'], ['inner-shadow']])
})

test('AI apps can set the same looks and read them back', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const looks = {
    corner_radii: [20, 0, 20, 0], stroke_align: 'inside', blend: 'screen', gradient: { type: 'radial', angle: 0, stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff' }] },
    effects: [{ type: 'drop_shadow', x: 1, y: 2, blur: 3, spread: 4, color: '#112233', opacity: 0.5 }, { type: 'layer_blur', blur: 5 }]
  }
  const { created: [{ id }] } = await app.call('create_elements', { elements: [{ type: 'rectangle', x: 0, y: 0, ...looks }] })
  const one = async () => (await app.call('read_elements', { ids: [id], detail: 'full' })).elements[0]
  expect(await one()).toMatchObject(looks)
  await app.call('update_elements', { updates: [{ ids: [id], fill: '#ffffff', radius: 8, effects: [], blend: 'normal' }] })
  const e = await one()
  expect(e).toMatchObject({ fill: '#ffffff', radius: 8 })
  for (const k of ['gradient', 'corner_radii', 'effects', 'blend']) expect(e).not.toHaveProperty(k)
  await expect(app.call('create_elements', { elements: [{ type: 'ellipse', radius: 3 }] })).rejects.toThrow('radius does not apply to type ellipse')
})

test('an export leaves room for shadows, but no more', async ({ app }) => {
  const box = async (more: object) => {
    await app.openBoard([rect('a', 0, 0, { rotation: 30, strokeWidth: 0, ...more })])
    const n = app.exports.length
    await app.menu('export-svg')
    await expect.poll(() => app.exports.length).toBeGreaterThan(n)
    const [, w, h] = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(app.exports.at(-1)!.data.toString())!
    return [Number(w), Number(h)]
  }
  const plain = await box({}), shadow = await box({ effects: [{ type: 'drop-shadow', x: 0, y: 10, blur: 20, spread: 0, color: '#000000', opacity: 1 }] })
  // 10 down and 30 of blur, on both sides.
  for (const i of [0, 1]) expect(Math.abs(shadow[i] - plain[i] - 80)).toBeLessThanOrEqual(1)
})
