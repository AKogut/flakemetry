import { assertConformantBatch, TestRunRecorder } from '@flakemetry/sdk'
import { describe, expect, it } from 'vitest'

import { type JestAggregatedResult, mapJestResults } from '../mapping'

const ROOT = '/repo'
const START = new Date('2026-07-16T10:00:00Z')

const results: JestAggregatedResult = {
  startTime: START.getTime(),
  testResults: [
    {
      testFilePath: '/repo/src/login.test.ts',
      testResults: [
        { title: 'logs in', ancestorTitles: ['auth'], status: 'passed', duration: 12 },
        {
          title: 'rejects bad password',
          ancestorTitles: ['auth'],
          status: 'failed',
          duration: 30,
          failureMessages: ['AssertionError: expected 200\n    at login:5'],
        },
        {
          title: 'flakes on retry',
          ancestorTitles: ['auth', 'edge'],
          status: 'passed',
          duration: 40,
          invocations: 2,
          retryReasons: [],
        },
        { title: 'is skipped', ancestorTitles: [], status: 'skipped' },
      ],
    },
  ],
}

const batchFrom = (input: JestAggregatedResult) => {
  const recorder = new TestRunRecorder({
    project: 'acme/web',
    commitSha: 'abc1234',
    branch: 'main',
    ciProvider: 'local',
    trigger: 'manual',
  })
  recorder.startRun(START)
  for (const test of mapJestResults(input, ROOT, START)) recorder.record(test)
  recorder.finishRun('failed', START)
  return recorder.toIngestBatch('jest-run-1')
}

describe('mapJestResults', () => {
  it('produces a conformant batch with relative paths and ancestor suites', () => {
    const batch = batchFrom(results)
    assertConformantBatch(batch)

    expect(batch.executions).toHaveLength(4)
    const byTitle = new Map(batch.executions.map((execution) => [execution.title, execution]))
    expect(byTitle.get('logs in')?.filePath).toBe('src/login.test.ts')
    expect(byTitle.get('logs in')?.suite).toBe('auth')
    expect(byTitle.get('flakes on retry')?.suite).toBe('auth > edge')
    expect(byTitle.get('is skipped')?.suite).toBe('')
  })

  it('maps statuses, treats a retried pass as flaky, and captures the failure', () => {
    const byTitle = new Map(
      batchFrom(results).executions.map((execution) => [execution.title, execution]),
    )
    expect(byTitle.get('logs in')?.status).toBe('pass')
    expect(byTitle.get('is skipped')?.status).toBe('skip')
    expect(byTitle.get('flakes on retry')?.status).toBe('flaky')
    const failed = byTitle.get('rejects bad password')
    expect(failed?.status).toBe('fail')
    expect(failed?.error?.message).toBe('AssertionError: expected 200')
  })

  const expectFailure = (message: string): string | undefined =>
    batchFrom({
      startTime: START.getTime(),
      testResults: [
        {
          testFilePath: '/repo/src/a.test.ts',
          testResults: [{ title: 't', status: 'failed', failureMessages: [message] }],
        },
      ],
    }).executions[0]?.error?.message

  it('keeps the expected and received values, not just the matcher header', () => {
    // Jest renders one string instead of a structured error, and its first line is the
    // same for every toBe in the project. Keeping only that line gave every assertion
    // failure an identical error signature, so clustering merged unrelated tests and RCA
    // saw a prompt with no values in it.
    const message = expectFailure(
      'Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: "ready"\nReceived: "pending"\n\n    at Object.<anonymous> (/repo/src/a.test.ts:3:20)',
    )

    expect(message).toContain('Expected: "ready"')
    expect(message).toContain('Received: "pending"')
    expect(message).not.toContain('at Object.<anonymous>')
  })

  it('separates two failures that share a matcher', () => {
    const first = expectFailure(
      'Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: "ready"\nReceived: "pending"\n\n    at a (/repo/a.ts:1:1)',
    )
    const second = expectFailure(
      'Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: 200\nReceived: 500\n\n    at b (/repo/b.ts:1:1)',
    )

    expect(first).not.toBe(second)
  })

  it('strips the colour codes jest renders into the message', () => {
    const message = expectFailure('[2mExpected:[22m [32m"ready"[39m\n    at a (/repo/a.ts:1:1)')

    expect(message).toBe('Expected: "ready"')
  })

  it('falls back rather than sending an empty message the contract would reject', () => {
    expect(expectFailure('    at a (/repo/a.ts:1:1)')).toBe('test failed')
  })
})

