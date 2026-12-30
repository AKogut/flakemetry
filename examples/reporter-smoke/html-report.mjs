import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { AxeBuilder } from '@axe-core/playwright'
import { chromium } from '@playwright/test'

import { runSuite } from './run-suite.mjs'

const HERE = import.meta.dirname
const PACKAGE = '@flakemetry/html-reporter'
const bin = (name) => join(HERE, 'node_modules', '.bin', name)

const CLI = join(HERE, 'node_modules/@flakemetry/cli/dist/cli.js')
const report = (args) => runSuite(process.execPath, [CLI, 'report', ...args], {})

const root = mkdtempSync(join(tmpdir(), 'flakemetry-html-report-'))
const problems = []
const expect = (what, actual, expected) => {
  const [got, wanted] = [actual, expected].map((value) => JSON.stringify(value))
  if (got !== wanted) problems.push(`${what}: expected ${wanted}, got ${got}`)
}

const optionsFile = (runner, outputDir) => {
  const options = {
    outputDir,
    history: join(root, `${runner}-history`),
    title: `The ${runner} run`,
  }
  const reporter = JSON.stringify([`${PACKAGE}/${runner}`, options])
  const config = (name) => JSON.stringify(join(HERE, 'html-report', name))
  const [name, text] = {
    playwright: [
      'playwright.own.config.ts',
      `import config from './playwright.config'\nexport default { ...config, reporter: [${reporter}] }\n`,
    ],
    vitest: [
      'vitest.own.config.ts',
      `import config from './vitest.config'\nexport default { ...config, test: { ...config.test, reporters: ['default', ${reporter}] } }\n`,
    ],
    jest: [
      'jest.own.config.mjs',
      `import config from './jest.config.mjs'\nexport default { ...config, reporters: ['default', ${reporter}] }\n`,
    ],
  }[runner]
  const file = JSON.parse(config(name))
  writeFileSync(file, text)
  return file
}

const RUNNERS = {
  playwright: {
    command: (config) => [bin('playwright'), ['test', '--config', config]],
    config: 'html-report/playwright.config.ts',
    results: ['2 failed', '1 flaky', '1 passed', '1 skipped'],
    flaky: { test: 'keeps the basket after a reload', tries: 3, errors: ['Saved', 'ECONNREFUSED'] },
  },
  vitest: {
    command: (config) => [bin('vitest'), ['run', '--config', config]],
    config: 'html-report/vitest.config.ts',
    results: ['1 failed', '1 flaky', '1 passed'],
    flaky: { test: 'reads the rate of the day', tries: 3, errors: ['asked 1', 'asked 2'] },
  },
  jest: {
    command: (config) => [bin('jest'), ['--config', config]],
    config: 'html-report/jest.config.mjs',
    results: ['1 failed', '1 flaky', '1 passed'],
    flaky: { test: 'reserves the last item', tries: 2, errors: ['somebody else reserved it'] },
  },
}

const run = (runner, config, env = {}) => {
  const [command, args] = RUNNERS[runner].command(config)
  return runSuite(command, args, env)
}

const browser = await chromium.launch()

const openReport = async (file, { hash = '', phone = false, scheme = 'light', width } = {}) => {
  const context = await browser.newContext({
    colorScheme: scheme,
    viewport: phone ? { width: 390, height: 844 } : { width: width ?? 1280, height: 800 },
  })
  const page = await context.newPage()
  page.on('pageerror', (error) => problems.push(`the page raised ${error.message}`))
  page.on('console', (message) => problems.push(`the console says ${message.text()}`))
  page.on('request', (request) => {
    if (!request.url().startsWith('file:')) problems.push(`the page asked ${request.url()}`)
  })
  await page.goto(`${pathToFileURL(file)}${hash}`)
  await page.getByRole('heading', { level: 1 }).waitFor()
  return page
}

