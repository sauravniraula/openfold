import type { Locator, Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page, dir: string
test.beforeEach(({ app: a, page: p }) => { app = a; page = p; dir = a.dir })

/** Opens Markdown as a file in its own folder and returns its preview. */
async function open(text: string, name = 'note.md'): Promise<Locator> {
  const path = join(dir, 'docs', name)
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(path, text)
  await app.openFile(path)
  await expect(app.tab()).toContainText(name, { timeout: 30_000 })
  const body = page.locator('section:not([hidden]) .markdown-body')
  await expect(body).not.toBeEmpty({ timeout: 30_000 })
  return body
}
const svg = (w: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="10"><rect width="${w}" height="10"/></svg>`
const left = (l: Locator) => l.evaluate((e) => e.getBoundingClientRect().left)

test('renders GitHub-flavoured Markdown', async () => {
  const md = await open(`| L | C | R | N |
|:--|:-:|--:|---|
| a | b | c | d |

- [x] **bold** first
- [ ] \`code\` first
  - [ ] nested, long enough to wrap ${'again and '.repeat(20)}
- plain [ ] box

~~gone~~ www.example.com, https://x.io/a_b. me@example.com README.md

\`\`\`js
const a = 1
\`\`\`

\`\`\`
plain <b>
\`\`\`

\`\`\`nosuchlang
other
\`\`\`
`)
  expect(await md.locator('td').evaluateAll((c) => c.map((e) => getComputedStyle(e).textAlign))).toEqual(['left', 'center', 'right', 'left'])
  await expect(md.getByRole('checkbox')).toHaveCount(3)
  await expect(md.getByRole('checkbox', { checked: true })).toHaveCount(1)
  await expect(md.locator('li.task').first()).toHaveText('✓bold first')
  // A nested task steps in from its parent, and wrapped text does not run under the box.
  const [outer, , inner] = await md.getByRole('checkbox').all()
  expect(await left(inner)).toBeGreaterThan((await left(outer)) + 15)
  const item = md.locator('li.task li.task')
  expect(await item.evaluate((e) => {
    const r = document.createRange()
    r.selectNodeContents(e.lastChild!)
    const lines = [...r.getClientRects()]
    return lines.length > 1 && Math.abs(lines[0].left - lines.at(-1)!.left) < 1.5
  })).toBe(true)
  await expect(md.locator('s')).toHaveText('gone')
  expect(await md.locator('p a').evaluateAll((a) => a.map((e) => e.getAttribute('href')))).toEqual(['http://www.example.com', 'https://x.io/a_b', 'mailto:me@example.com'])
  await expect(md.locator('pre').nth(0).locator('.hljs-keyword')).toHaveText('const')
  await expect(md.locator('pre').nth(1)).toHaveText('plain <b>')
  await expect(md.locator('pre').nth(2)).toHaveText('other')
})

test('lists footnotes in the order they are cited', async () => {
  const md = await open(`One[^b], two[^a], again[^B]. Missing[^zz]. \`[^a]\`

[^a]: First **defined**
continued.
[^b]: Second

    with a paragraph citing[^c].
[^c]: Nested
[^unused]: Never shown

After.
`)
  const notes = md.locator('.footnotes > ol > li')
  await expect(notes).toHaveCount(3)
  await expect(notes.nth(0)).toContainText('with a paragraph citing3.')
  await expect(notes.nth(1)).toHaveText(/^\s*First defined\s+continued\. ↩\s*$/)
  await expect(notes.nth(2)).toContainText('Nested')
  await expect(md.locator('> p').first()).toHaveText('One1, two2, again1. Missing[^zz]. [^a]')
  await expect(md).not.toContainText('Never shown')
  await expect(md.locator('> p').nth(1)).toHaveText('After.')
})

