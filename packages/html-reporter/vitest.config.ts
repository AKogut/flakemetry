import { coverage, TEST_TIMEOUT_MS } from '@flakemetry/build-config/vitest'
import { defineConfig } from 'vitest/config'

import { reportPage } from './page-plugin.mjs'

export default defineConfig({
  plugins: [reportPage()],
  test: {
    testTimeout: TEST_TIMEOUT_MS,
    coverage: coverage(),
  },
})
