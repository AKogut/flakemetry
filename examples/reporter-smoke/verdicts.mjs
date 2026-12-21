import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { otlpToIngestBatch, otlpTraceRequestSchema } from '@flakemetry/contracts'

import { runSuite } from './run-suite.mjs'
import { startIngest, startWebDriver } from './stub-servers.mjs'

const HERE = import.meta.dirname
const FAILED_TO_LOAD = '(failed to load)'
const OUTSIDE_THE_TESTS = '(error outside the tests)'

const jest = (suite) => ({
  bin: 'node_modules/.bin/jest',
  args: ['--config', 'verdicts/jest.config.mjs', suite, '--reporters=@flakemetry/jest-reporter'],
})

const vitest = (suite) => ({
  bin: 'node_modules/.bin/vitest',
  args: [
    ...['run', '--config', 'verdicts/vitest.config.ts', suite],
    '--reporter=@flakemetry/vitest-reporter',
  ],
})

const playwright = (suite, config = 'playwright', ...options) => ({
  bin: 'node_modules/.bin/playwright',
  args: [
    ...['test', '--config', `verdicts/${config}.config.ts`, suite, ...options],
    '--reporter=@flakemetry/playwright-reporter',
  ],
})

const wdio = (major) => (suite) => ({
  bin: `wdio${major}/node_modules/.bin/wdio`,
  args: ['run', '../verdicts/wdio.conf.mjs', '--spec', `../verdicts/wdio/${suite}.spec.mjs`],
  cwd: join(HERE, `wdio${major}`),
})

const RETRY_REASON = /expect|sentinel/i

const retried = (command) => ({
  name: 'green on retry',
  command: command('retried'),
  exit: 0,
  flaky: ['passes on its second try'],
})

const wdioCases = (command) => [
  retried(command),
  {
    name: 'a broken file',
    command: command('broken'),
    exit: 1,
    failures: [['broken.spec.mjs', '', OUTSIDE_THE_TESTS, /gave the reporter no error/]],
  },
  {
    name: 'a failed teardown',
    command: command('teardown'),
    exit: 1,
    failures: [['teardown.spec.mjs', 'cart', '"after all" hook for cart', /sentinel-hook/]],
  },
]

const CASES = {
  jest: [
    retried(jest),
    {
      name: 'a broken file',
      command: jest('broken'),
      exit: 1,
      failures: [['jest/broken.test.js', '', FAILED_TO_LOAD, /sentinel-load/]],
    },
    {
      name: 'a failed teardown',
      command: jest('teardown'),
      exit: 1,
      failures: [['jest/teardown.test.js', '', OUTSIDE_THE_TESTS, /sentinel-hook/]],
    },
  ],
  vitest: [
    retried(vitest),
    {
      name: 'a broken file',
      command: vitest('broken'),
      exit: 1,
      failures: [['vitest/broken.test.ts', '', FAILED_TO_LOAD, /sentinel-load/]],
    },
    {
      name: 'a failed setup',
      command: vitest('setup'),
      exit: 1,
      failures: [['vitest/setup.test.ts', 'cart', OUTSIDE_THE_TESTS, /sentinel-hook/]],
      skipped: ['never runs'],
    },
    {
      name: 'a failed teardown',
      command: vitest('teardown'),
      exit: 1,
      failures: [['vitest/teardown.test.ts', 'cart', OUTSIDE_THE_TESTS, /sentinel-hook/]],
    },
    {
      name: 'an unhandled error',
      command: vitest('unhandled'),
      exit: 1,
      failures: [['vitest/unhandled.test.ts', '', OUTSIDE_THE_TESTS, /sentinel-late/]],
    },
  ],
  playwright: [
    retried(playwright),
    {
      name: 'a broken file',
      command: playwright('broken'),
      exit: 1,
      failures: [['broken.spec.ts', '', OUTSIDE_THE_TESTS, /sentinel-load/]],
    },
    {
      name: 'a failed teardown',
      command: playwright('passing', 'playwright-teardown'),
      exit: 1,
      failures: [['global-teardown.ts', '', OUTSIDE_THE_TESTS, /sentinel-hook/]],
    },
    {
      name: 'a test cut short',
      command: playwright('stopped', 'playwright', '--max-failures=1', '--workers=2'),
      exit: 1,
      failures: [['stopped.spec.ts', '', 'fails first', /sentinel-fail/]],
      skipped: ['is cut short'],
    },
  ],
  wdio9: wdioCases(wdio(9)),
  wdio10: wdioCases(wdio(10)),
}

