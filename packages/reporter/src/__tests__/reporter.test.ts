import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ingestRunBatchSchema } from '@flakemetry/contracts'
import type { FullConfig, FullResult, Suite, TestCase, TestResult } from '@playwright/test/reporter'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import FlakemetryReporter from '../reporter'

const rootDir = '/repo'

const makeSuiteChain = (describeTitle: string): Suite => {
  const root = { type: 'root', title: '', parent: undefined } as unknown as Suite
  const file = { type: 'file', title: 'login.spec.ts', parent: root } as unknown as Suite
  return { type: 'describe', title: describeTitle, parent: file } as unknown as Suite
}

const makeTest = (id: string, title: string, describeTitle: string): TestCase =>
  ({
    id,
    title,
    location: { file: `${rootDir}/e2e/login.spec.ts`, line: 1, column: 1 },
    parent: makeSuiteChain(describeTitle),
  }) as unknown as TestCase

const makeResult = (
  status: TestResult['status'],
  retry: number,
  error?: TestResult['error'],
  attachments: TestResult['attachments'] = [],
): TestResult =>
  ({
    status,
    retry,
    duration: 1500,
    startTime: new Date('2026-07-16T10:00:00Z'),
    error,
    attachments,
  }) as unknown as TestResult

const drive = async (outputFile: string) => {
  const reporter = new FlakemetryReporter({ outputFile })
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite)

  const pass = makeTest('t1', 'logs in', 'auth')
  reporter.onTestEnd(pass, makeResult('passed', 0))

  const fail = makeTest('t2', 'rejects invalid', 'auth')
  reporter.onTestEnd(
    fail,
    makeResult(
      'failed',
      0,
      {
        message: 'expected true',
        stack: 'at login:5',
      } as TestResult['error'],
      [
        { name: 'screenshot', contentType: 'image/png', path: `${rootDir}/test-results/shot.png` },
        { name: 'stdout', contentType: 'text/plain', body: Buffer.from('x') },
      ] as unknown as TestResult['attachments'],
    ),
  )

  const flaky = makeTest('t3', 'completes payment', 'checkout')
  reporter.onTestEnd(
    flaky,
    makeResult('failed', 0, { message: 'race', stack: 'at pay:9' } as TestResult['error']),
  )
  reporter.onTestEnd(flaky, makeResult('passed', 1))

  await reporter.onEnd({ status: 'failed' } as FullResult)
}

const recordOneTest = async (outputFile: string, projects: string[], project: string) => {
  const reporter = new FlakemetryReporter({ outputFile })
  reporter.onBegin(
    { rootDir, projects: projects.map((name) => ({ name })) } as unknown as FullConfig,
    {} as Suite,
  )
  const test = makeTest('t1', 'logs in', 'auth')
  ;(test.parent as unknown as { project: () => { name: string } }).project = () => ({
    name: project,
  })
  reporter.onTestEnd(test, makeResult('passed', 0))
  await reporter.onEnd({ status: 'passed' } as FullResult)
  return ingestRunBatchSchema.parse(JSON.parse(readFileSync(outputFile, 'utf8'))).executions[0]
}

describe('FlakemetryReporter projects', () => {
  const output = () => join(tmpdir(), `flakemetry-projects-${process.hrtime.bigint()}.json`)

  it('records the project as the variant when the config has several', async () => {
    const execution = await recordOneTest(output(), ['chromium', 'webkit'], 'webkit')
    expect(execution?.params).toEqual({ variant: 'webkit' })
  })

  it('leaves a single-project config on its existing identity', async () => {
    const execution = await recordOneTest(output(), ['chromium'], 'chromium')
    expect(execution?.params).toBeUndefined()
  })
})

const expectingFailure = (id: string, title: string): TestCase =>
  ({ ...makeTest(id, title, 'known defects'), expectedStatus: 'failed' }) as unknown as TestCase

const recordExpectedFailures = async (outputFile: string) => {
  const reporter = new FlakemetryReporter({ outputFile })
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite)

  const known = expectingFailure('t1', 'sorts the products')
  reporter.onTestEnd(
    known,
    makeResult('failed', 0, { message: 'wrong order', stack: 'at sort:4' } as TestResult['error']),
  )

  const fixed = expectingFailure('t2', 'keeps the last name')
  reporter.onTestEnd(fixed, makeResult('passed', 0))
  reporter.onTestEnd(
    fixed,
    makeResult('failed', 1, { message: 'name lost', stack: 'at form:8' } as TestResult['error']),
  )

  await reporter.onEnd({ status: 'passed' } as FullResult)
  return ingestRunBatchSchema.parse(JSON.parse(readFileSync(outputFile, 'utf8')))
}