const checkPage = async (runner, file) => {
  const { results, flaky } = RUNNERS[runner]
  const page = await openReport(file)
  const filters = page.getByRole('group', { name: 'Filter by result' }).getByRole('button')
  expect(`${runner}: the counts`, await filters.allTextContents(), results)
  expect(`${runner}: the title`, (await page.title()).endsWith(`The ${runner} run`), true)

  await page.keyboard.press('/')
  await page.keyboard.type(flaky.test)
  const rows = page.locator('a.row')
  expect(`${runner}: tests found by name`, await rows.count(), 1)
  await rows.first().click()
  const tries = page.getByRole('tab')
  expect(`${runner}: tries of the flaky test`, await tries.count(), flaky.tries)
  for (const [index, error] of flaky.errors.entries()) {
    await tries.nth(index).click()
    const text = await page.getByRole('tabpanel').innerText()
    expect(`${runner}: try ${index + 1} shows its own error`, text.includes(error), true)
  }

  const reopened = await openReport(file, { hash: new URL(page.url()).hash })
  expect(
    `${runner}: a link keeps the search`,
    await reopened.getByRole('searchbox').inputValue(),
    flaky.test,
  )
  expect(
    `${runner}: a link keeps the try`,
    await reopened.getByRole('tab', { selected: true }).innerText(),
    await page.getByRole('tab', { selected: true }).innerText(),
  )
  await page.close()
  await reopened.close()
}

const checkHostileRun = async (file) => {
  const html = readFileSync(file, 'utf8')
  expect('playwright: the secret is in the file', html.includes('hunter2-sentinel'), false)
  const kept = [join(root, 'playwright'), join(root, 'playwright-history')].flatMap((folder) =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)),
  )
  const leaks = kept.filter((path) => readFileSync(path).includes('hunter2-sentinel'))
  expect('playwright: files with the secret', leaks, [])
  expect(
    'playwright: text files next to the report',
    kept.some((path) => path.endsWith('.txt')),
    true,
  )

  const page = await openReport(file, { hash: '#q=owned' })
  await page.getByRole('heading', { level: 2 }).waitFor()
  expect('playwright: a test name ran as a script', (await page.title()).includes('owned'), false)
  expect('playwright: a test name became markup', await page.locator('img[src="x"]').count(), 0)

  const picture = page.locator('.picture img').first()
  await picture.scrollIntoViewIfNeeded()
  await page.waitForFunction(() => document.querySelector('.picture img')?.naturalWidth > 0)
  const steps = page.locator('.step-text')
  expect(
    'playwright: the steps are there',
    (await steps.allTextContents()).includes('open the shop'),
    true,
  )
  await page.close()
}

const checkAccessibility = async (file) => {
  for (const scheme of ['light', 'dark']) {
    for (const phone of [false, true]) {
      const page = await openReport(file, { scheme, phone })
      const where = `${scheme}, ${phone ? 'phone' : 'desktop'}`
      const check = async (state) => {
        const { violations } = await new AxeBuilder({ page }).analyze()
        const found = violations.map(
          ({ id, nodes }) => `${id} at ${nodes.map(({ target }) => target).join(', ')}`,
        )
        expect(`accessibility, ${where}, ${state}`, found, [])
        const width = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
        expect(`${where}, ${state}: wider than the window by`, Math.max(0, width), 0)
      }
      await check('the list')
      await page.locator('a.row').first().click()
      await check('a test')
      await page.close()
    }
  }
}

