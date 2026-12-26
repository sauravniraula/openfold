import { Laptop, RotateCcw, ShieldAlert } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { APP_NAME } from '../../../shared/api'
import { canEdit, type CloudConfig, type McpAccess, type McpDecision, type McpRequest, type Me, type Role } from '../../../shared/cloud'
import { Mark } from '../components/Art'
import { when } from '../components/Dialog'
import { spell } from '../components/Sync'
import { Field, Form, GoogleButton, useAction, useLoad } from './forms'
import { Face } from './Face'
import { call, CloudFailure, json } from './http'
import { appsChanged, ask, auth, AuthFailure, go, LAST, MIN_PASSWORD, returned, ROLES, START, resetTo, signInWith, signUpWith, withGoogle, withNext } from './session'

/** What the web shows instead of the app: signing in and up, a new password, invitations, connecting a computer or an AI app. */

/** `next` is where the person wanted to go, already checked. `error` is what Google or a link from a mail came back with. */
export interface PageProps { me: Me | null; offer: CloudConfig; next: string; error: string | null; query: URLSearchParams }

export function Page({ title, lead, children }: { title: string; lead?: ReactNode; children?: ReactNode }) {
  useEffect(() => { document.title = `${title} – ${APP_NAME}` }, [title])
  return (
    <main className="gate">
      <div className="gate-sheet">
        <Mark size={36} />
        <h1>{title}</h1>
        {lead && <p className="gate-lead">{lead}</p>}
        {children}
      </div>
    </main>
  )
}

function Returned({ error }: { error: string | null }) {
  if (!error) return null
  const { title, text } = returned(error)
  // Changing one's mind is not an error.
  return <div className={error === 'access_denied' ? 'notice calm' : 'notice'}><div role="alert"><strong>{title}</strong><p>{text}</p></div></div>
}

function Google({ next, from, alone }: { next: string; from: string; alone: boolean }) {
  const { busy, problem, run } = useAction()
  return (
    <>
      {!alone && <p className="or"><span>or</span></p>}
      <GoogleButton disabled={busy} onClick={() => void run(() => withGoogle(next, withNext(from, next)))}>Continue with Google</GoogleButton>
      {problem && <p className="form-error" role="alert">{problem.text}</p>}
    </>
  )
}

/** Where the link in the mail comes back to. Confirming an address does not sign in. */
const confirmed = (next: string) => `/sign-in?confirmed=1&next=${encodeURIComponent(next)}`

function CheckMail({ email, next, send, children }: { email: string; next: string; send: () => Promise<unknown>; children: ReactNode }) {
  const [sent, setSent] = useState(false)
  return (
    <Page title="Check your mail" lead={<>{children} <strong><bdi>{email}</bdi></strong>. It can take a minute, and it may be in the spam folder.</>}>
      <Form kind="button" button={sent ? 'Sent again' : 'Send it again'} submit={async () => { await send(); setSent(true) }} />
      <p className="gate-foot"><a href={withNext('/sign-in', next)}>Back to sign in</a></p>
    </Page>
  )
}

const purpose = (next: string) => (next.startsWith('/invite/') ? 'Then you will see your invitation.' : next.startsWith('/device') ? 'Then you can connect the app on your computer.' : next.startsWith('/connect') ? 'Then you can connect the AI app.' : undefined)
/** Google is the only way in, so it is said once what it does. */
const GOOGLE = 'Use your Google account. If you are new here, this makes your account too.'

