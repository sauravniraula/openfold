import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SyncStatus } from '../../src/shared/cloud'
import { syncCommands } from '../../src/renderer/src/lib/commands/sync'

const TEAM = { id: 'w1', name: 'Team', role: 'member' as const, synced: true, folder: '/library/Team' }
const status = (more: Partial<SyncStatus> = {}): SyncStatus => ({ state: 'idle', user: { id: 'u', name: 'Maya', email: 'maya@example.com', image: null }, lastSynced: 0, workspaces: [TEAM, { ...TEAM, id: 'w2', name: 'Same', synced: false, folder: null }, { ...TEAM, id: 'w3', name: 'Same' }], conflicts: [{ path: '/library/Team/a (conflict).md', at: 1000 }], ...more })
const OUT = status({ state: 'signed-out', user: null, lastSynced: null, workspaces: [], conflicts: [] })

function setUp(first: SyncStatus | null) {
  let tell: (s: SyncStatus) => void = () => {}
  const off = vi.fn(), sync = first && {
    status: async () => first, now: vi.fn(async () => status({ state: 'syncing' })), setWorkspace: vi.fn(async () => status()),
    onStatus: (cb: typeof tell) => { tell = cb; return off }
  }
  vi.stubGlobal('window', { api: sync ? { sync } : {} })
  return { sync: sync!, off, tell: (s: SyncStatus) => tell(s) }
}
const call = (name: string, args: object = {}) => syncCommands.find((c) => c.name === name)!.run(args as never) as Promise<Record<string, unknown>>
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('the sync tools', () => {
  it('tell how sync stands', async () => {
    setUp(status({ state: 'error', error: 'Too large.' }))
    expect(await call('get_sync_status')).toMatchObject({ state: 'error', message: 'Too large.', account: { name: 'Maya', email: 'maya@example.com' }, last_synced: '1970-01-01T00:00:00.000Z', conflicts: [{ path: '/library/Team/a (conflict).md', made: '1970-01-01T00:00:01.000Z' }] })
    setUp(OUT)
    expect(await call('get_sync_status')).toEqual({ state: 'signed-out', account: null, last_synced: null, workspaces: [], conflicts: [] })
  })

  it('refuse without a person or without sync', async () => {
    const { sync } = setUp(OUT)
    await expect(call('sync_now')).rejects.toThrow('Nobody is signed in')
    await expect(call('set_workspace_sync', { workspace: 'w1', on: true })).rejects.toThrow('Nobody is signed in')
    expect(sync.now).not.toHaveBeenCalled()
    setUp(null)
    for (const [name, args] of [['get_sync_status', {}], ['sync_now', {}], ['set_workspace_sync', { workspace: 'w1', on: true }]] as const) await expect(call(name, args)).rejects.toThrow('There is no sync here')
  })

  it('wait until a run is over', async () => {
    const { tell, off } = setUp(status())
    let answer: Record<string, unknown> | null = null
    const run = call('sync_now').then((r) => { answer = r })
    await new Promise((ok) => setTimeout(ok, 10))
    tell(status({ state: 'syncing', lastSynced: 5 }))
    await Promise.resolve()
    expect(answer).toBeNull()
    tell(status({ lastSynced: 60_000 }))
    await run
    expect(answer).toMatchObject({ state: 'idle', last_synced: '1970-01-01T00:01:00.000Z' })
    expect(off).toHaveBeenCalled()

    vi.useFakeTimers()
    const slow = setUp(status()), long = call('sync_now')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(await long).toMatchObject({ state: 'syncing' })
    expect(slow.off).toHaveBeenCalled()
  })

  it('switch a workspace by id or name', async () => {
    const { sync } = setUp(status())
    await call('set_workspace_sync', { workspace: 'Team', on: false })
    await call('set_workspace_sync', { workspace: 'w2', on: true })
    expect(sync.setWorkspace.mock.calls).toEqual([['w1', false], ['w2', true]])
    await expect(call('set_workspace_sync', { workspace: 'Same', on: true })).rejects.toThrow('Several workspaces')
    await expect(call('set_workspace_sync', { workspace: 'nope', on: true })).rejects.toThrow('no workspace "nope"')
  })
})
