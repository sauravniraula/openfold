import type { BrowserWorker } from '@cloudflare/puppeteer'
import type { CloudUser } from '../../src/shared/cloud'
import type { Hub } from './hub'
import type { Room } from './room'

/** Bindings and settings of the Worker. See `cloud/wrangler.jsonc` and `cloud/README.md`. */
export interface Env {
  /** Accounts, workspaces and the list of files. Never the content of a file. */
  DB: D1Database
  /** All content. The bucket has no public address. */
  FILES: R2Bucket
  /** One for each open document, named by the id of the file. The only writer of documents. */
  ROOM: DurableObjectNamespace<Room>
  /** One for each person and workspace, named `<user>:<workspace>`. Passes the calls of AI apps on to an open tab. */
  HUB: DurableObjectNamespace<Hub>
  ASSETS: Fetcher
  /** Requests for shared documents and those of AI apps that sign in, by the address of the visitor. */
  VISITS: RateLimit
  /** Draws HTML for PNG and PDF. */
  BROWSER?: BrowserWorker
  /** The sender of mail, on a domain that is set up at Resend. Without it or `RESEND_API_KEY` the service works without mail. */
  EMAIL_FROM?: string
  /** Where people reach the app, such as https://app.openpleat.com, without a slash at the end. */
  APP_URL: string
  /** "on" lets accounts have a password. Only with mail, or nobody can prove an address or get back in. */
  PASSWORDS?: string
  /** Secrets. */
  AUTH_SECRET: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  /** Of resend.com, allowed to send only. */
  RESEND_API_KEY?: string
}

export interface Session { id: string; user: CloudUser }
/** Of the Hono apps. `session` is set on every route below /api/v1 except /config. */
export type App = { Bindings: Env; Variables: { session: Session } }
