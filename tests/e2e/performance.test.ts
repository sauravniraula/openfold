import type { Page } from '@playwright/test'
import { expect, test } from './harness'

let page: Page
const COUNT = 3000

/** A grid of every element kind, with connectors glued to their neighbours. */
function mixedBoard() {
  const kinds = ['rect', 'sticky', 'text', 'ellipse', 'draw', 'line', 'diamond', 'image', 'star', 'rect']
  const image = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="teal"/></svg>').toString('base64')
  const elements = Array.from({ length: COUNT }, (_, i) => {
    const kind = kinds[i % kinds.length]
    const base = { id: `el-${String((i * 7919) % 10007).padStart(5, '0')}-${i}`, x: (i % 61) * 170, y: Math.floor(i / 61) * 130, w: 130, h: 90, rotation: i % 11 ? 0 : 20, opacity: 1 }
    const text = { text: i % 3 ? '' : `Label number ${i}`, fontSize: 14, color: '#1f2430', align: 'center' }
    const paint = { stroke: '#2f5bea', strokeWidth: 2, dash: 'solid' }
    if (kind === 'sticky') return { ...base, ...text, text: `Note ${i} with a few words`, type: 'sticky', fill: '#ffe58a' }
    if (kind === 'text') return { ...base, ...text, text: `Text ${i}`, h: 19, type: 'text' }
    if (kind === 'draw') return { ...base, type: 'draw', stroke: '#1e9e62', strokeWidth: 3, points: Array.from({ length: 40 }, (_, k) => [k / 39, 0.5 + Math.sin(k / 4) / 2, 0.5]) }
    if (kind === 'image') return { ...base, type: 'image', src: image }
    if (kind === 'line') {
      const a = { x: base.x, y: base.y }, b = { x: base.x + 130, y: base.y + 90 }
      return { ...base, ...paint, rotation: 0, type: 'line', a, b, startArrow: false, endArrow: true }
    }
    return { ...base, ...text, ...paint, type: 'shape', shape: kind, fill: '#dbe7ff', radius: 6 }
  })
  // Glue each line to its neighbour, a diamond, at the point the app would compute.
  elements.forEach((e, i) => {
    const t = elements[i + 1]
    if (e.type !== 'line' || !('a' in e) || !t) return
    const r = (t.rotation * Math.PI) / 180, cx = t.x + 65, cy = t.y + 45
    const b = t.rotation ? { x: cx - 65 * Math.cos(r), y: cy - 65 * Math.sin(r) } : { x: t.x, y: cy }
    Object.assign(e, { b, bBind: { id: t.id, nx: 0, ny: 0.5 }, x: Math.min(e.a.x, b.x), y: Math.min(e.a.y, b.y), w: Math.abs(e.a.x - b.x), h: Math.abs(e.a.y - b.y) })
  })
  return elements
}

test.beforeEach(async ({ app, page: p }) => {
  page = p
  await app.openBoard(mixedBoard())
  await expect(page.locator('[data-element]').first()).toBeAttached()
  await expect(page.getByLabel('Reset zoom')).not.toHaveText('100%')
})

type Kind = 'pan' | 'zoom' | 'drag' | 'marquee'
const FRAMES = 60

/**
 * Sends one input per animation frame. `script` is the time from the event until React has committed.
 * React replaces a host node's props object whenever its component renders, which counts panel renders.
 */
async function run(kind: Kind, from = { x: 0, y: 0 }) {
  return page.evaluate(async ({ kind, frames, from }) => {
    const root = document.querySelector<HTMLElement>('[data-testid=canvas]')!, box = root.getBoundingClientRect()
    const frame = () => new Promise<number>((ok) => requestAnimationFrame(ok))
    const propsOf = (el: Element) => (el as never)[Object.keys(el).find((k) => k.startsWith('__reactProps'))!]
    const props = (sel: string) => propsOf(document.querySelector(sel)!)
    const panels = ['aside[aria-label=Layers]', 'aside[aria-label=Properties]', '[role=toolbar]'], seen = panels.map(props), renders = [0, 0, 0]
    const views = new Map([...document.querySelectorAll('[data-element]')].map((el) => [el, propsOf(el)]))
    const script: number[] = [], gaps: number[] = []
    let last = await frame()
    for (let i = 0; i < frames; i++) {
      const at = { clientX: from.x || box.x + box.width / 2, clientY: from.y || box.y + box.height / 2, bubbles: true, cancelable: true }
      const t = performance.now()
      if (kind === 'pan') root.dispatchEvent(new WheelEvent('wheel', { ...at, deltaX: 9, deltaY: i < frames / 2 ? 6 : -6 }))
      else if (kind === 'zoom') root.dispatchEvent(new WheelEvent('wheel', { ...at, ctrlKey: true, deltaY: i < frames / 2 ? -3 : 3 }))
      else root.dispatchEvent(new PointerEvent('pointermove', { ...at, clientX: at.clientX + (i + 1) * 3, clientY: at.clientY + (i + 1) * 2, pointerId: 1, buttons: 1 }))
      for (let k = 0; k < 5; k++) await Promise.resolve()
      script.push(performance.now() - t)
      panels.forEach((sel, k) => { const p = props(sel); if (p !== seen[k]) { renders[k]++; seen[k] = p } })
      const now = await frame()
      gaps.push(now - last)
      last = now
    }
    const pick = (v: number[], q: number) => [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) * q)]
    return { script50: pick(script, 0.5), script95: pick(script, 0.95), frame50: pick(gaps, 0.5), frame95: pick(gaps, 0.95), layers: renders[0], inspector: renders[1], toolbar: renders[2], mounted: document.querySelectorAll('[data-element]').length, elements: [...views].filter(([el, p]) => el.isConnected && propsOf(el) !== p).length }
  }, { kind, frames: FRAMES, from })
}

