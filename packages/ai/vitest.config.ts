import { coverage, TEST_TIMEOUT_MS } from '@flakemetry/build-config/vitest'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    testTimeout: TEST_TIMEOUT_MS,
    coverage: coverage(),
  },
})
