import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { bearer, deviceAuthorization, organization } from 'better-auth/plugins'
import { createAccessControl } from 'better-auth/plugins/access'
import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access'
import { waitUntil } from 'cloudflare:workers'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { Role } from '../../src/shared/cloud'
import type { Env } from './env'
import { canMail, mailExists, mailInvite, mailReset, mailVerify } from './mail'
import { accessChanged, dropWorkspace } from './store'

export const MAX_WORKSPACES = 20
const MAX_MEMBERS = 100
const DAY = 24 * 60 * 60
/** In seconds. A session that is used lasts longer again, at most once a day. */
export const SESSION = { expiresIn: 30 * DAY, updateAge: DAY }

const ROLES: Role[] = ['owner', 'admin', 'member', 'viewer']
const ac = createAccessControl(defaultStatements)
/** Better Auth only decides who manages people. Who may edit files is decided in access.ts, so a viewer has no rights here. */
const roles = { owner: ownerAc, admin: adminAc, member: memberAc, viewer: ac.newRole({ organization: [], member: [], invitation: [], team: [], ac: [] }) }

const refuse = (code: string, message: string, status: 'BAD_REQUEST' | 'FORBIDDEN' = 'BAD_REQUEST') => new APIError(status, { code, message })

// Passwords: scrypt from the runtime, because the one in JavaScript takes many times the CPU time. Strength and format are those of Better Auth.
const scryptKey = (password: string, salt: string) => new Promise<Buffer>((done, failed) =>
  scrypt(password.normalize('NFKC'), salt, 64, { N: 16384, r: 16, p: 1, maxmem: 64 * 1024 * 1024 }, (e, key) => e ? failed(e) : done(key)))
/**
 * What the page sends instead of a password: 256 bits that already took it long to make, so hashing them once is enough. See
 * src/renderer/src/web/password.ts. Anything else, such as from a script, is a password and gets the slow hash.
 */
const STRETCHED = /^v1\.[\w-]{43}$/
const quick = (secret: string, salt: string) => createHash('sha256').update(`${salt}:${secret}`).digest()
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex')
  if (STRETCHED.test(password)) return `v1:${salt}:${quick(password, salt).toString('hex')}`
  return `${salt}:${(await scryptKey(password, salt)).toString('hex')}`
}
export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  if (hash.startsWith('v1:')) {
    const [, salt, key] = hash.split(':'), expected = Buffer.from(key ?? '', 'hex')
    return STRETCHED.test(password) && !!salt && expected.length === 32 && timingSafeEqual(quick(password, salt), expected)
  }
  // Nothing the page sends can match a slow hash, so it is not worth the time.
  if (STRETCHED.test(password)) return false
  const [salt, key] = hash.split(':')
  const expected = Buffer.from(key ?? '', 'hex')
  return !!salt && expected.length === 64 && timingSafeEqual(await scryptKey(password, salt), expected)
}

/** For what follows a change that is already in the database. The change stands, so a failure is logged and not answered with. */
async function afterwards(what: string, work: () => Promise<void>): Promise<void> {
  try { await work() } catch (e) { console.error(`${what} failed:`, e instanceof Error ? e.message : 'unknown error') }
}
const told = (env: Env, workspace: string, user: string) => afterwards('Telling the rooms about a change of access', () => accessChanged(env, workspace, user))
const dropped = (env: Env, workspace: string) => afterwards('Removing the files of a deleted workspace', () => dropWorkspace(env, workspace))

/** A workspace is a folder in the paths of the app and on the desktop, so its name has to work as one. */
function checkName(name: unknown): void {
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[/\\\p{Cc}]/u.test(name) || /^\.+$/.test(name.trim()))
    throw refuse('BAD_NAME', 'A workspace needs a name of at most 80 characters, without slashes.')
}
/** Better Auth allows several roles at once, separated by commas. Here everyone has one. */
function checkRole(role: string): void {
  if (!ROLES.includes(role as Role)) throw refuse('ROLE_NOT_FOUND', 'The role must be owner, admin, member or viewer.')
}

