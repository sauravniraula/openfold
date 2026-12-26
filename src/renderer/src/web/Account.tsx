import { useState } from 'react'
import type { CloudConfig, Me } from '../../../shared/cloud'
import { Dialog, when } from '../components/Dialog'
import { Apps } from './Apps'
import { leave } from './CloudMenu'
import { Face } from './Face'
import { Field, Form, GoogleButton, useAction, useLoad } from './forms'
import { ask, auth, AuthFailure, changePassword, deleteWith, go, MIN_PASSWORD, returned, signInWith, withNext } from './session'

/** What a device calls itself, in words. The app names itself; browsers are told by the usual marks. */
export function deviceName(agent: string | null | undefined): string {
  const s = agent ?? ''
  const system = /iPhone|iPad/.test(s) ? 'iPhone or iPad' : /Android/.test(s) ? 'Android' : /Mac/i.test(s) ? 'Mac' : /Windows/i.test(s) ? 'Windows' : /Linux/i.test(s) ? 'Linux' : null
  const program = /openpleat/i.test(s) ? 'Openpleat app' : /Edg/.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox|FxiOS/.test(s) ? 'Firefox' : /Chrome|CriOS/.test(s) ? 'Chrome' : /Safari/.test(s) ? 'Safari' : null
  return program && system ? `${program} on ${system}` : (program ?? system ?? 'Unknown device')
}

const old = (e: unknown) => e instanceof AuthFailure && (e.code === 'SESSION_NOT_FRESH' || e.code === 'SESSION_EXPIRED')