export function SignIn({ offer, next, error, query }: PageProps) {
  const [unproven, setUnproven] = useState<string | null>(null)
  if (unproven) return <CheckMail email={unproven} next={next} send={() => ask(auth.sendVerificationEmail({ email: unproven, callbackURL: confirmed(next) }))}>Your address is not confirmed yet. Open the link we sent to</CheckMail>
  return (
    <Page title={offer.password ? 'Sign in' : `Sign in to ${APP_NAME}`} lead={!error && query.has('confirmed') ? 'Your address is confirmed. Sign in to go on.' : (purpose(next) ?? (offer.password ? undefined : GOOGLE))}>
      <Returned error={error} />
      {offer.password && <Form button="Sign in" busy="Signing in…" submit={async ({ email, password }) => {
        try { await signInWith(email, password) } catch (e) {
          // The server has sent a new link with this answer.
          if (e instanceof AuthFailure && e.code === 'EMAIL_NOT_VERIFIED') return setUnproven(email)
          throw e
        }
        await go(next)
      }}>
        <Field label="Email" name="email" type="email" autoComplete="username" autoFocus />
        <Field label="Password" name="password" type="password" autoComplete="current-password" action={offer.email && <a href={withNext('/reset', next)}>Forgot password?</a>} />
      </Form>}
      {offer.google && <Google next={next} from="/sign-in" alone={!offer.password} />}
      {!offer.password && <p className="gate-note">{APP_NAME} gets your name, address and picture from Google, and nothing else. <a href="/privacy">Privacy</a></p>}
      <p className="gate-foot">{offer.password ? <>New here? <a href={withNext('/sign-up', next)}>Create an account</a></> : <>No account? <a href="/#download">Get the app for Mac and Linux</a></>}</p>
    </Page>
  )
}

export function SignUp({ offer, next, error }: PageProps) {
  const [waiting, setWaiting] = useState<string | null>(null)
  if (waiting) return <CheckMail email={waiting} next={next} send={() => ask(auth.sendVerificationEmail({ email: waiting, callbackURL: confirmed(next) }))}>To finish, open the link we sent to</CheckMail>
  return (
    <Page title="Create an account" lead={purpose(next)}>
      <Returned error={error} />
      <Form button="Create account" busy="Creating…" submit={async ({ name, email, password }) => {
        const { token } = await signUpWith(name, email, password, confirmed(next))
        // Without a session the address has to be confirmed first.
        if (token) await go(next)
        else if (offer.email) setWaiting(email)
        else await go(withNext('/sign-in', next))
      }}>
        <Field label="Name" name="name" autoComplete="name" maxLength={80} hint="People you work with see it." autoFocus />
        <Field label="Email" name="email" type="email" autoComplete="email" />
        <Field label="Password" name="password" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} hint={`At least ${MIN_PASSWORD} characters.`} />
      </Form>
      {offer.google && <Google next={next} from="/sign-up" alone={false} />}
      <p className="gate-foot">Already have an account? <a href={withNext('/sign-in', next)}>Sign in</a></p>
    </Page>
  )
}

export function Reset({ offer, next, error, query }: PageProps) {
  // Kept here only: the address is cleaned at once, so the key to the account is in no history and no screenshot.
  const [[token, email]] = useState(() => [query.get('token'), query.get('email')])
  const [state, setState] = useState<{ at: 'ask' | 'choose' | 'done' | 'late' } | { at: 'sent'; email: string }>({ at: token && email ? 'choose' : token || error ? 'late' : 'ask' })
  const send = (email: string) => ask(auth.requestPasswordReset({ email, redirectTo: withNext('/reset', next) }))
  useEffect(() => { if (token || error) history.replaceState(null, '', withNext('/reset', next)) }, [])
  const back = <p className="gate-foot"><a href={withNext('/sign-in', next)}>Back to sign in</a></p>
  if (state.at === 'sent') return <CheckMail email={state.email} next={next} send={() => send(state.email)}>If there is an account, a link to choose a new password is on its way to</CheckMail>
  if (state.at === 'done') return (
    <Page title="Password changed" lead="Sign in with the new one.">
      <a className="button-link primary" href={withNext('/sign-in', next)}>Sign in</a>
    </Page>
  )
  if (state.at === 'choose') return (
    <Page title="Choose a new password" lead={<>For <strong><bdi>{email}</bdi></strong></>}>
      <Form button="Change password" submit={async ({ password }) => {
        try { await resetTo(email!, password, token!) } catch (e) {
          if (e instanceof AuthFailure && e.code === 'INVALID_TOKEN') return setState({ at: 'late' })
          throw e
        }
        setState({ at: 'done' })
      }}>
        <input type="email" name="email" autoComplete="username" value={email!} readOnly hidden />
        <Field label="New password" name="password" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} hint={`At least ${MIN_PASSWORD} characters.`} autoFocus />
      </Form>
      {back}
    </Page>
  )
  if (!offer.email) return <Page title="Forgot your password?" lead="This server can’t send mail. Ask the person who runs it for help.">{back}</Page>
  return (
    <Page title="Forgot your password?" lead="We send you a link to choose a new one.">
      {state.at === 'late' && <div className="notice"><div role="alert"><strong>This link does not work any more</strong><p>It has been used already or is too old. Get a new one here.</p></div></div>}
      <Form button="Send link" busy="Sending…" submit={async ({ email }) => { await send(email); setState({ at: 'sent', email }) }}>
        <Field label="Email" name="email" type="email" autoComplete="username" autoFocus />
      </Form>
      {back}
    </Page>
  )
}

