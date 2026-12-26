import { useEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { canManage, type Me } from '../../../shared/cloud'
import type { Cloud } from '../App'
import { useTheme } from '../lib/theme'
import { Connect, Device, Invite, NotFound, Reset, SignedIn, SignIn, SignUp, Unreachable, type PageProps } from './pages'
import { config, go, LAST, samePage, START, whoAmI, withNext } from './session'
import './web.css'

/** Shows a page instead of the app. There is no `window.api` yet, so the theme is only followed here. */
function show(page: ReactNode): null {
  const dark = matchMedia('(prefers-color-scheme: dark)')
  const apply = () => { const { theme } = useTheme.getState(); document.documentElement.dataset.theme = theme === 'system' ? (dark.matches ? 'dark' : 'light') : theme }
  apply()
  dark.addEventListener('change', apply)
  // Coming back with the browser's button would show the page as it was left: waiting.
  window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload() })
  createRoot(document.getElementById('root')!).render(page)
  return null
}

/** Replaces the address, so that the browser's back button does not lead to a page that only leads on. */
function Away({ to }: { to: string }) {
  useEffect(() => location.replace(to), [to])
  return null
}

function pageFor(path: string, props: PageProps): ReactNode {
  const { me, next, error } = props, here = location.pathname + location.search
  const invite = /^\/invite\/([^/]+)\/?$/.exec(path)
  if (invite) return <Invite {...props} id={invite[1]} next={here} />
  switch (path.replace(/\/$/, '')) {
    // An error is worth reading also when there still is a session.
    case '/sign-in': return me && !error ? <Away to={next} /> : <SignIn {...props} />
    case '/sign-up': return me && !error ? <Away to={next} /> : props.offer.password ? <SignUp {...props} /> : <SignIn {...props} />
    case '/reset': return props.offer.password ? <Reset {...props} /> : <Away to={withNext('/sign-in', next)} />
    case '/signed-in': return <SignedIn />
    case '/device': return me ? <Device {...props} me={me} /> : <Away to={withNext('/sign-in', here)} />
    case '/connect': return me ? <Connect {...props} me={me} /> : <Away to={withNext('/sign-in', here)} />
  }
  return null
}

/** Finds out who is here and what they came for. Returns what the app needs, or null when a page is showing instead. */
export async function startWeb(): Promise<Cloud | null> {
  const url = new URL(location.href), path = url.pathname
  // Before anything asks who this is: whoever has the link may look, and is never sent to sign in.
  const shared = /^\/s\/([^/]+)/.exec(path)
  if (shared) {
    try { await (await import('./shared')).startShared(shared[1]) } catch (e) { return show(<Unreachable problem={e} again={() => go(location.href)} />) }
    return null
  }
  let me: Me | null, offer: PageProps['offer']
  try { [me, offer] = await Promise.all([whoAmI(), config()]) } catch (e) { return show(<Unreachable problem={e} again={() => go(location.href)} />) }

  const page = pageFor(path, { me, offer, next: samePage(url.searchParams.get('next')), error: url.searchParams.get('error'), query: url.searchParams })
  if (page) return show(page)
  if (!me) return show(<Away to={withNext('/sign-in', path + url.search)} />)

  const asked = /^\/w\/([^/]+)(?=\/|$)/.exec(path)?.[1], last = localStorage.getItem(LAST)
  if (!asked && path !== '/' && path.replace(/\/$/, '') !== START) return show(<NotFound me={me} workspace={false} next={path} />)
  const workspace = asked ? me.workspaces.find((w) => w.id === asked) : (me.workspaces.find((w) => w.id === last) ?? me.workspaces[0])
  // Everyone has one, so without `asked` there always is a first.
  if (!workspace) return show(<NotFound me={me} workspace next={path} />)
  localStorage.setItem(LAST, workspace.id)

  // The account dialog sends people to Google, and they come back here with how it went.
  const account = url.searchParams.has('account') ? { error: url.searchParams.get('error') } : null
  if (!asked || account) history.replaceState(null, '', asked ? path : `/w/${workspace.id}`)

  const [{ createWebApi }, { CloudMenu }, { ShareButton, openShare }] = await Promise.all([import('./api'), import('./CloudMenu'), import('./Share')])
  window.api = createWebApi({ user: me.user, workspace })
  return {
    menu: <CloudMenu me={me} workspace={workspace} offer={offer} account={account} />,
    share: (path) => <ShareButton path={path} />,
    openShare,
    invite: canManage(workspace.role) ? () => window.dispatchEvent(new Event('openpleat:people')) : undefined
  }
}