/** Gives a person a workspace unless they are in one. Everything is one transaction, so two calls at once make one workspace. */
export async function ensureWorkspace(env: Env, user: { id: string; name: string }): Promise<void> {
  const id = crypto.randomUUID(), now = new Date().toISOString()
  const who = user.name.replace(/[/\\\p{Cc}]+/gu, ' ').trim().slice(0, 60)
  await env.DB.batch([
    env.DB.prepare('INSERT INTO organization (id, name, slug, createdAt) SELECT ?1, ?2, ?1, ?3 WHERE NOT EXISTS (SELECT 1 FROM member WHERE userId = ?4)')
      .bind(id, who ? `${who}’s workspace` : 'My workspace', now, user.id),
    env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) SELECT ?1, ?1, ?2, 'owner', ?3 WHERE EXISTS (SELECT 1 FROM organization WHERE id = ?1)")
      .bind(id, user.id, now)
  ])
}

/**
 * Deletes an account and the workspaces where the person is alone, or neither. If someone joins or an owner leaves in the
 * meantime, the trigger that keeps an owner in every workspace undoes the whole batch.
 */
async function deleteAccount(env: Env, user: string): Promise<void> {
  const { results } = await env.DB.prepare(`SELECT o.id, o.name, m.role,
      (SELECT count(*) FROM member WHERE organizationId = o.id AND userId <> ?1) AS others,
      (SELECT count(*) FROM member WHERE organizationId = o.id AND userId <> ?1 AND role = 'owner') AS owners
    FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ?1`)
    .bind(user).all<{ id: string; name: string; role: Role; others: number; owners: number }>()
  const stuck = results.find((w) => w.role === 'owner' && w.others && !w.owners)
  if (stuck) throw refuse('ONLY_OWNER', `You are the only owner of “${stuck.name}”. Make someone else an owner or delete the workspace first.`)
  await env.DB.batch([
    ...results.filter((w) => !w.others).map((w) =>
      env.DB.prepare('DELETE FROM organization WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM member WHERE organizationId = ?1 AND userId <> ?2)').bind(w.id, user)),
    env.DB.prepare('DELETE FROM "user" WHERE id = ?').bind(user)
  ])
  for (const w of results) await (w.others ? told(env, w.id, user) : dropped(env, w.id))
}

/** Whoever had the password could have let in an AI app, so its access ends together with the sessions. */
const endGrants = (env: Env, user: string) => env.DB.prepare('DELETE FROM mcp_grant WHERE user = ?').bind(user)

