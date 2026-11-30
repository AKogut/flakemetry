import { coverage } from '@flakemetry/build-config/vitest'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    coverage: coverage(),
  },
})
