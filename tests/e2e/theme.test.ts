import { expect, test } from './harness'

test('follows the system theme until one is chosen, and remembers the choice', async ({ app, page }) => {
  const root = page.locator('html')
  const desk = () => page.locator('.app').evaluate((e) => getComputedStyle(e).getPropertyValue('--bar').trim())
  const pick = async (name: string) => {
    await page.getByRole('button', { name: 'Theme' }).click()
    await page.getByRole('menuitemradio', { name }).click()
  }

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveAttribute('data-theme', 'dark')
  const dark = await desk()
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(root).toHaveAttribute('data-theme', 'light')
  expect(await desk()).not.toBe(dark)

  await pick('Dark')
  await expect(root).toHaveAttribute('data-theme', 'dark')
  expect(await desk()).toBe(dark)
  await page.reload()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: 'Theme' }).click()
  await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toBeChecked()
  await page.keyboard.press('Escape')

  await app.menu('theme-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveAttribute('data-theme', 'light')

  await pick('System')
  await expect(root).toHaveAttribute('data-theme', 'dark')
})