async function centreOf(selector: string) {
  return page.evaluate((selector) => {
    const c = document.querySelector('[data-testid=canvas]')!.getBoundingClientRect()
    const mid = { x: c.x + c.width / 2, y: c.y + c.height / 2 }
    const all = [...document.querySelectorAll(selector)].map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }))
    return all.sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0]
  }, selector)
}

test('the scene is one layer while zoomed out, and none of its own from 100% on', async () => {
  const world = page.locator('.world'), zoom = page.getByLabel('Reset zoom')
  // Without it WebKit takes gigabytes for thousands of layers.
  await expect(world).toHaveCSS('will-change', 'transform')
  // With it text is blurred when zoomed in.
  await zoom.click()
  await expect(zoom).toHaveText('100%')
  await expect(world).toHaveCSS('will-change', 'auto')
  await page.keyboard.press('ControlOrMeta+=')
  await expect(zoom).toHaveText('125%')
  await expect(world).toHaveCSS('will-change', 'auto')
  await zoom.click()
  await page.keyboard.press('ControlOrMeta+-')
  await expect(zoom).toHaveText('80%')
  await expect(world).toHaveCSS('will-change', 'transform')
})

test('elements get no layers of their own over the dots or beside the scrolling layers panel', async () => {
  // Screenshots cannot show this: everything is drawn again for them. The protocol of the inspector knows the layers.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { _session: session } = (page as any)._connection.toImpl(page).delegate, zoom = page.getByLabel('Reset zoom')
  // The app draws the dots on a layer of their own, which this browser does not always do.
  const dots = await page.addStyleTag({ content: '.dots { will-change: transform }' })
  await zoom.click()
  for (let i = 0; i < 6; i++) await page.keyboard.press('ControlOrMeta+=')
  await expect(zoom).toHaveText('381%')
  await expect(page.locator('.pages .layers li').first()).toBeVisible()
  await expect.poll(() => page.locator('.world [data-element]').count()).toBeGreaterThan(0)
  await session.send('LayerTree.enable')
  const { root } = await session.send('DOM.getDocument')
  const layered = async () => {
    const { layers } = await session.send('LayerTree.layersForNode', { nodeId: root.nodeId })
    // The page itself is a layer too, and has no attributes.
    const names: string[] = await Promise.all(layers.map((l: { nodeId: number }) => session.send('DOM.getAttributes', { nodeId: l.nodeId }).then((r: { attributes: string[] }) => r.attributes.join(' '), () => '')))
    return { panel: names.some((n) => /\bpanel layers\b/.test(n)), scene: names.filter((n) => /data-element|class world/.test(n)) }
  }
  // WebKit enlarges such a layer instead of drawing it again, which blurs text.
  await page.getByRole('button', { name: 'Hide pages' }).click()
  await expect.poll(layered).toEqual({ panel: false, scene: [] })
  await page.getByRole('button', { name: 'Show pages' }).click()
  await expect.poll(layered).toEqual({ panel: true, scene: [] })
  await dots.evaluate((el) => (el as Element).remove())
  await session.send('LayerTree.disable')
  await zoom.click()
  await page.keyboard.press('ControlOrMeta+-')
  await expect(zoom).toHaveText('80%')
})

