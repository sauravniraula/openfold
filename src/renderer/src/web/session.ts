import { createAuthClient } from 'better-auth/client'
import { deviceAuthorizationClient, organizationClient } from 'better-auth/client/plugins'
import { createAccessControl } from 'better-auth/plugins/access'
import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access'
import type { CloudConfig, Me, Role } from '../../../shared/cloud'
import { call, CloudFailure } from './http'
import { stretched } from './password'

/** Accounts, seen from the page: Better Auth's client and what its failures mean in our words. */

// The same roles as in cloud/src/auth.ts. The server decides; here they only make the types and names known.
const ac = createAccessControl(defaultStatements)
export const auth = createAuthClient({
  baseURL: `${location.origin}/api/auth`,
  plugins: [organizationClient({ ac, roles: { owner: ownerAc, admin: adminAc, member: memberAc, viewer: ac.newRole({}) } }), deviceAuthorizationClient()]
})

export const ROLES: Record<Role, { name: string; can: string }> = {
  owner: { name: 'Owner', can: 'Edits everything, manages people, and can rename or delete the workspace.' },
  admin: { name: 'Admin', can: 'Edits everything and manages people.' },
  member: { name: 'Member', can: 'Edits everything in the workspace.' },
  viewer: { name: 'Viewer', can: 'Reads everything, but can’t change it.' }
}
export const MIN_PASSWORD = 10

export type FieldName = 'name' | 'email' | 'password'
/** Why something with the account did not work. The message is for people. `field` is the one to correct, if it is one. */
export class AuthFailure extends Error {
  constructor(readonly code: string, message: string, readonly field?: FieldName) { super(message) }
}

const LATE = 'This link has been used already or is too old.'
const WORDS: Record<string, string | [text: string, field: FieldName]> = {
  INVALID_EMAIL_OR_PASSWORD: 'This address and password don’t match. Check both and try again.',
  INVALID_EMAIL: ['This is not a complete email address.', 'email'],
  INVALID_PASSWORD: ['This is not your password.', 'password'],
  PASSWORD_TOO_SHORT: [`Use at least ${MIN_PASSWORD} characters.`, 'password'],
  PASSWORD_TOO_LONG: ['This password is too long. Use at most 128 characters.', 'password'],
  USER_ALREADY_EXISTS: ['There already is an account with this address. Sign in instead.', 'email'],
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: ['There already is an account with this address. Sign in instead.', 'email'],
  EMAIL_NOT_VERIFIED: 'Confirm your address first, with the link we sent you.',
  BAD_NAME: ['Use at most 80 characters and no slashes.', 'name'],
  INVALID_TOKEN: LATE,
  TOKEN_EXPIRED: LATE,
  SESSION_NOT_FRESH: 'Sign in again to do this.',
  SESSION_EXPIRED: 'Sign in again to do this.',
  FAILED_TO_UNLINK_LAST_ACCOUNT: 'This is your only way to sign in. Set a password first.',
  USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION: ['This person already is in the workspace.', 'email'],
  USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: ['This person is invited already. The link is below.', 'email'],
  INVITATION_LIMIT_REACHED: 'There are too many open invitations. Cancel some first.',
  ORGANIZATION_MEMBERSHIP_LIMIT_REACHED: 'This workspace is full.',
  YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS: 'You have as many workspaces as an account can have.',
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER: 'You are the only owner. Make someone else an owner first.',
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER: 'A workspace needs an owner. Make someone else an owner first.',
  INVITATION_NOT_FOUND: 'This invitation is not valid any more.',
  UNAUTHORIZED: 'You have been signed out.',
  // Of device authorization, which has its own form of errors.
  invalid_request: 'This code is not known. Check it against the one in the app.',
  expired_token: 'This code has expired. Start again in the app.',
  access_denied: 'This code is being used by another account.'
}

/** The data of an answer, or an `AuthFailure`. */
export async function ask<A extends { data: unknown; error: object | null }>(request: Promise<A>): Promise<NonNullable<A['data']>> {
  let answer: A
  try { answer = await request } catch { throw new AuthFailure('unreachable', 'Openpleat can’t be reached. Check your connection and try again.') }
  if (!answer.error) return answer.data as NonNullable<A['data']>
  const { status, code: named, error, message, error_description: described } = answer.error as { status?: number; code?: string; error?: string; message?: string; error_description?: string }
  if (status === 429) throw new AuthFailure('too-many', 'Too many attempts. Wait a minute and try again.')
  const code = named ?? error ?? '', words = WORDS[code]
  // The session has ended while the app was open. The menu then asks to sign in above the open work.
  if (code === 'UNAUTHORIZED') window.dispatchEvent(new Event('openpleat:signed-out'))
  if (!words && (!status || status >= 500)) throw new AuthFailure(code, 'Something went wrong on the server. Try again in a moment.')
  const [text, field] = typeof words === 'string' ? [words] : (words ?? [message ?? described ?? 'This did not work. Try again in a moment.'])
  throw new AuthFailure(code, text, field)
}

