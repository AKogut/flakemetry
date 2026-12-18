export const TEST_TIMEOUT_MS = 20_000

export const sourceFiles = (directory) => `${directory}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`

export const coverage = (include = [sourceFiles('src')]) => ({
  provider: 'v8',
  include,
  exclude: ['**/__tests__/**', '**/dist/**'],
  reporter: ['text-summary', 'json-summary', 'html'],
})