describe('FlakemetryReporter expected failures', () => {
  const output = () => join(tmpdir(), `flakemetry-expected-${process.hrtime.bigint()}.json`)

  it('records a failure that test.fail expected as a pass, without its error', async () => {
    const [known] = (await recordExpectedFailures(output())).executions

    expect(known?.status).toBe('pass')
    expect(known?.error).toBeUndefined()
  })

  it('records a pass that test.fail did not expect as a failure, and its retry as flaky', async () => {
    const [, unexpected, retry] = (await recordExpectedFailures(output())).executions

    expect(unexpected?.status).toBe('fail')
    expect(unexpected?.error?.message).toBe('Expected to fail, but passed.')
    expect(retry?.status).toBe('flaky')
    expect(retry?.retryOfIndex).toBe(1)
    expect(retry?.error).toBeUndefined()
  })
})

describe('FlakemetryReporter lifecycle', () => {
  beforeEach(() => {
    for (const key of [
      'GITHUB_ACTIONS',
      'GITHUB_SHA',
      'GITHUB_REF',
      'GITHUB_REF_NAME',
      'GITHUB_RUN_ID',
      'GITHUB_RUN_ATTEMPT',
      'GITHUB_EVENT_NAME',
      'FLAKEMETRY_ENDPOINT',
      'FLAKEMETRY_TOKEN',
      'FLAKEMETRY_IDEMPOTENCY_KEY',
    ]) {
      vi.stubEnv(key, '')
    }
    vi.stubEnv('FLAKEMETRY_PROJECT', 'acme/web')
    vi.stubEnv('FLAKEMETRY_COMMIT_SHA', 'deadbeef')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('produces a contract-valid batch from a full run', async () => {
    const outputFile = join(tmpdir(), `flakemetry-reporter-${process.hrtime.bigint()}.json`)
    await drive(outputFile)

    const raw = JSON.parse(readFileSync(outputFile, 'utf8'))
    const batch = ingestRunBatchSchema.parse(raw)

    expect(batch.resource.commitSha).toBe('deadbeef')
    expect(batch.resource.ciProvider).toBe('local')
    expect(batch.run.status).toBe('failed')
    expect(batch.executions).toHaveLength(4)
  })

  it('maps statuses and links the flaky retry to its first attempt', async () => {
    const outputFile = join(tmpdir(), `flakemetry-reporter-${process.hrtime.bigint()}.json`)
    await drive(outputFile)

    const batch = ingestRunBatchSchema.parse(JSON.parse(readFileSync(outputFile, 'utf8')))
    const [pass, fail, flakyFirst, flakyRetry] = batch.executions

    expect(pass?.status).toBe('pass')
    expect(fail?.status).toBe('fail')
    expect(fail?.error?.message).toBe('expected true')
    expect(flakyFirst?.status).toBe('fail')
    expect(flakyFirst?.attempt).toBe(1)
    expect(flakyRetry?.status).toBe('flaky')
    expect(flakyRetry?.attempt).toBe(2)
    expect(flakyRetry?.retryOfIndex).toBe(2)
    expect(batch.executions[1]?.suite).toBe('auth')
    expect(flakyRetry?.suite).toBe('checkout')
  })

  it('captures path-backed attachments as workspace-relative artifact refs', async () => {
    const outputFile = join(tmpdir(), `flakemetry-reporter-${process.hrtime.bigint()}.json`)
    await drive(outputFile)

    const batch = ingestRunBatchSchema.parse(JSON.parse(readFileSync(outputFile, 'utf8')))
    const fail = batch.executions[1]

    expect(fail?.artifacts).toEqual([
      { name: 'screenshot', contentType: 'image/png', path: 'test-results/shot.png' },
    ])
    expect(batch.executions[0]?.artifacts ?? []).toHaveLength(0)
  })
})

describe('events the reporter cannot read', () => {
  it('cost a line on stderr each, and the rest of the run is still written', async () => {
    const outputFile = join(tmpdir(), `flakemetry-reporter-${process.hrtime.bigint()}.json`)
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      const reporter = new FlakemetryReporter({ outputFile })
      reporter.onBegin({ rootDir } as FullConfig, {} as Suite)
      reporter.onTestEnd({} as TestCase, makeResult('passed', 0))
      reporter.onTestEnd(makeTest('t1', 'logs in', 'auth'), makeResult('passed', 0))
      await reporter.onEnd({ status: 'passed' } as FullResult)

      expect(stderr).toHaveBeenCalledOnce()
      expect(stderr.mock.calls[0]?.[0]).toMatch(
        /^flakemetry: an event was not recorded \([^\n]+\)\n$/,
      )
      expect(JSON.parse(readFileSync(outputFile, 'utf8'))).toMatchObject({
        executions: [{ title: 'logs in' }],
      })
    } finally {
      stderr.mockRestore()
    }
  })

  it('do not stop the run when the first and the last of them are unreadable', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      const broken = new FlakemetryReporter()
      expect(() => broken.onBegin(undefined as never, {} as Suite)).not.toThrow()
      const reporter = new FlakemetryReporter()
      reporter.onBegin({ rootDir } as FullConfig, {} as Suite)

      await expect(reporter.onEnd(undefined as never)).resolves.toBeUndefined()

      expect(stderr).toHaveBeenCalledTimes(2)
    } finally {
      stderr.mockRestore()
    }
  })
})
