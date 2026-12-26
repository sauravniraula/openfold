import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => ({
  root: import.meta.dirname,
  plugins: [cloudflareTest({
    wrangler: { configPath: './wrangler.jsonc' },
    miniflare: {
      bindings: {
        MIGRATIONS: await readD1Migrations(`${import.meta.dirname}/migrations`),
        APP_URL: 'https://app.test', AUTH_SECRET: 'only-for-tests-only-for-tests-only-for-tests', PASSWORDS: 'on'
      }
    }
  })],
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['./tests/setup.ts'], testTimeout: 30_000 }
}))
