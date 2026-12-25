import { expect, test } from './harness'

test('draws Markdown pages itself where printing is not available', async ({ app }) => {
  await app.menu('new-markdown')
  // The first request is the print route. Drawing the pages comes after it.
  let asked = 0
  app.beforeRender = () => { if (!asked++) throw new Error('Not available on this system yet') }
  const pdf = await app.exportAs('pdf')
  expect(pdf.toString()).toContain('%PDF')
  expect(app.rendered).toEqual([])
  expect(app.converted).toHaveLength(1)
  expect(app.converted[0].to).toBe('pdf')
  expect(app.converted[0].svg).toContain('width="678"')
  expect(app.converted[0].svg).toMatch(/>Start\b[\s\S]*>writing\./)
})
