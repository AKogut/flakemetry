import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ingestRunBatchSchema } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import FlakemetryJestReporter from '../index'
import type { JestAggregatedResult, JestFileResult } from '../mapping'

const passing = { title: 'passes', ancestorTitles: ['cart'], status: 'passed' }

const fileOf = (overrides: Partial<JestFileResult> = {}): JestFileResult => ({
  testFilePath: '/repo/src/cart.test.js',
  testResults: [passing],
  ...overrides,
})

const runWith = async (results: Partial<JestAggregatedResult>) => {
  const outputFile = join(tmpdir(), `flakemetry-verdict-${process.hrtime.bigint()}.json`)
  const reporter = new FlakemetryJestReporter({ rootDir: '/repo' }, { outputFile })
  Object.assign(reporter as unknown as Record<string, unknown>, {
    env: { FLAKEMETRY_PROJECT: 'demo/web', FLAKEMETRY_COMMIT_SHA: 'abc1234' },
  })
  await reporter.onRunComplete(undefined, {
    testResults: [fileOf()],
    numFailedTests: 0,
    numRuntimeErrorTestSuites: 0,
    snapshot: { failure: false },
    ...results,
  })
  const batch = ingestRunBatchSchema.parse(JSON.parse(readFileSync(outputFile, 'utf8')))
  rmSync(outputFile, { force: true })
  return {
    status: batch.run.status,
    failures: batch.executions
      .filter(({ status }) => status === 'fail')
      .map(({ filePath, title, error }) => [filePath, title, error?.message]),
    executions: batch.executions.length,
  }
}

describe('the verdict Jest gives', () => {
  it('is passed when a test passed on a retry', async () => {
    const retried = { ...passing, invocations: 2, retryReasons: ['Error: too slow'] }

    expect(await runWith({ testResults: [fileOf({ testResults: [retried] })] })).toEqual({
      status: 'passed',
      failures: [['src/cart.test.js', 'passes', 'Error: too slow']],
      executions: 2,
    })
  })

  it('comes with the error of a file that did not load', async () => {
    const broken = fileOf({
      testResults: [],
      testExecError: {
        message: "Cannot find module './nope' from 'src/cart.test.js'",
        stack: "Error: Cannot find module './nope'\n    at Resolver.resolve (index.js:1:1)",
      },
    })

    expect(await runWith({ testResults: [broken], numRuntimeErrorTestSuites: 1 })).toEqual({
      status: 'failed',
      failures: [
        [
          'src/cart.test.js',
          '(failed to load)',
          "Cannot find module './nope' from 'src/cart.test.js'",
        ],
      ],
      executions: 1,
    })
  })

  it('comes with the error of a failed teardown, which Jest keeps only in the stack', async () => {
    const torn = fileOf({
      testExecError: {
        message: '',
        stack: 'Error: the server is gone\n    at Object.<anonymous> (/repo/src/cart.test.js:3:11)',
      },
    })

    expect(await runWith({ testResults: [torn], numRuntimeErrorTestSuites: 1 })).toEqual({
      status: 'failed',
      failures: [['src/cart.test.js', '(error outside the tests)', 'Error: the server is gone']],
      executions: 2,
    })
  })

  it('is failed for an obsolete snapshot, though every test passed', async () => {
    expect(await runWith({ snapshot: { failure: true } })).toEqual({
      status: 'failed',
      failures: [],
      executions: 1,
    })
  })
})
