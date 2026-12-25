import type { Page } from '@playwright/test'
import type { Api, OpenedFile } from '../../src/shared/api'
import { expect, test } from './harness'

type Save = Parameters<Api['save']>[0]
type Answer = 'save' | 'discard' | 'cancel'
/** Native answers that the test hands out one at a time, to overlap things that are usually too fast to. */
interface Held {
  saves: Save[]
  asked: string[]
  finished: boolean[]
  closed: number
  save(result: { path: string; name: string; version?: string } | null | string): void
  answer(a: Answer): void
}
const held = (page: Page) => page.evaluate(() => {
  const h = window as unknown as { held: Held; api: Api }
  let save: ((r: never) => void)[] = [], answer: ((a: Answer) => void)[] = []
  h.held = {
    saves: [], asked: [], finished: [], closed: 0,
    save: (r) => save.shift()!(r as never), answer: (a) => answer.shift()!(a)
  }
  // The Rust core rejects with plain strings.
  h.api.save = (args) => new Promise((ok, no) => { h.held.saves.push(args); save.push((r: unknown) => (typeof r === 'string' ? no(r) : ok(r as never))) })
  h.api.confirmClose = (name) => new Promise((ok) => { h.held.asked.push(name); answer.push(ok) })
  h.api.finishClose = (proceed) => { h.held.finished.push(proceed) }
  h.api.closeWindow = () => { h.held.closed++ }
})
const state = (page: Page) => page.evaluate(() => { const { saves, asked, finished, closed } = (window as unknown as { held: Held }).held; return { saves, asked, finished, closed } })
const save = (page: Page, r: Parameters<Held['save']>[0]) => page.evaluate((r) => (window as unknown as { held: Held }).held.save(r), r)
const answer = (page: Page, a: Answer) => page.evaluate((a) => (window as unknown as { held: Held }).held.answer(a), a)

const file = (name: string, content: string, version = '1'): OpenedFile => ({ path: `/docs/${name}`, name, kind: 'markdown', content, version })
const editor = (page: Page) => page.locator('section:not([hidden]) .cm-content')
const unsaved = (page: Page) => page.getByLabel('Unsaved changes')
/** Settles whatever the page would still do on its own. */
const idle = (page: Page) => page.waitForTimeout(150)

test.beforeEach(async ({ app, page }) => { void app; await held(page) })

test('overlapping saves write one after the other, and only what is still unsaved', async ({ app, page }) => {
  await app.emit('open-file', file('a.md', 'one'))
  await editor(page).pressSequentially('A')
  await app.menu('save'); await app.menu('save')
  await editor(page).pressSequentially('B')
  await app.menu('save'); await idle(page)
  expect((await state(page)).saves).toMatchObject([{ path: '/docs/a.md', content: 'Aone', version: '1' }])

  await save(page, { path: '/docs/a.md', name: 'a.md', version: '2' })
  await expect(unsaved(page)).toHaveCount(1)
  await expect.poll(async () => (await state(page)).saves.length).toBe(2)
  expect((await state(page)).saves[1]).toMatchObject({ content: 'ABone', version: '2' })
  await save(page, { path: '/docs/a.md', name: 'a.md', version: '3' })
  await expect(unsaved(page)).toHaveCount(0)
  await idle(page)
  expect((await state(page)).saves).toHaveLength(2)
})

test('a cancelled save dialog is not followed by another one', async ({ app, page }) => {
  await app.menu('new-markdown')
  await editor(page).pressSequentially('x')
  await app.menu('save'); await app.menu('save')
  await save(page, null); await idle(page)
  expect((await state(page)).saves).toHaveLength(1)
  await expect(unsaved(page)).toHaveCount(1)
})

test('says why a save failed and keeps the changes', async ({ app, page }) => {
  await app.emit('open-file', file('a.md', 'one')); await app.emit('open-file', file('b.md', 'two'))
  await editor(page).pressSequentially('x')
  await app.menu('save-as')
  expect((await state(page)).saves[0]).toMatchObject({ path: null, taken: ['/docs/a.md'] })
  await save(page, 'The disk is full.')
  await expect(page.getByRole('status')).toContainText('Could not save: The disk is full.')
  await expect(unsaved(page)).toHaveCount(1)
})

