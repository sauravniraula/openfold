import { exports } from 'cloudflare:workers'
import type { CloudUser, CloudWorkspace, Me, Role } from '../../src/shared/cloud'

declare global {
  namespace Cloudflare {
    interface GlobalProps { mainModule: typeof import('../src/index') }
  }
}

export const APP = 'https://app.test'
export const PASSWORD = 'correct horse battery'

/** Someone signed in through the real routes. `fetch` takes a path, sends the cookie and the right Origin. */
export interface Person { user: CloudUser; workspace: CloudWorkspace; cookie: string; fetch(path: string, init?: RequestInit): Promise<Response> }

/** Everyone comes from an address of their own, so the limits on sign-ups do not meet in the tests. */
export const someAddress = () => `10.${crypto.getRandomValues(new Uint8Array(3)).join('.')}`

/** The cookies that a response sets, as a browser would send them back. */
export const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')).join('; ')

/** A request of the page. An object as `body` is sent as JSON. */
export function ask(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return exports.default.fetch(new Request(APP + path, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body),
    headers: { origin: APP, 'cf-connecting-ip': someAddress(), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }
  }))
}

async function ok<T>(what: string, res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${what}: ${res.status} ${await res.text()}`)
  return res.json()
}

export const signUp = (name: string, email = `${crypto.randomUUID()}@example.com`) => ask('/api/auth/sign-up/email', { name, email, password: PASSWORD })

/** Signs a new person up. The workspace is the one every account starts with. */
export async function person(name = 'Ada'): Promise<Person> {
  const res = await signUp(name)
  await ok('Signing up', res)
  const cookie = cookiesOf(res), address = someAddress()
  const send: Person['fetch'] = (path, init) => {
    const headers = new Headers(init?.headers)
    for (const [k, v] of [['cookie', cookie], ['origin', APP], ['cf-connecting-ip', address]]) if (!headers.has(k)) headers.set(k, v)
    if (typeof init?.body === 'string' && !headers.has('content-type')) headers.set('content-type', 'application/json')
    return exports.default.fetch(new Request(APP + path, { redirect: 'manual', ...init, headers }))
  }
  const me = await ok<Me>('Asking who I am', await send('/api/v1/me'))
  return { user: me.user, workspace: me.workspaces[0], cookie, fetch: send }
}

export const post = (who: Person, path: string, body: unknown) => who.fetch(path, { method: 'POST', body: JSON.stringify(body) })

export async function invite(owner: Person, email: string, role: Role): Promise<string> {
  return (await ok<{ id: string }>('Inviting', await post(owner, '/api/auth/organization/invite-member', { organizationId: owner.workspace.id, email, role }))).id
}

/** Makes someone a member of the workspace of the owner, through an invitation. */
export async function join(owner: Person, who: Person, role: Exclude<Role, 'owner'>): Promise<void> {
  const invitationId = await invite(owner, who.user.email, role)
  await ok('Joining', await post(who, '/api/auth/organization/accept-invitation', { invitationId }))
}