/** What a failed Google sign-in or a link from a mail left in the address. */
export function returned(code: string): { title: string; text: string } {
  if (code === 'account_not_linked') return { title: 'This address has a password', text: 'There already is an account with this address, and Google is not connected to it. Sign in with the password, then connect Google under Account. If you have no password, choose one with “Forgot password?”.' }
  if (code === 'access_denied') return { title: 'Google was cancelled', text: 'Nothing was changed. You can try again.' }
  if (code === 'signup_disabled') return { title: 'No account yet', text: 'There is no account for this Google address. Create one first.' }
  if (code === 'email_not_verified' || code === 'email_not_found') return { title: 'Google did not confirm your address', text: 'Confirm it at Google first, or use a password here.' }
  if (code === 'email_does_not_match') return { title: 'This is another address', text: 'Choose the Google account that has the same address as this one.' }
  if (code === 'account_already_linked_to_different_user') return { title: 'Google is connected elsewhere', text: 'This Google account belongs to another account here.' }
  if (/^(invalid_token|token_expired|invalid_user|user_not_found)$/i.test(code)) return { title: 'This link does not work any more', text: `${LATE} Sign in to get a new one.` }
  return { title: 'Google could not sign you in', text: 'This can happen when it takes too long. Try again.' }
}

/** Who is signed in, or null. */
export async function whoAmI(): Promise<Me | null> {
  try { return await call<Me>('/me') } catch (e) { if (e instanceof CloudFailure && e.code === 'signed-out') return null; throw e }
}
let offered: Promise<CloudConfig> | null = null
/** What this server can do. Asked once, and again if that failed. */
export const config = (): Promise<CloudConfig> => (offered ??= call<CloudConfig>('/config').catch((e) => { offered = null; throw e }))

const APPS = 'openpleat-mcp'
/** Tells every open tab that an AI app was connected or disconnected. */
export function appsChanged(): void {
  const channel = new BroadcastChannel(APPS)
  channel.postMessage('changed')
  channel.close()
}
export function onApps(changed: () => void): () => void {
  const channel = new BroadcastChannel(APPS)
  channel.onmessage = changed
  return () => channel.close()
}

/** The workspace that was open last, which is where the app starts. */
export const LAST = 'last-workspace'
/** Where the app starts. On openpleat.pages.dev, `/` is the website. */
export const START = '/app'

/** An address of this page from somebody else's hands: anything that would lead away becomes the start. */
export function samePage(to: string | null): string {
  if (!to?.startsWith('/')) return START
  try {
    const url = new URL(to, location.origin)
    return url.origin === location.origin && !url.pathname.startsWith('//') ? url.pathname + url.search + url.hash : START
  } catch { return START }
}
/** `path` with the address to go to afterwards, unless that is the start anyway. */
export const withNext = (path: string, next: string) => (next === START || next === '/' ? path : `${path}?next=${encodeURIComponent(next)}`)
/** Loads another address. Never resolves, so what waits for it stays busy until the page is gone. */
export const go = (to: string) => { location.assign(to); return new Promise<never>(() => {}) }

/** Leaves for Google, which comes back to `next`, or to `failed` with `error` in the address. */
export const withGoogle = (next: string, failed: string) => ask(auth.signIn.social({ provider: 'google', callbackURL: next, errorCallbackURL: failed })).then(() => new Promise<never>(() => {}))

// Every password goes through here, so that none leaves the page.
export const signInWith = async (email: string, password: string) => ask(auth.signIn.email({ email, password: await stretched(email, password) }))
export const signUpWith = async (name: string, email: string, password: string, callbackURL: string) => ask(auth.signUp.email({ name, email, password: await stretched(email, password), callbackURL }))
export const resetTo = async (email: string, password: string, token: string) => ask(auth.resetPassword({ newPassword: await stretched(email, password), token }))
export const changePassword = async (email: string, current: string, next: string, revokeOtherSessions: boolean) =>
  ask(auth.changePassword({ currentPassword: await stretched(email, current), newPassword: await stretched(email, next), revokeOtherSessions }))
export const deleteWith = async (email: string, password: string) => ask(auth.deleteUser({ password: await stretched(email, password), callbackURL: '/sign-in' }))

export const inviteLink = (id: string) => `${location.origin}/invite/${id}`
export const createWorkspace = async (name: string) => (await ask(auth.organization.create({ name, slug: crypto.randomUUID() }))).id