const signOutTo = async (next: string) => { await ask(auth.signOut()); await go(withNext('/sign-in', next)) }
/** Who is signed in, below what this account is about to do, with the way to another one. */
function SignedInAs({ me, next }: { me: Me; next: string }) {
  const { busy, problem, run } = useAction()
  return (
    <div className="gate-foot who">
      <Face name={me.user.name} image={me.user.image} />
      <p><strong><bdi>{me.user.name}</bdi></strong><small><bdi>{me.user.email}</bdi></small></p>
      <button type="button" className="quiet plain" aria-disabled={busy} onClick={() => void run(() => signOutTo(next))}>Switch account</button>
      {problem && <span className="form-error" role="alert">{problem.text}</span>}
    </div>
  )
}

export function Invite({ id, me, next, offer }: PageProps & { id: string }) {
  if (!me) return (
    <Page title="You have been invited" lead={`Someone wants to work with you in ${APP_NAME}. Continue with the address the invitation was made for, and you will see who it is and what you would join.`}>
      {offer.password ? <><a className="button-link primary" href={withNext('/sign-in', next)}>Sign in</a><a className="button-link button" href={withNext('/sign-up', next)}>Create an account</a></> : <Google next={next} from="/sign-in" alone />}
      {!offer.password && <p className="gate-foot">If you are new here, this makes your account too.</p>}
    </Page>
  )
  return <Invitation id={id} me={me} next={next} />
}

function Invitation({ id, me, next }: { id: string; me: Me; next: string }) {
  const { data, problem, again } = useLoad(() => ask(auth.organization.getInvitation({ query: { id } })))
  const decline = useAction(), [declined, setDeclined] = useState(false)
  const code = problem instanceof AuthFailure ? problem.code : ''
  if (declined) return <Page title="Invitation declined" lead="Nobody was added to anything."><a className="button-link button" href={START}>Go to your workspace</a></Page>
  if (code === 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION') return (
    <Page title="This invitation is for another address" lead={<>It was made for another address than <strong><bdi>{me.user.email}</bdi></strong>, which you are signed in with. Switch to the account it was made for, or ask for an invitation to this address.</>}>
      <Form button="Use another account" submit={() => signOutTo(next)} />
      <p className="gate-foot"><a href={START}>Go to your workspace</a></p>
    </Page>
  )
  if (/^EMAIL_VERIFICATION_REQUIRED/.test(code)) return (
    <Page title="Confirm your address first" lead={<>This shows that the invitation is yours. We send a link to <strong><bdi>{me.user.email}</bdi></strong>.</>}><Confirm email={me.user.email} next={next} /></Page>
  )
  if (code === 'INVITATION_NOT_FOUND' || /^(ORGANIZATION_NOT_FOUND|INVITER_IS_NO_LONGER)/.test(code)) return (
    <Page title="This invitation is not valid" lead="It has been used, cancelled or is too old. Ask the person who invited you for a new one."><a className="button-link button" href={START}>Go to your workspace</a></Page>
  )
  if (problem) return <Unreachable problem={problem} again={again} />
  if (!data) return <Page title="Your invitation" lead="Loading…" />
  const role = ROLES[data.role as Role]
  return (
    <Page title={`Join ${data.organizationName}?`}>
      <dl className="facts">
        <dt>Invited by</dt><dd><bdi>{data.inviterEmail}</bdi></dd>
        <dt>Your role</dt><dd><strong>{role?.name ?? data.role}</strong>{role && <small>{role.can}</small>}</dd>
        <dt>Valid</dt><dd>Ends {when(new Date(data.expiresAt).getTime())}</dd>
      </dl>
      <div className="answers">
      <button type="button" className="button" aria-disabled={decline.busy} onClick={() => void decline.run(async () => { await ask(auth.organization.rejectInvitation({ invitationId: id })); setDeclined(true) })}>Decline</button>
      <Form button="Join" busy="Joining…" submit={async () => { await ask(auth.organization.acceptInvitation({ invitationId: id })); await go(`/w/${data.organizationId}`) }} />
      </div>
      {decline.problem && <p className="form-error" role="alert">{decline.problem.text}</p>}
      <SignedInAs me={me} next={next} />
    </Page>
  )
}

