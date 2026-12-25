import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './harness'

test('lists documents opened or saved lately and opens them again', async ({ app, page }) => {
  const recent = page.getByRole('region', { name: 'Recent' }), rows = recent.getByRole('listitem')
  await expect(recent).toContainText('No recent files')
  const note = join(app.dir, 'note.md'), gone = join(app.dir, 'gone.md')
  for (const f of [note, gone]) { writeFileSync(f, '# Hello'); await app.openFile(f) }
  await app.menu('new-canvas')
  await app.save('plan.board')
  for (let i = 0; i < 3; i++) await app.menu('close-tab')

  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('plan.board')
  await expect(rows.nth(1)).toContainText('gone.md')
  await expect(rows.nth(2)).toContainText('note.md')
  await expect(rows.nth(0)).toContainText('Just now')

  await rows.nth(2).getByRole('button').click()
  await expect(app.tab()).toContainText('note.md')
  await expect(page.locator('.markdown-body h1')).toHaveText('Hello')
  await app.menu('close-tab')
  await expect(rows.nth(0)).toContainText('note.md')

  // A file that has disappeared leaves the list instead of staying as a dead entry.
  rmSync(gone)
  await rows.filter({ hasText: 'gone.md' }).getByRole('button').click()
  await expect(rows).toHaveCount(2)
  await expect(page.getByRole('tab')).toHaveCount(0)
})