test('follows links inside a document without moving the app', async () => {
  const filler = 'Text.\n\n'.repeat(80)
  const text = `[code](#the-api--more) [second](#same-1) [accent](#café) [raw](#spot) [none](#nowhere) [note][^1]\n\nx[^1]\n\n${filler}## The \`API\` & more\n\n${filler}## Same\n\n## Same\n\n${filler}## Café\n\n${filler}<a name="spot"></a>Spot\n\n${filler}[up](#top)\n\n${filler}[^1]: Note\n\n# location\n`
  await open(text, 'other.md')
  const md = await open(text)
  // Ids are prefixed, so a heading cannot shadow a global by name.
  expect(await page.evaluate(() => [document.getElementById('location'), document.querySelectorAll('[id^=user-content-]').length > 0])).toEqual([null, true])
  const offset = (l: Locator) => l.evaluate((e) => Math.round(e.getBoundingClientRect().top - e.closest('.pane')!.getBoundingClientRect().top))
  for (const [link, target] of [['code', 'h2 >> nth=0'], ['second', 'h2 >> nth=2'], ['accent', 'h2 >> nth=3'], ['raw', '[name$=spot]']]) {
    await md.getByRole('link', { name: link, exact: true }).click()
    expect(Math.abs(await offset(md.locator(target))), link).toBeLessThan(3)
  }
  await md.getByRole('link', { name: 'up' }).click()
  expect(Math.abs(await offset(md))).toBeLessThan(3)
  await md.getByRole('link', { name: 'none' }).click()
  await md.locator('sup a').first().click()
  await expect(md.locator('.footnotes li')).toBeInViewport()
  expect(await page.evaluate(() => {
    const scrolled = [...document.querySelectorAll('*')].filter((e) => e.scrollTop > 0 && !e.closest('.cm-editor'))
    return scrolled.map((e) => [e.className, !!e.closest('section[hidden]')])
  })).toEqual([['pane preview markdown', false]])
})

test('removes anything that could run, submit or cover the app', async () => {
  const md = await open(`Safe

<script>window.pwned=1</script><img src="https://img.test/x" onerror="window.pwned=1"><svg onload="window.pwned=1"><a xlink:href="javascript:window.pwned=1"><text>s</text></a></svg>
<math><mtext><table><mglyph><style><img src=x onerror="window.pwned=1"></style></mglyph></table></mtext></math>
<iframe src="https://example.com" srcdoc="<script>parent.pwned=1</script>"></iframe><object data="x"></object><embed src="x"><base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=https://evil.test"><link rel="stylesheet" href="x">
<form action="https://evil.test"><input name="q"><button>Go</button></form><style>*{display:none}</style>

<a class="l" href="javascript:window.pwned=1">js</a> <a class="l" href="java&#10;script:window.pwned=1">split</a> <a class="l" href="data:text/html,<script>1</script>">data</a> <a class="l" href="vbscript:x">vb</a> <a class="l" href="file:///etc/passwd">file</a> <a class="l" href="preview://localhost/other/">preview</a> <a class="l" href="http://preview.localhost/other/">preview2</a>

[md js](javascript:alert(1)) [md file](file:///etc/passwd) [md preview](preview://localhost/other/x)

<div class="modal toast task" style="position:fixed;inset:0;z-index:99" id="root" data-handle="nw" data-ui popover>Cover</div>

<main><header>Kept</header></main>

<td style="text-align:center;position:fixed">x</td>
`)
  await expect(md).toContainText('Cover')
  await expect(md).toContainText('Kept')
  await md.getByText('md js').click()
  expect(await page.evaluate(() => 'pwned' in window)).toBe(false)
  expect(app.opened).toEqual([])
  await expect(md.locator('script,style,iframe,object,embed,base,meta,link,form,input,button,svg,math,header,main')).toHaveCount(0)
  expect(await md.evaluate((root) => {
    const bad: string[] = []
    for (const e of root.querySelectorAll('*')) for (const a of e.attributes) {
      if (/^(on|data-|style$|popover)/.test(a.name) || (/^(href|src)$/.test(a.name) && !/^https:/.test(a.value))) bad.push(`${e.tagName} ${a.name}=${a.value}`)
    }
    return bad
  })).toEqual([])
  const cover = md.getByText('Cover')
  expect(await cover.evaluate((e) => [e.className, e.id, getComputedStyle(e).position])).toEqual(['task', 'user-content-root', 'static'])
})

