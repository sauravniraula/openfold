import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchPatiently } from '../../src/renderer/src/lib/patient'

/** A server where each request goes the way that comes next in `ways`. */
type Way = 'lost' | 'half' | 'slow' | 'broken' | Response
let ways: Way[], asked: RequestInit[]
const bytes = (s: string) => new TextEncoder().encode(s)
beforeEach(() => {
  vi.useFakeTimers()
  ways = []; asked = []
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    asked.push(init)
    if (init.signal!.aborted) return Promise.reject(init.signal!.reason)
    const way = ways.shift()!, stopped = (end: (e: Error) => void) => init.signal!.addEventListener('abort', () => end(new DOMException('Aborted', 'AbortError')))
    if (way === 'broken') return Promise.reject(new TypeError('Failed to fetch'))
    if (way === 'lost') return new Promise((_done, failed) => stopped(failed))
    if (way instanceof Response) return Promise.resolve(way)
    return Promise.resolve(new Response(new ReadableStream({
      start(c) {
        c.enqueue(bytes('one '))
        // Every part comes in time, though all of it takes longer than the server may be silent.
        if (way === 'slow') [6000, 12000, 18000].forEach((ms, i) => setTimeout(() => { c.enqueue(bytes(`${i} `)); if (i === 2) c.close() }, ms))
        else stopped((e) => c.error(e))
      }
    }), { headers: { etag: '"v1"' } }))
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it.each(['lost', 'half'] as const)('asks again when the answer is %s, and gives it complete', async (way) => {
  ways = [way, way, new Response('all of it', { status: 206, headers: { etag: '"v2"' } })]
  const answer = fetchPatiently('/x', { headers: { a: 'b' }, credentials: 'omit' })
  await vi.advanceTimersByTimeAsync(20_000)
  const res = await answer
  expect([res.status, res.headers.get('etag'), await res.text()]).toEqual([206, '"v2"', 'all of it'])
  expect(asked.map(({ headers, credentials }) => ({ headers, credentials }))).toEqual(Array(3).fill({ headers: { a: 'b' }, credentials: 'omit' }))
})

it('gives up after three times', async () => {
  ways = ['lost', 'half', 'lost', new Response('too late')]
  const failed = expect(fetchPatiently('/x')).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(60_000)
  await failed
  expect(asked).toHaveLength(3)
})

it('waits for a slow answer as long as some of it keeps coming', async () => {
  ways = ['slow']
  const answer = fetchPatiently('/x')
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await (await answer).text()).toBe('one 0 1 2 ')
  expect(asked).toHaveLength(1)
})

it('stops when it is told to', async () => {
  ways = ['lost', 'lost']
  const own = new AbortController(), failed = expect(fetchPatiently('/x', { signal: own.signal })).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(9000)
  own.abort()
  await failed
  await expect(fetchPatiently('/x', { signal: own.signal })).rejects.toThrow()
  expect([asked.length, vi.getTimerCount()]).toEqual([3, 0])
})

it('says at once when there is no connection, and passes on answers without content', async () => {
  ways = ['broken', new Response(null, { status: 304, headers: { etag: '"v1"' } }), new Response('no', { status: 404 })]
  await expect(fetchPatiently('/x')).rejects.toThrow('Failed to fetch')
  expect((await fetchPatiently('/x')).status).toBe(304)
  expect(await (await fetchPatiently('/x')).text()).toBe('no')
  expect([asked.length, vi.getTimerCount()]).toEqual([3, 0])
})
