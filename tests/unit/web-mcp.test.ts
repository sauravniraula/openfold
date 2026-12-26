import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FromTab, McpApp } from '../../src/shared/cloud'

const page = vi.hoisted(() => ({ run: vi.fn(), fresh: vi.fn(async () => {}), loaded: vi.fn() }))
vi.mock('../../src/renderer/src/lib/commands', () => { page.loaded(); return { runCommand: page.run } })
vi.mock('../../src/renderer/src/lib/live', () => ({ waitFor: (tries: number) => 100 * 2 ** tries }))
vi.mock('../../src/renderer/src/web/api', () => ({ upToDate: page.fresh }))
vi.mock('../../src/renderer/src/web/session', () => ({ onApps: (cb: () => void) => { channel.add(cb); return () => channel.delete(cb) } }))

import { packed, startMcp } from '../../src/renderer/src/web/mcp'

/** The connection of a tab to the AI apps, with a stand-in for the hub. */

const channel = new Set<() => void>()
class Socket {
  static OPEN = 1
  static all: Socket[] = []
  readyState = 0
  sent: FromTab[] = []
  pings = 0
  onopen = () => {}
  onclose = (_: { code: number }) => {}
  onmessage = (_: { data: string }) => {}
  constructor(readonly url: string) { Socket.all.push(this) }
  send(text: string) { if (text === 'ping') this.pings++; else this.sent.push(JSON.parse(text)) }
  close() { this.readyState = 3 }
  open() { this.readyState = 1; this.onopen() }
  end(code = 1006) { this.readyState = 3; this.onclose({ code }) }
  call(id: string, name: string, args: object = {}) { this.onmessage({ data: JSON.stringify({ type: 'call', id, name, args, app: 'Claude' }) }) }
}
const app = (workspace = 'w1'): McpApp => ({ id: 'a1', name: 'Claude', host: 'claude.ai', workspace, access: 'edit', created: 1, used: null })
let apps: McpApp[], status: number, asked: number, stop: () => void, focused: boolean
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const last = () => Socket.all.at(-1)!

beforeEach(async () => {
  vi.useFakeTimers()
  ;[apps, status, asked, focused] = [[app()], 200, 0, true]
  Socket.all = []
  page.run.mockReset()
  page.fresh.mockClear()
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => focused }))
  vi.stubGlobal('location', { origin: 'https://x.test' })
  vi.stubGlobal('fetch', async (url: string) => { expect(url).toBe('/api/v1/mcp/apps'); asked++; return status === 200 ? Response.json(apps) : new Response('', { status }) })
})
afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals() })
const start = async () => { stop = startMcp('w1'); await settle() }