test('resolves images against the folder of the document', async () => {
  mkdirSync(join(dir, 'docs', 'my pics'), { recursive: true })
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'docs', 'my pics', 'a b.svg'), svg(31))
  writeFileSync(join(dir, 'docs', '100%.svg'), svg(32))
  writeFileSync(join(dir, 'docs', 'up.svg'), svg(33))
  writeFileSync(join(dir, 'up.svg'), svg(34))
  const md = await open(`![angle](<my pics/a b.svg>) ![coded](./my%20pics/a%20b.svg) <img alt=raw src="my pics/a b.svg"> <img alt=inside src="my pics/../my pics/a b.svg">
![percent](100%.svg) <img alt=percent-raw src="100%.svg"> <picture><source srcset="100%25.svg 1x,100%25.svg 2x"><img alt=set src="up.svg"></picture>

![up](../up.svg) ![upper](<../../some dir/x.png?v=1>)

<img alt=share src="//cdn.test/x.png"> <img alt=slashes src="\\\\cdn.test\\x.png"> <img alt=tab src="/&#9;/cdn.test/x.png"> <img alt=file src="file:///etc/x.png"> <img alt=other src="preview://other/x.png"> [share](//cdn.test/page)
`)
  const img = (alt: string) => md.locator(`img[alt="${alt}"]`)
  for (const [alt, width] of [['angle', 31], ['coded', 31], ['raw', 31], ['inside', 31], ['percent', 32], ['percent-raw', 32]] as const) {
    await expect.poll(() => img(alt).evaluate((i: HTMLImageElement) => i.naturalWidth), alt).toBe(width)
  }
  await expect.poll(() => img('set').evaluate((i: HTMLImageElement) => i.currentSrc)).toMatch(/\/100%25\.svg$/)
  // Never the same-named file from the wrong folder.
  expect(await img('up').getAttribute('src')).toMatch(/^http:\/\/preview\.localhost\/[^/]+\/\.\.%2Fup\.svg$/)
  expect(await img('up').evaluate((i: HTMLImageElement) => i.decode().then(() => i.naturalWidth, () => 0))).not.toBe(33)
  expect(await img('upper').getAttribute('src')).toMatch(/\/\.\.%2F\.\.%2Fsome%20dir\/x\.png\?v=1$/)
  // On file:// these would otherwise reach for a network share.
  for (const alt of ['share', 'slashes', 'tab']) expect(await img(alt).getAttribute('src'), alt).toMatch(/^https:\/\/cdn\.test[/\\]x\.png$/)
  for (const alt of ['file', 'other']) expect(await img(alt).getAttribute('src'), alt).toBeNull()
  await expect(md.getByRole('link', { name: 'share' })).toHaveAttribute('href', 'https://cdn.test/page')
})

for (const base of ['preview://localhost/doc-1/', 'http://preview.localhost/doc-1/']) {
  test(`keeps images inside ${base}`, async () => {
    // The address differs by system: a scheme on macOS and Linux, a host on Windows.
    await page.evaluate((url) => { window.api.setPreview = async () => url }, base)
    const md = await open(`![a](<pics/a b.png>) ![b](/root.png) ![c](../up.png) <img src="..\\up.png"> <img src="%2e%2e/up.png"> <img src="a/../../up.png">

<img src="preview://localhost/x/1.png"> <img src="http://preview.localhost/x/1.png"> [no](preview://localhost/x/) [no](http://preview.localhost/x/)
`)
    const src = () => md.locator('img').evaluateAll((l) => l.map((i) => i.getAttribute('src')))
    await expect.poll(src).toEqual([
      `${base}pics/a%20b.png`, `${base}root.png`, ...Array(4).fill(`${base}..%2Fup.png`), 'preview://localhost/x/1.png', 'http://preview.localhost/x/1.png'
    ])
    await expect(md.locator('a[href]')).toHaveCount(0)
  })
}

const WIDE = `## Wide

| Option | Description | Where |
|---|---|---|
| Enabled | ${'Words that wrap. '.repeat(8)} | https://example.com/${'path/'.repeat(12)} |

\`\`\`js
const s = "${'x'.repeat(200)} END"
\`\`\`

<img width="2000" height="1000" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==">
`

