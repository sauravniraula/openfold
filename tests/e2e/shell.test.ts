import type { Locator, Page } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MenuCommand } from '../../src/shared/api'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

const menu = (id: MenuCommand) => app.menu(id)
const saveTo = (path: string) => { app.savePath = path }
const openFile = (path: string) => app.openFile(path)
const resize = (w: number, h: number) => app.resize(w, h)
const box = async (l: Locator) => (await l.boundingBox())!
const tab = (name: string) => page.getByRole('tab', { name })
const exportButton = () => page.getByRole('button', { name: 'Export', exact: true })
const content = () => page.locator('section:not([hidden]) .cm-content')
const status = () => page.getByRole('status')
/** Every tool, history, snapping and zoom button that floats over the board. */
const controls = () => page.getByTestId('canvas').locator('[data-ui] button').all()

async function drawRectangle() {
  await app.tool('Rectangle')
  const b = await box(page.getByTestId('canvas'))
  await page.mouse.move(b.x + 60, b.y + 100)
  await page.mouse.down()
  await page.mouse.move(b.x + 180, b.y + 180, { steps: 4 })
  await page.mouse.up()
  await expect(page.locator('[data-element]')).toHaveCount(1)
}

test('keeps the active tab and the new-document menu in view with many long names', async () => {
  for (let i = 0; i < 14; i++) {
    const path = join(app.dir, `A rather long document name that will not fit ${i}.md`)
    writeFileSync(path, `# ${i}`)
    await openFile(path)
    await expect(page.getByRole('tab')).toHaveCount(i + 1)
  }
  const inView = async () => {
    const list = await box(page.getByRole('tablist')), t = await box(page.getByRole('tab', { selected: true }))
    return t.x >= list.x && t.x + t.width <= list.x + list.width + 1
  }
  await expect.poll(inView).toBe(true)
  await resize(820, 520)
  await expect.poll(inView).toBe(true)
  await page.keyboard.press('ControlOrMeta+1')
  await expect(page.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true')
  await expect.poll(inView).toBe(true)
  await page.keyboard.press('Control+Shift+Tab')
  await expect(page.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true')
  await expect.poll(inView).toBe(true)
  // Something is left to drag the window by.
  expect((await box(page.locator('nav > [data-tauri-drag-region]'))).width).toBeGreaterThanOrEqual(32)

  await page.getByRole('button', { name: 'New document' }).click()
  const m = await box(page.getByRole('menu'))
  expect(m.x).toBeGreaterThanOrEqual(0)
  expect(m.x + m.width).toBeLessThanOrEqual(820)
  expect(m.width).toBeLessThan(300)
})

test('moves through tabs with the keyboard without touching the board', async () => {
  await menu('new-markdown')
  await menu('new-html')
  await menu('new-canvas')
  await drawRectangle()
  const element = page.locator('[data-element]')
  const place = await element.getAttribute('style')

  await page.getByRole('tab', { selected: true }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(tab('Untitled page')).toBeFocused()
  await expect(tab('Untitled page')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Home')
  await expect(tab('Untitled note')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(tab('Untitled canvas')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('End')
  await expect(tab('Untitled canvas')).toBeFocused()
  expect(await element.getAttribute('style')).toBe(place)
  await expect(page.locator('[data-handle=se]')).toBeVisible()

  // Only one tab stop, and closing from the keyboard keeps focus in the tab list.
  await expect(page.locator('[role=tab][tabindex="0"]')).toHaveCount(1)
  await page.keyboard.press('Home')
  await page.keyboard.press('Delete')
  await expect(page.getByRole('tab')).toHaveCount(2)
  await expect(tab('Untitled page')).toBeFocused()

  // After a mouse click the board has the keyboard again: Delete removes the shape, not the document.
  await tab('Untitled canvas').click()
  await page.keyboard.press('Delete')
  await expect(element).toHaveCount(0)
  await expect(page.getByRole('tab')).toHaveCount(2)
})

test('works the menus from the keyboard and names what will be exported', async () => {
  await menu('new-canvas')
  await exportButton().click()
  await expect(page.getByRole('menuitem').first()).toHaveText(/^Export board as PDF/)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)

  await drawRectangle()
  await exportButton().focus()
  await page.keyboard.press('Enter')
  const items = page.getByRole('menuitem')
  await expect(items).toHaveText([/^Export selection as PDF/, /^Export selection as PNG/, /^Export selection as SVG/, /^Export selection as HTML/])
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(items.last()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(exportButton()).toBeFocused()
  // Escape closed the menu only; the selection is still there.
  await expect(page.locator('[data-handle=se]')).toBeVisible()

  const path = join(app.dir, 'selection.html')
  saveTo(path)
  await page.keyboard.press('ArrowUp')
  await expect(items.last()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => existsSync(path)).toBe(true)
  await expect(status()).toContainText('Exported to')
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await expect(status()).toBeEmpty()
})

test('returns to the editor after a menu and undoes from the Edit menu', async () => {
  await menu('new-markdown')
  await page.locator('.cm-content').click()
  await page.keyboard.type('zebra')
  await expect(page.locator('.cm-content')).toContainText('zebra')
  await exportButton().click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.cm-content')).toBeFocused()
  await menu('undo')
  await expect(page.locator('.cm-content')).not.toContainText('zebra')
  await menu('redo')
  await expect(page.locator('.cm-content')).toContainText('zebra')
  // Switching away and back leaves the caret ready to type.
  await menu('new-canvas')
  await tab('Untitled note').click()
  await expect(page.locator('.cm-content')).toBeFocused()
})

test('disables export while one is running', async () => {
  await menu('new-markdown')
  let stop!: (e: Error) => void
  app.beforeRender = () => new Promise((_ok, no) => { stop = no })
  await menu('export-png')
  await expect(status()).toHaveText('Exporting PNG…')
  await expect(exportButton()).toBeDisabled()
  await exportButton().click({ force: true })
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect.poll(() => !!stop).toBe(true)
  stop(new Error('stopped'))
  await expect(status()).toContainText('Export failed: stopped')
  await expect(exportButton()).toBeEnabled()
})

test('keeps every tool reachable and messages clear of the toolbar at any size', async () => {
  await menu('new-canvas')
  for (const [w, h] of [[1360, 860], [1040, 700], [820, 520]]) {
    await resize(w, h)
    const canvas = await box(page.getByTestId('canvas'))
    for (const b of await controls()) {
      const r = await box(b)
      expect(r.x).toBeGreaterThanOrEqual(canvas.x)
      expect(r.x + r.width).toBeLessThanOrEqual(canvas.x + canvas.width)
      expect(r.y + r.height).toBeLessThanOrEqual(h)
      // Nothing covers or clips it.
      expect(await b.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [r.x + r.width / 2, r.y + r.height / 2])).toBe(true)
    }
    await menu('export-png')
    await expect(status()).toContainText('There is nothing to export yet.')
    const clearance = async () => {
      const toast = await box(status()), bar = await box(page.getByRole('toolbar'))
      return bar.y - toast.y - toast.height
    }
    await expect.poll(clearance).toBeGreaterThanOrEqual(0)
    await expect.poll(clearance).toBeLessThan(30)
    // Still true when the toolbar wraps while the message is up.
    await resize(w === 820 ? 1360 : 820, h)
    await expect.poll(clearance).toBeGreaterThanOrEqual(0)
    await expect.poll(clearance).toBeLessThan(30)
  }
})

test('contains a crashed view and keeps other documents and unsaved work', async () => {
  await menu('new-markdown')
  await page.locator('.cm-content').click()
  await page.keyboard.type('kept ')
  await page.evaluate(() => {
    const w = window as unknown as { real: typeof ResizeObserver }
    w.real = window.ResizeObserver
    // Only the board observes its own element, so the tab bar is unaffected.
    window.ResizeObserver = class extends w.real { observe(el: Element) { if (el.matches('[data-testid=canvas]')) throw new Error('Broken view'); super.observe(el) } }
  })
  await menu('new-canvas')
  const crash = page.getByRole('alert')
  await expect(crash).toContainText('Untitled canvas could not be displayed')
  await expect(crash).toContainText('Broken view')
  const copy = join(app.dir, 'copy.board')
  saveTo(copy)
  await crash.getByRole('button', { name: 'Save a copy…' }).click()
  await expect.poll(() => existsSync(copy)).toBe(true)
  expect(JSON.parse(readFileSync(copy, 'utf8')).type).toBe('canvas-board')

  await tab('Untitled note').click()
  await expect(page.locator('.cm-content')).toContainText('kept')
  await tab('copy.board').click()
  await page.evaluate(() => { window.ResizeObserver = (window as unknown as { real: typeof ResizeObserver }).real })
  await crash.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('canvas')).toBeVisible()
})

test('opens dropped documents instead of pasting them into the editor, and explains other files', async () => {
  await menu('new-markdown')
  const before = await content().textContent()
  await app.drop(content(), { name: 'other.md', content: 'dropped text' })
  await expect(tab('other.md')).toHaveAttribute('aria-selected', 'true')
  await expect(content()).toHaveText('dropped text')
  await tab('Untitled note').click()
  expect(await content().textContent()).toBe(before)
  await app.drop(page.locator('section:not([hidden]) .markdown-body'), { name: 'archive.zip', content: 'x' })
  await expect(status()).toContainText('archive.zip can’t be opened')
  await expect(page.getByRole('tab')).toHaveCount(2)
})

test('gives a workspace sidebar a resizable column and keeps the board usable beside it', async () => {
  // The edge is always in the page; hidden elements have no role.
  const edge = page.getByRole('separator', { name: 'Sidebar width', includeHidden: true }), sidebar = edge.locator('..')
  await expect(sidebar).toBeHidden()
  const title = await box(page.getByRole('heading', { name: 'What are you making?' }))
  const cards = await Promise.all(['Canvas', 'Markdown', 'HTML'].map((name) => box(page.getByRole('button', { name: new RegExp(`^${name}`) }))))
  // The cards do not overlap, and as a group they sit under the title in the middle of the window.
  for (const [i, a] of cards.entries()) for (const b of cards.slice(i + 1)) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true)
  const left = Math.min(...cards.map((c) => c.x)), right = Math.max(...cards.map((c) => c.x + c.width)), main = await box(page.locator('main'))
  expect(Math.abs((left + right) / 2 - (main.x + main.width / 2))).toBeLessThan(2)
  expect(Math.min(...cards.map((c) => c.y))).toBeGreaterThanOrEqual(title.y + title.height)
  await menu('new-canvas')
  await drawRectangle()
  const place = await page.locator('[data-element]').getAttribute('style')
  await page.getByRole('button', { name: 'Show sidebar' }).click()
  await expect(sidebar).toBeVisible()
  const width = async () => (await box(sidebar)).width
  const start = await width()
  await expect(edge).toHaveAttribute('aria-valuenow', String(start))
  const e = await box(edge)
  await page.mouse.move(e.x + 4, 300)
  await page.mouse.down()
  await page.mouse.move(e.x + 104, 300, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => Math.abs(await width() - start - 100)).toBeLessThan(6)
  const before = await width()
  await edge.focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(width).toBe(before - 16)
  expect(await page.locator('[data-element]').getAttribute('style')).toBe(place)

  await resize(820, 520)
  await expect.poll(async () => (await box(page.locator('main'))).width).toBeGreaterThanOrEqual(580)
  const canvas = await box(page.getByTestId('canvas'))
  for (const b of await controls()) {
    const r = await box(b)
    expect(r.x).toBeGreaterThanOrEqual(canvas.x)
    expect(r.x + r.width).toBeLessThanOrEqual(canvas.x + canvas.width)
  }
})

test('every panel resizes, folds and stays as it was left', async () => {
  await menu('new-canvas')
  await drawRectangle()
  await expect(page.getByText(/Pick a tool/)).toHaveCount(0)
  const layers = page.getByRole('complementary', { name: 'Layers' }), properties = page.getByRole('complementary', { name: 'Properties' }), canvas = page.getByTestId('canvas')
  const pull = async (name: string, by: number) => {
    const e = await box(page.getByRole('separator', { name })), x = e.x + e.width / 2
    await page.mouse.move(x, 300)
    await page.mouse.down()
    await page.mouse.move(x + by, 300, { steps: 6 })
    await page.mouse.up()
  }
  const width = async (l: Locator) => Math.round((await box(l)).width)
  const start = [await width(layers), await width(canvas), await width(properties)]
  await pull('Layers width', 60)
  await expect.poll(() => width(layers)).toBe(start[0] + 60)
  await pull('Properties width', -40)
  await expect.poll(() => width(properties)).toBe(start[2] + 40)
  expect(await width(canvas)).toBe(start[1] - 100)
  await page.getByRole('separator', { name: 'Layers width' }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => width(layers)).toBe(start[0] + 44)

  // Pulled almost shut, a panel folds, and it comes back as wide as it was.
  await pull('Layers width', -220)
  await expect(layers).toHaveCount(0)
  await page.getByRole('button', { name: 'Show layers' }).click()
  await expect.poll(() => width(layers)).toBe(start[0] + 44)
  await menu('toggle-properties')
  await expect(properties).toHaveCount(0)
  await page.getByRole('button', { name: 'Hide layers' }).click()
  const main = await box(page.locator('main'))
  await expect.poll(() => width(canvas)).toBeGreaterThan(main.width - 30)
  for (const b of await controls()) await expect(b).toBeInViewport()

  await page.reload()
  await app.newCanvas()
  await expect(canvas).toBeVisible()
  await expect(layers).toHaveCount(0)
  await page.getByRole('button', { name: 'Show properties' }).click()
  await expect.poll(() => width(properties)).toBe(start[2] + 40)
  await page.getByRole('separator', { name: 'Properties width' }).dblclick()
  await expect.poll(() => width(properties)).toBe(start[2])

  // A small window has room for one of the two.
  await page.getByRole('button', { name: 'Show layers' }).click()
  await resize(700, 520)
  await expect(layers).toHaveCount(0)
  await page.getByRole('button', { name: 'Show layers' }).click()
  await expect(layers).toBeVisible()
  await expect(properties).toHaveCount(0)
  await page.getByRole('button', { name: 'Hide layers' }).click()
  await expect(layers.or(properties)).toHaveCount(0)
})

test('opening and closing panels leaves the drawing where it is on the screen', async () => {
  await menu('new-canvas')
  await drawRectangle()
  const at = async () => { const b = await box(page.locator('[data-element]').first()); return [Math.round(b.x), Math.round(b.y)] }, start = await at()
  for (const name of ['sidebar', 'layers', 'properties']) for (const what of name === 'sidebar' ? ['Show', 'Hide'] : ['Hide', 'Show']) {
    await page.getByRole('button', { name: `${what} ${name}` }).click()
    await expect(page.getByRole('button', { name: `${what === 'Hide' ? 'Show' : 'Hide'} ${name}` })).toBeVisible()
    await expect.poll(at, `${what} ${name}`).toEqual(start)
  }

  // One drag can fold a panel and open it again, and a folded one can be pulled out.
  const layers = page.getByRole('complementary', { name: 'Layers' }), edge = page.getByRole('separator', { name: 'Layers width' })
  const wide = (await box(layers)).width, e = await box(edge), x = e.x + e.width / 2
  await page.mouse.move(x, 300)
  await page.mouse.down()
  await page.mouse.move(x - wide + 20, 300, { steps: 8 })
  await expect(layers).toHaveCount(0)
  await page.mouse.move(x + 30, 300, { steps: 8 })
  await expect.poll(async () => Math.round((await box(layers)).width)).toBe(Math.round(wide) + 30)
  await page.mouse.move(x - wide + 20, 300, { steps: 8 })
  await page.mouse.up()
  await expect(layers).toHaveCount(0)
  expect(await at()).toEqual(start)
  const f = await box(edge)
  await page.mouse.move(f.x + f.width / 2, 300)
  await page.mouse.down()
  await page.mouse.move(f.x + 240, 300, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => Math.abs((await box(layers)).width - 240)).toBeLessThan(10)
  expect(await at()).toEqual(start)
})

test('the dots of the canvas change smoothly while zooming', async () => {
  await menu('new-canvas')
  const c = await box(page.getByTestId('canvas'))
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
  /** How much of the canvas the dots cover. */
  const ink = () => page.locator('canvas.dots').evaluate((el) => { const c = el as HTMLCanvasElement, d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data; let sum = 0; for (let i = 3; i < d.length; i += 4) sum += d[i]; return sum / d.length })
  const zoom = async () => page.getByLabel(/^Reset zoom/).innerText()
  await page.keyboard.down('ControlOrMeta')
  let last = await ink()
  const full = last
  expect(full).toBeGreaterThan(0)
  for (const by of [8, -8]) for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, by)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
    const now = await ink()
    // Compared with the pattern at 100%, because a ratio exaggerates changes that are too faint to see.
    // Dropping four of five rows and columns at once would change it by far more.
    expect(Math.abs(now - last) / full, `at ${await zoom()}`).toBeLessThan(0.3)
    last = now
  }
  await page.keyboard.up('ControlOrMeta')
})

test('the canvas toolbar never leaves a button alone in a row', async () => {
  await menu('new-canvas')
  // From the widest board to the narrowest the window allows, with both panels beside it.
  for (let w = 1360; w >= 820; w -= 20) {
    await resize(w, 700)
    const rows = await page.locator('.toolbar').evaluate((bar) => {
      const count: Record<number, number> = {}
      for (const b of bar.querySelectorAll(':scope > button, :scope > .tool-split')) { const y = Math.round(b.getBoundingClientRect().top); count[y] = (count[y] ?? 0) + 1 }
      return Object.values(count)
    })
    expect(Math.min(...rows), `${w}px wide: ${rows}`).toBeGreaterThan(2)
  }
})

test('leaves room for the macOS window buttons except in full screen', async () => {
  test.skip(process.platform !== 'darwin')
  const start = () => page.getByRole('navigation', { name: 'Documents' }).evaluate((e) => parseFloat(getComputedStyle(e).paddingLeft))
  expect(await start()).toBeGreaterThanOrEqual(80)
  await page.evaluate(() => document.documentElement.toggleAttribute('data-fullscreen', true))
  expect(await start()).toBeLessThan(16)
})

/** Contrast of every visible piece of interface text against the nearest painted background. */
const lowContrast = () => page.evaluate(() => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const rgba = (c: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data] }
  const lum = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  const bad: string[] = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement!, text = walk.currentNode.textContent!.trim()
    // A disabled control is exempt.
    if (!text || !el.checkVisibility() || el.closest('svg, script, style, :disabled, [aria-disabled=true]')) continue
    let bg: number[] = [255, 255, 255, 255]
    for (let p: Element | null = el; p; p = p.parentElement) { const c = rgba(getComputedStyle(p).backgroundColor); if (c[3] === 255) { bg = c; break } }
    const [hi, lo] = [lum(rgba(getComputedStyle(el).color)), lum(bg)].sort((a, b) => b - a)
    const ratio = (hi + 0.05) / (lo + 0.05)
    if (ratio < 4.5) bad.push(`${text.slice(0, 30)}: ${ratio.toFixed(2)}`)
  }
  return bad
})