function Confirm({ email, next }: { email: string; next: string }) {
  const [sent, setSent] = useState(false)
  return <Form button={sent ? 'Sent. Send it again' : 'Send link'} busy="Sending…" submit={async () => { await ask(auth.sendVerificationEmail({ email, callbackURL: next })); setSent(true) }} />
}

/** Time to notice what the page asks, so a click meant for something else can't connect a computer or an app. As in the permission dialog. */
const GUARD = 1000
/** Whether the question has been on screen for long enough to be answered, and the button that changes nothing, which then has the keyboard. */
function useGuard(asking: boolean) {
  const [ready, setReady] = useState(false), refuse = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!asking) return
    let timer = 0
    const arm = () => { clearTimeout(timer); setReady(false); timer = window.setTimeout(() => setReady(true), GUARD) }
    arm()
    window.addEventListener('focus', arm)
    return () => { clearTimeout(timer); window.removeEventListener('focus', arm) }
  }, [asking])
  // Whoever is choosing something meanwhile stays where they are.
  useEffect(() => { if (ready && document.activeElement === document.body) refuse.current?.focus() }, [ready])
  return { ready, refuse }
}

/** Lets the desktop app sign in. It shows a code, and the person says here whether it is theirs. */
export function Device({ me, query }: PageProps & { me: Me }) {
  const [code, setCode] = useState(() => query.get('user_code') ?? ''), [answer, setAnswer] = useState<boolean | null>(null)
  if (answer !== null) return answer
    ? <Page title="This computer is connected" lead={`Go back to ${APP_NAME} on your computer and choose which workspaces to keep there. This page can be closed.`}><a className="button-link button" href={START}>Go to your workspace</a></Page>
    : <Page title="Nothing was allowed" lead="The app was not connected to your account. This page can be closed." />
  if (!code) return (
    <Page title="Connect a computer" lead={`Type the code that ${APP_NAME} shows on your computer.`}>
      <Form button="Continue" submit={async ({ code }) => { await ask(auth.device({ query: { user_code: code } })); setCode(code) }}>
        <Field label="Code" name="code" autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} className="code-input" maxLength={9} hint="8 letters and numbers, such as BCDF-2345." autoFocus />
      </Form>
      <SignedInAs me={me} next="/device" />
    </Page>
  )
  return <DeviceRequest key={code} code={code} me={me} onAnswer={setAnswer} onOther={() => { history.replaceState(null, '', '/device'); setCode('') }} />
}

