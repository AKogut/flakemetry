import { describe, expect, it } from 'vitest'

import { type AllureResult, parseAllureResults } from '../allure'
import { junitToIngestBatch, runEndOf, runHasFailure } from '../junit'

const result = (overrides: Partial<AllureResult> = {}): AllureResult => ({
  name: 'TC-TASK-021 — Edit task title and save',
  fullName: 'src/tests/tasks/task-edit.spec.ts#Tasks — Edit.TC-TASK-021 — Edit task title and save',
  historyId: '607d42d2c06b361cc7ab26d1987648ea',
  status: 'passed',
  statusDetails: {},
  start: 1793703898645,
  stop: 1793703966803,
  labels: [
    { name: 'parentSuite', value: 'Tasks — Edit' },
    { name: 'package', value: 'src.tests.tasks.task-edit.spec.ts' },
    { name: 'framework', value: 'wdio' },
  ],
  parameters: [],
  ...overrides,
})

describe('parseAllureResults', () => {
  it('maps one passing result the way WebdriverIO writes it', () => {
    const run = parseAllureResults([result()])

    expect(run.startedAt).toBe(new Date(1793703898645).toISOString())
    expect(run.executions).toEqual([
      expect.objectContaining({
        filePath: 'src/tests/tasks/task-edit.spec.ts',
        suite: 'Tasks — Edit',
        title: 'TC-TASK-021 — Edit task title and save',
        status: 'pass',
        attempt: 1,
        retryOfIndex: null,
        durationMs: 68158,
      }),
    ])
  })

  it('records a test that failed and then passed as a flaky retry of the same test', () => {
    const run = parseAllureResults([
      result({ status: 'passed', start: 2000, stop: 2500, statusDetails: {} }),
      result({ status: 'failed', start: 1000, stop: 1500, statusDetails: { message: 'boom' } }),
    ])

    expect(run.executions.map((execution) => [execution.attempt, execution.status])).toEqual([
      [1, 'fail'],
      [2, 'flaky'],
    ])
    expect(run.executions[1]?.retryOfIndex).toBe(0)
    expect(run.executions[0]?.error?.message).toBe('boom')
  })

  it('does not call a run failed when a retry recovered the only failure', () => {
    const recovered = parseAllureResults([
      result({ status: 'failed', start: 1000 }),
      result({ status: 'passed', start: 2000 }),
    ])
    const stillFailing = parseAllureResults([
      result({ status: 'failed', start: 1000 }),
      result({ status: 'failed', start: 2000 }),
    ])

    expect(runHasFailure(recovered.executions)).toBe(false)
    expect(runHasFailure(stillFailing.executions)).toBe(true)
    const batch = junitToIngestBatch(recovered, {
      idempotencyKey: 'allure-run-1',
      resource: { ciProvider: 'local', commitSha: 'abc1234', branch: 'main', trigger: 'manual' },
    })
    expect(batch.run.status).toBe('passed')
  })

  it('points every retry at the first attempt of its own test', () => {
    const other = { historyId: 'other', name: 'other', fullName: 'other.spec.ts#s.other' }
    const run = parseAllureResults([
      result({ start: 1, status: 'failed' }),
      result({ ...other, start: 2 }),
      result({ start: 3, status: 'failed' }),
      result({ start: 4, status: 'passed' }),
    ])

    const retries = run.executions.filter((execution) => (execution.attempt ?? 1) > 1)
    expect(retries.map((retry) => retry.retryOfIndex)).toEqual([0, 0])
    expect(run.executions[run.executions.length - 1]?.title).toBe('other')
  })

  it('counts broken as failed and anything unknown as skipped', () => {
    const run = parseAllureResults([
      result({ historyId: 'a', status: 'broken' }),
      result({ historyId: 'b', status: 'skipped' }),
      result({ historyId: 'c', status: 'unknown' }),
    ])
    expect(run.executions.map((execution) => execution.status)).toEqual(['fail', 'skip', 'skip'])
  })

  describe('a test skipped because a hook failed', () => {
    const skippedByHook = {
      message: 'Test skipped due to failure in hook ""before all" hook: wrappedHook for "TC-1"',
      trace: 'invalid argument: WebDriverError',
    }

    it.each(['failed', 'broken'])('is skipped when Allure says %s', (status) => {
      const [execution] = parseAllureResults([
        result({ status, statusDetails: skippedByHook, start: 1, stop: 1 }),
      ]).executions

      expect(execution?.status).toBe('skip')
      expect(execution?.error).toBeNull()
    })

    it('does not turn the pass on the retried spec file into a flaky result', () => {
      const run = parseAllureResults([
        result({ status: 'broken', statusDetails: skippedByHook, start: 1 }),
        result({ status: 'passed', start: 2 }),
      ])

      expect(run.executions.map((execution) => [execution.attempt, execution.status])).toEqual([
        [1, 'skip'],
        [2, 'pass'],
      ])
      expect(runHasFailure(run.executions)).toBe(false)
    })

    it('still calls a real failure a failure, whatever else the message says', () => {
      const [execution] = parseAllureResults([
        result({
          status: 'failed',
          statusDetails: { message: 'expected "Test skipped due to failure in hook" to be gone' },
        }),
      ]).executions

      expect(execution?.status).toBe('fail')
    })
  })

  it('keeps hooks with an empty history id apart instead of calling one a retry of another', () => {
    const hook = (name: string, start: number): AllureResult => ({
      name,
      historyId: '',
      status: 'broken',
      statusDetails: {},
      start,
      stop: start + 30_000,
      labels: [],
    })

    const run = parseAllureResults([
      hook('"before all" hook for Tasks — Status filter', 1),
      hook('"before all" hook for Tasks — Priority filter', 2),
    ])

    expect(run.executions.map((execution) => [execution.title, execution.attempt])).toEqual([
      ['"before all" hook for Tasks — Status filter', 1],
      ['"before all" hook for Tasks — Priority filter', 1],
    ])
    expect(run.executions.every((execution) => execution.retryOfIndex === null)).toBe(true)
  })

  it('keeps parameters, leaving out the ones Allure marks as excluded', () => {
    const [execution] = parseAllureResults([
      result({
        parameters: [
          { name: 'browser', value: 'chrome' },
          { name: 'seed', value: '7', excluded: true },
        ],
      }),
    ]).executions
    expect(execution?.params).toEqual({ browser: 'chrome' })
  })

  it('derives a path from the package label when there is no full name', () => {
    const [execution] = parseAllureResults([result({ fullName: undefined })]).executions
    expect(execution?.filePath).toBe('src/tests/tasks/task-edit/spec/ts')
  })

  it('ends the run at the last stop of its tests, and adds up results from different months', () => {
    const startedAt = new Date('2026-03-01T10:00:00Z')
    const at = (seconds: number) => startedAt.getTime() + seconds * 1000
    const lasted = (...periods: [number, number][]) => {
      const results = periods.map(([from, to], index) =>
        result({ historyId: `test-${index}`, start: at(from), stop: at(to) }),
      )
      return runEndOf(parseAllureResults(results), startedAt).getTime() - startedAt.getTime()
    }

    expect(lasted([0, 60], [10, 30])).toBe(60_000)
    expect(lasted([0, 60], [5_000_000, 5_000_030])).toBe(90_000)
  })

  it.each([
    ['1970', 0],
    ['2090', Date.parse('2090-01-01T00:00:00Z')],
    ['no date at all', 1e20],
  ])('takes a time of %s for no time and keeps the duration', (_, start) => {
    const real = Date.parse('2026-03-01T10:00:00Z')
    const unreal = result({ historyId: 'unreal', start, stop: start + 1500 })

    const alone = parseAllureResults([unreal])
    expect(alone).toMatchObject({ startedAt: null, durationMs: null })
    expect(alone.executions[0]?.startedAt).toBeNull()

    const mixed = parseAllureResults([unreal, result({ start: real, stop: real + 4000 })])
    expect(mixed).toMatchObject({ startedAt: new Date(real).toISOString(), durationMs: 4000 })
    expect(mixed.executions.map(({ startedAt }) => startedAt).filter(Boolean)).toEqual([
      new Date(real).toISOString(),
    ])
  })

  it('keeps the duration of a test whose clock never had a date', () => {
    const [execution] = parseAllureResults([result({ start: 7000, stop: 8500 })]).executions
    expect(execution).toMatchObject({ startedAt: null, durationMs: 1500 })
  })

  it('ignores a result with no name rather than inventing a test', () => {
    expect(parseAllureResults([result({ name: undefined })]).executions).toEqual([])
  })
})