test('fits code and tables into a card, and scrolls them in the preview', async () => {
  const md = await open(WIDE)
  expect(await md.locator('pre').evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true)
  // The scrolling pane around the document.
  expect(await md.evaluate((e) => { const pane = e.closest('.pane')!; return pane.scrollWidth - pane.clientWidth })).toBe(0)

  await app.menu('new-canvas')
  await page.getByRole('button', { name: 'Add Markdown document' }).click()
  const card = page.locator('[data-kind=markdown]')
  await card.getByRole('button', { name: 'Edit source' }).click()
  await card.locator('.cm-content').fill(WIDE)
  await card.getByRole('button', { name: 'Show preview' }).click()
  await expect(card.locator('td')).toHaveCount(3)
  expect(await card.locator('.doc-scroll').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
  // Only the long address breaks; the short word beside it stays in one piece.
  expect(await card.locator('td').first().evaluate((e) => {
    const r = document.createRange()
    r.selectNodeContents(e)
    return r.getClientRects().length
  })).toBe(1)
  const box = (await card.locator('img').boundingBox())!
  expect(box.width / box.height).toBeCloseTo(1, 1)
})

test('exports long code and wide tables without cutting them off', async () => {
  await open(WIDE)
  const svg = (await app.exportAs('svg')).toString()
  await expect(page.getByRole('status')).toContainText('Exported to')
  // Every word has its own position, so the furthest one shows whether the line fits.
  const { text, right } = await page.evaluate((svg) => {
    const host = document.createElement('div')
    host.innerHTML = svg.slice(svg.indexOf('<svg'))
    document.body.append(host)
    const x = host.firstElementChild!.getBoundingClientRect().left, all = [...host.querySelectorAll('text')]
    const r = { text: all.map((t) => t.textContent).join(''), right: Math.max(...all.map((t) => t.getBoundingClientRect().right - x)) }
    host.remove()
    return r
  }, svg)
  expect(text).toContain('END')
  // The text column is 760 wide and starts at 40.
  expect(right).toBeLessThanOrEqual(801)
})

test('renders, links and fits a document that mixes everything', async () => {
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs', 'a b.svg'), svg(31))
  const md = await open(`[go](#far-away) x[^1] www.example.com\n\n- [x] **done**\n  - [ ] nested\n\n![pic](<a b.svg>) ![up](../a%20b.svg)\n\n<div class="modal" style="position:fixed" onclick="1">Cover</div>\n\n${WIDE}\n\n${'Text.\n\n'.repeat(60)}## Far away\n\n${'Text.\n\n'.repeat(60)}[^1]: Note\n`)
  await expect(md.locator('h2')).toHaveCount(2)
  await expect.poll(() => md.locator('img[alt=pic]').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(31)
  await expect(md.locator('img[alt=up]')).toHaveAttribute('src', /^http:\/\/preview\.localhost\/[^/]+\/\.\.%2Fa%20b\.svg$/)
  await expect(md.getByRole('checkbox')).toHaveCount(2)
  await expect(md.locator('.footnotes li')).toContainText('Note')
  expect(await md.getByText('Cover').evaluate((e) => e.attributes.length)).toBe(0)
  await md.getByRole('link', { name: 'www.example.com' }).click()
  await expect.poll(() => app.opened).toEqual(['http://www.example.com/'])
  await md.getByRole('link', { name: 'go' }).click()
  expect(await md.locator('h2').nth(1).evaluate((e) => Math.abs(e.getBoundingClientRect().top - e.closest('.pane')!.getBoundingClientRect().top))).toBeLessThan(3)
  // The layout used by cards and exports: everything fits, and short words stay whole.
  const card = await md.evaluate((e) => {
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;left:0;top:0;width:340px'
    host.className = 'markdown-body'
    host.innerHTML = e.innerHTML
    document.body.append(host)
    const r = document.createRange()
    r.selectNodeContents(host.querySelector('td')!)
    return [host.scrollWidth, r.getClientRects().length]
  })
  expect(card).toEqual([340, 1])
})

test('stays usable with a very large document', async () => {
  const section = (i: number) => `## Section ${i}\n\nSome **bold** text, \`code\` and a [link](#section-1).\n\n- [x] done\n\n| a | b |\n|--|--|\n| ${i} | 2 |\n\n`
  const md = await open(`\`\`\`json\n${JSON.stringify(Array.from({ length: 20_000 }, (_, id) => ({ id })))}\n\`\`\`\n\n${Array.from({ length: 1000 }, (_, i) => section(i)).join('')}`)
  await expect(md.locator('h2')).toHaveCount(1000)
  // Colouring this one block alone would add over a hundred thousand elements.
  await expect(md.locator('pre span')).toHaveCount(0)
  await page.locator('.cm-content').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('ControlOrMeta+ArrowUp')
  await page.keyboard.type('Typed\n\n')
  await expect(md.locator('> p').first()).toHaveText('Typed')
})
