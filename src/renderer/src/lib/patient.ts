/** How long the server may say nothing at all. Longer than any answer takes, and short enough for someone who is waiting. */
const SILENCE = 8000
const TRIES = 3

/**
 * `fetch` for what is only read. Now and then an answer gets lost on the way, and a browser would wait for it for minutes. So
 * this asks again when nothing arrives for a while, whether that is the answer or the rest of it. The answer comes complete.
 * A connection that breaks, or a `signal` of one's own, is not tried again: that is known at once, and whoever asked can say so.
 */
export async function fetchPatiently(url: string, init: RequestInit = {}): Promise<Response> {
  for (let left = TRIES - 1; ; left--) {
    const stop = new AbortController(), own = init.signal, given = () => stop.abort(own!.reason)
    if (own?.aborted) given()
    own?.addEventListener('abort', given)
    let silent = false, timer: ReturnType<typeof setTimeout> | undefined
    const heard = () => { clearTimeout(timer); timer = setTimeout(() => { silent = true; stop.abort() }, SILENCE) }
    heard()
    try {
      const res = await fetch(url, { ...init, signal: stop.signal })
      // These have nothing after their headers, and cannot be made again with something.
      if (!res.body || [204, 205, 304].includes(res.status)) return res
      const parts: Uint8Array<ArrayBuffer>[] = [], reader = res.body.getReader()
      let size = 0
      for (;;) {
        heard()
        const { done, value } = await reader.read()
        if (done) break
        parts.push(value)
        size += value.length
      }
      const all = new Uint8Array(size)
      let at = 0
      for (const p of parts) { all.set(p, at); at += p.length }
      return new Response(all, { status: res.status, statusText: res.statusText, headers: res.headers })
    } catch (e) {
      if (!silent || !left) throw e
    } finally { clearTimeout(timer); own?.removeEventListener('abort', given) }
  }
}