function DeviceRequest({ code, me, onAnswer, onOther }: { code: string; me: Me; onAnswer: (allowed: boolean) => void; onOther: () => void }) {
  // Asking for it also binds the code to this account, without which it can't be answered.
  const { data, problem, again } = useLoad(() => ask(auth.device({ query: { user_code: code } })))
  const pending = data?.status === 'pending'
  const { ready, refuse } = useGuard(pending), action = useAction()

  const other = <button type="button" className="button" onClick={onOther}>Type another code</button>
  if (problem) return problem instanceof AuthFailure && /^(invalid_request|expired_token|access_denied)$/.test(problem.code)
    ? <Page title="This code does not work" lead={problem.message}>{other}</Page>
    : <Unreachable problem={problem} again={again} />
  if (!data) return <Page title="Connect a computer" lead="Loading…" />
  if (!pending) return <Page title="This code has been answered" lead="Start again in the app if it is not connected.">{other}</Page>
  const reply = (allow: boolean) => void action.run(async () => { await ask(allow ? auth.device.approve({ userCode: code }) : auth.device.deny({ userCode: code })); onAnswer(allow) })
  const off = !ready || action.busy
  return (
    <Page title="Allow this computer to use your account?" lead={`${APP_NAME} on a computer asks to sign in. Compare this code with the one in the app.`}>
      <p className="device-code" aria-label={`Code ${[...spell(code)].join(' ')}`}>{spell(code)}</p>
      <ul className="points">
        <li><Laptop /><span>If you allow it, that computer can read and change everything <strong><bdi>{me.user.email}</bdi></strong> can, until you sign it out.</span></li>
      </ul>
      <p className="caution"><ShieldAlert /><span>Only allow it if you started this a moment ago and both codes are the same.</span></p>
      {action.problem && <p className="form-error" role="alert">{action.problem.text}</p>}
      <div className="approval-actions">
        <button ref={refuse} type="button" className="button" disabled={off} onClick={() => reply(false)}>Don’t allow</button>
        <button type="button" className="button" disabled={off} onClick={() => reply(true)}>Allow</button>
      </div>
      <SignedInAs me={me} next={`/device?user_code=${encodeURIComponent(code)}`} />
    </Page>
  )
}

/** An address that an app gave runs nothing here. The server has checked it already. */
const opens = (to: string) => { try { return !/^(javascript|data|vbscript|file|blob|about):$/.test(new URL(to).protocol) } catch { return false } }

