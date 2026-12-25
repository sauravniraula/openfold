import type { Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MenuCommand } from '../../src/shared/api'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

const menu = (id: MenuCommand) => app.menu(id)
const content = () => page.locator('section:not([hidden]) .cm-content')
const unsaved = () => page.getByLabel('Unsaved changes')
const tool = (name: string) => app.tool(name)
const mode = (name: 'Editor' | 'Split' | 'Preview') => page.locator('section:not([hidden])').getByRole('button', { name, exact: true }).click()

async function open(name: string, text: string) {
  const path = join(app.dir, name)
  writeFileSync(path, text)
  await app.openFile(path)
  await expect(app.tab()).toContainText(name)
  await expect(content()).toBeFocused()
  return path
}
/** Saves and reads the file back, so assertions see exactly what a user would get on disk. */
async function saved(path: string) {
  await menu('save')
  await expect(unsaved()).toHaveCount(0)
  return readFileSync(path, 'utf8')
}
const press = async (...keys: string[]) => { for (const k of keys) await page.keyboard.press(k) }
const DOC_START = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home'
const DOC_END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End'

test('opening a Windows file leaves it clean and editing keeps its line endings', async () => {
  const path = await open('crlf.md', '# One\r\n\r\ntwo\r\n')
  await expect(page.locator('.paper h1')).toHaveText('One')
  await page.waitForTimeout(200)
  await expect(unsaved()).toHaveCount(0)
  await press(DOC_START)
  await page.keyboard.type('x')
  await expect(unsaved()).toBeVisible()
  expect(await saved(path)).toBe('x# One\r\n\r\ntwo\r\n')
})

test('formats Markdown with shortcuts and continues lists', async () => {
  const path = await open('f.md', 'alpha beta')
  await press(DOC_END, 'ControlOrMeta+b')
  expect(await saved(path)).toBe('alpha **beta**')
  await press('ControlOrMeta+i')
  expect(await saved(path)).toBe('alpha ***beta***')
  await press('ControlOrMeta+b')
  expect(await saved(path)).toBe('alpha *beta*')
  await press('ControlOrMeta+i', 'ControlOrMeta+k')
  await page.keyboard.type('https://a.test')
  expect(await saved(path)).toBe('alpha [beta](https://a.test)')
  // Inside a link the same shortcut selects its address.
  await press('ControlOrMeta+k')
  await page.keyboard.type('b')
  expect(await saved(path)).toBe('alpha [beta](b)')
  await press('ControlOrMeta+z', 'ControlOrMeta+z', 'ControlOrMeta+z')
  await press('ControlOrMeta+a')
  await page.keyboard.type('- [x] one')
  await press('Enter')
  await page.keyboard.type('two')
  await press('Enter', 'Tab')
  await page.keyboard.type('nested')
  await press('Enter', 'Enter', 'Enter')
  await page.keyboard.type('after')
  expect(await saved(path)).toBe('- [x] one\n- [ ] two\n  - [ ] nested\nafter')
  // Formatting several list items keeps their markers outside the bold text.
  await press('ControlOrMeta+a', 'ControlOrMeta+b')
  expect(await saved(path)).toBe('- [x] **one**\n- [ ] **two**\n  - [ ] **nested**\n**after**')
  await press('ControlOrMeta+b')
  expect(await saved(path)).toBe('- [x] one\n- [ ] two\n  - [ ] nested\nafter')
})

test('highlights fenced code, including inside lists', async () => {
  await open('code.md', '```python\ndef f():\n    return "x"\n```\n\n- item\n\n  ```js\n  const a = 1\n  ```\n\n```nope\nconst\n```\n')
  await expect(content().locator('.hljs-keyword')).toHaveText(['def', 'return', 'const'])
  await expect(content().locator('.hljs-string')).toHaveText('"x"')
})