test('closing asks about each unsaved document and stops at Cancel', async ({ app, page }) => {
  for (const n of ['a.md', 'b.md', 'c.md']) await app.emit('open-file', file(n, n))
  await app.emit('close-request')
  await expect.poll(async () => (await state(page)).finished).toEqual([true])
  for (const n of [0, 2]) { await page.getByRole('tab').nth(n).click(); await editor(page).pressSequentially('x') }

  await app.emit('close-request'); await app.emit('close-request')
  await expect.poll(async () => (await state(page)).asked).toEqual(['a.md'])
  await answer(page, 'discard')
  await expect.poll(async () => (await state(page)).asked).toEqual(['a.md', 'c.md'])
  await answer(page, 'cancel')
  await expect.poll(async () => (await state(page)).finished).toEqual([true, false])
  await expect(page.getByRole('tab')).toHaveCount(3)
  await expect(unsaved(page)).toHaveCount(2)

  await app.emit('close-request'); await answer(page, 'discard')
  await expect.poll(async () => (await state(page)).asked.length).toBe(4)
  await answer(page, 'save')
  await expect.poll(async () => (await state(page)).saves.length).toBe(1)
  // Typed while the file is written: not saved, so it asks once more instead of losing it.
  await editor(page).pressSequentially('y')
  await save(page, { path: '/docs/c.md', name: 'c.md', version: '2' })
  await expect.poll(async () => (await state(page)).asked.length).toBe(5)
  await answer(page, 'discard')
  await expect.poll(async () => (await state(page)).finished).toEqual([true, false, true])
})

test('closing waits for a save that is under way', async ({ app, page }) => {
  await app.emit('open-file', file('a.md', 'one'))
  await editor(page).pressSequentially('x')
  await app.menu('save'); await app.emit('close-request'); await idle(page)
  expect(await state(page)).toMatchObject({ asked: [], finished: [] })
  await save(page, { path: '/docs/a.md', name: 'a.md', version: '2' })
  await expect.poll(async () => (await state(page)).finished).toEqual([true])
  expect((await state(page)).asked).toEqual([])
})

test('Windows line endings survive, and opening such a file changes nothing', async ({ app, page }) => {
  await app.emit('open-file', file('dos.md', 'a\r\nb\r\n'))
  await expect(editor(page)).toContainText('b')
  await idle(page)
  await expect(unsaved(page)).toHaveCount(0)
  await editor(page).pressSequentially('x')
  await app.menu('save')
  expect((await state(page)).saves[0].content).toBe('xa\r\nb\r\n')
})

test('opening a file again shows what is on disk, unless there are unsaved changes', async ({ app, page }) => {
  await app.emit('open-file', file('a.md', 'old')); await app.emit('open-file', file('b.md', 'other'))
  await app.emit('open-file', file('a.md', 'new', '2'))
  await expect(page.getByRole('tab')).toHaveText(['a.md', 'b.md'])
  await expect(editor(page)).toHaveText('new')
  await editor(page).pressSequentially('my ')
  await app.emit('open-file', file('a.md', 'newer', '3'))
  await expect(editor(page)).toHaveText('my new')
  await app.menu('save')
  expect((await state(page)).saves[0].version, 'the core can tell that the file has changed since').toBe('2')
})

test('Close Tab without a tab closes the window', async ({ app, page }) => {
  await app.menu('new-canvas')
  await app.menu('close-tab')
  await expect(page.getByRole('tab')).toHaveCount(0)
  expect((await state(page)).closed).toBe(0)
  await app.menu('close-tab')
  expect((await state(page)).closed).toBe(1)
})

test('exporting a selected frame includes what is inside it', async ({ app, page }) => {
  await app.newCanvas()
  await app.tool('Frame'); await app.drag(0, 0, 300, 200)
  await app.tool('Rectangle'); await app.drag(60, 60, 160, 120)
  await app.tool('Ellipse'); await app.drag(380, 60, 460, 120)
  const o = await app.origin()
  await page.mouse.click(o.x + 20, o.y + 180)
  const svg = (await app.exportAs('svg')).toString()
  expect(svg, 'only the selection').not.toContain('<ellipse')
  // One for the frame, one for the rectangle in it.
  expect(svg.match(/<rect\b/g)!.length).toBeGreaterThan(1)
})
