import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './harness'

const rect = (id: string, x: number, fill: string) => ({ id, type: 'shape', shape: 'rect', x, y: 0, w: 100, h: 80, rotation: 0, opacity: 1, text: '', fontSize: 16, color: '#1f2430', align: 'center', fill, stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', radius: 6 })

test('changes colours from the popover, by pointer and by keyboard', async ({ app, page }) => {
  const path = join(app.dir, 'colors.board')
  writeFileSync(path, JSON.stringify({ type: 'canvas-board', version: 1, background: '#f6f7f9', elements: [rect('a', 0, '#dbe7ff'), rect('b', 200, '#ffe58a')] }))
  await app.openFile(path)
  await page.locator('[data-element=a]').click()
  const fill = page.getByRole('button', { name: /^Fill color/ }), popup = page.getByRole('dialog', { name: 'Fill color' })
  const selected = page.locator('[data-layer][aria-selected=true]')
  await expect(fill).toHaveText('#dbe7ff')
  await expect(page.getByLabel('Fill hex')).toHaveCount(0)

  await fill.click()
  await expect(page.getByRole('button', { name: 'Fill #dbe7ff' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Fill #1e9e62' }).click()
  await expect(fill).toHaveText('#1e9e62')
  await page.getByLabel('Fill hex').fill('abc')
  await page.keyboard.press('Enter')
  await expect(fill).toHaveText('#aabbcc')

  // A drag in the native picker sends many changes, which undo as one.
  await page.getByLabel('Fill custom').evaluate((el: HTMLInputElement) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    for (const c of ['#110000', '#220000', '#330000']) { set.call(el, c); el.dispatchEvent(new Event('input', { bubbles: true })) }
  })
  await expect(fill).toHaveText('#330000')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(fill).toHaveText('#aabbcc')
  await expect(popup).toHaveCount(0)

  // Leaving the popover applies what was typed. Escape drops it, and closes only the popover.
  await fill.click()
  await page.getByLabel('Fill hex').fill('00ff00')
  await page.getByRole('heading', { name: 'Shortcuts' }).or(page.getByRole('heading', { name: 'Opacity' })).click()
  await expect(popup).toHaveCount(0)
  await expect(fill).toHaveText('#00ff00')
  await fill.click()
  await page.getByLabel('Fill hex').fill('ff0000')
  await page.keyboard.press('Escape')
  await expect(popup).toHaveCount(0)
  await expect(fill).toHaveText('#00ff00')
  await expect(selected).toHaveCount(1)

  await fill.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Fill #1f2430' })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('button', { name: 'Fill #2f5bea' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(fill).toHaveText('#2f5bea')
  await page.keyboard.press('Escape')
  await expect(fill).toBeFocused()
  await expect(selected).toHaveCount(1)
  // Arrow keys chose a colour; they did not move the shape.
  expect((await app.board('colors.board')).map((e: { x: number }) => e.x)).toEqual([0, 200])

  await page.locator('[data-element=a]').click()
  await page.keyboard.press('ControlOrMeta+a')
  await expect(fill).toHaveText('Mixed')
  await fill.click()
  await expect(page.getByLabel('Fill hex')).toHaveAttribute('placeholder', 'Mixed')
  await page.getByRole('button', { name: 'Fill none' }).click()
  await expect(fill).toHaveText('None')
})
