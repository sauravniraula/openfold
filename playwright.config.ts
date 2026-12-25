import { defineConfig } from '@playwright/test'
import { createHash } from 'node:crypto'

// One port per checkout, so several copies can run their tests at the same time.
const port = 20000 + (createHash('sha1').update(__dirname).digest().readUInt16BE(0) % 20000)

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  workers: 2,
  reporter: 'list',
  // WebKit is the engine Tauri uses on macOS and Linux.
  use: { browserName: 'webkit', baseURL: `http://localhost:${port}`, viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2 },
  webServer: {
    // The built interface, as it ships. The development server compiles on first load, which can outlast a test on a busy
    // machine. Names stay readable for stack traces.
    command: `npx vite build --minify false --outDir ../../dist-test && npx vite preview --outDir ../../dist-test --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    timeout: 180_000,
    // A server left from an earlier run would serve an old build.
    reuseExistingServer: false
  }
})
