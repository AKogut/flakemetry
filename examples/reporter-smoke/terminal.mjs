import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { runSuite } from './run-suite.mjs'

const HERE = import.meta.dirname
const PLAYWRIGHT = join(HERE, 'node_modules', '.bin', 'playwright')
const CONFIG = join(HERE, 'terminal', 'playwright.own.config.ts')
const REPORTER = "['@flakemetry/playwright-reporter']"
const GUIDES = [
  'apps/docs/guide/integrate.md',
  'apps/docs/guide/reporters.md',
  'packages/reporter/README.md',
  'packages/reporter/examples/README.md',
]

const configIn = (guide) => {
  const text = readFileSync(join(HERE, '..', '..', guide), 'utf8')
  const blocks = [...text.matchAll(/^```ts.*\n([\s\S]*?)^```/gm)].map(([, code]) => code)
  const found = blocks.find((code) => code.includes('defineConfig') && code.includes(REPORTER))
  if (!found) throw new Error(`${guide} has no Playwright config with ${REPORTER}`)
  return found
}

const configWith = (...reporters) =>
  `import { defineConfig } from '@playwright/test'\nexport default defineConfig({ reporter: [${reporters.join()}] })\n`

const CONFIGS = [
  ...GUIDES.map((guide) => [`the config of ${guide}`, configIn(guide)]),
  ['with list', configWith("['list']", REPORTER)],
  ['with html', configWith("['html', { open: 'never' }]", REPORTER)],
  [
    'with the HTML report',
    configWith(
      "['@flakemetry/html-reporter/playwright', { outputDir: '../flakemetry-report' }]",
      REPORTER,
    ),
  ],
]

const RUNS = [
  { suite: 'cart', once: [/^\s+1\) .*adds a book/, /^\s*Error: .*toBe/, /^\s+1 failed$/] },
  { suite: 'broken', once: [/^\s*Error: sentinel-load/] },
  { suite: 'nothing-here', once: [/^\s*Error: No tests found/] },
]

let failed = false
try {
  for (const [name, config] of CONFIGS) {
    writeFileSync(CONFIG, config)
    for (const { suite, once } of RUNS) {
      const { exit, output } = await runSuite(PLAYWRIGHT, ['test', '--config', CONFIG, suite], {
        PLAYWRIGHT_HTML_OUTPUT_DIR: join(HERE, 'playwright-report'),
      })
      const lines = stripVTControlCharacters(output).split('\n')
      const problems = once
        .map((wanted) => [wanted, lines.filter((line) => wanted.test(line)).length])
        .filter(([, count]) => count !== 1)
        .map(([wanted, count]) => `${wanted} is printed ${count} times instead of once`)
      if (exit !== 1) problems.push(`exit code: expected 1, got ${exit}`)
      console.log(`${problems.length > 0 ? 'FAIL' : 'ok  '} ${name}, ${suite}: exit ${exit}`)
      if (problems.length === 0) continue
      failed = true
      for (const problem of problems) console.error(`     ${problem}`)
      console.error(lines.slice(-20).join('\n'))
    }
  }
} finally {
  rmSync(CONFIG, { force: true })
}
if (failed) process.exit(1)
