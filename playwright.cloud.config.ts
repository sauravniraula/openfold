import { defineConfig } from '@playwright/test'

/** The web version with its real server on this computer: `npm run test:web`. */
export default defineConfig({
  testDir: 'tests/cloud',
  timeout: 90_000,
  // One server for all of it.
  workers: 1,
  reporter: 'list',
  use: { browserName: 'webkit', viewport: { width: 1360, height: 860 } }
})