const stackOf = (message: string, position: string): string =>
  `Error: ${message}\n    at Object.<anonymous> (/repo/t/retries.test.js:${position})\n    at Promise.finally.completed (/repo/node_modules/jest-circus/build/jestAdapterInit.js:1834:28)`

const jest30 = {
  ancestorTitles: [],
  duration: 0,
  failing: false,
  failureDetails: [],
  failureMessages: [],
  invocations: 1,
  location: null,
  numPassingAsserts: 0,
  retryMessages: [],
  retryReasons: [],
  startAt: 1797497787283,
}

const jest28 = {
  ancestorTitles: [],
  duration: 0,
  failureDetails: [],
  failureMessages: [],
  invocations: 1,
  location: null,
  numPassingAsserts: 0,
  retryReasons: [],
}

describe.each([
  ['28', jest28],
  ['30', jest30],
])('retries in the results of Jest %s', (_version, emitted) => {
  const record = (testResults: JestAggregatedResult['testResults'][number]['testResults']) =>
    mapJestResults(
      { testResults: [{ testFilePath: '/repo/t/retries.test.js', testResults }] },
      ROOT,
      START,
    ).map(({ title, status, attempt, retryOfIndex, error }) => ({
      title,
      status,
      attempt,
      ...(retryOfIndex != null && { retryOfIndex }),
      error: error?.message ?? null,
    }))

  const steady = { ...emitted, title: 'no retry needed', status: 'passed' }
  const skipped = { ...emitted, title: 'skipped', status: 'pending', duration: null }
  const todo = { ...emitted, title: 'todo', status: 'todo', duration: null }

  it('reads a pass after plain jest.retryTimes as flaky, without an error Jest did not keep', () => {
    expect(
      record([
        { ...emitted, title: 'passes on retry', status: 'passed', invocations: 2 },
        {
          ...emitted,
          title: 'fails every time',
          status: 'failed',
          invocations: 3,
          failureMessages: [stackOf('always 3', '4:45')],
        },
        steady,
        skipped,
        todo,
      ]),
    ).toEqual([
      { title: 'passes on retry', status: 'flaky', attempt: 1, error: null },
      { title: 'fails every time', status: 'fail', attempt: 1, error: 'Error: always 3' },
      { title: 'no retry needed', status: 'pass', attempt: 1, error: null },
      { title: 'skipped', status: 'skip', attempt: 1, error: null },
      { title: 'todo', status: 'skip', attempt: 1, error: null },
    ])
  })

  it('records every failed try with its error when logErrorsBeforeRetry keeps them', () => {
    expect(
      record([
        {
          ...emitted,
          title: 'passes on the third try',
          status: 'passed',
          invocations: 3,
          retryReasons: [stackOf('first 1', '3:55'), stackOf('first 2', '3:55')],
        },
        {
          ...emitted,
          title: 'fails every time',
          status: 'failed',
          invocations: 3,
          failureMessages: [stackOf('always 3', '4:45')],
          retryReasons: [stackOf('always 1', '4:45'), stackOf('always 2', '4:45')],
        },
        steady,
      ]),
    ).toEqual([
      { title: 'passes on the third try', status: 'fail', attempt: 1, error: 'Error: first 1' },
      {
        title: 'passes on the third try',
        status: 'fail',
        attempt: 2,
        retryOfIndex: 0,
        error: 'Error: first 2',
      },
      {
        title: 'passes on the third try',
        status: 'flaky',
        attempt: 3,
        retryOfIndex: 0,
        error: null,
      },
      { title: 'fails every time', status: 'fail', attempt: 1, error: 'Error: always 1' },
      {
        title: 'fails every time',
        status: 'fail',
        attempt: 2,
        retryOfIndex: 3,
        error: 'Error: always 2',
      },
      {
        title: 'fails every time',
        status: 'fail',
        attempt: 3,
        retryOfIndex: 3,
        error: 'Error: always 3',
      },
      { title: 'no retry needed', status: 'pass', attempt: 1, error: null },
    ])
  })

  it('counts a try whose test and afterEach both failed once', () => {
    expect(
      record([
        {
          ...emitted,
          title: 'fails twice in one try',
          status: 'passed',
          invocations: 2,
          retryReasons: [stackOf('body', '4:45'), stackOf('after each', '9:2')],
        },
      ]),
    ).toEqual([
      { title: 'fails twice in one try', status: 'fail', attempt: 1, error: 'Error: body' },
      {
        title: 'fails twice in one try',
        status: 'flaky',
        attempt: 2,
        retryOfIndex: 0,
        error: null,
      },
    ])
  })
})

