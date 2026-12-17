import { otlpToIngestBatch, otlpTraceRequestSchema, type RunStatus } from '@flakemetry/contracts'
import { defaultResource } from '@opentelemetry/resources'
import { describe, expect, it } from 'vitest'

import {
  FAILED_TO_LOAD,
  type FailureOutsideTests,
  failuresOutsideTests,
  lastingFailures,
  OUTSIDE_THE_TESTS,
} from '../failures'
import { toOtlpBodies } from '../otlp'
import { type RecordedTest, TestRunRecorder } from '../recorder'
import { resolveRunContext } from '../runtime'

const NOW = new Date('2026-12-17T10:00:00Z')

const attempt = (overrides: Partial<RecordedTest> = {}): RecordedTest => ({
  filePath: 'cart.spec.ts',
  suite: 'cart',
  title: 'adds an item',
  status: 'pass',
  startedAt: NOW,
  durationMs: 10,
  ...overrides,
})

const greenOnRetry = [
  attempt({ status: 'fail', error: { message: 'too slow' } }),
  attempt({ status: 'flaky', attempt: 2, retryOfIndex: 0 }),
]

const overOtlp = (tests: readonly RecordedTest[], status: RunStatus): RunStatus => {
  const recorder = new TestRunRecorder(resolveRunContext({}))
  recorder.startRun(NOW)
  for (const test of tests) recorder.record(test)
  if (status !== 'running') recorder.finishRun(status, NOW)
  const batch = recorder.toIngestBatch('gh-9000001-1')
  const bodies = toOtlpBodies(batch, 'acme/web', defaultResource())
  const resourceSpans = bodies.flatMap(
    (body) =>
      (JSON.parse(Buffer.from(body).toString('utf8')) as { resourceSpans: unknown[] })
        .resourceSpans,
  )
  return otlpToIngestBatch(otlpTraceRequestSchema.parse({ resourceSpans })).run.status
}

describe('the status of a run sent over OTLP', () => {
  it('stays passed when a test failed first and passed on a retry', () => {
    expect(overOtlp(greenOnRetry, 'passed')).toBe('passed')
  })

  it('stays failed when every test passed', () => {
    expect(overOtlp([attempt()], 'failed')).toBe('failed')
  })

  it('comes from the tests when the run was never finished', () => {
    expect(overOtlp([attempt()], 'running')).toBe('passed')
    expect(overOtlp([attempt({ status: 'fail' })], 'running')).toBe('failed')
  })
})

describe('lastingFailures', () => {
  it('leaves out a failed attempt whose test passed later', () => {
    expect(lastingFailures(greenOnRetry)).toEqual([])
  })

  it('keeps the last attempt of a test that never passed', () => {
    const tests = [
      attempt({ status: 'fail' }),
      attempt({ status: 'fail', attempt: 2, retryOfIndex: 0 }),
      attempt({ title: 'pays' }),
    ]

    expect(lastingFailures(tests)).toEqual([tests[1]])
  })
})

describe('failuresOutsideTests', () => {
  const failure = (overrides: Partial<FailureOutsideTests> = {}): FailureOutsideTests => ({
    filePath: 'cart.spec.ts',
    title: FAILED_TO_LOAD,
    startedAt: NOW,
    error: { message: 'Cannot find module' },
    ...overrides,
  })

  it('names the file in the suite, so the server does not take two files for one that moved', () => {
    const suites = failuresOutsideTests([
      failure(),
      failure({ filePath: 'pay.spec.ts', suite: 'checkout > totals' }),
    ]).map(({ suite }) => suite)

    expect(suites).toEqual(['cart.spec.ts', 'pay.spec.ts > checkout > totals'])
  })

  it('records each as a failed execution with its error', () => {
    expect(failuresOutsideTests([failure()])).toEqual([
      {
        filePath: 'cart.spec.ts',
        suite: 'cart.spec.ts',
        title: '(failed to load)',
        status: 'fail',
        attempt: 1,
        retryOfIndex: null,
        startedAt: NOW,
        durationMs: 0,
        error: { message: 'Cannot find module' },
      },
    ])
  })

  it('records the same error of the same place once, and different ones apart', () => {
    const hook = failure({ title: OUTSIDE_THE_TESTS, suite: 'cart' })
    const other = failure({ title: OUTSIDE_THE_TESTS, error: { message: 'Timed out' } })

    expect(failuresOutsideTests([failure(), failure(), hook, other])).toHaveLength(3)
  })
})
