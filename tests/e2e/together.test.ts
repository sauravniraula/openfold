import { expect, test } from './harness'
import { BOARD, build } from '../together'

test('looks, colors, clipping, SVG shapes, variants and sizes work together on screen, in files and for AI apps', async ({ app, page }) => {
  await app.openBoard(BOARD.elements, BOARD.groups, { colors: BOARD.colors })
  const { instance, bell } = await build((name, args) => app.call(name, args))
  const full = async (ids: string[]) => (await app.call('read_elements', { ids, detail: 'full' })).elements
  const parts = async () => (await app.saveAs()).elements.filter((e: { groupId?: string }) => e.groupId === instance)
  const [f, t, b] = await parts()

  // The text got wider with the instance, and is still cut after two lines, with the looks of its parts.
  expect(f).toMatchObject({ x: 0, y: 300, w: 260, fill: '#eeeeee', source: 'two-f', overrides: ['w'], clip: true, hideTitle: true })
  expect(t).toMatchObject({ w: 190, h: 39, maxLines: 2, refs: { color: 'ink' }, spans: [{ underline: true, ref: 'accent' }] })
  expect(b.x).toBe(210)
  const text = page.locator(`[data-element="${t.id}"]`)
  const lines = await text.locator('tspan').evaluateAll((all) => { const out = new Map<string, string>(); for (const s of all) out.set(s.getAttribute('y')!, (out.get(s.getAttribute('y')!) ?? '') + s.textContent); return [...out.values()] })
  expect(lines).toHaveLength(2)
  expect(lines[1]).toMatch(/…$/)
  await expect(text.locator('tspan[fill="#2f5bea"]').first()).toHaveAttribute('font-weight', '700')
  await expect(text.locator('rect[fill="#2f5bea"]').first()).toBeVisible()

  // The icon is on a dark frame, so named colors have their dark values, on every stroke.
  expect(await full([bell[0]])).toMatchObject([{ fill: '$Accent', stroke: '$Ink', join: 'miter', strokes: [{ color: '$Accent', width: 14 }] }])
  const icon = page.locator(`[data-element="${bell[0]}"]`)
  await expect(icon.locator('path[stroke="#8fb0ff"]')).toHaveAttribute('stroke-linejoin', 'miter')
  await expect(icon.locator('path[stroke="#eeeeee"]')).toHaveAttribute('stroke-linejoin', 'miter')

  // Changing a color reaches the text, the strokes and the icon at once.
  await app.call('change_variables', { kind: 'color', set: [{ name: 'Accent', light: '#1e9e62', dark: '#7fe0b0' }] })
  await expect(icon.locator('path[stroke="#7fe0b0"]')).toHaveCount(1)
  await expect(text.locator('tspan[fill="#1e9e62"]').first()).toBeVisible()

  // Every kind of file shows the same drawing.
  const files = [(await app.exportAs('svg')).toString()]
  for (const format of ['png', 'pdf'] as const) { await app.exportAs(format); files.push(app.converted.at(-1)!.svg) }
  files.push((await app.exportAs('html')).toString())
  for (const [i, s] of files.entries()) {
    expect(s, `file ${i}`).not.toMatch(/NaN|undefined|Infinity|#2f5bea|#8fb0ff/)
    for (const part of ['#1e9e62', '#7fe0b0', '#eeeeee', '…', 'stroke-linejoin="miter"', 'fill-rule="evenodd"']) expect(s, `${part} in file ${i}`).toContain(part)
    // No title above any of the frames.
    expect(s, `file ${i}`).not.toMatch(/>(Dark|one|two)<\/(text|tspan)>/)
  }
  const cut = await page.evaluate((all) => all.map((s) => { const d = new DOMParser().parseFromString(s, 'image/svg+xml'); return [d.querySelectorAll('parsererror').length, [...d.querySelectorAll('text')].filter((e) => e.textContent!.includes('…')).length] }), files.slice(0, 3))
  expect(cut).toEqual([[0, 3], [0, 3], [0, 3]])

  // Saved and opened again, it is the same.
  const saved = await app.saveAs()
  await app.openBoard(saved.elements, saved.groups, { colors: saved.colors })
  expect(await app.saveAs()).toEqual(saved)
})