describe('retries of an entire describe block', () => {
  const block = { ...jest30, ancestorTitles: ['group'], invocations: 2, status: 'passed' }
  const statuses = (retryReasons: string[]) =>
    mapJestResults(
      {
        testResults: [
          {
            testFilePath: '/repo/t/block.test.js',
            testResults: [
              { ...block, title: 'always passes' },
              { ...block, title: 'fails once', retryReasons },
              { ...block, title: 'skipped', status: 'pending', duration: null },
              { ...jest30, title: 'outside', status: 'passed' },
            ],
          },
        ],
      },
      ROOT,
      START,
    ).map(({ title, status }) => `${title}: ${status}`)

  it('keeps a test that was only run again as a pass when Jest names the one that failed', () => {
    expect(statuses([stackOf('first 1', '5:52')])).toEqual([
      'always passes: pass',
      'fails once: fail',
      'fails once: flaky',
      'skipped: skip',
      'outside: pass',
    ])
  })

  it('reads every pass of the block as flaky when Jest does not say which test failed', () => {
    expect(statuses([])).toEqual([
      'always passes: flaky',
      'fails once: flaky',
      'skipped: skip',
      'outside: pass',
    ])
  })
})

describe('the time of a test', () => {
  const record = (startAt: number | null | undefined) =>
    mapJestResults(
      {
        testResults: [
          {
            testFilePath: '/repo/t/time.test.js',
            testResults: [
              {
                ...jest30,
                title: 'pays',
                status: 'passed',
                duration: 40,
                invocations: 2,
                retryReasons: [stackOf('first', '3:55')],
                startAt,
              },
            ],
          },
        ],
      },
      ROOT,
      START,
    ).map(({ startedAt, durationMs }) => [startedAt.getTime() - START.getTime(), durationMs])

  it('is the start of its last try, the only one Jest 30 measures', () => {
    expect(record(START.getTime() + 250)).toEqual([
      [250, 0],
      [250, 40],
    ])
  })

  it.each([undefined, null])('is the start of the run when Jest gives %s', (startAt) => {
    expect(record(startAt)).toEqual([
      [0, 0],
      [0, 40],
    ])
  })
})

describe('results of a runner that does not count its runs', () => {
  it('reads a pass from jest-jasmine2 as a pass', () => {
    const [test] = mapJestResults(
      {
        testResults: [
          {
            testFilePath: '/repo/t/none.test.js',
            testResults: [
              {
                title: 'no retry needed',
                ancestorTitles: [],
                status: 'passed',
                duration: 0,
                failureMessages: [],
              },
            ],
          },
        ],
      },
      ROOT,
      START,
    )
    expect(test?.status).toBe('pass')
  })
})