test('dragging everything moves the scene, and each element is where it should be afterwards', async () => {
  test.setTimeout(120_000)
  const places = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-element]')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.element!, [r.x, r.y]] })))
  /** How far each element is from where it was, rounded, with the elements that are. */
  const shifts = (was: Record<string, number[]>, now: Record<string, number[]>) => {
    const out: Record<string, string[]> = {}
    for (const id in was) { const k = [0, 1].map((i) => Math.round((now[id][i] - was[id][i]) * 10) / 10 + 0).join(); (out[k] ??= []).push(id) }
    return out
  }
  const start = await places(), p = await centreOf('[data-type=sticky]')
  await page.keyboard.press('ControlOrMeta+a')
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(p.x + 6, p.y + 6)
  const { elements } = await run('drag', p)
  await page.mouse.up()
  expect(elements).toBe(0)
  const all = await places(), [by, ...others] = Object.keys(shifts(start, all))
  expect(others).toEqual([])
  expect(by).not.toBe('0,0')
  // One element on its own, in the scene that was moved.
  await page.keyboard.press('Escape')
  const [dx, dy] = by.split(',').map(Number), at = { x: p.x + dx, y: p.y + dy }
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 20, at.y + 15, { steps: 4 })
  await page.mouse.up()
  const single = shifts(all, await places())
  expect(Object.values(single).map((ids) => ids.length).sort((a, b) => a - b)).toEqual([1, COUNT - 1])
  expect(single['0,0']).toHaveLength(COUNT - 1)
  await page.keyboard.press('ControlOrMeta+z')
  expect(Object.keys(shifts(all, await places()))).toEqual(['0,0'])
  await page.keyboard.press('ControlOrMeta+z')
  expect(Object.keys(shifts(start, await places()))).toEqual(['0,0'])
  // Each element keeps its own place in the scene while that moves. Close up, where few are there, the scene goes back and they get the new one.
  const own = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-element]')].map((e) => [e.dataset.element!, e.style.transform])))
  const first = await own()
  await page.keyboard.press('ControlOrMeta+a')
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(p.x + 6, p.y + 6)
  await run('drag', p)
  await page.mouse.up()
  expect(await own()).toEqual(first)
  await page.getByLabel('Reset zoom').click()
  await expect.poll(async () => { const now = Object.entries(await own()); return now.length > 0 && now.every(([id, at]) => at !== first[id]) }).toBe(true)
})

test('stays responsive with 3,000 mixed elements', async () => {
  test.setTimeout(180_000)
  const rows: Record<string, Awaited<ReturnType<typeof run>>> = {}, presses: Record<string, string> = {}
  for (const view of ['fit', '100%']) {
    await page.getByLabel('Zoom to fit').click()
    if (view === '100%') await page.getByLabel('Reset zoom').click()
    await page.waitForTimeout(500)
    rows[`${view} pan`] = await run('pan')
    rows[`${view} zoom`] = await run('zoom')
    const p = await centreOf('[data-type=sticky]')
    await page.mouse.move(p.x, p.y)
    // Now and then nothing moved here on a busy machine. The press that arrived tells whether the app or the browser lost it.
    await page.evaluate(() => window.addEventListener('pointerdown', (e) => { document.documentElement.dataset.press = `${e.clientX},${e.clientY} on ${(e.target as Element).className}` }, { capture: true, once: true }))
    await page.mouse.down()
    presses[`${view} drag`] = `aimed at ${p.x},${p.y}, pressed ${await page.evaluate(() => { const { press } = document.documentElement.dataset; delete document.documentElement.dataset.press; return press ?? 'nothing' })}`
    await page.mouse.move(p.x + 6, p.y + 6)
    rows[`${view} drag`] = await run('drag', p)
    await page.mouse.up()
    await page.keyboard.press('ControlOrMeta+z')
  }
  await page.keyboard.press('ControlOrMeta+a')
  rows['100% pan, all selected'] = await run('pan')
  console.log(['', 'script p50', 'script p95', 'frame p50', 'frame p95', 'layers', 'inspector', 'toolbar', 'mounted', 'elements'].join(' | '))
  for (const [name, r] of Object.entries(rows)) console.log([name, ...[r.script50, r.script95, r.frame50, r.frame95].map((v) => v.toFixed(1)), r.layers, r.inspector, r.toolbar, r.mounted, r.elements].join(' | '))

  // Timings depend on the machine, so they are only printed. What renders does not.
  for (const [name, r] of Object.entries(rows)) {
    const drag = name.endsWith('drag')
    expect({ layers: r.layers, toolbar: r.toolbar, elements: r.elements }, `${name} ${presses[name] ?? ''}`).toEqual({ layers: 0, toolbar: 0, elements: drag ? 1 : 0 })
    // The inspector shows the live position of what is being dragged.
    if (!drag) expect(r.inspector, name).toBe(0)
    if (name.startsWith('100%')) expect(r.mounted, name).toBeLessThan(400)
  }
})
