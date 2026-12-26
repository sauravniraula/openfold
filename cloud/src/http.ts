import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { CloudError, CloudFile, ErrorCode } from '../../src/shared/cloud'

const STATUS = {
  'signed-out': 401, forbidden: 403, 'not-found': 404, conflict: 412, 'name-taken': 409, 'bad-name': 422, 'bad-request': 400, 'too-large': 413, 'too-many': 429, unavailable: 503
} as const satisfies Record<ErrorCode, number>

/** An error to throw from any route. The message is shown to people. */
export function fail(code: ErrorCode, message: string, file?: CloudFile): HTTPException {
  const body: CloudError = { error: { code, message }, ...(file ? { file } : {}) }
  return new HTTPException(STATUS[code], { res: Response.json(body, { status: STATUS[code], headers: { 'cache-control': 'no-store' } }), message })
}

export function onError(e: Error, _c: Context): Response {
  if (e instanceof HTTPException) return e.getResponse()
  // The reason goes to the log only: it can name keys and queries.
  console.error(e)
  return fail('unavailable', 'Something went wrong on the server. Try again in a moment.').getResponse()
}
