import { LogOut, Plus, User, Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { APP_NAME } from '../../../shared/api'
import type { CloudConfig, CloudWorkspace, Me } from '../../../shared/cloud'
import { Menu, type Item } from '../App'
import { Dialog } from '../components/Dialog'
import { saveDoc, toast, useDocs } from '../lib/docs'
import { unsent } from '../lib/live'
import { Account } from './Account'
import { showInAddress } from './api'
import { Field, Form, GoogleButton } from './forms'
import { People } from './People'
import { ask, auth, createWorkspace, go, ROLES, signInWith, whoAmI, withNext } from './session'

/** Where to go once the person agreed to lose what could not be saved. */
const useLeaving = create<{ then: (() => Promise<unknown>) | null }>(() => ({ then: null }))

const open = () => useDocs.getState().docs.some((d) => d.dirty) || unsent()
/** Does something that ends this page, but only after everything typed has reached the server, or the person gave it up. */
export async function leave(then: () => Promise<unknown>): Promise<void> {
  if (open()) {
    useDocs.setState({ busy: 'Saving…' })
    for (const d of useDocs.getState().docs) if (d.dirty) await saveDoc(d.id).catch(() => false)
    for (let i = 0; i < 20 && unsent(); i++) await new Promise((done) => setTimeout(done, 250))
    useDocs.setState({ busy: null })
    if (open()) return useLeaving.setState({ then })
  }
  await then()
}

/** The session ended while documents are open. They stay as they are below this dialog. */
function SignedOut({ me, offer, onBack }: { me: Me; offer: CloudConfig; onBack: () => void }) {
  const [other, setOther] = useState(false)
  const look = async () => {
    const now = await whoAmI().catch(() => null)
    if (!now) return
    // What is open belongs to the first account, and saving it as another one would fail.
    if (now.user.id !== me.user.id) return setOther(true)
    // Whatever gave up when the session ended can go on.
    window.dispatchEvent(new Event('openpleat:signed-in'))
    onBack()
  }
  // Google and other ways to sign in need a page, so they get a tab of their own and this one notices the result.
  useEffect(() => { const check = () => void look(); window.addEventListener('focus', check); return () => window.removeEventListener('focus', check) }, [])
  return (
    <Dialog title="Sign in again" className="short" onClose={onBack}>
      <div className="part">
        <p>You have been signed out. Your open documents stay here. Saving goes on once you sign in as <strong><bdi>{me.user.email}</bdi></strong>.</p>
        {other && <div className="notice"><div role="alert"><strong>This is another account</strong><p>Sign in as {me.user.email} to keep what you have open here.</p></div></div>}
        {offer.password && <Form button="Sign in" busy="Signing in…" submit={async ({ password }) => { await signInWith(me.user.email, password); await look() }}>
          <Field label="Email" name="email" type="email" autoComplete="username" value={me.user.email} readOnly />
          <Field label="Password" name="password" type="password" autoComplete="current-password" first />
        </Form>}
        {offer.google && <>{offer.password && <p className="or"><span>or</span></p>}<GoogleButton onClick={() => window.open(withNext('/sign-in', '/signed-in'), '_blank', 'noopener')}>Continue with Google in a new tab</GoogleButton></>}
      </div>
    </Dialog>
  )
}

function NewWorkspace({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="New workspace" className="short" onClose={onClose}>
      <div className="part">
        <p>For a team, a project or yourself. Only the people you invite can see what is in it.</p>
        <Form button="Create workspace" busy="Creating…" back={{ label: 'Cancel', run: onClose }} submit={async ({ name }) => { const id = await createWorkspace(name); onClose(); await leave(() => go(`/w/${id}`)) }}>
          <Field label="Name" name="name" maxLength={80} autoComplete="off" first />
        </Form>
      </div>
    </Dialog>
  )
}

/** The workspace this page is in, the others, and everything about people and the account. At the left of the top bar. */
export function CloudMenu({ me, workspace, offer, account }: { me: Me; workspace: CloudWorkspace; offer: CloudConfig; account: { error: string | null } | null }) {
  const [dialog, setDialog] = useState<'people' | 'account' | 'new' | null>(account ? 'account' : null)
  const [signedOut, setSignedOut] = useState(false)
  const then = useLeaving((s) => s.then)
  useEffect(() => {
    const ended = () => setSignedOut(true)
    const people = () => setDialog('people')
    window.addEventListener('openpleat:signed-out', ended)
    window.addEventListener('openpleat:people', people)
    return () => { window.removeEventListener('openpleat:signed-out', ended); window.removeEventListener('openpleat:people', people) }
  }, [])
  // The address names the document in front, so it can be bookmarked and sent to someone.
  const path = useDocs((s) => s.docs.find((d) => d.id === s.active)?.path ?? null)
  const [started, setStarted] = useState(false)
  useEffect(() => {
    // Until the document that the address asks for is open, the address has to stay.
    if (path) setStarted(true)
    if (path || started) showInAddress(path)
  }, [path])

  // Once the app is on screen, because most people have no AI app connected.
  useEffect(() => {
    let stop = () => {}, gone = false
    void import('./mcp').then(({ startMcp }) => { if (!gone) stop = startMcp(workspace.id) }, () => {})
    return () => { gone = true; stop() }
  }, [])

  const signOut = () => leave(async () => { await ask(auth.signOut()); await go('/sign-in') }).catch((e: Error) => toast(e.message, true))
  const items = (): (Item | null)[] => [
    ...me.workspaces.map((w): Item => [w.name, () => { if (w.id !== workspace.id) void leave(() => go(`/w/${w.id}`)) }, undefined, undefined, w.id === workspace.id, ROLES[w.role].name]),
    ['New workspace…', () => setDialog('new'), undefined, <Plus size={15} />],
    null,
    [`People in ${workspace.name}…`, () => setDialog('people'), undefined, <Users size={15} />],
    null,
    ['Account…', () => setDialog('account'), undefined, <User size={15} />, undefined, me.user.email],
    ['Sign out', () => void signOut(), undefined, <LogOut size={15} />]
  ]
  const close = () => setDialog(null)
  return (
    <>
      <Menu label={`Workspace: ${workspace.name}`} text={workspace.name} items={items} />
      {dialog === 'people' && <People me={me} workspace={workspace} offer={offer} onClose={close} />}
      {dialog === 'account' && <Account me={me} offer={offer} error={account?.error ?? null} onClose={close} />}
      {dialog === 'new' && <NewWorkspace onClose={close} />}
      {then && (
        <Dialog title="Some edits are not saved" className="short" onClose={() => useLeaving.setState({ then: null })} foot={<>
          <button type="button" className="danger" onClick={() => {
            useLeaving.setState({ then: null })
            // Answered here already, so the browser must not ask the same again.
            window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), { capture: true, once: true })
            void then().catch((e: Error) => toast(e.message, true))
          }}>Leave without them</button>
          <button type="button" className="button" data-first onClick={() => useLeaving.setState({ then: null })}>Stay here</button>
        </>}>
          <div className="part"><p>They have not reached the server. If you leave now, they are lost. Check your connection, and {APP_NAME} saves them by itself.</p></div>
        </Dialog>
      )}
      {signedOut && <SignedOut me={me} offer={offer} onBack={() => setSignedOut(false)} />}
    </>
  )
}