/** Lets an AI app work in one workspace. The app sends people here, with a request that only the server can read and check. */
export function Connect({ me }: PageProps & { me: Me }) {
  const { search } = location, here = location.pathname + search
  const { data, problem, again } = useLoad(() => call<McpRequest>(`/mcp/request${search}`))
  const [chosen, setChosen] = useState(() => localStorage.getItem(LAST)), [wish, setWish] = useState<McpAccess>('edit')
  const [done, setDone] = useState<{ allow: boolean; to: string } | null>(null), [late, setLate] = useState<string | null>(null)
  const { ready, refuse } = useGuard(!!data && !done && !late), action = useAction(), id = useId()
  // An app on this computer can take the answer without showing a page of its own, and then this one stays.
  useEffect(() => { if (done) location.assign(done.to) }, [done])

  const workspace = me.workspaces.find((w) => w.id === chosen) ?? me.workspaces[0]
  if (!workspace) return <NotFound me={me} workspace next={here} />
  const start = <a className="button-link button" href={START}>Go to your workspace</a>, code = problem instanceof CloudFailure ? problem.code : ''
  if (code === 'signed-out') return <Page title="You are signed out" lead="Sign in again to go on."><a className="button-link primary" href={withNext('/sign-in', here)}>Sign in</a></Page>
  if (late !== null || /^(bad-request|not-found|conflict|forbidden)$/.test(code)) return (
    <Page title="This request does not work" lead={<>{late ?? (problem as CloudFailure).message} Nothing was allowed. To try again, start connecting from the app.</>}>{start}</Page>
  )
  if (problem) return <Unreachable problem={problem} again={again} />
  if (!data) return <Page title="Connect an AI app" lead="Loading…" />
  if (done) return done.allow
    ? <Page title="The app is connected" lead={<>You can go back to it. It works in a browser tab where <strong><bdi>{workspace.name}</bdi></strong> is open, so keep one open.</>}><a className="button-link primary" href={`/w/${workspace.id}`}><span>Open <bdi>{workspace.name}</bdi></span></a></Page>
    : <Page title="Nothing was allowed" lead="The app was not connected. This page can be closed." />

  const edits = canEdit(workspace.role), access = edits ? wish : 'read', off = !ready || action.busy
  // The server has compared this address with those of the app. One with a scheme of its own opens an app here.
  const near = data.local || !/^https?:/i.test(new URLSearchParams(search).get('redirect_uri') ?? 'https:')
  const reply = (allow: boolean) => void action.run(async () => {
    let to: string
    try { ({ to } = await call<{ to: string }>('/mcp/decide', json('POST', { query: search.slice(1), allow, ...(allow ? { workspace: workspace.id, access } : {}) } satisfies McpDecision))) } catch (e) {
      if (e instanceof CloudFailure && /^(bad-request|not-found)$/.test(e.code)) return setLate(e.message)
      throw e
    }
    if (allow) appsChanged()
    if (!opens(to)) throw new Error('The app gave an address that can’t be opened.')
    if (!near) await go(to)
    setDone({ allow: allow && new URL(to).searchParams.has('code'), to })
  })
  return (
    <Page title="Connect this AI app?" lead={`It wants to work in ${APP_NAME} with you.`}>
      {/* What the app says about itself only appears here, as a fact. */}
      <dl className="facts selectable">
        <dt>App</dt><dd><strong><bdi>{data.name}</bdi></strong><small>The app gave this name. {APP_NAME} has not checked it.</small></dd>
        <dt>Returns to</dt><dd><strong className="address"><bdi>{data.host}</bdi></strong><small>{near ? 'An app on this computer' : 'A website, not this computer'}</small></dd>
      </dl>
      <div className="field">
        <label htmlFor={`${id}w`}>Workspace</label>
        <select id={`${id}w`} className="select" value={workspace.id} onChange={(e) => setChosen(e.target.value)}>{me.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
      </div>
      <div className="field">
        <span id={`${id}a`}>Access</span>
        <div className="segmented" role="group" aria-labelledby={`${id}a`} aria-describedby={`${id}h`}>
          {([['edit', 'Can edit'], ['read', 'Can only view']] as const).map(([a, label]) => <button key={a} type="button" aria-pressed={a === access} disabled={a === 'edit' && !edits} onClick={() => setWish(a)}>{label}</button>)}
        </div>
        <small id={`${id}h`} aria-live="polite">
          {!edits && 'You can only view this workspace, so the app can’t do more. '}
          {access === 'edit' ? 'It can read, create, change and delete documents and files in this workspace, as you can.' : 'It can open and read every document in this workspace, but change nothing.'} You can disconnect it at any time under Account.
        </small>
      </div>
      <p className="caution"><ShieldAlert /><span>Only allow it if you started this a moment ago{near ? '' : <> and trust <bdi>{data.host}</bdi></>}.</span></p>
      {action.problem && <p className="form-error" role="alert">{action.problem.text}</p>}
      <div className="approval-actions">
        <button ref={refuse} type="button" className="button" disabled={off} onClick={() => reply(false)}>Deny</button>
        <button type="button" className="button" disabled={off} onClick={() => reply(true)}>Allow</button>
      </div>
      <SignedInAs me={me} next={here} />
    </Page>
  )
}

/** The end of signing in from a tab of its own, which the dialog above the open work starts. */
export const SignedIn = () => <Page title="You are signed in" lead="Go back to the tab with your work. This one can be closed." />

export function NotFound({ me, workspace, next }: { me: Me; workspace: boolean; next: string }) {
  const own = me.workspaces[0]
  return (
    <Page title={workspace ? 'You can’t open this workspace' : 'There is nothing here'} lead={workspace ? 'It does not exist, or you are not in it. Ask someone who is to invite you.' : 'Check the address.'}>
      <a className="button-link primary" href={own ? `/w/${own.id}` : START}><span>{own ? <>Open <bdi>{own.name}</bdi></> : 'Go to the start'}</span></a>
      <SignedInAs me={me} next={next} />
    </Page>
  )
}

export function Unreachable({ problem, again }: { problem: unknown; again: () => Promise<unknown> | void }) {
  const [busy, setBusy] = useState(false)
  return (
    <Page title={`${APP_NAME} could not be loaded`} lead={problem instanceof Error ? problem.message : String(problem)}>
      <button type="button" className="button" aria-disabled={busy} onClick={() => { setBusy(true); void Promise.resolve(again()).finally(() => setBusy(false)) }}><RotateCcw size={14} />Try again</button>
    </Page>
  )
}
