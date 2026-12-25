import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

type Any = Record<string, any>
const svg = (body: string, attrs = 'width="200" height="200" viewBox="0 0 200 200"') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${body}</svg>`
const url = (s: string) => `data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}`
const image = (id: string, s: string, x: number, y: number, w: number, h: number, more: Any = {}) => ({ id, type: 'image', src: url(s), x, y, w, h, rotation: 0, opacity: 1, ...more })
const rect = (id: string, x: number, y: number, more: Any = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w: 40, h: 40, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#000000', strokeWidth: 0, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...more })
const toast = (page: Page) => page.locator('.toast')
const count = (page: Page, n: number) => expect(page.locator('section:not([hidden]) [data-element]')).toHaveCount(n)

/** The share of pixels that clearly differ between two pictures of the same size. */
const differ = (page: Page, a: string, b: string): Promise<number> => page.evaluate(async (all) => {
  const [p, q] = await Promise.all(all.map(async (src) => {
    const i = new Image()
    await new Promise((ok, no) => { i.onload = ok; i.onerror = () => no(new Error(`unreadable: ${src.slice(0, 80)}`)); i.src = src })
    const c = Object.assign(document.createElement('canvas'), { width: 600, height: 600 }), g = c.getContext('2d')!
    g.fillStyle = '#f6f7f9'
    g.fillRect(0, 0, 600, 600)
    g.drawImage(i, 0, 0, 600, 600)
    return g.getImageData(0, 0, 600, 600).data
  }))
  let n = 0
  for (let i = 0; i < p.length; i += 4) if (Math.max(...[0, 1, 2].map((k) => Math.abs(p[i + k] - q[i + k]))) > 60) n++
  return n / (p.length / 4)
}, [a, b])

/** Converts a picture of 200 by 200 on a board of its own, and compares what the board then exports with it. */
async function expectSame(app: Harness, source: string, missing: string[] = [], limit = 0.002) {
  await app.call('create_document', { kind: 'board' })
  const made = await app.call('add_svg', { svg: source, x: 0, y: 0, width: 200, height: 200 })
  expect(made.not_converted ?? []).toEqual(missing)
  // An edge that is almost nothing makes the export as large as the picture.
  await app.call('create_elements', { elements: [{ type: 'rectangle', x: 0, y: 0, width: 200, height: 200, fill: 'none', stroke_width: 0 }] })
  const out = (await app.exportAs('svg')).toString(), inner = out.replace(/width="[\d.]+" height="[\d.]+" viewBox="0 0 [\d.]+ [\d.]+"/, 'width="200" height="200" viewBox="32 32 200 200"')
  expect(out).not.toMatch(/NaN|undefined|Infinity/)
  const off = await differ(app.page, url(source), url(inner))
  expect(off, `${(off * 100).toFixed(2)}% differs: ${source.slice(0, 300)}`).toBeLessThan(limit)
  return made
}

const SAME: [name: string, source: string, missing?: string[]][] = [
  ['every path command', svg('<path fill="#d93a34" d="M20 20h60v30H50V80L20 60z m100 0 c20-20 40 20 60 0 s10 60-20 50 q-20 30-40 0 t-10-40z"/><path fill="none" stroke="#2f5bea" stroke-width="5" d="M20 120a30 20 30 1 1 50 20A25 25 0 0 0 100 170a40 15 0 0160-20.5M100 100l10-10-20-5"/>')],
  ['basic shapes', svg('<rect x="10" y="10" width="60" height="40" fill="teal"/><rect x="80" y="10" width="60" height="40" rx="12" fill="gold" stroke="navy" stroke-width="4"/><rect x="150" y="10" width="40" height="60" rx="20" ry="8" fill="tomato"/><rect x="10" y="70" width="50" height="40" fill="#fff" stroke="#000" stroke-width="8"/><circle cx="100" cy="95" r="25" fill="none" stroke="green" stroke-width="6"/><ellipse cx="160" cy="110" rx="30" ry="15" fill="purple"/><line x1="10" y1="140" x2="90" y2="180" stroke="#000" stroke-width="10"/><polyline points="100,190 120,140 140,190" fill="none" stroke="red" stroke-width="6"/><polygon points="150,190 170,140 190,190 150,190" fill="blue"/>')],
  ['ends and corners', svg(['butt', 'round', 'square'].map((c, i) => `<path d="M30 ${20 + i * 25}h60" stroke="#000" stroke-width="14" stroke-linecap="${c}"/>`).join('') + ['miter', 'round', 'bevel'].map((j, i) => `<path d="M${20 + i * 60} 180l20-60 20 60" fill="none" stroke="#000" stroke-width="12" stroke-linejoin="${j}"/>`).join('') + '<path d="M150 30h0M150 60z" stroke="red" stroke-width="20" stroke-linecap="round"/>')],
  ['transforms', svg('<g transform="translate(100 100) rotate(30)"><rect x="-50" y="-20" width="100" height="40" fill="#2f5bea"/><g transform="scale(.5 -1.5) skewX(20)"><path d="M0 20h60l-30 30z" fill="#1e9e62" stroke="none"/><circle cx="-60" cy="35" r="20" fill="#e58a00"/></g></g><rect width="30" height="20" fill="red" transform="matrix(0 1 -1 0 60 10)"/><rect x="150" y="10" width="30" height="20" fill="red" style="transform: rotate(20deg); transform-origin: 165px 20px"/>')],
  ['use, symbols and nested pictures', svg('<defs><symbol id="s" viewBox="0 0 10 10"><path d="M0 0h10L5 10z"/></symbol><g id="g"><circle r="10"/></g></defs><use href="#s" x="10" y="10" width="60" height="60" fill="red"/><use xlink:href="#g" x="120" y="40" fill="blue"/><use href="#g" transform="translate(160 40) scale(2 1)"/><svg x="20" y="100" width="80" height="80" viewBox="0 0 40 20" preserveAspectRatio="xMinYMax"><rect width="40" height="20" fill="green"/></svg>')],
  ['holes by either rule', svg('<path fill-rule="evenodd" d="M10 10h80v80h-80zM30 30h40v40h-40z"/><path d="M110 10h80v80h-80zM130 30h40v40h-40z"/><path d="M110 110h80v80h-80zM130 130v40h40v-40z"/><path fill-rule="evenodd" fill="red" stroke="#000" stroke-width="2" d="M50 105l25 80-65-50h80l-65 50z"/>')],
  ['open outlines with a fill', svg('<path d="M20 20h60v60h-60" fill="#ffe58a" stroke="#000" stroke-width="6"/><path d="M110 20h60v60h-60M120 120h50v50h-50z" fill="#d8f3e3" stroke="#1e9e62" stroke-width="6" stroke-linejoin="bevel"/><path d="M20 120q40 80 60 0" paint-order="stroke" fill="red" stroke="#000" stroke-width="16"/>')],
  ['colors, opacity and inheritance', svg('<g color="#7c3aed" fill="currentColor" stroke="none"><rect x="10" y="10" width="40" height="40"/><rect x="60" y="10" width="40" height="40" fill="rgb(100% 0% 0%)" fill-opacity=".5"/><g color="green"><rect x="110" y="10" width="40" height="40" stroke="currentColor" stroke-width="6" stroke-linejoin="round" stroke-opacity="50%"/></g></g><rect x="10" y="70" width="60" height="60" fill="hsl(200 80% 50% / .4)"/><g opacity=".5"><g opacity=".5"><rect x="90" y="70" width="60" height="60"/></g></g><rect x="10" y="150" width="30" height="30" display="none"/><rect x="50" y="150" width="30" height="30" visibility="hidden"/><rect x="90" y="150" width="30" height="30" fill="nonsense"/>'), ['some colors']],
  ['style sheets', svg('<style>/* a { } */ @import url(https://example.com/x.css); .a, #b > rect { fill: #d93a34 } g .c{fill:#1e9e62;stroke:#000;stroke-width:4;stroke-linejoin:round} rect { fill: gold } .a.big { fill: navy }</style><rect class="a" x="10" y="10" width="40" height="40"/><g id="b"><rect x="60" y="10" width="40" height="40"/><g><rect x="110" y="10" width="40" height="40"/></g></g><g><rect class="c" x="10" y="70" width="40" height="40"/><rect class="big a" x="60" y="70" width="40" height="40"/><rect class="a" style="fill: teal !important" x="110" y="70" width="40" height="40"/></g>')],
  ['linear gradients', svg('<defs><linearGradient id="a"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><linearGradient id="b" href="#a" x1="0" y1="0" x2="1" y2="1"/><linearGradient id="c" gradientUnits="userSpaceOnUse" x1="40" y1="120" x2="60" y2="150"><stop offset="20%" stop-color="gold"/><stop offset=".5" stop-color="green" stop-opacity=".5"/><stop offset="1" stop-color="#000"/></linearGradient><linearGradient id="d" gradientUnits="userSpaceOnUse" x2="100" gradientTransform="translate(100 100) rotate(70) skewX(30)"><stop offset="0"/><stop offset="1" stop-color="cyan"/></linearGradient></defs><rect x="10" y="10" width="80" height="30" fill="url(#a)"/><rect x="100" y="10" width="90" height="50" fill="url(#b)"/><path d="M10 100h80v80h-80z" fill="url(#c)"/><rect x="110" y="90" width="60" height="70" transform="rotate(20 140 120)" fill="url(#d)"/>')],
  ['radial gradients', svg('<defs><radialGradient id="a"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="blue"/></radialGradient><radialGradient id="b" gradientUnits="userSpaceOnUse" cx="150" cy="50" r="70"><stop offset="0" stop-color="gold"/><stop offset="1" stop-color="red"/></radialGradient><radialGradient id="c" r=".3"><stop offset="0" stop-color="gold"/><stop offset="1" stop-color="red"/></radialGradient></defs><rect x="10" y="10" width="80" height="50" fill="url(#a)"/><circle cx="150" cy="50" r="40" fill="url(#b)"/><path d="M20 110h160v70h-160z" fill="url(#c)"/>')],
  ['units and a view box in the middle', svg('<rect x="25%" y="10mm" width="50%" height="0.5in" fill="red"/><circle cx="50%" cy="150" r="10%"/>')],
  ['a wide picture in a square one', svg('<rect width="40" height="20" fill="red"/><circle cx="20" cy="10" r="8"/>', 'width="200" height="200" viewBox="0 0 40 20"')]
]

for (const [name, source, missing] of SAME) test(`converted SVG looks like the picture: ${name}`, async ({ app }) => { await expectSame(app, source, missing) })

test('a pasted icon becomes shapes in one folder and one undo step', async ({ app, page }) => {
  await app.openBoard([rect('a', 0, 0)])
  const at = await app.at(100, 100)
  await page.mouse.move(at.x, at.y)
  const icon = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-search"><title>Search</title><path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/></svg>'
  await app.paste({ text: `<?xml version="1.0"?>\r\n<!-- from a site -->\r\n${icon}\r\n` })
  await count(page, 3)
  await expect(toast(page)).toHaveCount(0)
  const { elements, groups } = await app.saveAs(), [, handle, lens] = elements
  expect(groups).toMatchObject([{ name: 'Search' }])
  expect(handle).toMatchObject({ type: 'path', closed: false, stroke: '#000000', strokeWidth: 2, cap: 'round', join: 'round', groupId: groups[0].id })
  expect(lens).toMatchObject({ type: 'shape', shape: 'ellipse', w: 16, h: 16, fill: 'none', groupId: groups[0].id })
  // The middle of the picture is under the pointer.
  expect(Math.abs(lens.x + 8 - (100 - 12 + 11))).toBeLessThanOrEqual(1)
  await expect(page.getByRole('treeitem', { name: 'Search' })).toHaveAttribute('aria-selected', 'true')

  // Recolored like anything else.
  await page.getByRole('button', { name: /^Stroke color/ }).click()
  await page.getByRole('button', { name: 'Stroke #d93a34' }).click()
  expect((await app.saveAs()).elements.slice(1).map((e: Any) => e.stroke)).toEqual(['#d93a34', '#d93a34'])
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await count(page, 1)
  await expect(page.getByRole('treeitem', { name: 'Search' })).toHaveCount(0)
})

test('markup copied out of a page works, other text stays text, and files stay images', async ({ app, page }) => {
  await app.newCanvas()
  // No namespace, an entity only HTML knows, and an attribute without quotes.
  await app.paste({ text: '<svg viewBox="0 0 20 20" width=20><title>A&nbsp;b</title><path d="M0 0h20v20z"/></svg>' })
  await count(page, 1)
  await app.paste({ text: 'Use <svg> for icons' })
  await app.paste({ text: '<div><svg></svg></div>' })
  await count(page, 3)
  await app.paste({ file: { name: 'a.svg', type: 'image/svg+xml', content: svg('<rect width="9" height="9"/>') } })
  await count(page, 4)
  const c = await app.origin()
  await app.drop({ x: c.x + 200, y: c.y + 200 }, { name: 'b.svg', type: 'image/svg+xml', content: svg('<rect width="9" height="9"/>') })
  await count(page, 5)
  expect((await app.saveAs()).elements.map((e: Any) => e.type)).toEqual(['path', 'text', 'text', 'image', 'image'])
})

test('names what could not be converted', async ({ app, page }) => {
  await app.newCanvas()
  await app.paste({ text: svg('<defs><filter id="f"><feGaussianBlur stdDeviation="4"/></filter><pattern id="p" width="9" height="9"/><path id="l" d="M0 50h100"/><mask id="m"/></defs><rect width="50" height="50" filter="url(#f)"/><circle r="20" cx="30" cy="30" fill="url(#p)"/><text><textPath href="#l">Along</textPath></text>') })
  await expect(toast(page)).toHaveText(/^Could not convert all of this SVG: filters, patterns and text on a path\.$/)
  await count(page, 1)
  await app.paste({ text: svg('<text y="20">Only words</text>') })
  await expect(toast(page)).toHaveText(/Nothing in this SVG can become shapes\. It has text\./)
  await app.paste({ text: svg('') })
  await expect(toast(page)).toHaveText(/This SVG has nothing in it to show/)
  await count(page, 1)
  const { not_converted } = await app.call('add_svg', { svg: svg('<style>rect:hover{fill:red} @media print{rect{fill:red}}</style><script>1</script><g opacity=".5"><rect width="90" height="90"/><rect width="50" height="50" fill="red"/></g><image href="data:," width="9" height="9"/><foreignObject/><path d="M0 0L200 200" stroke="#000" marker-end="url(#x)" stroke-dasharray="7 1 3"/><rect x="150" width="100" height="20"><animate/></rect><g mask="url(#m)"><circle r="40" cx="50" cy="50" clip-path="url(#c)"/></g><clipPath id="c"><circle r="9"/></clipPath><path d="M0 0h50q"/>') })
  expect(not_converted.sort()).toEqual(['animations', 'clipping', 'damaged path data', 'embedded HTML', 'exact dash lengths', 'markers', 'masks', 'pictures', 'scripts', 'some CSS rules', 'transparency across overlapping shapes'])
})

test('SVG from anywhere runs nothing, loads nothing and cannot multiply', async ({ app, page }) => {
  const asked: string[] = []
  page.on('request', (r) => { if (/example\.com/.test(r.url())) asked.push(r.url()) })
  page.on('dialog', (d) => { asked.push(d.message()); void d.dismiss() })
  await app.newCanvas()
  const far = 'https://example.com/x', evil = `<?xml-stylesheet href="${far}.css"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "${far}.dtd" [<!ENTITY ns "http://www.w3.org/2000/svg"><!ENTITY file SYSTEM "${far}.txt"><!ENTITY a "&ns;&ns;">]>`
  const body = `<script>window.hacked = 1; alert(1)</script><script href="${far}.js"/><style>@import url(${far}.css); @font-face{font-family:x;src:url(${far}.woff)} rect{fill:url(${far}.svg#g)}</style><image href="${far}.png" width="9" height="9" onerror="window.hacked = 2"/><use href="${far}.svg#a"/><foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml" src="${far}"/><img xmlns="http://www.w3.org/1999/xhtml" src="${far}.png" onerror="window.hacked = 3"/></foreignObject><a href="javascript:window.hacked=4"><rect width="20" height="20" style="fill:red" onload="window.hacked = 5"/></a><animate onbegin="window.hacked = 6" attributeName="x" dur="1s"/>`
  await app.paste({ text: `${evil}<svg xmlns="&ns;" onload="window.hacked = 7" width="40" height="40">${body}</svg>` })
  await count(page, 1)
  // The same through the reader for markup from pages, which a mistake leads to.
  await app.paste({ text: `<svg onload="window.hacked = 8" width=40 height=40><rect width="20" height="20" style="fill:red"/>${body}</svg><img src=x onerror="window.hacked = 9">` })
  await count(page, 2)
  for (const e of (await app.saveAs()).elements) expect(JSON.stringify(e)).not.toMatch(/example|hacked|url|script/)
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined()
  expect(asked).toEqual([])

  const refuse = (text: string) => expect(app.call('add_svg', { svg: text })).rejects
  await refuse(`<!DOCTYPE svg [<!ENTITY a "${'x'.repeat(5000)}">]><svg xmlns="http://www.w3.org/2000/svg"><desc>${'&a;'.repeat(5000)}</desc></svg>`).toThrow(/damaged/)
  const bomb = Array.from({ length: 12 }, (_, i) => `<g id="u${i + 1}">${`<use href="#u${i}"/>`.repeat(10)}</g>`).join('')
  await refuse(svg(`<defs><rect id="u0" width="9" height="9"/>${bomb}</defs><use href="#u12"/>`)).toThrow(/too detailed/)
  await refuse(svg('<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>')).toThrow(/nothing in it to show/)
  await refuse(svg(`${'<g>'.repeat(400)}<rect width="9" height="9"/>${'</g>'.repeat(400)}`)).toThrow(/nested too deeply|damaged/)
  await refuse('<svg').toThrow(/damaged/)
  await refuse('hello').toThrow(/damaged/)
  await count(page, 2)
})