const directory = mkdtempSync(join(tmpdir(), 'flakemetry-verdicts-'))
const ingest = await startIngest()
const webDriver = await startWebDriver()

const titlesOf = ({ executions }, wanted) =>
  executions.filter(({ status }) => status === wanted).map(({ title }) => title)

const problemsOf = (batch, wanted) => {
  if (!batch) return ['nothing arrived']
  const problems = []
  const expect = (what, actual, expected) => {
    const [left, right] = [JSON.stringify(actual), JSON.stringify(expected)]
    if (left !== right) problems.push(`${what}: expected ${right}, got ${left}`)
  }
  const { failures = [], flaky = [], skipped = [] } = wanted
  expect('run status', batch.run.status, wanted.exit === 0 ? 'passed' : 'failed')
  expect('flaky tests', titlesOf(batch, 'flaky'), flaky)
  expect('skipped tests', titlesOf(batch, 'skip'), skipped)
  const failed = batch.executions.filter(({ status }) => status === 'fail')
  expect('failures', failed.length, failures.length + flaky.length)
  for (const title of flaky) {
    const reason = failed.find((execution) => execution.title === title)?.error?.message
    if (!RETRY_REASON.test(reason)) {
      problems.push(`${title} does not say why its first try failed: ${JSON.stringify(reason)}`)
    }
  }
  for (const [filePath, suite, title, message] of failures) {
    const found = failed.find((execution) => execution.title === title)
    if (!found) {
      problems.push(`no failure is called ${title}`)
      continue
    }
    if (!found.filePath.endsWith(filePath)) problems.push(`${title} is in ${found.filePath}`)
    const outside = [FAILED_TO_LOAD, OUTSIDE_THE_TESTS].includes(title)
    const path = [...(outside ? [found.filePath] : []), ...(suite ? [suite] : [])]
    expect(`suite of ${title}`, found.suite, path.join(' > '))
    if (!message.test(found.error?.message)) {
      problems.push(`${title} says ${JSON.stringify(found.error?.message)}`)
    }
  }
  return problems
}

const readResults = (folder) => {
  const [file] = existsSync(folder) ? readdirSync(folder) : []
  return file && JSON.parse(readFileSync(join(folder, file), 'utf8'))
}

const readExports = () => {
  if (ingest.exports.length === 0) return undefined
  return otlpToIngestBatch(otlpTraceRequestSchema.parse({ resourceSpans: ingest.exports }))
}

const asked = process.argv.slice(2)
let failed = false
for (const runner of asked.length > 0 ? asked : Object.keys(CASES)) {
  for (const wanted of CASES[runner]) {
    const { bin, args, cwd } = wanted.command
    const folder = join(directory, runner, wanted.name.replaceAll(' ', '-'))
    ingest.exports.length = 0
    const { exit, output } = await runSuite(
      join(HERE, bin),
      args,
      {
        FLAKEMETRY_ENDPOINT: `http://127.0.0.1:${ingest.port}`,
        FLAKEMETRY_TOKEN: 'fmk_smoke',
        FLAKEMETRY_OUTPUT_FILE: join(folder, 'results.json'),
        WEBDRIVER_PORT: String(webDriver.port),
      },
      cwd,
    )
    const problems = [
      ...(exit === wanted.exit ? [] : [`exit code: expected ${wanted.exit}, got ${exit}`]),
      ...problemsOf(readResults(folder), wanted).map((problem) => `results file: ${problem}`),
      ...problemsOf(readExports(), wanted).map((problem) => `over OTLP: ${problem}`),
    ]
    console.log(`${problems.length > 0 ? 'FAIL' : 'ok  '} ${runner}, ${wanted.name}: exit ${exit}`)
    if (problems.length === 0) continue
    failed = true
    for (const problem of problems) console.error(`     ${problem}`)
    if (process.env.VERBOSE) console.error(output.split('\n').slice(-30).join('\n'))
  }
}

ingest.close()
webDriver.close()
rmSync(directory, { recursive: true, force: true })
if (failed) process.exit(1)