describe('connecting', () => {
  it('leaves everyone alone who has no app for this workspace', async () => {
    apps = [app('w2')]
    page.loaded.mockClear()
    await start()
    await settle(60 * 60_000)
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('online'))
    await settle()
    expect([Socket.all.length, asked, page.loaded.mock.calls.length]).toEqual([0, 1, 0])
    // Another tab has just connected one.
    apps = [app()]
    channel.forEach((cb) => cb())
    await settle()
    expect(last().url).toBe('wss://x.test/api/v1/w/w1/mcp')
  })
  it('says hello, and when the person comes to the tab', async () => {
    focused = false
    await start()
    last().open()
    expect(last().sent).toEqual([{ type: 'hello', id: expect.stringMatching(/^[0-9a-f-]{36}$/), front: false }])
    window.dispatchEvent(new Event('focus'))
    Object.assign(document, { visibilityState: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(last().sent.slice(1)).toEqual([{ type: 'front' }])
  })
  it('leaves when the last app is gone, and not before', async () => {
    apps = [app(), { ...app(), id: 'a2' }]
    await start()
    last().open()
    apps = [app()]
    channel.forEach((cb) => cb())
    await settle()
    expect(last().readyState).toBe(1)
    apps = []
    channel.forEach((cb) => cb())
    await settle()
    expect([last().readyState, Socket.all.length]).toEqual([3, 1])
  })
  it('comes back with growing pauses, with the same name', async () => {
    await start()
    const pauses: number[] = []
    for (let i = 0; i < 4; i++) {
      const before = Socket.all.length, from = Date.now()
      last().open()
      last().end()
      while (Socket.all.length === before) await settle(10)
      pauses.push(Date.now() - from)
    }
    expect(pauses).toEqual([100, 200, 400, 800])
    last().open()
    expect(new Set(Socket.all.map((s) => (s.sent[0] as { id: string }).id)).size).toBe(1)
    // One that held for a while begins again with the short pause.
    await settle(11_000)
    last().end(1012)
    const count = Socket.all.length
    await settle(100)
    expect(Socket.all.length).toBe(count + 1)
    // The person looks at the tab: no reason to wait.
    last().end()
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(Socket.all.length).toBe(count + 2)
  })
  it('stops when signed out or removed, until the person is back', async () => {
    await start()
    last().open()
    status = 401
    last().end(4401)
    await settle(60 * 60_000)
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect([Socket.all.length, asked]).toEqual([1, 2])
    status = 200
    window.dispatchEvent(new Event('openpleat:signed-in'))
    await settle()
    last().open()
    // Somebody took the person out of the workspace, and the grants with that.
    apps = []
    last().end(1012)
    await settle(60 * 60_000)
    expect([Socket.all.length, asked]).toEqual([2, 4])
  })
  it('asks a server again that could not answer, but not one that has no AI apps', async () => {
    status = 503
    await start()
    await settle(350)
    expect(asked).toBe(3)
    status = 200
    await settle(400)
    expect(Socket.all.length).toBe(1)
    stop()
    ;[status, asked] = [404, 0]
    await start()
    await settle(60 * 60_000)
    expect(asked).toBe(1)
  })
  it('gives up a connection that is dead, and keeps one that answers', async () => {
    await start()
    const old = last()
    old.open()
    window.dispatchEvent(new Event('online'))
    old.onmessage({ data: 'pong' })
    await settle(29_000)
    expect([old.pings, Socket.all.length]).toEqual([1, 1])
    await settle(1000 + 5000)
    expect([old.pings, old.readyState, Socket.all.length]).toEqual([2, 3, 2])
    old.end()
    await settle(1000)
    expect(Socket.all.length).toBe(2)
  })
})

describe('calls', () => {
  it('run side by side and are answered as each is done', async () => {
    const done: Record<string, (v: unknown) => void> = {}
    page.run.mockImplementation((name: string) => new Promise((ok) => { done[name] = ok }))
    await start()
    last().open()
    last().call('1', 'slow', { a: 1 })
    last().call('2', 'fast')
    last().onmessage({ data: 'nonsense' })
    await settle()
    expect(page.run.mock.calls).toEqual([['slow', { a: 1 }], ['fast', {}]])
    done.fast(undefined)
    await settle()
    done.slow({ image: 'aGk=' })
    await settle()
    expect(last().sent.slice(1)).toEqual([{ type: 'reply', id: '2', result: null }, { type: 'reply', id: '1', result: { image: 'aGk=' } }])
  })
  it('give the reason of a failure, and nothing to a hub that is gone', async () => {
    page.run.mockRejectedValue(new Error('No document is open.'))
    await start()
    last().open()
    last().call('1', 'x')
    await settle()
    expect(last().sent[1]).toEqual({ type: 'reply', id: '1', error: 'No document is open.' })
    const s = last()
    s.call('2', 'x')
    s.end()
    await settle()
    expect(s.sent).toHaveLength(2)
  })
  it('keep the connection while they run', async () => {
    let done = () => {}
    page.run.mockImplementation(() => new Promise<void>((ok) => { done = ok }))
    await start()
    last().open()
    last().call('1', 'slow')
    await settle(60_000)
    done()
    await settle()
    expect([Socket.all.length, last().sent.length]).toEqual([1, 2])
    await settle(35_000)
    expect(Socket.all.length).toBe(2)
  })
  it('say so when a result cannot be sent', () => {
    expect(JSON.parse(packed('1', { image: 'x'.repeat(16 * 1024 * 1024) }))).toEqual({ type: 'reply', id: '1', error: expect.stringContaining('too large') })
    // Letters outside ASCII take more room than they count.
    expect(JSON.parse(packed('1', 'é'.repeat(9 * 1024 * 1024)))).toHaveProperty('error')
    expect(JSON.parse(packed('1', 10n))).toEqual({ type: 'reply', id: '1', error: expect.stringContaining('could not be sent') })
  })
})
