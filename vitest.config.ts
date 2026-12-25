import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { include: ['tests/unit/**/*.test.ts'], /* Some work on boards with thousands of elements, which takes a while on a slow machine. */ testTimeout: 60_000 } })
