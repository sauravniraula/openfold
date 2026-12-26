import { expect, test as base, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CloudFile, Me, Role } from '../../src/shared/cloud'

// One port per checkout, as in playwright.config.ts.
const PORT = 40000 + (createHash('sha1').update(__dirname).digest().readUInt16BE(0) % 9000)
export const PASSWORD = 'a long test password'
const WRANGLER = 'node_modules/wrangler/bin/wrangler.js', CONFIG = ['--config', 'cloud/wrangler.jsonc']

/** The Worker with D1, R2 and rooms in a folder of its own, which stays while it is started again. */
export class Server {
  readonly url = `http://localhost:${PORT}`
  private readonly state = mkdtempSync(join(tmpdir(), 'openpleat-cloud-'))
  private child: ChildProcess | null = null
  private log = ''

  async start() {
    if (!this.log) execFileSync(process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'openpleat', '--local', '--persist-to', this.state, ...CONFIG], { stdio: 'pipe', env: { ...process.env, CI: '1' } })
    const child = this.child = spawn(process.execPath, [WRANGLER, 'dev', ...CONFIG, '--port', String(PORT), '--persist-to', this.state, '--var', `APP_URL:${this.url}`, '--var', 'PASSWORDS:on', '--var', `AUTH_SECRET:${'only for tests '.repeat(3)}`], { stdio: 'pipe', env: { ...process.env, CI: '1' }, detached: true })
    for (const out of [child.stdout!, child.stderr!]) out.on('data', (d) => { this.log += d })
    for (let i = 0; i < 240; i++) {
      if (await fetch(`${this.url}/api/v1/config`).then((r) => r.ok, () => false)) return
      if (child.exitCode !== null) break
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error(`The server did not start.\n${this.log.slice(-3000)}`)
  }
  async stop() {
    const child = this.child
    if (!child || child.exitCode !== null) return
    const gone = new Promise((r) => child.once('exit', r))
    // With the processes it started.
    process.kill(-child.pid!, 'SIGKILL')
    await gone
  }
  async end() { await this.stop(); rmSync(this.state, { recursive: true, force: true }) }
}

/** Someone with an account and a browser of their own. */
export class Person {
  me!: Me
  constructor(readonly name: string, readonly email: string, readonly context: BrowserContext, readonly url: string) {}
  get team() { return this.me.workspaces[0] }
  get request(): APIRequestContext { return this.context.request }
  private async ok(r: Awaited<ReturnType<APIRequestContext['get']>>) { if (!r.ok()) throw new Error(`${r.url()}: ${r.status()} ${await r.text()}`); return r }
  async post<T>(path: string, data?: unknown): Promise<T> { return (await this.ok(await this.request.post(this.url + path, { data: data ?? {}, headers: { origin: this.url } }))).json() as Promise<T> }
  async look() { this.me = await (await this.ok(await this.request.get(`${this.url}/api/v1/me`))).json() as Me }
  async add(name: string, content: string): Promise<CloudFile> {
    return (await this.ok(await this.request.post(`${this.url}/api/v1/w/${this.team.id}/files?name=${encodeURIComponent(name)}`, { data: Buffer.from(content), headers: { origin: this.url, 'content-type': 'application/octet-stream' } }))).json() as Promise<CloudFile>
  }
  /** What the server has as the content of a file. */
  read = async (f: CloudFile) => (await this.ok(await this.request.get(`${this.url}/api/v1/w/${f.workspace}/files/${f.id}/content`))).text()
  async open(f: CloudFile): Promise<Page> {
    const page = await this.context.newPage()
    await page.goto(`${this.url}/w/${f.workspace}/f/${f.id}`)
    return page
  }
  async invite(who: Person, role: Exclude<Role, 'owner'>) {
    const { id } = await this.post<{ id: string }>('/api/auth/organization/invite-member', { organizationId: this.team.id, email: who.email, role })
    await who.post('/api/auth/organization/accept-invitation', { invitationId: id })
  }
}

export const test = base.extend<{ person: (name: string) => Promise<Person> }, { server: Server }>({
  server: [async ({}, use) => {
    execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error'], { env: { ...process.env, VITE_TARGET: 'web' }, stdio: 'pipe' })
    const server = new Server()
    try { await server.start(); await use(server) } finally { await server.end() }
  }, { scope: 'worker', timeout: 180_000 }],
  person: async ({ server, browser }, use) => {
    const contexts: BrowserContext[] = []
    await use(async (name) => {
      const p = new Person(name, `${name.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`, await visitor(browser), server.url)
      contexts.push(p.context)
      await p.post('/api/auth/sign-up/email', { name, email: p.email, password: PASSWORD })
      await p.look()
      return p
    })
    await Promise.all(contexts.map((c) => c.close()))
  }
})
/** A browser that nobody is signed in with. */
export const visitor = (browser: Browser) => browser.newContext()
export { expect }