/** The colour painted behind an element, and how bright it is from 0 to 1. */
const behind = (l: Locator) => l.evaluate((el) => {
  for (let p: Element | null = el; p; p = p.parentElement) {
    const color = getComputedStyle(p).backgroundColor, [r, g, b, a = 1] = color.match(/[\d.]+/g)!.map(Number)
    if (a === 1) return { color, light: (r + g + b) / 765 }
  }
  return { color: 'none', light: 1 }
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`stays readable in ${colorScheme} mode and leaves documents alone`, async () => {
    await page.emulateMedia({ colorScheme })
    await expect.poll(async () => (await behind(page.getByRole('navigation', { name: 'Documents' }))).light > 0.5).toBe(colorScheme === 'light')
    expect(await lowContrast()).toEqual([])
    await menu('new-markdown')
    await expect(page.locator('.markdown-body h1')).toBeVisible()
    await exportButton().click()
    expect(await lowContrast()).toEqual([])
    await page.keyboard.press('Escape')
    // Only the Markdown preview follows the theme, for reading. Pages, cards on a board and exported files keep their own colours.
    expect((await behind(page.locator('.markdown-body'))).color).toBe(colorScheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(31, 31, 31)')
    expect((await app.exportAs('html')).toString()).not.toMatch(/data-theme|--md-[\w-]+\s*:/)
    await menu('new-html')
    await expect(page.locator('section:not([hidden]) .html-preview')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await menu('new-canvas')
    expect(await lowContrast()).toEqual([])
    await drawRectangle()
    await page.getByRole('button', { name: 'Hide', exact: true }).click()
    await page.getByRole('toolbar').getByRole('button', { name: 'Add Markdown document' }).click()
    expect(await lowContrast()).toEqual([])
    await expect(page.getByTestId('canvas')).toHaveCSS('background-color', 'rgb(246, 247, 249)')
    const card = page.locator('.doc-card .markdown-body')
    expect((await behind(card)).color).toBe('rgb(255, 255, 255)')
    await expect(card).toHaveCSS('color', 'rgb(34, 34, 34)')
  })
}
