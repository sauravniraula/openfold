import { expect, test, type Harness } from './harness'

const LONG = 'The quick brown fox jumps over the lazy dog'
const words = (id: string, x: number, more: object = {}) => ({ id, type: 'text', x, y: 0, w: 420, h: 27, text: LONG, fontSize: 20, align: 'left', color: '#1f2430', rotation: 0, opacity: 1, ...more })
const pick = async (app: Harness, x: number, y = 12) => { const p = await app.at(x, y); await app.page.mouse.click(p.x, p.y) }
const props = (app: Harness) => app.page.getByRole('complementary', { name: 'Properties' })
const type = async (app: Harness, label: string, value: string) => { const f = props(app).getByLabel(label, { exact: true }); await f.fill(value); await f.press('Enter') }
const first = async (app: Harness) => (await app.saveAs()).elements[0]

test('sets weight, line height and letter spacing, and refits the text', async ({ app }) => {
  await app.openBoard([words('a', 0, { text: `${LONG}\n${LONG}`, h: 54 })])
  await pick(app, 20)
  const before = await first(app)
  await type(app, 'Text weight', '650')
  await type(app, 'Line height', '1')
  await type(app, 'Letter spacing', '10')
  const after = await first(app)
  expect(after).toMatchObject({ weight: 650, bold: true, lineHeight: 1, letterSpacing: 0.1, h: 40 })
  expect(after.w).toBeGreaterThan(before.w)
  const el = app.page.locator('[data-element=a] text')
  await expect(el).toHaveAttribute('font-weight', '650')
  await expect(el).toHaveAttribute('letter-spacing', '2')
  await expect(props(app).getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true')
  await props(app).getByRole('button', { name: 'Bold' }).click()
  expect(await first(app)).not.toHaveProperty('weight')
  for (let i = 0; i < 4; i++) await app.menu('undo')
  expect(await first(app)).toEqual(before)
  // The arrow keys go to the next usual value.
  await props(app).getByLabel('Text weight').press('ArrowUp')
  await props(app).getByLabel('Line height').press('ArrowDown')
  expect(await first(app)).toMatchObject({ weight: 500, lineHeight: 1.3 })
})

test('spaced text is as wide and in the same place in the drawing as its box says', async ({ app, page }) => {
  await app.openBoard((['left', 'center', 'right'] as const).map((align, i) => words(`t${i}`, 0, { y: i * 60, w: 600, align, letterSpacing: 0.2, weight: 700 })))
  const box = (i: number) => page.locator(`[data-element=t${i}] text`).evaluate((t: SVGTextElement) => { const n = t.getNumberOfChars(), a = t.getExtentOfChar(0), b = t.getExtentOfChar(n - 1); return [a.x, b.x + b.width] })
  const [left, center, right] = [await box(0), await box(1), await box(2)], wide = left[1] - left[0]
  expect(Math.abs(left[0])).toBeLessThan(0.5)
  // The space after the last letter counts, as it does while the text is edited.
  expect(Math.abs(center[0] - (600 - wide - 4) / 2)).toBeLessThan(0.6)
  expect(Math.abs(right[0] - (600 - wide - 4))).toBeLessThan(0.6)
})

test('spaced text keeps its kerning in the drawing', async ({ app, page }) => {
  // Each of these pairs moves closer together.
  await app.openBoard([words('a', 0, { text: 'To Yo Av We. fox', fontSize: 80, w: 900, h: 108, letterSpacing: -0.03 })])
  const { drawn, real } = await page.evaluate(() => {
    const spans = [...document.querySelectorAll<SVGTSpanElement>('[data-element=a] tspan')], drawn = spans.flatMap((s) => Array.from({ length: s.getNumberOfChars() }, (_, i) => s.getStartPositionOfChar(i).x))
    const c = document.createElement('canvas').getContext('2d')!, text = 'To Yo Av We. fox', font = getComputedStyle(spans[0]).fontFamily
    c.font = `400 80px ${font}`
    const alone = [...text].map((t) => c.measureText(t).width)
    return { drawn, real: [...text].map((_, i) => c.measureText(text.slice(0, i + 1)).width - alone[i] - 2.4 * i) }
  })
  expect(drawn).toHaveLength(real.length)
  drawn.forEach((x, i) => expect(Math.abs(x - real[i]), `letter ${i}`).toBeLessThan(0.1))
  expect(await page.locator('[data-element=a] tspan').count()).toBeGreaterThan(3)
  // Files use another font for this text, so there nothing may hold on to these places.
  expect((await app.exportAs('svg')).toString().match(/<tspan/g)).toHaveLength(1)
  await app.exportAs('png')
  expect(app.converted.at(-1)!.svg.match(/<tspan/g)!.length).toBeGreaterThan(3)
})

test('a font without the weight shows the closest one, on screen and in files', async ({ app }) => {
  await app.openBoard([words('a', 0)])
  await app.call('change_fonts', { action: 'add_google', font: 'Lobster' })
  const weights = async () => (await app.exportAs('svg')).toString().match(/font-weight:\d+/g)
  for (const [weight, file] of [[500, 400], [650, 700], [900, 700]]) {
    await app.call('update_elements', { updates: [{ ids: ['a'], font: 'Lobster', font_weight: weight }] })
    expect(await weights(), `${weight}`).toEqual([`font-weight:${file}`])
    await expect(app.page.locator('[data-element=a] text')).toHaveCSS('font-synthesis', /none/)
  }
})