/** Counts a request in one statement, so that requests at the same moment are all counted. */
export async function consume(env: Env, key: string, { window, max }: { window: number; max: number }) {
  const now = Date.now(), start = now - window * 1000
  const row = (await env.DB.prepare(`INSERT INTO rate_limit (key, count, since) VALUES (?1, 1, ?2) ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN since <= ?3 THEN 1 ELSE count + 1 END, since = CASE WHEN since <= ?3 THEN ?2 ELSE since END RETURNING count, since`)
    .bind(key, now, start).first<{ count: number; since: number }>())!
  // Now and then, whatever has run out is removed.
  if (Math.random() < 0.01) waitUntil(afterwards('Tidying up the accounts', () => tidy(env)))
  return { allowed: row.count <= max, retryAfter: row.count <= max ? null : Math.max(1, Math.ceil((row.since - start) / 1000)) }
}
export async function tidy(env: Env): Promise<void> {
  const before = (ms: number) => new Date(Date.now() - ms).toISOString()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM rate_limit WHERE since < ?').bind(Date.now() - DAY * 1000),
    ...['session', 'verification'].map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE expiresAt < ?`).bind(before(0))),
    // An app that still asks is told that its code has expired, and not that there never was one.
    env.DB.prepare('DELETE FROM deviceCode WHERE expiresAt < ?').bind(before(60 * 60 * 1000)),
    // AI apps that nobody ever allowed, access that has run out, and refresh tokens that would have run out by now.
    env.DB.prepare('DELETE FROM mcp_client WHERE approved = 0 AND created < ?').bind(Date.now() - DAY * 1000),
    env.DB.prepare('DELETE FROM mcp_grant WHERE CASE redeemed WHEN 0 THEN code_expires ELSE refresh_expires END < ?').bind(Date.now()),
    env.DB.prepare('DELETE FROM mcp_replaced WHERE at < ?').bind(Date.now() - 30 * DAY * 1000)
  ])
}

const limit = (minutes: number, max: number) => ({ window: minutes * 60, max })
/** For each address of the internet. IPv6 is counted by /64. */
const LIMITS = {
  '/sign-in/email': limit(5, 10),
  '/sign-in/social': limit(5, 20),
  '/sign-up/email': limit(10, 10),
  '/request-password-reset': limit(10, 5),
  '/send-verification-email': limit(10, 5),
  '/reset-password': limit(10, 10),
  '/change-password': limit(5, 10),
  '/verify-password': limit(5, 10),
  '/delete-user': limit(5, 10),
  '/device/code': limit(10, 10),
  // Asked every 5 seconds by each app that waits.
  '/device/token': limit(1, 60),
  '/device': limit(10, 30),
  '/device/approve': limit(10, 30),
  '/device/deny': limit(10, 30),
  '/organization/invite-member': limit(60, 30),
  '/organization/accept-invitation': limit(10, 30),
  '/organization/get-invitation': limit(10, 60),
  '/get-session': false as const
}

/** Tokens of Google are not kept: nothing is asked of Google after the sign-in. */
const withoutTokens = async () => ({ data: { accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null } })
/** Others see the name and the picture of a person, so both are kept within bounds. */
const tidyPerson = async (user: { name?: string; image?: string | null; email?: string }) => ({ data: {
  ...(user.name !== undefined ? { name: user.name.trim().slice(0, 100) || user.email?.split('@')[0] || 'Someone' } : {}),
  ...(user.image && !(user.image.startsWith('https://') && user.image.length <= 2000) ? { image: null } : {})
} })

export const hasPasswords = (env: Env) => env.PASSWORDS === 'on'

function create(env: Env) {
  // Without a secret Better Auth would fall back to one that everybody knows.
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) throw new Error('AUTH_SECRET is missing or shorter than 32 characters')
  const mail = canMail(env)
  return betterAuth({
    appName: 'Openpleat',
    baseURL: env.APP_URL,
    basePath: '/api/auth',
    secret: env.AUTH_SECRET,
    database: env.DB,
    telemetry: { enabled: false },
    // What comes with a message can hold addresses or parts of a request. Only the database is known to name no values.
    logger: { log: (level, message, ...more) => {
      if (level === 'error') console.error('accounts:', message, ...more.filter((e) => e instanceof Error).map((e) => e.message.startsWith('D1_ERROR') ? e.message : e.name))
    } },
    onAPIError: { errorURL: `${env.APP_URL}/sign-in` },
    // Tokens of Google, and changing the address, are of no use to the page.
    disabledPaths: ['/get-access-token', '/refresh-token', '/account-info', '/change-email', '/update-session'],
    advanced: {
      useSecureCookies: env.APP_URL.startsWith('https://'),
      // Said outright, because Better Auth leaves both checks out when it believes to be in a test.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      // Mail is sent after the answer, so that the time it takes does not tell whether an address is known.
      backgroundTasks: { handler: (work) => waitUntil(work) }
    },
    session: SESSION,
    rateLimit: {
      // On localhost everyone has the same address.
      enabled: new URL(env.APP_URL).hostname !== 'localhost',
      window: 60, max: 300, customRules: LIMITS,
      customStorage: { consume: (key, rule) => consume(env, key, rule) }
    },
    emailAndPassword: {
      enabled: hasPasswords(env),
      minPasswordLength: 10,
      maxPasswordLength: 128,
      password: { hash: hashPassword, verify: verifyPassword },
      requireEmailVerification: mail,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      ...(mail ? {
        sendResetPassword: ({ user, token }) => mailReset(env, user.email, token),
        onExistingUserSignUp: ({ user }) => mailExists(env, user.email),
        // The link came by mail, so the address is proven. A desktop app that waits for its session was approved with the old password.
        onPasswordReset: async ({ user }) => void await env.DB.batch([
          env.DB.prepare('UPDATE "user" SET emailVerified = 1 WHERE id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM deviceCode WHERE userId = ?').bind(user.id),
          endGrants(env, user.id)
        ])
      } : {})
    },
    // Confirming does not sign in: somebody else may have created the account, and then only they know its password.
    ...(mail ? { emailVerification: { sendOnSignUp: true, sendOnSignIn: true, autoSignInAfterVerification: false, expiresIn: 60 * 60, sendVerificationEmail: ({ user, url }) => mailVerify(env, user.email, url) } } : {}),
    ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { socialProviders: { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, prompt: 'select_account' as const } } } : {}),
    account: {
      updateAccountOnSignIn: false,
      // Whoever registers an address first must not get into the account that its owner later opens with Google. `trustedProviders`
      // stays empty and `requireLocalEmailVerified` on, so Google is linked by itself only when both sides have proven the address.
      accountLinking: { enabled: true, trustedProviders: [], requireLocalEmailVerified: true, allowDifferentEmails: false }
    },
    user: {
      validateUserInfo: ({ user, source }) => source.method === 'oauth' && !user.emailVerified
        ? { error: 'email_not_verified', errorDescription: 'Google has not confirmed this address.' } : undefined,
      deleteUser: { enabled: true, beforeDelete: (user) => deleteAccount(env, user.id) }
    },
    databaseHooks: {
      user: {
        create: { before: tidyPerson, after: (user) => afterwards('Making the first workspace', () => ensureWorkspace(env, user)) },
        update: { before: tidyPerson }
      },
      account: { create: { before: withoutTokens }, update: { before: withoutTokens } }
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/request-password-reset' && !mail) throw refuse('RESET_PASSWORD_DISABLED', 'This server cannot send mail, so it cannot reset passwords. Ask the person who runs it.')
        // A desktop app must not let in another one.
        if ((ctx.path === '/device/approve' || ctx.path === '/device/deny') && ctx.headers?.has('authorization')) throw refuse('BROWSER_NEEDED', 'Approve the app in the browser.', 'FORBIDDEN')
      }),
      after: createAuthMiddleware(async (ctx) => {
        // The organization plugin has no hook for leaving.
        const left = ctx.context.returned as { organizationId?: string; userId?: string } | undefined
        const changed = ctx.context.returned as { user?: { id?: string } } | undefined
        if (ctx.path === '/change-password' && ctx.body?.revokeOtherSessions === true && changed?.user?.id) await endGrants(env, changed.user.id).run()
        if (ctx.path === '/organization/leave' && left?.organizationId && left.userId) await told(env, left.organizationId, left.userId)
      })
    },
    plugins: [
      organization({
        ac, roles,
        organizationLimit: MAX_WORKSPACES,
        membershipLimit: MAX_MEMBERS,
        invitationLimit: MAX_MEMBERS,
        invitationExpiresIn: 7 * DAY,
        // Without mail the inviter passes the link on, and knowing it is all the proof there is.
        requireEmailVerificationOnInvitation: mail,
        ...(mail ? { sendInvitationEmail: ({ id, email, inviter, organization: o }) => mailInvite(env, email, id, inviter.user, o.name) } : {}),
        organizationHooks: {
          beforeCreateOrganization: async ({ organization: o }) => checkName(o.name),
          beforeUpdateOrganization: async ({ organization: o }) => { if (o.name !== undefined) checkName(o.name) },
          beforeCreateInvitation: async ({ invitation }) => checkRole(invitation.role),
          beforeAcceptInvitation: async ({ user }) => {
            const n = await env.DB.prepare('SELECT count(*) AS n FROM member WHERE userId = ?').bind(user.id).first<number>('n')
            if (n! >= MAX_WORKSPACES) throw refuse('TOO_MANY_WORKSPACES', `You can be in at most ${MAX_WORKSPACES} workspaces. Leave one first.`, 'FORBIDDEN')
          },
          beforeUpdateMemberRole: async ({ newRole }) => checkRole(newRole),
          afterUpdateMemberRole: ({ member }) => told(env, member.organizationId, member.userId),
          afterRemoveMember: ({ member }) => told(env, member.organizationId, member.userId),
          // Better Auth would remove the members first, which the trigger refuses. This takes everything along at once.
          beforeDeleteOrganization: async ({ organization: o }) => void await env.DB.prepare('DELETE FROM organization WHERE id = ?').bind(o.id).run(),
          afterDeleteOrganization: ({ organization: o }) => dropped(env, o.id)
        }
      }),
      deviceAuthorization({ expiresIn: '10m', interval: '5s', verificationUri: `${env.APP_URL}/device`, validateClient: (id) => id === 'openpleat-desktop' }),
      bearer()
    ]
  })
}

export type Auth = ReturnType<typeof create>
const made = new WeakMap<Env, Auth>()
/** One for each isolate, because making it takes a few milliseconds. It is kept once it is ready: a request must not wait for work of another one. */
export async function authFor(env: Env): Promise<Auth> {
  const known = made.get(env)
  if (known) return known
  const auth = create(env)
  await auth.$context
  made.set(env, auth)
  return auth
}

/**
 * What a request proves its sender with. A bearer token counts alone: beside a cookie, a wrong token would fall back to the
 * cookie, whose Origin nobody has checked.
 */
export function credentials(request: Request): { bearer: boolean; headers: Headers } {
  const headers = new Headers(request.headers)
  const isBearer = /^bearer\s+\S/i.test(headers.get('authorization') ?? '')
  headers.delete(isBearer ? 'cookie' : 'authorization')
  return { bearer: isBearer, headers }
}
