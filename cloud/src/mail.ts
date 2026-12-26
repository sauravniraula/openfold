import type { Env } from './env'

export const canMail = (env: Env): env is Env & { EMAIL: SendEmail; EMAIL_FROM: string } => !!(env.EMAIL && env.EMAIL_FROM)

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
/** Names come from people. A line break could forge a header, and a long one could carry a message of its own. */
const plain = (name: string) => name.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 60)

interface Mail { to: string; subject: string; /** Paragraphs. */ text: string[]; label: string; url: string; after: string }

async function send(env: Env, { to, subject, text, label, url, after }: Mail): Promise<void> {
  if (!canMail(env)) return
  await env.EMAIL.send({
    from: { name: 'Openpleat', email: env.EMAIL_FROM }, to, subject,
    text: [...text, `${label}:\n${url}`, after].join('\n\n') + '\n',
    html: `<!doctype html><html><body>${text.map((t) => `<p>${esc(t)}</p>`).join('')}<p><a href="${esc(url)}">${esc(label)}</a></p><p>${esc(after)}</p></body></html>`
  })
}

export const mailVerify = (env: Env, to: string, url: string) => send(env, {
  to, url, subject: 'Confirm your address for Openpleat', label: 'Confirm address',
  text: ['An Openpleat account was created with this address. Confirm that it is yours, then sign in.'],
  after: 'The link works for one hour. If you did not create the account, do not open it.'
})

export const mailReset = (env: Env, to: string, token: string) => send(env, {
  to, url: `${env.APP_URL}/reset?token=${encodeURIComponent(token)}`, subject: 'Choose a new password for Openpleat', label: 'Choose a new password',
  text: ['Someone, probably you, asked to change the password of your Openpleat account.'],
  after: 'The link works once and for one hour. If this was not you, ignore this mail; your password stays as it is.'
})

/** The page does not say that an address is taken, so the person who owns it is told here. */
export const mailExists = (env: Env, to: string) => send(env, {
  to, url: `${env.APP_URL}/reset`, subject: 'You already have an Openpleat account', label: 'Choose a new password',
  text: ['Someone, probably you, tried to create an Openpleat account with this address. There already is one, so you can sign in.'],
  after: 'If you do not know its password, choose a new one with the link. If this was not you, ignore this mail.'
})

export const mailInvite = (env: Env, to: string, id: string, by: { name: string; email: string }, workspace: string) => send(env, {
  to, url: `${env.APP_URL}/invite/${encodeURIComponent(id)}`, subject: `${plain(by.name)} invites you to “${plain(workspace)}” on Openpleat`, label: 'Open the invitation',
  text: [`${plain(by.name)} (${by.email}) invites you to work together in “${plain(workspace)}”.`, `Sign in or create an account with this address, ${to}.`],
  after: 'The invitation is valid for 7 days. If you do not know this person, ignore this mail.'
})
