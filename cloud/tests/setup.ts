import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import type { Env } from '../src/env'

declare global {
  namespace Cloudflare {
    interface Env extends AppEnv { MIGRATIONS: D1Migration[] }
  }
}
type AppEnv = Env
type D1Migration = Parameters<typeof applyD1Migrations>[1][number]

await applyD1Migrations(env.DB, env.MIGRATIONS)
