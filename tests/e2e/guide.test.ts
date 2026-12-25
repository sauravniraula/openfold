import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { McpTool } from '../../src/shared/api'
import type { Schema } from '../../src/renderer/src/lib/commands/schema'
import { guideText, TOPICS } from '../../src/renderer/src/lib/commands/guide'
import { expect, test, type Harness } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const INSTRUCTIONS = readFileSync(join(__dirname, '../../src-tauri/src/mcp/instructions.md'), 'utf8')
const topics = Object.keys(TOPICS)

/** Every field of a tool at any depth, with the values it can have when those are fixed. */
function fieldsOf(tool: McpTool) {
  const out = new Map<string, Set<string>>()
  const visit = (s: Schema) => {
    for (const [k, v] of Object.entries(s.properties ?? {})) { const known = out.get(k) ?? new Set(); v.enum?.forEach((x) => known.add(x)); v.items?.enum?.forEach((x) => known.add(x)); out.set(k, known); visit(v) }
    if (s.items) visit(s.items)
  }
  visit(tool.inputSchema as Schema)
  return out
}

/** What the text names that no tool has. Code is `tool`, `field`, `value` or `tool {field: "value", field}`; other words with an underscore are names too. */
function unknown(text: string, tools: McpTool[], replies: string[] = []): string[] {
  const all = new Map(tools.map((t) => [t.name, fieldsOf(t)])), names = new Set([...all.keys(), ...replies]), out: string[] = []
  for (const fields of all.values()) for (const [k, values] of fields) { names.add(k); values.forEach((v) => names.add(v)) }
  const prose = text.replace(/```[\s\S]*?```/g, '')
  for (const [, code] of prose.matchAll(/`([^`]+)`/g)) {
    const [, tool, inside] = /^([a-z_]+)(?: \{(.+)\})?$/.exec(code) ?? []
    if (!tool || (inside ? !all.has(tool) : !names.has(tool))) { out.push(code); continue }
    for (const part of inside?.split(', ') ?? []) {
      const [, field, value] = /^([a-z_]+)(?:: "(.+)")?$/.exec(part) ?? [], values = all.get(tool)!.get(field)
      if (!values || (value !== undefined && values.size && !values.has(value))) out.push(`${tool} ${part}`)
    }
  }
  for (const [word] of prose.replace(/`[^`]+`/g, '').matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) if (!names.has(word)) out.push(word)
  return out
}

/** Runs the examples of all topics on one board, filling in ids from the replies as a client would. Returns the ids by name. */
async function runExamples(app: Harness, after: (topic: string, replies: Any[], ids: Map<string, string>) => Promise<void> = async () => {}) {
  const ids = new Map<string, string>()
  for (const topic of topics) {
    const replies: Any[] = []
    for (const { tool, args } of TOPICS[topic].steps) {
      const filled = JSON.stringify(args).replace(/"<([^>]+)>"/g, (_, name: string) => { if (!ids.has(name)) throw new Error(`${topic}: nothing gave the id <${name}>`); return JSON.stringify(ids.get(name)) })
      const reply = await app.call(tool, JSON.parse(filled))
      replies.push(reply)
      if (reply.component) ids.set('component', reply.component)
      for (const c of reply.created ?? []) {
        if (c.ref) ids.set(c.ref, c.id)
        const from = [...ids].find(([, id]) => id === c.from)?.[0]
        if (from) ids.set(`copy of ${from}`, c.id)
        expect(c, `${topic}: text that does not fit`).not.toHaveProperty('text_needs_height')
      }
    }
    await after(topic, replies, ids)
  }
  return ids
}

test('names only tools, fields and values that exist', async ({ app }) => {
  // Named in the text because replies have them.
  const replies = ['instance_of', 'text_needs_height']
  for (const topic of topics) expect(unknown(guideText(topic), app.tools, replies), topic).toEqual([])
  expect(unknown(INSTRUCTIONS, app.tools)).toEqual([])
  // The check itself notices what is wrong.
  expect(unknown('`make_board` `edit_layers {action: "melt"}` `edit_pages {ids, colour}` `take_picture {ids}` add_page `font_size`', app.tools)).toEqual(['make_board', 'edit_layers action: "melt"', 'edit_pages colour', 'add_page'])
})

test('gives the overview, one topic or all of it', async ({ app }) => {
  const tool = app.tools.find((t) => t.name === 'get_design_guide')!, overview = await app.call('get_design_guide')
  expect(tool.readOnly).toBe(true)
  expect(fieldsOf(tool).get('topic')).toEqual(new Set([...topics, 'all']))
  expect(overview).toBe(await app.call('get_design_guide', { topic: 'overview' }))
  const all = await app.call('get_design_guide', { topic: 'all' })
  for (const topic of topics) {
    if (topic !== 'overview') expect(overview).toContain(`\`${topic}\`: `)
    const text = await app.call('get_design_guide', { topic })
    expect(all).toContain(text)
    expect(text.length, topic).toBeLessThan(7000)
  }
  await expect(app.call('get_design_guide', { topic: 'poetry' })).rejects.toThrow('topic must be one of overview')
})

