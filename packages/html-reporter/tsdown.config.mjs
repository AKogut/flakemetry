import { publishedConfig } from '@flakemetry/build-config'
import { defineConfig } from 'tsdown'

import { reportPage } from './page-plugin.mjs'

export default defineConfig({
  ...publishedConfig,
  entry: ['src/index.ts', 'src/playwright.ts', 'src/vitest.ts', 'src/jest.ts'],
  attw: { ...publishedConfig.attw, profile: 'node16' },
  outputOptions: { exports: 'named' },
  plugins: [reportPage()],
  deps: { alwaysBundle: [/^@flakemetry\/(?:playwright|vitest|jest)-reporter$/] },
})
