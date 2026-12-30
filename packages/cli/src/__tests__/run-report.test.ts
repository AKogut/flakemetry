import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { readSuiteFiles } from '../read-results'
import { needsAttention, readRunReport, type RunReport } from '../run-report'

const read = (files: Record<string, string>, ...paths: string[]): RunReport => {
  const folder = mkdtempSync(join(tmpdir(), 'flakemetry-discord-'))
  for (const [name, content] of Object.entries(files)) {
    const path = join(folder, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
  return readRunReport([{ name: 'Web', paths }], folder)
}

const execution = (title: string, status: string, more: object = {}) => ({
  filePath: 'cart.spec.ts',
  suite: 'cart',
  title,
  status,
  startedAt: '2026-12-16T03:00:10Z',
  durationMs: 1000,
  ...more,
})

const failing = (title: string, message = 'boom', more: object = {}) =>
  execution(title, 'fail', { error: { message }, ...more })

const batch = (status: string, ...executions: object[]): string =>
  batchOf('local-1-1', status, ...executions)

const workerBatch = (id: string, status: string, ...executions: object[]): string =>
  batchOf(`local-1-1-w${id}`, status, ...executions)

const batchOf = (idempotencyKey: string, status: string, ...executions: object[]): string =>
  JSON.stringify({
    contractVersion: '0.1.0',
    idempotencyKey,
    resource: { ciProvider: 'local', commitSha: 'deadbeef', branch: 'main', trigger: 'schedule' },
    run: { status, startedAt: '2026-12-16T03:00:00Z', finishedAt: '2026-12-16T03:02:05Z' },
    executions,
  })

const JUNIT = `<?xml version="1.0"?>
<testsuites>
  <testsuite name="cart">
    <testcase classname="cart" name="adds" time="1.5" />
    <testcase classname="cart" name="pays" time="0.5"><failure message="boom">at a.ts</failure></testcase>
    <testcase classname="cart" name="ships"><skipped /></testcase>
  </testsuite>
</testsuites>`

const testCase = (name: string, result: string, durationInSeconds: number, message?: string) => ({
  nodeType: 'Test Case',
  name: `${name}()`,
  result,
  durationInSeconds,
  children: message ? [{ nodeType: 'Failure Message', name: message }] : [],
})

const XCRESULT = JSON.stringify({
  testNodes: [
    {
      nodeType: 'Test Suite',
      name: 'cart',
      children: [
        testCase('adds', 'Passed', 1.5),
        testCase('pays', 'Failed', 0.5, 'boom'),
        testCase('ships', 'Skipped', 0),
      ],
    },
  ],
})

const passing = execution('adds', 'pass')
const BATCH = batch('failed', passing, failing('pays'), execution('ships', 'skip'))

describe('the formats it reads', () => {
  it.each([
    { format: 'a reporter batch', name: 'run.json', content: BATCH, durationMs: 125_000 },
    { format: 'JUnit XML', name: 'junit.xml', content: JUNIT, durationMs: 2000 },
    { format: 'xcresulttool JSON', name: 'tests.json', content: XCRESULT, durationMs: 2000 },
  ])('tells $format by its content', ({ name, content, durationMs }) => {
    const report = read({ [name]: content }, name)

    expect(report.suites[0]).toMatchObject({ passed: 1, failed: 1, flaky: 0, skipped: 1 })
    expect(report.suites[0]).toMatchObject({ durationMs, failedWithoutTest: false })
    const tests = [{ suite: 'Web', name: 'cart › pays' }]
    expect(report.failures).toEqual([{ error: 'boom', tests }])
    expect(report.notices).toEqual([])
  })
})

describe('a run with more executions than one batch takes', () => {
  it('is read whole', () => {
    const executions = Array.from({ length: 5400 }, (_, index) => execution(`t${index}`, 'pass'))
    const report = read({ 'run.json': batch('passed', ...executions) }, 'run.json')

    expect(report.suites[0]).toMatchObject({ passed: 5400, unreadableFiles: 0 })
    expect(report.notices).toEqual([])
  })

  it('has its time when there are 150,000 of them', () => {
    const folder = mkdtempSync(join(tmpdir(), 'flakemetry-discord-'))
    const executions = Array.from({ length: 150_000 }, () => passing)
    executions[0] = execution('sets up', 'pass', { startedAt: '2026-12-16T02:59:00Z' })
    executions.push(execution('cleans up', 'pass', { startedAt: '2026-12-16T03:09:59Z' }))
    const run = { ...(JSON.parse(BATCH) as object), executions }
    writeFileSync(join(folder, 'run.json'), JSON.stringify(run))

    const [file] = readSuiteFiles(['run.json'], folder, []).read.values()
    expect(file!.clock).toEqual({
      startedAt: Date.parse('2026-12-16T02:59:00Z'),
      finishedAt: Date.parse('2026-12-16T03:10:00Z'),
    })
  })
})

describe('the last attempt', () => {
  it('makes a test that failed and then passed flaky, and one that kept failing failed', () => {
    const content = batch(
      'failed',
      failing('adds'),
      execution('adds', 'flaky', { attempt: 2, retryOfIndex: 0 }),
      failing('pays'),
      failing('pays', 'still broken', { attempt: 2, retryOfIndex: 2 }),
    )
    const report = read({ 'run.json': content }, 'run.json')

    expect(report.suites[0]).toMatchObject({ passed: 0, failed: 1, flaky: 1 })
    expect(report.flaky.map(({ name }) => name)).toEqual(['cart › adds'])
    expect(report.failures.map(({ error }) => error)).toEqual(['still broken'])
  })

  it('is taken from the last try when WebdriverIO ran a spec file again', () => {
    const files = {
      'results-0-0.json': workerBatch(
        '0-0',
        'failed',
        failing('adds'),
        failing('pays'),
        failing('before all'),
      ),
      'results-0-0-retry1.json': workerBatch('0-0', 'passed', passing, execution('pays', 'pass')),
      'results-0-1.json': workerBatch('0-1', 'passed', execution('ships', 'pass')),
    }

    expect(read(files, '.').suites[0]).toMatchObject({ passed: 1, failed: 0, flaky: 3 })
  })

  it('keeps why a flaky test failed first', () => {
    const content = batch(
      'failed',
      failing('adds', '\n\u001b[31mTimeout of 5000ms\u001b[39m\n  at cart.ts'),
      failing('adds', 'cart 1 is not empty', { attempt: 2, retryOfIndex: 0 }),
      execution('adds', 'flaky', { attempt: 3, retryOfIndex: 0 }),
      execution('ships', 'fail'),
      execution('ships', 'flaky', { attempt: 2, retryOfIndex: 3 }),
    )

    expect(read({ 'run.json': content }, 'run.json').flaky).toEqual([
      { suite: 'Web', name: 'cart › adds', firstError: 'Timeout of 5000ms' },
      { suite: 'Web', name: 'cart › ships' },
    ])
  })

  it('keeps the first error of a failed test only when the last one is another', () => {
    const tries = (title: string, first: string, last: string, index: number) => [
      failing(title, first),
      failing(title, last, { attempt: 2, retryOfIndex: index }),
    ]
    const content = batch(
      'failed',
      ...tries('pays', 'answer was 503', 'order 17 already exists', 0),
      ...tries('ships', 'no answer after 5001 ms', 'no answer after 5004 ms', 2),
      execution('refunds', 'fail'),
      failing('refunds', 'boom', { attempt: 2, retryOfIndex: 4 }),
    )
    const { failures } = read({ 'run.json': content }, 'run.json')

    expect(failures).toEqual([
      {
        error: 'order 17 already exists',
        tests: [{ suite: 'Web', name: 'cart › pays', firstError: 'answer was 503' }],
      },
      { error: 'no answer after 5004 ms', tests: [{ suite: 'Web', name: 'cart › ships' }] },
      { error: 'boom', tests: [{ suite: 'Web', name: 'cart › refunds' }] },
    ])
  })

  it('names the parameters of a test', () => {
    const content = batch(
      'failed',
      failing('logs in', 'boom', { params: { browser: 'firefox' } }),
      failing('logs in', 'boom', { params: { variant: 'webkit' } }),
    )
    const [failure] = read({ 'run.json': content }, 'run.json').failures

    expect(failure?.tests.map(({ name }) => name)).toEqual([
      'cart › logs in · browser="firefox"',
      'cart › logs in · webkit',
    ])
  })

  it('does not let a pass in one browser hide a failure in another', () => {
    const files = {
      'chromium/run.json': batch('failed', failing('pays')),
      'firefox/run.json': batch('passed', execution('pays', 'pass')),
    }

    expect(read(files, '.').suites[0]).toMatchObject({ passed: 1, failed: 1, flaky: 0 })
  })
})

describe('a run that did not pass although no test failed', () => {
  const tries = [failing('adds'), execution('adds', 'flaky', { attempt: 2, retryOfIndex: 0 })]

  it('is reported, so a global timeout does not look like a good night', () => {
    const report = read({ 'run.json': batch('failed', passing) }, 'run.json')

    expect(report.suites[0]).toMatchObject({ passed: 1, failed: 0, failedWithoutTest: true })
    expect(needsAttention(report)).toBe(true)
  })

  it('is not read into a WebdriverIO batch, whose status counts failures a retry settled', () => {
    const files = { 'run-0-0.json': workerBatch('0-0', 'failed', ...tries) }
    expect(read(files, '.').suites[0]?.failedWithoutTest).toBe(false)
  })

  it.each(['run.json', 'results-1-4.json', 'results-2026-12-28.json'])(
    'is reported from %s, whatever its name looks like',
    (name) => {
      const files = { [name]: batch('failed', ...tries) }
      expect(read(files, '.').suites[0]).toMatchObject({ flaky: 1, failedWithoutTest: true })
    },
  )
})

describe('the files it picks', () => {
  const both = { 'out/run.json': BATCH, 'out/junit.xml': JUNIT }

  it.each(['out', 'out/*'])('reads one run once when %s holds it in two formats', (path) => {
    const report = read(both, path)

    expect(report.suites[0]).toMatchObject({ passed: 1, failed: 1, skipped: 1 })
    expect(report.notices).toEqual([
      `left out out/junit.xml: ${path} also holds files a Flakemetry reporter wrote`,
    ])
  })

  it('takes this folder off the paths in JUnit XML', () => {
    const folder = mkdtempSync(join(tmpdir(), 'flakemetry-paths-'))
    const file = join(folder, 'tests', 'cart.test.js')
    const xml = `<testsuite><testcase name="adds" file="${file}" classname="${file}" /></testsuite>`
    writeFileSync(join(folder, 'junit.xml'), xml)
    const { read: files } = readSuiteFiles(['junit.xml'], folder, [])
    const [result] = files.values()
    expect(result!.attempts.map(({ filePath }) => filePath)).toEqual(['tests/cart.test.js'])
  })

  it('reads every file that is named', () => {
    const report = read(both, 'out/run.json', 'out/junit.xml')

    expect(report.suites[0]).toMatchObject({ passed: 2, failed: 2, skipped: 2 })
  })

  it('ignores other JSON and XML in a folder, but not when it is named', () => {
    const files = { 'run.json': BATCH, 'package.json': '{}', 'coverage.xml': '<coverage/>' }

    expect(read(files, '.').suites[0]).toMatchObject({ failed: 1, unreadableFiles: 0 })
    expect(read(files, 'package.json').suites[0]?.unreadableFiles).toBe(1)
  })

  it.each([
    { what: 'a batch', name: 'cut.json', content: BATCH.slice(0, -20) },
    { what: 'a JUnit report', name: 'cut.xml', content: JUNIT.slice(0, -20) },
    { what: 'an empty file', name: 'empty.json', content: '' },
  ])('counts $what that was cut off as unreadable', ({ name, content }) => {
    const report = read({ 'run.json': batch('passed', passing), [name]: content }, '.')

    expect(report.suites[0]).toMatchObject({ passed: 1, unreadableFiles: 1 })
    expect(report.notices.join()).toContain(`could not read ${name}`)
    expect(needsAttention(report)).toBe(true)
  })

  it('notices a path with no results beside one that has them', () => {
    const report = read({ 'run.json': batch('passed', passing) }, 'run.json', 'gone.json')

    expect(report.suites[0]).toMatchObject({ passed: 1, emptyInputs: 1 })
    expect(report.notices).toEqual(['no results in gone.json'])
  })
})

describe('the error a group is named after', () => {
  it('is the first line of the scrubbed message, whatever the stack says', () => {
    const timeout = { message: 'Timeout\nCall log' }
    const content = batch(
      'failed',
      execution('adds', 'fail', { error: { ...timeout, stack: 'at a.ts' } }),
      execution('pays', 'fail', { error: { ...timeout, stack: 'at b.ts' } }),
      failing('ships', '\u001B[31mtoken fmk_0123456789\u001B[2mabcdef01\u001B[39m refused&#10;why'),
    )
    const report = read({ 'run.json': content }, 'run.json')

    expect(report.failures.map(({ error, tests }) => [error, tests.length])).toEqual([
      ['Timeout', 2],
      ['token [REDACTED_TOKEN] refused', 1],
    ])
  })

  it('scrubs the name of the test too', () => {
    const report = read({ 'run.json': batch('failed', failing('mails a@example.com')) }, '.')

    expect(report.failures[0]?.tests[0]?.name).toBe('cart › mails [REDACTED_EMAIL]')
  })
})