test('has examples that work on a real board, in order', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const open = (await app.call('get_board')).page
  await runExamples(app, async (topic, replies, ids) => {
    const read = async (name: string) => (await app.call('read_elements', { ids: [ids.get(name)], detail: 'full' })).elements[0]
    if (topic === 'layout') {
      // The card fills the screen inside its margins and is as high as its content; the amount sits at its right edge.
      const [home, card, row, words, sum] = await Promise.all(['home', 'card', 'row', 'words', 'sum'].map(read))
      expect(card).toMatchObject({ x: home.x + 24, width: 342, in_frame: ids.get('home') })
      expect(card.height).toBe(row.height + 48)
      expect(sum.x + sum.width).toBeCloseTo(card.x + card.width - 24, 1)
      expect(sum.x).toBeGreaterThanOrEqual(words.x + words.width + 11.9)
    }
    if (topic === 'components') {
      const main = await read('button'), copy = await read('copy of button'), label = await read('copy of label')
      expect(main.height).toBeGreaterThanOrEqual(43.5)
      expect(copy).toMatchObject({ copy_of: main.id, in_frame: ids.get('detail'), width: 342, fill: '$Accent / Main' })
      // It landed beneath the other parts of that screen, so it is the last of them.
      expect(copy.y).toBe((await read('body')).y + (await read('body')).height + 24)
      expect(label).toMatchObject({ text: 'Settle up', copy_of: ids.get('label'), overrides: ['text'] })
      // Changing the main component on its page changes the instance on the other one.
      await app.call('update_elements', { updates: [{ ids: [main.id], radius: 4 }] })
      expect((await read('copy of button')).radius).toBe(4)
      await app.call('undo_redo', { action: 'undo' })
    }
    if (topic === 'checking') {
      expect(replies[0].image).toMatch(/^iVBOR/)
      expect(replies[1].elements).toMatchObject([{ fill: '$Surface / Card', radius: '$Radius / Card', layout: { gap: '$Space / 16', padding: '$Space / 24' } }, { font_size: '$Text / Body', text_color: '$Text / Strong' }, {}])
    }
  })
  // Everything was named, and the person was never taken to another page.
  const { page, pages } = await app.call('get_board')
  expect(page).toBe(open)
  for (const { id } of pages) for (const e of (await app.call('read_elements', { page: id })).elements) expect(e.name, JSON.stringify(e)).toBeTruthy()
  await app.call('set_board', { page: 'Expenses', fit: [] })
  await app.call('edit_pages', { action: 'show', page: 'Expenses' })
})

test('gives advice about variants that works', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const ids = await runExamples(app), act = (action: string, on: string[], more: object = {}) => app.call('arrange_elements', { ids: on, action, ...more })
  const { created } = await app.call('create_elements', { page: 'Components', elements: [
    { type: 'frame', ref: 'f', name: 'Button / Secondary', x: 0, y: 100, fill: '$Surface / Card', layout: { padding: [11, 20, 11, 20] } }, { type: 'text', name: 'Label', in_frame: 'f', text: 'Cancel' }] })
  const { component } = await act('create_component', [created[0].id])
  await act('combine_variants', [ids.get('component')!, component])
  const copy = ids.get('copy of button')!, read = async (id: string) => (await app.call('read_elements', { ids: [id], detail: 'full' })).elements[0], { folder } = await read(copy)
  await act('switch_variant', [folder], { variant: 'Secondary' })
  const parts = (await app.call('read_elements', { folder, page: 'Expenses', detail: 'full' })).elements
  expect(parts).toMatchObject([{ copy_of: created[0].id, fill: '$Surface / Card' }, { text: 'Settle up' }])
  await act('reset_overrides', [folder])
  expect((await app.call('read_elements', { folder, page: 'Expenses' })).elements[1].text).toBe('Cancel')
})

test('recommends colors that can be read', () => {
  const set = (TOPICS.variables.steps[0].args as { set: { name: string; light: string; dark: string }[] }).set, of = (name: string) => set.find((c) => c.name === name)!
  const light = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
  for (const theme of ['light', 'dark'] as const) for (const [text, on] of [['Text / Strong', 'Surface / Page'], ['Text / Muted', 'Surface / Page'], ['Text / Muted', 'Surface / Card'], ['Accent / On', 'Accent / Main'], ['Accent / Main', 'Surface / Card']])
    expect(contrast(of(text)[theme], of(on)[theme]), `${text} on ${on}, ${theme}`).toBeGreaterThan(4.5)
  expect(contrast('#767676', '#ffffff')).toBeGreaterThan(4.5)
})