test('undoing on the board keeps the cursor, the editor history and redo', async () => {
  await page.getByRole('button', { name: /^Canvas/ }).click()
  await tool('Add Markdown document')
  await page.getByRole('button', { name: 'Edit source' }).click()
  await expect(content()).toBeFocused()
  await content().fill('first line\nsecond line')
  await page.waitForTimeout(900)
  await press(DOC_START, 'End')
  await page.keyboard.type(' ONE')
  await page.waitForTimeout(900)
  await press(DOC_END)
  await page.keyboard.type(' TWO')
  await press('ArrowUp', 'Home', 'ArrowRight', 'ArrowRight')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(content().locator('.cm-line')).toHaveText(['first line ONE', 'second line'])
  await expect(page.getByRole('button', { name: 'Redo' })).toBeEnabled()
  await content().focus()
  await page.keyboard.type('|')
  await expect(content().locator('.cm-line')).toHaveText(['fi|rst line ONE', 'second line'])
  // The editor undoes only what was typed in it, never the outside change.
  await press('ControlOrMeta+z')
  await expect(content().locator('.cm-line')).toHaveText(['first line ONE', 'second line'])
})

test('finds text from anywhere in the document, and Escape closes only the search', async () => {
  await page.getByRole('button', { name: /^Canvas/ }).click()
  await tool('Add Markdown document')
  await page.getByRole('button', { name: 'Open large editor' }).click()
  await mode('Preview')
  await page.getByRole('dialog').locator('.paper p').first().click()
  await press('ControlOrMeta+f')
  const find = page.locator('.cm-search').getByRole('textbox', { name: 'Find' })
  await expect(find).toBeFocused()
  await page.keyboard.type('tables')
  await press('Enter')
  await expect(page.locator('.cm-searchMatch-selected')).toHaveText('Tables')
  await page.screenshot({ path: join(__dirname, `../../test-results/editor-search.png`) })
  await press('Escape')
  await expect(find).toHaveCount(0)
  await expect(page.getByRole('dialog')).toBeVisible()
  // The first press only drops the selected match.
  await press('Escape', 'Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('refreshes an HTML page in place, keeping its scroll position', async () => {
  const path = await open('p.html', '<h1>Old</h1><div style="height:5000px"></div>')
  const frame = page.frameLocator('.html-preview')
  await expect(frame.locator('h1')).toHaveText('Old')
  await frame.locator('body').evaluate(() => window.scrollTo(0, 1200))
  await page.waitForTimeout(500)
  // Records what is on screen while the page is replaced: there must always be a loaded page.
  await page.evaluate(() => {
    const w = window as unknown as { gaps: number }
    w.gaps = 0
    const tick = () => { if (!document.querySelector('.html-preview[data-loaded]')) w.gaps++; requestAnimationFrame(tick) }
    tick()
  })
  await press(DOC_START, 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight')
  await page.keyboard.type('Very ')
  await expect(frame.locator('h1')).toHaveText('Very Old')
  expect(await frame.locator('body').evaluate(() => scrollY)).toBe(1200)
  await expect(page.locator('iframe')).toHaveCount(1)
  expect(await page.evaluate(() => (window as unknown as { gaps: number }).gaps)).toBe(0)
  expect(await saved(path)).toBe('<h1>Very Old</h1><div style="height:5000px"></div>')
})

test('a page that focuses its own field does not take the keyboard while you edit', async () => {
  const path = await open('focus.html', '<p>Text</p><input><script>document.querySelector("input").focus()</script>')
  await expect(page.frameLocator('.html-preview').locator('p')).toHaveText('Text')
  await press(DOC_START)
  for (const word of ['one ', 'two ', 'three ']) { await page.keyboard.type(word); await page.waitForTimeout(500) }
  await expect(content()).toBeFocused()
  expect(await saved(path)).toMatch(/^one two three <p>/)
})

test('menu undo reverts a formatting shortcut', async () => {
  await open('u.md', 'word')
  await press('ControlOrMeta+b')
  await expect(content()).toHaveText('**word**')
  await menu('undo')
  await expect(content()).toHaveText('word')
})

const long = Array.from({ length: 120 }, (_, i) => `## Section ${i}\n\n${'Some words that wrap in a narrow pane. '.repeat(i % 7 + 1)}\n\n\`\`\`\ncode ${i}\n\`\`\`\n`).join('\n')
/** The section nearest the middle of a pane. */
const middle = (selector: string) => page.evaluate((selector) => {
  const pane = [...document.querySelectorAll<HTMLElement>(selector)].find((e) => e.offsetParent)!, r = pane.getBoundingClientRect()
  let best = -1, at = Infinity
  for (const h of pane.querySelectorAll<HTMLElement>('h2, .cm-line')) {
    const m = /^(?:## )?Section (\d+)$/.exec(h.textContent!), d = Math.abs(h.getBoundingClientRect().top - r.top - r.height / 2)
    if (m && d < at) { at = d; best = Number(m[1]) }
  }
  return best
}, selector)

test('scrolls editor and preview together and keeps the place across modes and tabs', async () => {
  await open('long.md', long)
  const editor = (await page.locator('.cm-scroller').boundingBox())!, preview = (await page.locator('.pane.preview').boundingBox())!
  await page.mouse.move(editor.x + 100, editor.y + 100)
  for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 900); await page.waitForTimeout(40) }
  await expect.poll(async () => Math.abs((await middle('.cm-scroller')) - (await middle('.pane.preview')))).toBeLessThanOrEqual(1)
  const at = await middle('.cm-scroller')
  expect(at).toBeGreaterThan(10)
  await page.mouse.move(preview.x + 100, preview.y + 100)
  for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 900); await page.waitForTimeout(40) }
  await expect.poll(async () => Math.abs((await middle('.cm-scroller')) - (await middle('.pane.preview')))).toBeLessThanOrEqual(1)
  const now = await middle('.pane.preview')
  expect(now).toBeGreaterThan(at + 5)
  await mode('Editor')
  await expect.poll(async () => Math.abs((await middle('.cm-scroller')) - now)).toBeLessThanOrEqual(1)
  await mode('Preview')
  await expect.poll(async () => Math.abs((await middle('.pane.preview')) - now)).toBeLessThanOrEqual(1)
  await mode('Split')
  await open('other.md', '# Other')
  await page.getByRole('tab', { name: 'long.md' }).click()
  await expect.poll(async () => Math.abs((await middle('.cm-scroller')) - now)).toBeLessThanOrEqual(1)
  await expect.poll(async () => Math.abs((await middle('.pane.preview')) - now)).toBeLessThanOrEqual(1)
  // Showing a document lets you type straight away.
  await expect(content()).toBeFocused()
})

