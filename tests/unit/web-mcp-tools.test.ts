import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { CloudWorkspace, McpToolInfo } from '../../src/shared/cloud'
import type { Command } from '../../src/renderer/src/lib/commands'
import type { Schema } from '../../src/renderer/src/lib/commands/schema'

// Cleaning HTML needs a real page, and no tool cleans any here.
vi.mock('dompurify', () => ({ default: { addHook() {}, sanitize: (s: string) => s } }))

/** What the server lists for the web version. `npm run tools` runs this file and writes cloud/src/tools.json. */

let all: Command[], tools: McpToolInfo[], run: (name: string, args: unknown) => Promise<unknown>
const api = { setDirty: () => {} } as { web?: { workspace: CloudWorkspace } }
beforeAll(async () => {
  // The commands belong to the page, which looks at a few things of the browser while it loads.
  const element = { dataset: {}, style: { setProperty() {} } }
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: element, createElement: () => element }))
  vi.stubGlobal('window', Object.assign(new EventTarget(), { api }))
  const m = await import('../../src/renderer/src/lib/commands')
  all = m.commands
  tools = m.webTools()
  run = m.runCommand
})
const on = (role: CloudWorkspace['role']) => { api.web = { workspace: { id: 'w1', name: 'Studio', role } } }

describe('the tools of the web version', () => {
  it('are those the server lists. Run `npm run tools` after changing a command', async () => {
    await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot('../../cloud/src/tools.json')
  })

  it('leave out what only a computer has', () => {
    const names = tools.map((t) => t.name)
    expect(all.map((c) => c.name).filter((n) => !names.includes(n))).toEqual(['set_auto_save', 'show_window', 'set_library', 'get_sync_status', 'sync_now', 'set_workspace_sync'])
    expect(names).toEqual(all.map((c) => c.name).filter((n) => names.includes(n)))
    const words = JSON.stringify(tools)
    for (const gone of all.map((c) => c.name).filter((n) => !names.includes(n))) expect(words).not.toContain(gone)
    expect(words.match(/[^.:"]*(finder|this computer|the computer|on disk|system trash|desktop app|file manager|reveal|auto save|another program)[^."]*/gi) ?? []).toEqual([])
  })

  it('say which ones only look, and that all that read do', () => {
    expect(tools.filter((t) => t.readOnly && !t.look)).toEqual([])
    expect(tools.filter((t) => t.look).map((t) => t.name)).toEqual(['get_design_guide', 'get_status', 'open_document', 'show_document', 'read_text', 'take_picture', 'get_board', 'read_elements', 'select_elements', 'list_fonts', 'set_panels', 'list_folder'])
    expect(tools.filter((t) => t.readOnly).map((t) => t.name)).toEqual(['get_design_guide', 'get_status', 'read_text', 'take_picture', 'get_board', 'read_elements', 'list_fonts', 'list_folder'])
  })

  it('check their input as the web version describes it', async () => {
    const change = tools.find((t) => t.name === 'change_files')!.inputSchema as Schema
    expect(change.properties!.action.enum).toEqual(['create_file', 'create_folder', 'rename', 'move', 'trash'])
    on('member')
    await expect(run('change_files', { action: 'reveal', path: '/Studio/a.md' })).rejects.toThrow('action must be one of create_file, create_folder, rename, move, trash')
    await expect(run('sync_now', {})).rejects.toThrow('There is no command named "sync_now".')
    delete api.web
    await expect(run('change_files', { action: 'reveal', path: '/Studio/a.md' })).rejects.toThrow('The library is not available')
  })

  it('refuse a viewer everything that is not only looking, before anything happens', async () => {
    on('viewer')
    for (const t of tools.filter((t) => !t.look)) await expect(run(t.name, {}), t.name).rejects.toThrow(`The person can only view "Studio", so ${t.name} does not work here.`)
    expect(await run('get_status', {})).toMatchObject({ documents: [], read_only: true })
    delete api.web
    expect(await run('get_status', {})).toHaveProperty('auto_save')
  })
})
