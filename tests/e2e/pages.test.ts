import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

const rect = (id: string, x = 0, y = 0, more: object = {}) => ({
  id, name: id, type: 'shape', shape: 'rect', x, y, w: 100, h: 80, rotation: 0, opacity: 1, fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', radius: 6, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...more
})
const html = (id: string, x: number, y: number) => ({ id, type: 'doc', kind: 'html', title: id, content: `<p>${id}</p>`, x, y, w: 200, h: 160, rotation: 0, opacity: 1 })
const BACKGROUND = '#f6f7f9'
const sheet = (id: string, name: string, elements: object[] = [], more: object = {}) => ({ id, name, background: BACKGROUND, elements, ...more })
/** A board of three pages: Cover with a and b, Screens with c far away, and Ideas with nothing. */
const open = (first: object[] = [rect('a'), rect('b', 200)], rest: object[] = [sheet('p2', 'Screens', [rect('c', 5000, 5000)]), sheet('p3', 'Ideas')]) =>
  app.openBoard(first, [], { version: 2, page: { id: 'p1', name: 'Cover' }, pages: rest })

const section = () => page.getByRole('region', { name: 'Pages' })
const list = () => page.getByRole('listbox', { name: 'Pages' })
const row = (name: string) => list().getByRole('option', { name, exact: true })
const names = () => list().getByRole('option').allTextContents()
const shown = () => list().getByRole('option', { selected: true })
const element = (id: string) => page.locator(`[data-element="${id}"]`)
const layers = () => page.locator('[data-layer]').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.layer))
const pageMenu = () => page.getByRole('menu', { name: 'Page actions' })
const item = (name: string) => page.getByRole('menuitem', { name })
const add = () => page.getByRole('button', { name: 'New page' })
const undo = () => page.keyboard.press('ControlOrMeta+z')
const nameField = () => page.getByLabel('Page name')
const focused = () => page.locator(':focus')
/** The file as it would be saved: the names of its pages and what is on them. */
const saved = async () => {
  const f = await app.saveAs(), ids = (els: { id: string }[]) => els.map((e) => e.id)
  return [[f.page?.name ?? 'Page 1', ids(f.elements)], ...(f.pages ?? []).map((p: { name: string; elements: { id: string }[] }) => [p.name, ids(p.elements)])]
}
const middle = async (id: string) => { const b = (await element(id).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }

test.describe('list', () => {
  test('opens pages, each with its own layers, view and selection', async () => {
    await open()
    expect(await names()).toEqual(['Cover', 'Screens', 'Ideas'])
    await expect(shown()).toHaveText('Cover')
    expect(await layers()).toEqual(['b', 'a'])
    await element('a').click()
    await page.getByLabel('Zoom in').click()
    const before = await app.at(0, 0)

    await row('Screens').click()
    await expect(shown()).toHaveText('Screens')
    expect(await layers()).toEqual(['c'])
    await expect(element('a')).toHaveCount(0)
    await expect(page.locator('[data-layer][aria-selected=true]')).toHaveCount(0)
    // A page opened for the first time shows what is on it.
    await expect(element('c')).toBeInViewport({ ratio: 1 })
    // The pointer leaves the keyboard with the board.
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('ArrowRight')
    await row('Ideas').click()
    await expect(page.getByText('Nothing on this page yet.')).toBeVisible()

    await row('Cover').click()
    const after = await app.at(0, 0)
    expect([after.x, after.y, after.zoom].map(Math.round)).toEqual([before.x, before.y, before.zoom].map(Math.round))
    // Looking at pages is no change, moving something on one is.
    expect(await saved()).toEqual([['Cover', ['a', 'b']], ['Screens', ['c']], ['Ideas', []]])
    const { pages } = await app.saveAs()
    expect(pages[0].elements[0].x).toBe(5001)
  })

  test('a new page is named right away', async () => {
    await app.newCanvas()
    expect(await names()).toEqual(['Page 1'])
    await add().click()
    await expect(nameField()).toBeFocused()
    await expect(nameField()).toHaveValue('Page 2')
    await page.keyboard.type('Cover')
    await page.keyboard.press('Enter')
    expect(await names()).toEqual(['Page 1', 'Cover'])
    await expect(shown()).toHaveText('Cover')
    // An empty name and Escape both keep the one there was.
    await row('Cover').dblclick()
    await nameField().fill('  ')
    await page.keyboard.press('Enter')
    await expect(nameField()).toHaveCount(0)
    await row('Cover').dblclick()
    await page.keyboard.type('Other')
    await page.keyboard.press('Escape')
    await expect(nameField()).toHaveCount(0)
    expect(await names()).toEqual(['Page 1', 'Cover'])
    // Clicking elsewhere keeps what was typed.
    await row('Cover').dblclick()
    await page.keyboard.type('Start')
    await page.getByTestId('canvas').click({ position: { x: 40, y: 400 } })
    expect(await names()).toEqual(['Page 1', 'Start'])
    // A new page goes after the others, whichever is open, and every step can be undone.
    await row('Page 1').click()
    await add().click()
    await page.keyboard.press('Escape')
    expect(await names()).toEqual(['Page 1', 'Start', 'Page 3'])
    await undo()
    expect(await names()).toEqual(['Page 1', 'Start'])
  })

  test('finds pages, and shows all of them again once closed', async () => {
    await open()
    const find = section().getByRole('button', { name: 'Find a page' }), field = page.getByLabel('Page to find')
    await find.click()
    await expect(field).toBeFocused()
    await page.keyboard.type('S')
    expect(await names()).toEqual(['Screens', 'Ideas'])
    await page.keyboard.type('CR')
    expect(await names()).toEqual(['Screens'])
    await page.keyboard.press('Enter')
    await expect(shown()).toHaveText('Screens')
    await page.keyboard.type('xx')
    await expect(section().getByText('No page has that name.')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(field).toHaveCount(0)
    expect(await names()).toEqual(['Cover', 'Screens', 'Ideas'])
    await find.click()
    await expect(field).toHaveValue('')
    await page.keyboard.type('cov')
    await page.keyboard.press('ArrowDown')
    await expect(row('Cover')).toBeFocused()
    await find.click()
    expect(await names()).toEqual(['Cover', 'Screens', 'Ideas'])
    // A new page is there, whatever was looked for.
    await find.click()
    await page.keyboard.type('cov')
    await add().click()
    await expect(nameField()).toBeFocused()
    await expect(field).toHaveCount(0)
  })

  test('sections fold for all boards and stay folded', async () => {
    await open()
    const pages = section().getByRole('button', { name: 'Pages', exact: true }), panel = page.getByRole('complementary', { name: 'Layers' }), title = panel.getByRole('button', { name: 'Layers', exact: true })
    await expect(pages).toHaveAttribute('aria-expanded', 'true')
    await pages.click()
    await expect(list()).toHaveCount(0)
    // The open page is still named.
    await expect(section()).toContainText('Cover')
    await title.click()
    await expect(page.locator('[data-layer]')).toHaveCount(0)
    await app.menu('new-canvas')
    await expect(page.locator('section:not([hidden]) .page-section')).toContainText('Page 1')
    await expect(page.locator('section:not([hidden]) .page-list')).toHaveCount(0)
    await page.reload()
    await app.newCanvas()
    await expect(pages).toHaveAttribute('aria-expanded', 'false')
    await expect(title).toHaveAttribute('aria-expanded', 'false')
    // A new page has to be seen to be named.
    await add().click()
    await expect(nameField()).toBeFocused()
    await page.keyboard.press('Enter')
    await title.click()
    await expect(page.getByText('Nothing on this page yet.')).toBeVisible()
  })

  test('works from the keyboard, and nothing of it reaches the board', async () => {
    await open()
    await page.keyboard.press('ControlOrMeta+a')
    await row('Cover').focus()
    await page.keyboard.press('ArrowDown')
    await expect(row('Screens')).toBeFocused()
    // Moving through the list opens nothing yet.
    await expect(shown()).toHaveText('Cover')
    for (const key of ['ArrowRight', 'ArrowLeft', 'Shift+ArrowDown', 'Home', 'End']) await page.keyboard.press(key)
    await expect(row('Ideas')).toBeFocused()
    expect((await app.saveAs()).elements.map((e: { x: number; y: number }) => [e.x, e.y])).toEqual([[0, 0], [200, 0]])
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await expect(shown()).toHaveText('Screens')
    await expect(row('Screens')).toBeFocused()

    await page.keyboard.press('F2')
    await page.keyboard.type('Flow')
    await page.keyboard.press('Enter')
    await expect(row('Flow')).toBeFocused()
    await page.keyboard.press('ControlOrMeta+d')
    expect(await names()).toEqual(['Cover', 'Flow', 'Flow 2', 'Ideas'])
    await expect(shown()).toHaveText('Flow 2')
    await expect(row('Flow 2')).toBeFocused()
    expect(await layers()).toHaveLength(1)
    await page.keyboard.press('Alt+ArrowUp')
    expect(await names()).toEqual(['Cover', 'Flow 2', 'Flow', 'Ideas'])
    await expect(row('Flow 2')).toBeFocused()
    await page.keyboard.press('Delete')
    expect(await names()).toEqual(['Cover', 'Flow', 'Ideas'])
    await expect(row('Flow')).toBeFocused()
    await page.keyboard.press('Home')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Backspace')
    expect(await names()).toEqual(['Ideas'])
    // The last one stays, and what is on it.
    await page.keyboard.press('Delete')
    expect(await names()).toEqual(['Ideas'])
    await undo()
    await undo()
    expect(await names()).toEqual(['Cover', 'Flow', 'Ideas'])
    expect((await saved())[0]).toEqual(['Cover', ['a', 'b']])
  })

  test('pages are dragged to another place', async () => {
    await open()
    const at = async (name: string, part: number) => { const b = (await row(name).boundingBox())!; return [b.x + 60, b.y + b.height * part] as const }
    await page.mouse.move(...(await at('Cover', 0.5)))
    await page.mouse.down()
    await page.mouse.move(...(await at('Ideas', 0.2)), { steps: 4 })
    const line = page.getByTestId('page-drop')
    await expect(line).toBeVisible()
    expect(Math.abs((await line.boundingBox())!.y - (await at('Ideas', 0))[1])).toBeLessThanOrEqual(1)
    await page.mouse.up()
    await expect(line).toHaveCount(0)
    expect(await names()).toEqual(['Screens', 'Cover', 'Ideas'])
    // It was dragged, not clicked.
    await expect(shown()).toHaveText('Cover')
    await page.mouse.move(...(await at('Ideas', 0.5)))
    await page.mouse.down()
    await page.mouse.move(...(await at('Screens', 0.1)), { steps: 4 })
    await page.keyboard.press('Escape')
    await expect(line).toHaveCount(0)
    await page.mouse.up()
    expect(await names()).toEqual(['Screens', 'Cover', 'Ideas'])
    await expect(shown()).toHaveText('Cover')
    expect((await saved()).map(([name]) => name)).toEqual(['Screens', 'Cover', 'Ideas'])
    await undo()
    expect(await names()).toEqual(['Cover', 'Screens', 'Ideas'])
    await undo()
    expect(await names()).toEqual(['Cover', 'Screens', 'Ideas'])
  })

  test('a long list scrolls by itself and keeps the open page in view', async () => {
    await open([rect('a')], Array.from({ length: 60 }, (_, i) => sheet(`q${i}`, `Sheet ${i}`)))
    const box = (await section().boundingBox())!, whole = (await page.locator('.pages').boundingBox())!
    expect(box.height).toBeLessThanOrEqual(whole.height * 0.45 + 1)
    await expect(row('Sheet 59')).not.toBeInViewport()
    await row('Cover').focus()
    await page.keyboard.press('End')
    await expect(row('Sheet 59')).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Enter')
    await row('Cover').click()
    await expect(row('Cover')).toBeInViewport({ ratio: 1 })
    // Also when something else opened it.
    await row('Sheet 59').click()
    await page.keyboard.press('r')
    await page.getByTestId('canvas').click()
    await row('Cover').click()
    await undo()
    await expect(shown()).toHaveText('Sheet 59')
    await expect(row('Sheet 59')).toBeInViewport({ ratio: 1 })
  })
})

test.describe('page menu', () => {
  test('renames, duplicates and deletes the page it was opened on', async () => {
    await open()
    await row('Screens').click({ button: 'right' })
    await expect(pageMenu()).toBeVisible()
    // It only opens the menu, not the page.
    await expect(shown()).toHaveText('Cover')
    await expect(row('Screens')).toHaveAttribute('data-menu', 'true')
    await item('Rename').click()
    await expect(nameField()).toHaveValue('Screens')
    await page.keyboard.type('Flow')
    await page.keyboard.press('Enter')
    await row('Flow').click({ button: 'right' })
    await item('Duplicate').click()
    expect(await names()).toEqual(['Cover', 'Flow', 'Flow 2', 'Ideas'])
    await expect(shown()).toHaveText('Flow 2')
    await expect(page.locator('[data-element]')).toHaveCount(1)
    await expect(page.locator('[data-element]').first()).toBeInViewport({ ratio: 1 })
    await row('Flow 2').click({ button: 'right' })
    await item('Delete').click()
    expect(await names()).toEqual(['Cover', 'Flow', 'Ideas'])
    await expect(shown()).toHaveText('Ideas')
    // It does not ask, because it can be undone.
    await undo()
    expect(await names()).toEqual(['Cover', 'Flow', 'Flow 2', 'Ideas'])
    await page.mouse.click(700, 400)
    await expect(pageMenu()).toHaveCount(0)
  })

  test('opens and works from the keyboard, inside the window', async () => {
    await open()
    await row('Cover').focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ContextMenu')
    await expect(item('Rename')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(item('Duplicate')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(pageMenu()).toHaveCount(0)
    await expect(row('Screens')).toBeFocused()
    await page.keyboard.press('Shift+F10')
    await page.keyboard.press('Enter')
    await expect(nameField()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(row('Screens')).toBeFocused()
    await page.keyboard.press('ContextMenu')
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    expect(await names()).toEqual(['Cover', 'Ideas'])
    await expect(row('Ideas')).toBeFocused()

    await app.resize(820, 180)
    await row('Cover').click({ button: 'right', position: { x: 40, y: 20 } })
    const b = (await pageMenu().boundingBox())!
    expect(b.y).toBeGreaterThanOrEqual(0)
    expect(b.y + b.height).toBeLessThanOrEqual(180)
  })

  test('the only page cannot be deleted', async () => {
    await app.openBoard([rect('a')])
    await row('Page 1').click({ button: 'right' })
    await expect(item('Delete')).toBeDisabled()
    await page.keyboard.press('ArrowUp')
    await expect(item('Duplicate')).toBeFocused()
    await page.keyboard.press('Escape')
    // A board that never had more pages is written as before.
    const file = await app.saveAs()
    expect([file.version, file.page, file.pages]).toEqual([1, undefined, undefined])
  })
})

test.describe('move to page', () => {
  const start = async () => { const p = await middle('a'); await page.mouse.click(p.x, p.y, { button: 'right' }) }
  const sub = () => page.getByRole('menu', { name: 'Move to page' })

  test('takes the selection to another page and stays here', async () => {
    await open()
    await start()
    await item('Move to page').hover()
    await expect(sub().getByRole('menuitem')).toHaveText(['Screens', 'Ideas'])
    // The way to an item lower down crosses the next item of the menu.
    await item('Hide').hover()
    await sub().getByRole('menuitem', { name: 'Ideas' }).hover()
    await page.waitForTimeout(300)
    await expect(sub()).toBeVisible()
    await item('Hide').hover()
    await expect(sub()).toHaveCount(0)
    await item('Move to page').hover()
    await sub().getByRole('menuitem', { name: 'Ideas' }).click()
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(shown()).toHaveText('Cover')
    expect(await layers()).toEqual(['b'])
    await row('Ideas').click()
    expect(await layers()).toEqual(['a'])
    await expect(element('a')).toBeInViewport({ ratio: 1 })
    expect((await app.saveAs()).pages[1].elements[0]).toMatchObject({ id: 'a', x: 0, y: 0 })
    // One step takes it back.
    await undo()
    expect(await saved()).toEqual([['Cover', ['a', 'b']], ['Screens', ['c']], ['Ideas', []]])
  })

  test('works from the keyboard', async () => {
    await open()
    await page.locator('[data-layer=a]').focus()
    await page.keyboard.press('ContextMenu')
    await page.keyboard.press('m')
    await expect(item('Move to page')).toBeFocused()
    await expect(sub()).toHaveCount(0)
    await page.keyboard.press('ArrowRight')
    await expect(sub().getByRole('menuitem', { name: 'Screens' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(sub().getByRole('menuitem', { name: 'Screens' })).toBeFocused()
    for (const back of ['ArrowLeft', 'Escape']) {
      await page.keyboard.press(back)
      await expect(sub()).toHaveCount(0)
      await expect(item('Move to page')).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(sub().getByRole('menuitem', { name: 'Screens' })).toBeFocused()
    }
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu')).toHaveCount(0)
    expect(await saved()).toEqual([['Cover', ['b']], ['Screens', ['c', 'a']], ['Ideas', []]])
  })

  test('stays inside the window, however many pages there are', async () => {
    await open([rect('a')], Array.from({ length: 60 }, (_, i) => sheet(`q${i}`, i ? `Sheet ${i}` : 'A page with a name that is much longer than any menu should be')))
    await app.call('set_panels', { files: false, properties: false })
    await app.resize(1100, 600)
    const inside = async (id: string) => {
      const p = await middle(id)
      await page.mouse.click(p.x, p.y, { button: 'right' })
      await item('Move to page').hover()
      const b = (await sub().boundingBox())!, m = (await page.getByRole('menu', { name: 'Canvas actions' }).boundingBox())!
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.y).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width).toBeLessThanOrEqual(1100)
      expect(b.y + b.height).toBeLessThanOrEqual(600)
      await page.keyboard.press('Escape')
      return b.x < m.x
    }
    const put = async (x: number) => {
      const p = await middle('a')
      await page.mouse.move(p.x, p.y)
      await page.mouse.wheel(p.x - x, 0)
      await expect.poll(async () => Math.round((await middle('a')).x)).toBe(x)
    }
    await put(300)
    expect(await inside('a')).toBe(false)
    // Near the right edge it opens on the other side.
    await put(1040)
    expect(await inside('a')).toBe(true)
  })

  test('is not offered with one page, or for nothing', async () => {
    await app.openBoard([rect('a')])
    await start()
    await expect(item('Duplicate')).toBeVisible()
    await expect(item('Move to page')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await add().click()
    await page.keyboard.press('Enter')
    await page.getByTestId('canvas').click({ button: 'right' })
    await expect(item('Paste here')).toBeVisible()
    await expect(item('Move to page')).toHaveCount(0)
  })
})

test.describe('switching pages', () => {
  test('undo and redo go to the page where the change was made', async () => {
    await open()
    await element('a').click()
    await page.keyboard.press('Delete')
    await row('Ideas').click()
    await page.keyboard.press('r')
    await page.getByTestId('canvas').click()
    await expect(page.locator('[data-element]')).toHaveCount(1)
    await row('Screens').click()
    await undo()
    await expect(shown()).toHaveText('Ideas')
    await expect(page.locator('[data-element]')).toHaveCount(0)
    await undo()
    await expect(shown()).toHaveText('Cover')
    await expect(element('a')).toBeInViewport({ ratio: 1 })
    await row('Screens').click()
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(shown()).toHaveText('Cover')
    expect(await layers()).toEqual(['b'])
  })

  test('copies on one page and pastes on another', async () => {
    const line = { id: 'l', type: 'line', x: 100, y: 40, w: 100, h: 0, a: { x: 100, y: 40 }, b: { x: 200, y: 40 }, aBind: { id: 'a', nx: 1, ny: 0.5 }, bBind: { id: 'b', nx: 0, ny: 0.5 }, stroke: '#111111', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, rotation: 0, opacity: 1 }
    await open([rect('a'), rect('b', 200), line])
    await page.keyboard.press('ControlOrMeta+a')
    const text = (await app.copy())!
    await row('Ideas').click()
    await app.paste({ text })
    await expect(page.locator('[data-element]')).toHaveCount(3)
    await expect(page.locator('[data-element]').first()).toBeInViewport({ ratio: 1 })
    const file = await app.saveAs(), [made, ids] = [file.pages[1].elements, file.elements.map((e: { id: string }) => e.id)]
    expect(ids).toEqual(['a', 'b', 'l'])
    const [a, b, l] = made
    expect([l.aBind.id, l.bBind.id]).toEqual([a.id, b.id])
    expect(new Set([...ids, a.id, b.id, l.id]).size).toBe(6)
  })

  test('finishes what was being written or drawn on the page where it was', async () => {
    await open()
    // A text box that nothing was written in goes, one with words stays.
    const at = await app.at(50, 300)
    await page.mouse.dblclick(at.x, at.y)
    await expect(page.getByLabel('Element text')).toBeFocused()
    await row('Ideas').click()
    await expect(page.getByLabel('Element text')).toHaveCount(0)
    await expect(page.locator('[data-element]')).toHaveCount(0)
    await row('Cover').click()
    expect(await layers()).toEqual(['b', 'a'])
    await page.mouse.dblclick(at.x, at.y)
    await page.keyboard.type('Kept')
    await row('Ideas').click()
    await row('Cover').click()
    await expect(page.locator('[data-element]')).toHaveCount(3)

    await page.keyboard.press('b')
    const c = (await page.getByTestId('canvas').boundingBox())!
    await page.mouse.click(c.x + 200, c.y + 500)
    await page.mouse.click(c.x + 300, c.y + 560)
    await row('Ideas').click()
    await expect(page.locator('[data-element]')).toHaveCount(0)
    const [cover, , ideas] = await saved()
    expect([cover[1].length, ideas[1]]).toEqual([4, []])
  })

  test('a command that opens another page ends typing without leaving an empty text box', async () => {
    await open()
    const at = await app.at(50, 300)
    await page.mouse.dblclick(at.x, at.y)
    await expect(page.getByLabel('Element text')).toBeFocused()
    await app.call('edit_pages', { action: 'show', page: 'p3' })
    await expect(shown()).toHaveText('Ideas')
    await expect(page.getByLabel('Element text')).toHaveCount(0)
    await expect.poll(async () => (await saved())[0]).toEqual(['Cover', ['a', 'b']])
  })

  test('a drag ends with the page it was on, and goes on when only another page changes', async () => {
    await open()
    const from = await middle('a'), xOf = async (file: { elements: { id: string; x: number }[] }) => file.elements.find((e) => e.id === 'a')!.x
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 150, { steps: 4 })
    await app.call('create_elements', { page: 'p3', elements: [{ type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }] })
    await page.mouse.move(from.x + 30, from.y + 250, { steps: 4 })
    await page.mouse.up()
    await expect(shown()).toHaveText('Cover')
    const file = await app.saveAs()
    expect(await xOf(file)).toBeGreaterThan(20)
    expect(file.pages[1].elements).toHaveLength(1)

    // A selection being drawn does not go on over there.
    const c = (await page.getByTestId('canvas').boundingBox())!
    await page.mouse.move(c.x + 30, c.y + 150)
    await page.mouse.down()
    await page.mouse.move(c.x + 300, c.y + 400, { steps: 3 })
    await app.call('edit_pages', { action: 'show', page: 'p2' })
    await page.mouse.move(c.x + c.width - 10, c.y + c.height - 10, { steps: 3 })
    await page.mouse.up()
    await expect(page.locator('[data-layer][aria-selected=true]')).toHaveCount(0)
    expect((await saved())[1]).toEqual(['Screens', ['c']])
  })

  test('embedded pages run only on the open page and are not loaded again by other changes', async () => {
    await open([html('one', 0, 0)], [sheet('p2', 'Screens', [html('two', 0, 0), html('three', 300, 0)])])
    const frames = () => page.locator('iframe')
    await expect.poll(() => app['previews'].size).toBe(1)
    await row('Screens').click()
    await expect(frames()).toHaveCount(2)
    // The one from before is gone from the core as well.
    await expect.poll(() => [...app['previews'].values()].map((p) => p.html).filter((h) => h.includes('<p>one</p>')).length).toBe(0)
    await expect.poll(() => app['previews'].size).toBe(2)
    await expect(frames().first().contentFrame().getByText(/two|three/)).toBeVisible()
    let loads = 0
    page.on('framenavigated', (f) => { if (f.parentFrame()) loads++ })
    await app.call('create_elements', { page: 'p1', elements: [{ type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }] })
    await row('Screens').dblclick()
    await page.keyboard.type('Flow')
    await page.keyboard.press('Enter')
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('ArrowRight')
    await add().click()
    await page.keyboard.press('Enter')
    await expect(frames()).toHaveCount(0)
    expect(loads).toBe(0)
    await expect.poll(() => app['previews'].size).toBe(0)
    await row('Flow').click()
    await expect(frames().first().contentFrame().getByText(/two|three/)).toBeVisible()
  })

  test('a large page gives way to a small one and comes back', async () => {
    const many = (p: string) => [
      { id: `${p}-frame`, type: 'frame', name: p, x: 0, y: 0, w: 8000, h: 8000, rotation: 0, opacity: 1, fill: '#ffffff' },
      ...Array.from({ length: 600 }, (_, i) => rect(`${p}-${i}`, 100 + (i % 30) * 250, 100 + Math.floor(i / 30) * 350))
    ]
    await open(many('m'), [sheet('p2', 'Screens', [rect('c')]), sheet('p3', 'Ideas', many('n'))])
    const pictures = page.locator('.world .picture')
    await expect(pictures).toHaveCount(1, { timeout: 20_000 })
    await row('Screens').click()
    await expect(pictures).toHaveCount(0)
    await expect(element('c')).toBeInViewport({ ratio: 1 })
    await row('Ideas').click()
    // Another large page never shows the picture of the first.
    await expect(page.locator('[data-element^="n-"]').first()).toBeAttached()
    await expect(page.locator('[data-element^="m-"]')).toHaveCount(0)
    await expect(pictures).toHaveCount(1, { timeout: 20_000 })
    await row('Cover').click()
    await expect(page.locator('[data-layer^="m-"]').first()).toBeVisible()
    await expect(pictures).toHaveCount(1, { timeout: 20_000 })
  })

  test('the layers start at their top and nothing stays half done', async () => {
    await open(Array.from({ length: 60 }, (_, i) => rect(`r${i}`, i * 120)), [sheet('p2', 'Screens', Array.from({ length: 60 }, (_, i) => rect(`s${i}`, i * 120)))])
    const panel = page.getByRole('complementary', { name: 'Layers' })
    await panel.evaluate((p) => { p.scrollTop = p.scrollHeight })
    await expect(page.locator('[data-layer=r0]')).toBeInViewport({ ratio: 1 })
    // The title stays in sight above the rows.
    await expect(panel.getByRole('button', { name: 'Layers', exact: true })).toBeInViewport({ ratio: 1 })
    await page.locator('[data-layer=r0] .name').dblclick()
    await expect(page.getByLabel('Layer name')).toBeFocused()
    await app.call('edit_pages', { action: 'show', page: 'p2' })
    await expect(page.locator('[data-layer=s59]')).toBeInViewport({ ratio: 1 })
    await row('Cover').click()
    await expect(page.locator('[data-layer=r59]')).toBeInViewport({ ratio: 1 })
    await expect(page.getByLabel('Layer name')).toHaveCount(0)
    // A layer that is selected on the board is scrolled to, below the title.
    await app.call('select_elements', { ids: ['r0'] })
    await expect(page.locator('[data-layer=r0]')).toBeInViewport({ ratio: 1 })
    await app.call('select_elements', { ids: ['r59'] })
    const top = (await page.locator('[data-layer=r59]').boundingBox())!, head = (await page.locator('.layers-head').boundingBox())!
    expect(top.y).toBeGreaterThanOrEqual(head.y + head.height - 1)
    await expect(focused()).toHaveCount(0)
  })
})
