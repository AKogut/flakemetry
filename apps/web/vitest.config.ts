import { fileURLToPath } from 'node:url'

import { coverage, TEST_TIMEOUT_MS } from '@flakemetry/build-config/vitest'
import { defineConfig } from 'vitest/config'

const base = process.env.DATABASE_URL
const withSchema = (url: string): string => {
  const parsed = new URL(url)
  parsed.searchParams.set('schema', 'flakemetry_test_web')
  return parsed.toString()
}

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    fileParallelism: false,
    globalSetup: ['./test/global-setup.ts'],
    env: base ? { DATABASE_URL: withSchema(base) } : {},
    testTimeout: TEST_TIMEOUT_MS,
    coverage: coverage(),
  },
})