test('resizes the split by dragging across a page and with the keyboard', async () => {
  await open('p.html', '<h1>Page</h1>')
  await expect(page.frameLocator('.html-preview').locator('h1')).toHaveText('Page')
  const bar = page.getByRole('separator', { name: 'Resize panes' }), source = page.locator('.pane.source')
  const before = (await source.boundingBox())!, b = (await bar.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + 200)
  await page.mouse.down()
  await page.mouse.move(b.x + 250, b.y + 220, { steps: 6 })
  await page.mouse.up()
  const wide = (await source.boundingBox())!.width
  expect(Math.abs(wide - before.width - 250)).toBeLessThan(8)
  await page.mouse.move(b.x - 100, b.y + 220)
  expect((await source.boundingBox())!.width).toBe(wide)
  await bar.focus()
  await press('ArrowLeft')
  expect((await source.boundingBox())!.width).toBeLessThan(wide)
  await mode('Editor')
  expect((await source.boundingBox())!.width).toBeGreaterThan(1200)
  await mode('Split')
  expect((await source.boundingBox())!.width).toBeLessThan(wide)
  await bar.dblclick()
  expect((await source.boundingBox())!.width).toBeCloseTo(before.width, 0)
})

test('places the cursor where you click in a card at any zoom', async () => {
  await page.getByRole('button', { name: /^Canvas/ }).click()
  await tool('Add Markdown document')
  await page.getByRole('button', { name: 'Edit source' }).click()
  await content().fill(Array.from({ length: 40 }, (_, i) => `line ${String(i).padStart(2, '0')} abcdefghij`).join('\n'))
  await press(DOC_START)
  const canvas = (await page.getByTestId('canvas').boundingBox())!
  for (const wheel of [0, -60, -50, 60, 60, 60]) {
    // Zooming happens while the editor is open, so its idea of the scale must follow.
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
    if (wheel) { await page.keyboard.down('ControlOrMeta'); await page.mouse.wheel(0, wheel); await page.keyboard.up('ControlOrMeta') }
    await page.waitForTimeout(50)
    for (const line of [2, 8]) {
      const at = await content().evaluate((c, line) => {
        const l = [...c.querySelectorAll('.cm-line')].find((x) => x.textContent!.startsWith(`line ${String(line).padStart(2, '0')}`))!
        const text = document.createTreeWalker(l, NodeFilter.SHOW_TEXT).nextNode()!, r = document.createRange()
        r.setStart(text, 11); r.setEnd(text, 12)
        const b = r.getBoundingClientRect()
        return { x: b.left + b.width * 0.2, y: b.top + b.height / 2, left: b.left, top: b.top, h: b.height }
      }, line)
      await page.mouse.click(at.x, at.y)
      expect(await page.evaluate(() => { const s = getSelection()!; return [s.focusNode!.textContent, s.focusOffset] })).toEqual([`line ${String(line).padStart(2, '0')} abcdefghij`, 11])
      await expect.poll(async () => {
        const caret = (await page.locator('.cm-cursor-primary').boundingBox())!
        return Math.abs(caret.x - at.left) < 2 && Math.abs(caret.y - at.top) < at.h / 3
      }).toBe(true)
    }
  }
})

