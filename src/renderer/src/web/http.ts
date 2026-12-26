import type { CloudError, CloudFile, ErrorCode } from '../../../shared/cloud'
import { fetchPatiently } from '../lib/patient'

/** Requests to `/api/v1` of the server the page came from. */

export class CloudFailure extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly file?: CloudFile) { super(message) }
}

const OFFLINE = 'The server can’t be reached. Check your internet connection and try again.'
/** For answers that are not ours, such as an error page of the network in between. */
const CODES: Record<number, [ErrorCode, string]> = {
  401: ['signed-out', 'You are signed out. Sign in again to go on.'],
  403: ['forbidden', 'You don’t have permission to do this.'],
  404: ['not-found', 'This no longer exists.'],
  413: ['too-large', 'This is too large.'],
  429: ['too-many', 'That was too much at once. Wait a moment, then try again.']
}

async function failure(res: Response): Promise<CloudFailure> {
  const body = await res.json().catch(() => null) as Partial<CloudError> | null
  if (body?.error?.code) return new CloudFailure(body.error.code, body.error.message, body.file)
  const [code, message] = CODES[res.status] ?? ['unavailable', 'The server had a problem. Try again in a moment.']
  return new CloudFailure(code, message)
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  let res: Response
  // Only what reads is asked for again: what changes something could happen twice.
  const ask = init?.method && init.method !== 'GET' ? fetch : fetchPatiently
  try { res = await ask(`/api/v1${path}`, { credentials: 'same-origin', ...init }) } catch { throw new CloudFailure('unavailable', OFFLINE) }
  if (res.ok) return res
  const e = await failure(res)
  if (e.code === 'signed-out') window.dispatchEvent(new Event('openpleat:signed-out'))
  throw e
}
/** The connection can also break while the body arrives. */
const read = <T>(body: Promise<T>) => body.catch(() => { throw new CloudFailure('unavailable', OFFLINE) })

/** Calls a route and returns the JSON it answers with, or undefined when it answers with nothing. */
export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const text = await read((await request(path, init)).text())
  try { return (text ? JSON.parse(text) : undefined) as T } catch { throw new CloudFailure('unavailable', 'The server gave an answer that could not be read. Try again in a moment.') }
}

/** The same for content. `version` is that of the file, when the server says. */
export async function callBytes(path: string, init?: RequestInit): Promise<{ data: Uint8Array<ArrayBuffer>; version?: string }> {
  const res = await request(path, init), data = new Uint8Array(await read(res.arrayBuffer()))
  // Compressing an answer on the way makes its tag a weak one: W/"…".
  return { data, version: /"([^"]+)"/.exec(res.headers.get('etag') ?? '')?.[1] }
}

export const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