/** The person's own account: name, ways to sign in, devices, AI apps, and the end of it. */
export function Account({ me, offer, error, onClose }: { me: Me; offer: CloudConfig; error: string | null; onClose: () => void }) {
  const [user, setUser] = useState(me.user), [said, setSaid] = useState<Record<string, string>>({}), [deleting, setDeleting] = useState(false)
  const say = (where: string, text: string) => setSaid({ [where]: text })
  const ways = useLoad(() => ask(auth.listAccounts()))
  const devices = useLoad(async () => {
    const [sessions, now] = await Promise.all([ask(auth.listSessions()), ask(auth.getSession())])
    const own = now?.session.id
    return sessions.map((s) => ({ ...s, own: s.id === own })).sort((a, b) => Number(b.own) - Number(a.own) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
  })
  const google = ways.data?.find((a) => a.providerId === 'google'), password = ways.data?.some((a) => a.providerId === 'credential') ?? false
  const link = useAction(), device = useAction()
  const here = location.pathname, back = `${here}?account=1`
  const problem = (e: unknown) => (e instanceof Error ? e.message : String(e))

  /** Some things ask for a recent sign-in. Doing it here keeps the documents open. */
  const again = password
    ? <Form className="form line" kind="button" button="Sign in again" submit={async ({ password }) => { await signInWith(user.email, password); await devices.again() }}>
        <Field label="Password" name="password" type="password" autoComplete="current-password" />
      </Form>
    : <button type="button" className="button" onClick={() => void leave(async () => { await ask(auth.signOut()); await go(withNext('/sign-in', back)) })}>Sign in again</button>

  return (
    <Dialog title="Account" state={<small><bdi>{user.email}</bdi></small>} onClose={onClose}>
      {error && <div className="notice"><div role="alert"><strong>{returned(error).title}</strong><p>{returned(error).text}</p></div></div>}
      <section className="part" aria-labelledby="you-title">
        <h3 id="you-title">You</h3>
        <div className="you">
        <Face name={user.name} image={user.image} />
        <Form className="form line" kind="button" button="Save" submit={async ({ name }) => { await ask(auth.updateUser({ name })); setUser({ ...user, name }); say('name', 'Saved. Others see it when you open a document again.') }}>
          <Field label="Name" name="name" maxLength={80} autoComplete="name" defaultValue={user.name} hint={said.name ?? 'Others see your name and picture beside what you do.'} />
        </Form>
        </div>
      </section>

      <section className="part" aria-labelledby="ways-title">
        <h3 id="ways-title">Signing in</h3>
        {!!ways.problem && <p className="form-error" role="alert">{problem(ways.problem)}</p>}
        {password && <Form className="form" kind="button" button="Change password" submit={async ({ password: current, newPassword, others }, form) => {
          await changePassword(user.email, current, newPassword, others === 'on')
          form.reset()
          say('password', others === 'on' ? 'Changed. Every other device has been signed out.' : 'Changed.')
          await devices.again()
        }}>
          <input type="email" name="email" autoComplete="username" value={user.email} readOnly hidden />
          <Field label="Current password" name="password" type="password" autoComplete="current-password" />
          <Field label="New password" name="newPassword" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} hint={said.password ?? `At least ${MIN_PASSWORD} characters.`} />
          <label className="check"><input type="checkbox" name="others" defaultChecked />Sign out all other devices</label>
        </Form>}
        {ways.data && !password && offer.password && <div className="way">
          <p>{said.password ?? 'You sign in with Google and have no password.'}</p>
          {offer.password && offer.email && <button type="button" className="button" aria-disabled={link.busy} onClick={() => void link.run(async () => { await ask(auth.requestPasswordReset({ email: user.email, redirectTo: '/reset' })); say('password', 'We sent you a link to set a password.') })}>Set a password</button>}
        </div>}
        {ways.data && (google
          ? <div className="way">
              <p>{offer.password ? <><strong>Google</strong> is connected.{!password && ' It is your only way to sign in.'}</> : <>You sign in with Google as <strong><bdi>{user.email}</bdi></strong>.</>}</p>
              {password && <button type="button" className="quiet" aria-disabled={link.busy} onClick={() => void link.run(async () => { await ask(auth.unlinkAccount({ accountId: google.id })); await ways.again() })}>Disconnect Google</button>}
            </div>
          : offer.google && <GoogleButton disabled={link.busy} onClick={() => void link.run(() => leave(() => ask(auth.linkSocial({ provider: 'google', callbackURL: back, errorCallbackURL: back }))))}>Connect Google</GoogleButton>)}
        {link.problem && <p className="form-error" role="alert">{link.problem.text}</p>}
      </section>

      <section className="part" aria-labelledby="devices-title">
        <h3 id="devices-title">Where you are signed in</h3>
        {old(devices.problem) ? <><p>To see and sign out your devices, show that it is you.</p>{again}</>
          : !!devices.problem && <p className="form-error" role="alert">{problem(devices.problem)}</p>}
        {device.problem && <p className="form-error" role="alert">{device.problem.text}</p>}
        {!devices.data && !devices.problem && <p>Loading…</p>}
        {devices.data && !old(devices.problem) && <ul className="app-list">{devices.data.map((s) => (
          <li key={s.id}>
            <strong>{deviceName(s.userAgent)}</strong><span>{s.own ? 'This browser' : `Last used ${when(new Date(s.updatedAt).getTime())}`}</span>
            {!s.own && <button type="button" className="quiet" aria-label={`Sign out ${deviceName(s.userAgent)}`} aria-disabled={device.busy} onClick={() => void device.run(async () => { await ask(auth.revokeSession({ token: s.token })); await devices.again() })}>Sign out</button>}
          </li>
        ))}</ul>}
      </section>

      <Apps me={me} />

      <section className="part" aria-labelledby="delete-title">
        <h3 id="delete-title">Delete account</h3>
        {!deleting && <p>You lose access to every workspace. Those that only you are in are deleted.</p>}
        {!deleting
          ? <button type="button" className="danger start" onClick={() => setDeleting(true)}>Delete account…</button>
          : <div className="notice">
              <div><strong>Delete your account?</strong><p>You are signed out everywhere and lose access to all workspaces. Workspaces that only you are in are deleted with everything in them. In the others your work stays, so make someone else an owner first. This can’t be undone.</p></div>
              <Form className="form" kind="danger" button="Delete for good" busy="Deleting…" back={{ label: 'Keep it', run: () => setDeleting(false) }} submit={async ({ password: typed, confirm }) => {
                if (!password && confirm !== user.email) throw new Error('This is not your address.')
                const { message } = await (password ? deleteWith(user.email, typed) : ask(auth.deleteUser({ callbackURL: '/sign-in' })))
                if (/sent/i.test(message)) return say('delete', 'We sent you a mail. Your account is deleted once you open the link in it.')
                await go('/sign-in')
              }}>
                {password
                  ? <Field label="Password" name="password" type="password" autoComplete="current-password" hint={said.delete} first />
                  : <Field label={`Type ${user.email} to confirm`} name="confirm" autoComplete="off" hint={said.delete} first />}
              </Form>
            </div>}
      </section>
    </Dialog>
  )
}