test('typing in a card that is partly off screen does not shift the board', async () => {
  await page.getByRole('button', { name: /^Canvas/ }).click()
  await tool('Add Markdown document')
  await page.getByRole('button', { name: 'Edit source' }).click()
  await content().fill('line\n'.repeat(40))
  const canvas = (await page.getByTestId('canvas').boundingBox())!
  await page.mouse.move(canvas.x + 20, canvas.y + 20)
  await page.mouse.wheel(0, -520)
  await page.keyboard.type('zzz')
  await press(DOC_END)
  await page.keyboard.type('end')
  expect(await page.getByTestId('canvas').evaluate((c) => [c.scrollLeft, c.scrollTop])).toEqual([0, 0])
  // Escape leaves the editor and shows the preview again, once a completion lookup started by typing is over.
  await page.waitForTimeout(300)
  await press('Escape')
  await expect(content()).toHaveCount(0)
  await expect(page.locator('.doc-card .markdown-body')).toContainText('end')
})

test('dropping a file on the editor does not paste its contents', async () => {
  await open('d.md', 'keep')
  await app.drop(content(), { name: 'x.md', content: 'DROPPED', type: 'text/markdown' })
  await expect(app.tab()).toContainText('x.md')
  await page.getByRole('tab', { name: 'd.md' }).click()
  await expect(content()).toHaveText('keep')
})

test('typing stays responsive in a large document', async () => {
  const text = Array.from({ length: 12000 }, (_, i) => `Paragraph ${i} with **bold** text, a [link](https://a.test) and \`code\`.\n`).join('\n')
  await open('big.md', text)
  const first = page.locator('.markdown-body p').first()
  await expect(first).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(500)
  await app.load('lib/markdown.ts', 'md')
  await press(DOC_START)
  const { cost, full, renders } = await page.evaluate(async (text) => {
    // What each key would cost at the very least if it rendered the whole document.
    const { renderMarkdown } = (window as unknown as { md: typeof import('../../src/renderer/src/lib/markdown') }).md
    const start = performance.now()
    renderMarkdown(text)
    const full = performance.now() - start
    let renders = 0
    const seen = new MutationObserver(() => { renders++ })
    seen.observe(document.querySelector('.markdown-body')!, { childList: true })
    // Time from each edit until the next frame can be painted.
    const times: number[] = []
    for (let i = 0; i < 12; i++) {
      const t = performance.now()
      document.execCommand('insertText', false, 'k')
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
      times.push(performance.now() - t)
    }
    seen.disconnect()
    return { cost: times.sort((a, b) => a - b)[6], full, renders }
  }, text)
  console.log(`median time per key: ${Math.round(cost)} ms, whole document: ${Math.round(full)} ms, previews drawn for 12 keys: ${renders}`)
  expect(cost).toBeLessThan(full / 2)
  expect(renders).toBeLessThan(6)
  await expect(first).toContainText('kkkkkkkkkkkkParagraph 0', { timeout: 20_000 })
})