test('an SVG image turns into shapes where it is, with its rotation, mirroring, folder and place in the stack', async ({ app, page }) => {
  const source = svg('<path d="M10 10h100l-50 60z" fill="#d93a34"/><rect x="100" y="60" width="60" height="30" fill="#2f5bea"/><circle cx="20" cy="85" r="12" fill="#1e9e62"/>', 'width="200" height="100"')
  await app.openBoard([rect('a', 0, 0), image('i', source, 100, 50, 300, 200, { rotation: 30, flipX: true, opacity: 0.8, groupId: 'f', name: 'Logo' }), rect('z', 500, 0, { groupId: 'f' })], [{ id: 'f', name: 'Folder' }])
  const shot = async () => { await page.mouse.move(5, 5); return `data:image/png;base64,${(await page.getByTestId('canvas').screenshot({ style: '.dots, .overlay, .floating, .toast { visibility: hidden }' })).toString('base64')}` }
  await expect(page.locator('[data-element=i] image')).toHaveCount(1)
  const before = await shot(), p = await app.at(250, 150)
  await page.mouse.click(p.x, p.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Convert to shapes' }).click()
  await count(page, 5)
  expect(await differ(page, before, await shot())).toBeLessThan(0.002)
  const { elements, groups } = await app.saveAs(), logo = groups.find((g: Any) => g.name === 'Logo')
  expect(logo).toMatchObject({ parentId: 'f' })
  expect(elements.map((e: Any) => [e.type, e.groupId])).toEqual([['shape', undefined], ['path', logo.id], ['shape', logo.id], ['shape', logo.id], ['shape', 'f']])
  await page.keyboard.press('ControlOrMeta+z')
  await count(page, 3)
  expect((await app.saveAs()).elements[1]).toMatchObject({ id: 'i', type: 'image' })
  // Not offered for a picture made of pixels.
  await app.openBoard([{ ...image('b', '', 0, 0, 200, 200), src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }])
  const q = await app.at(100, 100)
  await page.mouse.click(q.x, q.y, { button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Convert to shapes' })).toHaveCount(0)
})

test('a fitted, filled or cropped SVG image becomes shapes where the picture was', async ({ app, page }) => {
  const source = svg('<rect x="80" y="30" width="40" height="40" fill="#d93a34"/><circle cx="100" cy="50" r="10" fill="#1e9e62"/>', 'width="200" height="100"'), wide = svg('<rect width="200" height="100" fill="#2f5bea"/>', 'width="200" height="100"')
  const shot = async () => { await page.mouse.move(5, 5); return `data:image/png;base64,${(await page.locator('section:not([hidden])').getByTestId('canvas').screenshot({ style: '.dots, .overlay, .floating, .toast { visibility: hidden }' })).toString('base64')}` }
  for (const more of [{ fit: 'fit' }, { fit: 'fill', rotation: 20 }, { crop: { x: 0.3, y: 0.2, w: 0.3, h: 0.6 }, flipX: true }]) {
    await app.openBoard([rect('a', 0, 0), image('i', source, 100, 50, 200, 200, more), rect('z', 500, 300)])
    await count(page, 3)
    const before = await shot()
    expect(await app.call('add_svg', { image: 'i' }), JSON.stringify(more)).not.toHaveProperty('not_converted')
    await count(page, 4)
    expect(await differ(page, before, await shot()), JSON.stringify(more)).toBeLessThan(0.002)
  }
  // Shapes are whole, so what was cut off is named.
  await app.openBoard([image('i', wide, 0, 0, 100, 100, { fit: 'fill' }), image('j', wide, 0, 200, 100, 100, { fit: 'fit' })])
  expect((await app.call('add_svg', { image: 'i' })).not_converted).toEqual(['cropping of the image'])
  expect(await app.call('add_svg', { image: 'j' })).not.toHaveProperty('not_converted')
})

test('AI apps can add SVG and convert images', async ({ app, page }) => {
  await app.openBoard([rect('a', 0, 10), image('i', svg('<rect width="100" height="200"/>'), 0, 100, 100, 100), image('j', svg('<rect width="9" height="9"/>').replaceAll('"', "'"), 0, 300, 50, 50, { locked: true })])
  await app.call('select_elements', { ids: ['a'] })
  const icon = svg('<path d="M4 4h16" stroke="currentColor" stroke-linecap="square"/><circle cx="12" cy="12" r="4" fill="red"/>', 'viewBox="0 0 24 24"')
  const got = await app.call('add_svg', { svg: icon, height: 48, color: '#2f5bea', name: 'Mark' })
  // To the right of everything, twice as large.
  expect(got).toMatchObject({ count: 2, bounds: { x: 148, y: 18, width: 32, height: 24 }, created: [{ type: 'path' }, { type: 'ellipse', x: 156, y: 26, width: 16, height: 16 }] })
  expect(got).not.toHaveProperty('not_converted')
  const { elements: [line] } = await app.call('read_elements', { ids: [got.created[0].id], detail: 'full' })
  expect(line).toMatchObject({ stroke: '#2f5bea', stroke_width: 2, cap: 'square', join: 'miter', folder: got.folder })
  expect((await app.call('get_board')).folders).toMatchObject([{ name: 'Mark', elements: 2 }])

  const swap = await app.call('add_svg', { image: 'i' })
  expect(swap).toMatchObject({ count: 1, created: [{ type: 'rectangle', x: 0, y: 100, width: 50, height: 100 }] })
  expect((await app.call('get_board')).selection.ids).toEqual(['a'])
  await app.call('undo_redo', { action: 'undo', steps: 2 })
  await count(page, 3)
  for (const [args, error] of [
    [{}, 'Give either svg or image'], [{ svg: icon, image: 'i' }, 'Give either svg or image'], [{ svg: icon, x: 1 }, 'Give both x and y'], [{ image: 'a' }, 'is not an SVG image'],
    [{ image: 'j' }, 'locked'], [{ image: 'i', x: 1, y: 1 }, 'keep the place'], [{ image: 'nope' }, 'no element with the id'], [{ svg: icon, color: 'nonsense' }, 'not a color']
  ] as const) await expect(app.call('add_svg', args)).rejects.toThrow(error)
  await count(page, 3)
})

test('ends and corners can be chosen, copied, exported and set by AI apps', async ({ app, page }) => {
  await app.openBoard([{ id: 'p', type: 'path', x: 0, y: 0, w: 200, h: 100, points: [{ x: 0, y: 1 }, { x: 0.5, y: 0 }, { x: 1, y: 1 }], closed: false, fill: 'none', stroke: '#000000', strokeWidth: 20, dash: 'solid', rotation: 0, opacity: 1 }])
  const el = page.locator('[data-element=p] path'), props = page.getByRole('complementary', { name: 'Properties' }), ends = props.getByRole('radiogroup', { name: 'Line ends' })
  await expect(el).toHaveAttribute('stroke-linecap', 'round')
  const p = await app.at(50, 50)
  await page.mouse.click(p.x, p.y)
  await expect(ends.getByRole('radio', { name: 'Round' })).toBeChecked()
  await ends.getByRole('radio', { name: 'Flat' }).click()
  await props.getByRole('radiogroup', { name: 'Line corners' }).getByRole('radio', { name: 'Pointed' }).click()
  await expect(el).toHaveAttribute('stroke-linecap', 'butt')
  await expect(el).toHaveAttribute('stroke-linejoin', 'miter')
  const text = (await app.copy())!
  await app.paste({ text })
  expect((await app.saveAs()).elements).toMatchObject([{ cap: 'butt', join: 'miter' }, { cap: 'butt', join: 'miter' }])
  const out = (await app.exportAs('svg')).toString()
  expect(out.match(/stroke-linejoin="miter" stroke-linecap="butt"/g)?.length).toBeGreaterThan(0)
  await app.call('update_elements', { updates: [{ ids: ['p'], cap: 'square', join: 'bevel' }] })
  expect((await app.call('read_elements', { ids: ['p'], detail: 'full' })).elements[0]).toMatchObject({ cap: 'square', join: 'bevel' })
  const { created } = await app.call('create_elements', { elements: [{ type: 'line', from: { x: 0, y: 300 }, to: { x: 90, y: 300 }, cap: 'butt' }] })
  await expect(page.locator(`[data-element="${created[0].id}"] line`)).toHaveAttribute('stroke-linecap', 'butt')
  await expect(app.call('update_elements', { updates: [{ ids: ['p'], cap: 'pointy' }] })).rejects.toThrow('cap must be one of butt, round, square')
  await expect(app.call('create_elements', { elements: [{ type: 'ellipse', join: 'round' }] })).rejects.toThrow('join does not apply to type ellipse')
})