const reports = {}
for (const runner of Object.keys(RUNNERS)) {
  const { config, results } = RUNNERS[runner]
  const alone = await run(runner, config)
  const outputDir = join(root, runner)
  const own = optionsFile(runner, outputDir)
  const resultsFile = join(root, `${runner}.json`)
  try {
    for (const time of ['first', 'second']) {
      const reported = await run(runner, own, { FLAKEMETRY_OUTPUT_FILE: resultsFile })
      expect(`${runner}: the exit code of the ${time} run`, reported.exit, alone.exit)
      const lines = reported.stderr.split('\n').filter((line) => line.startsWith('flakemetry:'))
      expect(`${runner}: lines on stderr of the ${time} run`, lines.length, 1)
      if (!results.every((result) => lines[0]?.includes(result))) {
        problems.push(`${runner}: stderr does not say the result: ${JSON.stringify(lines)}`)
      }
    }
  } finally {
    rmSync(own, { force: true })
  }
  expect(`${runner}: the results file belongs to other reporters`, existsSync(resultsFile), false)

  const file = join(outputDir, 'index.html')
  if (!existsSync(file)) {
    problems.push(`${runner}: no report was written`)
    continue
  }
  reports[runner] = file
  await checkPage(runner, file)
  const page = await openReport(file)
  expect(
    `${runner}: the second run knows the first`,
    await page.getByText('history of 1 earlier run', { exact: true }).count(),
    1,
  )
  await page.close()
  console.log(`${runner}: exit ${alone.exit} with and without the report, ${results.join(', ')}`)
}

if (reports.playwright) {
  await checkHostileRun(reports.playwright)
  await checkAccessibility(reports.playwright)
}

const longRun = join(root, 'long-run.json')
const minute = 60_000
const began = Date.parse('2026-12-01T10:00:00Z')
const at = (ms) => new Date(began + ms).toISOString()
writeFileSync(
  longRun,
  JSON.stringify({
    contractVersion: '0.1.0',
    idempotencyKey: 'a-run-of-33-minutes',
    resource: { ciProvider: 'local', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
    run: { status: 'passed', startedAt: at(0), finishedAt: at(33.2 * minute) },
    executions: Array.from({ length: 33 }, (_, index) => ({
      filePath: 'long.spec.ts',
      suite: '',
      title: `takes a minute, ${index}`,
      status: 'pass',
      attempt: 1,
      startedAt: at(index * minute),
      durationMs: minute,
    })),
  }),
)
const longReport = join(root, 'long')
await report([longRun, '--output', longReport])
for (const width of [320, 375, 390, 430, 768, 1280]) {
  const page = await openReport(join(longReport, 'index.html'), { width })
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  expect(`a run of 33 minutes at ${width} px: wider than the window by`, Math.max(0, over), 0)
  await page.close()
}

const blocked = join(root, 'blocked')
writeFileSync(blocked, 'a file, not a folder')
const own = optionsFile('vitest', blocked)
const { exit } = await run('vitest', RUNNERS.vitest.config)
const reported = await run('vitest', own)
rmSync(own, { force: true })
expect('a report that cannot be written changes the exit code', reported.exit, exit)
expect(
  'a report that cannot be written is explained',
  /flakemetry: the HTML report was not written \(.+\)/.test(reported.stderr),
  true,
)

const merged = join(root, 'merged')
const files = []
for (const [runner, reporter] of [
  ['vitest', '--reporter=@flakemetry/vitest-reporter'],
  ['jest', '--reporters=@flakemetry/jest-reporter'],
]) {
  const file = join(root, `${runner}-results.json`)
  const [command, args] = RUNNERS[runner].command(RUNNERS[runner].config)
  await runSuite(command, [...args, reporter], { FLAKEMETRY_OUTPUT_FILE: file })
  files.push(`--suite=${runner}=${file}`)
}
const cli = await report([...files, '--output', merged])
expect('flakemetry report: the exit code', cli.exit, 0)
if (cli.exit === 0) {
  const page = await openReport(join(merged, 'index.html'))
  expect('flakemetry report: tests of both runs', await page.locator('a.row').count(), 4)
  await page.close()
  console.log(cli.output.trim())
} else problems.push(cli.output)

await browser.close()
rmSync(root, { recursive: true, force: true })
if (problems.length > 0) {
  for (const problem of problems) console.error(problem)
  process.exit(1)
}
console.log('every HTML report opens from the disk and says what happened')
