import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ingestRunBatchSchema } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import FlakemetryVitestReporter from '../index'
import type { VitestFile, VitestTask } from '../mapping'

interface Run {
  files?: VitestFile[]
  errors?: unknown[]
  reason?: string
  config?: { dangerouslyIgnoreUnhandledErrors?: boolean }
  hook?: 'onTestRunEnd' | 'onFinished'
}

const passing: VitestTask = { type: 'test', name: 'passes', result: { state: 'pass' } }

const fileOf = (tasks: VitestTask[], result?: VitestFile['result']): VitestFile => ({
  type: 'suite',
  name: 'cart.test.ts',
  filepath: '/repo/src/cart.test.ts',
  tasks,
  result,
})

const failedWith = (message: string) => ({
  state: 'fail',
  errors: [{ name: 'Error', message, stack: `Error: ${message}\n    at cart.test.ts:1:7` }],
})

const runWith = async ({
  files = [],
  errors = [],
  reason = 'passed',
  config = {},
  hook = 'onTestRunEnd',
}: Run) => {
  const outputFile = join(tmpdir(), `flakemetry-verdict-${process.hrtime.bigint()}.json`)
  const reporter = new FlakemetryVitestReporter({ outputFile })
  Object.assign(reporter as unknown as Record<string, unknown>, {
    env: { FLAKEMETRY_PROJECT: 'demo/web', FLAKEMETRY_COMMIT_SHA: 'abc1234' },
  })
  reporter.onInit({ config: { root: '/repo', ...config } })
  if (hook === 'onFinished') await reporter.onFinished(files, errors)
  else {
    await reporter.onTestRunEnd(
      files.map((task) => ({ task })),
      errors,
      reason,
    )
  }
  const batch = ingestRunBatchSchema.parse(JSON.parse(readFileSync(outputFile, 'utf8')))
  rmSync(outputFile, { force: true })
  return {
    status: batch.run.status,
    failures: batch.executions
      .filter(({ status }) => status === 'fail')
      .map(({ filePath, suite, title, error }) => [filePath, suite, title, error?.message]),
    executions: batch.executions.length,
  }
}

describe('the verdict Vitest gives', () => {
  it('is passed when a test passed on a retry, whose errors Vitest keeps', async () => {
    const retried: VitestTask = {
      type: 'test',
      name: 'passes',
      result: { state: 'pass', retryCount: 1, errors: [{ message: 'too slow' }] },
    }

    expect(await runWith({ files: [fileOf([retried])] })).toEqual({
      status: 'passed',
      failures: [['src/cart.test.ts', '', 'passes', 'too slow']],
      executions: 2,
    })
  })

  it('comes with the error of a file that did not load', async () => {
    const files = [fileOf([], failedWith('Cannot find module'))]

    expect(await runWith({ files, reason: 'failed' })).toEqual({
      status: 'failed',
      failures: [
        ['src/cart.test.ts', 'src/cart.test.ts', '(failed to load)', 'Cannot find module'],
      ],
      executions: 1,
    })
  })

  it('comes with the error of a failed teardown, under its suite', async () => {
    const suite: VitestTask = {
      type: 'suite',
      name: 'checkout',
      tasks: [passing],
      result: failedWith('the server is gone'),
    }

    expect(await runWith({ files: [fileOf([suite])], reason: 'failed' })).toEqual({
      status: 'failed',
      failures: [
        [
          'src/cart.test.ts',
          'src/cart.test.ts > checkout',
          '(error outside the tests)',
          'the server is gone',
        ],
      ],
      executions: 2,
    })
  })

  it('adds nothing for a suite that failed only because a test in it did', async () => {
    const failing: VitestTask = { type: 'test', name: 'fails', result: failedWith('expected 1') }
    const suite: VitestTask = {
      type: 'suite',
      name: 'checkout',
      tasks: [failing],
      result: { state: 'fail' },
    }

    const { failures } = await runWith({
      files: [fileOf([suite], { state: 'fail' })],
      reason: 'failed',
    })

    expect(failures).toEqual([['src/cart.test.ts', 'checkout', 'fails', 'expected 1']])
  })

  it.each(['onTestRunEnd', 'onFinished'] as const)(
    'is failed for an unhandled error that reaches %s, which Vitest itself calls passed',
    async (hook) => {
      const errors = [{ message: 'late', VITEST_TEST_PATH: '/repo/src/cart.test.ts' }]

      expect(await runWith({ files: [fileOf([passing])], errors, hook })).toEqual({
        status: 'failed',
        failures: [['src/cart.test.ts', 'src/cart.test.ts', '(error outside the tests)', 'late']],
        executions: 2,
      })
    },
  )

  it('keeps an unhandled error that belongs to no file', async () => {
    const { failures } = await runWith({ errors: [{ message: 'late' }] })

    expect(failures).toEqual([['unknown', 'unknown', '(error outside the tests)', 'late']])
  })

  it('stays passed when the config ignores unhandled errors', async () => {
    const run = await runWith({
      files: [fileOf([passing])],
      errors: [{ message: 'late' }],
      config: { dangerouslyIgnoreUnhandledErrors: true },
    })

    expect(run).toEqual({ status: 'passed', failures: [], executions: 1 })
  })

  it('is failed when Vitest says so and no test explains it', async () => {
    expect((await runWith({ reason: 'failed' })).status).toBe('failed')
  })
})
