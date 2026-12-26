import { useState } from 'react'
import { APP_NAME } from '../../../shared/api'
import { canManage, type CloudConfig, type CloudWorkspace, type Me, type Role } from '../../../shared/cloud'
import { Dialog, when } from '../components/Dialog'
import { leave } from './CloudMenu'
import { Face } from './Face'
import { CopyButton, Field, Form, useAction, useLoad } from './forms'
import { RolePicker } from './RolePicker'
import { ask, auth, go, inviteLink, ROLES, START } from './session'

const ORDER: Role[] = ['owner', 'admin', 'member', 'viewer']

/** Who is in the workspace, who is invited, and the workspace itself. Shows only what the own role may do; the server checks it again. */
export function People({ me, workspace, offer, onClose }: { me: Me; workspace: CloudWorkspace; offer: CloudConfig; onClose: () => void }) {
  const query = { organizationId: workspace.id }, manage = canManage(workspace.role), owner = workspace.role === 'owner'
  const { data, problem, again } = useLoad(async () => {
    const [{ members }, invitations] = await Promise.all([
      ask(auth.organization.listMembers({ query: { ...query, limit: 1000 } })),
      manage ? ask(auth.organization.listInvitations({ query })) : []
    ])
    return {
      members: members.sort((a, b) => ORDER.indexOf(a.role as Role) - ORDER.indexOf(b.role as Role) || a.user.name.localeCompare(b.user.name)),
      invitations: invitations.filter((i) => i.status === 'pending' && new Date(i.expiresAt).getTime() > Date.now())
    }
  })
  const { busy, problem: failed, run } = useAction()
  /** The person or thing about to be taken away, until that is confirmed. */
  const [sure, setSure] = useState<string | null>(null)
  const [invited, setInvited] = useState<{ id: string; email: string } | null>(null)
  const [role, setRole] = useState<Role>('member')
  const change = (action: () => Promise<unknown>) => void run(async () => { await action(); await again() }).then(() => setSure(null))
  const owners = data?.members.filter((m) => m.role === 'owner').length ?? 0

  return (
    <Dialog title="People" state={<small><bdi>{workspace.name}</bdi></small>} onClose={onClose}>
      {!!problem && <div className="notice"><div role="alert"><strong>The list could not be loaded</strong><p>{problem instanceof Error ? problem.message : String(problem)}</p></div><div className="actions"><button type="button" className="button" onClick={() => void again()}>Try again</button></div></div>}
      {failed && <div className="notice" role="alert"><p>{failed.text}</p></div>}
      {!data && !problem && <div className="part"><p>Loading…</p></div>}
      {data && <>
        {manage && <section className="part" aria-labelledby="invite-title">
          <h3 id="invite-title">Invite someone</h3>
          <Form className="form invite" kind="button" button="Invite" busy="Inviting…" submit={async ({ email }, form) => {
            const { id } = await ask(auth.organization.inviteMember({ email, role, ...query }))
            form.reset()
            setInvited({ id, email })
            await again()
          }}>
            <Field label="Email" name="email" type="email" autoComplete="off" />
            <div className="field"><span aria-hidden="true">Role</span><RolePicker label="Role" role={role} owner={owner} onChange={setRole} /></div>
          </Form>
          {invited && <div className="invited" role="status">
            <p>{offer.email ? <>We sent an invitation to <strong><bdi>{invited.email}</bdi></strong>. You can also pass on this link.</> : <>Send this link to <strong><bdi>{invited.email}</bdi></strong> yourself, because {APP_NAME} sends no mail.</>} It works for 7 days, and only for that address.</p>
            <div className="block"><code className="selectable">{inviteLink(invited.id)}</code><CopyButton primary text={inviteLink(invited.id)} /></div>
          </div>}
        </section>}

        {/* The one just made is above, with its link. */}
        {data.invitations.some((i) => i.id !== invited?.id) && <section className="part" aria-labelledby="open-title">
          <h3 id="open-title">Invited</h3>
          <ul className="app-list people">{data.invitations.filter((i) => i.id !== invited?.id).map((i) => (
            <li key={i.id}>
              <Face open name={i.email} /><strong><bdi>{i.email}</bdi></strong><span>{ROLES[i.role as Role]?.name ?? i.role}, ends {when(new Date(i.expiresAt).getTime())}</span>
              <div className="row-actions">
                <CopyButton quiet text={inviteLink(i.id)} label={`Copy link for ${i.email}`} />
                <button type="button" className="quiet" aria-label={`Cancel invitation of ${i.email}`} aria-disabled={busy} onClick={() => { if (invited?.id === i.id) setInvited(null); change(() => ask(auth.organization.cancelInvitation({ invitationId: i.id }))) }}>Cancel</button>
              </div>
            </li>
          ))}</ul>
        </section>}

        <section className="part" aria-labelledby="members-title">
          <h3 id="members-title">In this workspace</h3>
          <ul className="app-list people">{data.members.map((m) => {
            const self = m.userId === me.user.id, role = m.role as Role, other = manage && !self && (owner || role !== 'owner')
            // Somebody has to stay who can look after it.
            const mayLeave = self && !(role === 'owner' && owners < 2)
            return (
              <li key={m.id}>
                <Face name={m.user.name} image={m.user.image} /><strong><bdi>{m.user.name}</bdi>{self && ' (you)'}</strong>
                <span>{sure === m.id ? `${self ? 'You lose' : 'Loses'} access at once. What ${self ? 'you' : 'they'} made stays.` : <bdi>{m.user.email}</bdi>}</span>
                {sure === m.id
                  ? <div className="row-actions sure" role="group" aria-label={self ? 'Leave this workspace?' : `Remove ${m.user.name}?`}>
                      <button type="button" className="quiet plain" onClick={() => setSure(null)}>Keep</button>
                      <button type="button" className="danger" ref={(el) => el?.focus()} aria-disabled={busy} onClick={() => (self
                        ? void run(() => leave(async () => { await ask(auth.organization.leave(query)); await go(START) }))
                        : change(() => ask(auth.organization.removeMember({ memberIdOrEmail: m.id, ...query }))))}>{self ? 'Leave now' : 'Remove now'}</button>
                    </div>
                  : <div className="row-actions">
                      {mayLeave && <button type="button" className="quiet" onClick={() => setSure(m.id)}>Leave</button>}
                      {other ? <RolePicker label={`Role of ${m.user.name}`} role={role} owner={owner} onChange={(next) => change(() => ask(auth.organization.updateMemberRole({ memberId: m.id, role: next, ...query })))} remove={{ label: `Remove from ${workspace.name}…`, run: () => setSure(m.id) }} /> : <span className="role">{ROLES[role]?.name ?? role}</span>}
                    </div>}
              </li>
            )
          })}</ul>
        </section>

        {owner && <section className="part" aria-labelledby="workspace-title">
          <h3 id="workspace-title">Workspace</h3>
          {/* Every path in the app starts with the name, so the page is loaded again with the new one. */}
          <Form className="form line" kind="button" button="Rename" submit={async ({ name }) => { if (name === workspace.name) return; await ask(auth.organization.update({ data: { name }, ...query })); await leave(() => go(`/w/${workspace.id}`)) }}>
            <Field label="Name" name="name" maxLength={80} autoComplete="off" defaultValue={workspace.name} />
          </Form>
          {sure !== 'workspace'
            ? <button type="button" className="danger start" onClick={() => setSure('workspace')}>Delete workspace…</button>
            : <div className="notice">
                <div><strong>Delete this workspace?</strong><p>Everything in it is deleted for everyone, at once and for good. Copies on computers that sync it stay there.</p></div>
                <Form className="form" kind="danger" button="Delete for good" busy="Deleting…" back={{ label: 'Keep it', run: () => setSure(null) }} submit={async ({ confirm }) => {
                  if (confirm !== workspace.name) throw new Error('This is not the name of the workspace.')
                  await ask(auth.organization.delete(query))
                  await go(START)
                }}>
                  <Field label={`Type “${workspace.name}” to confirm`} name="confirm" autoComplete="off" spellCheck={false} first />
                </Form>
              </div>}
        </section>}
      </>}
    </Dialog>
  )
}
