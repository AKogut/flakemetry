import { describe, expect, it } from 'vitest'

import { buildReport, MAX_PAST_RUNS } from '../build-report'
import { summaryText } from '../render'
import { sourceTryOf } from '../run-source'
import { batchOf, execution, runOf, STARTED } from './samples'

const after = (ms: number): Date => new Date(STARTED.getTime() + ms)

const daysAgo = (days: number): Date => new Date(STARTED.getTime() - days * 86_400_000)

describe('the tests of a report', () => {
  it('joins the tries of a test and keeps the error of each', () => {
    const report = buildReport(
      runOf([
        execution('pays', 'fail', { error: { message: 'Error: no network' } }),
        execution('pays', 'fail', {
          attempt: 2,
          retryOfIndex: 0,
          startedAt: after(200),
          error: { message: 'Error: no button' },
        }),
        execution('pays', 'flaky', { attempt: 3, retryOfIndex: 0, startedAt: after(400) }),
        execution('adds', 'pass'),
      ]),
    )

    expect(report.counts).toEqual({ passed: 1, failed: 0, flaky: 1, skipped: 0 })
    expect(report.run.passed).toBe(true)
    const [pays] = report.tests
    expect(pays).toMatchObject({ outcome: 'flaky', durationMs: 300 })
    expect(pays!.tries.map(({ outcome, startMs }) => [outcome, startMs])).toEqual([
      ['failed', 0],
      ['failed', 200],
      ['passed', 400],
    ])
    expect(pays!.tries.map(({ error }) => error?.headline)).toEqual([
      'Error: no network',
      'Error: no button',
      undefined,
    ])
  })

  it('gives a test the same id in every run, and two equal tests ids of their own', () => {
    const run = runOf([execution('pays', 'pass'), execution('adds', 'pass')])
    const [pays, adds] = buildReport(run).tests
    expect(buildReport(run).tests[0]!.id).toBe(pays!.id)
    expect(adds!.id).not.toBe(pays!.id)

    const twice = buildReport([...run, ...run]).tests.map(({ id }) => id)
    expect(new Set(twice).size).toBe(4)
  })

  it('names the suite of a test only when there are several', () => {
    const [run] = runOf([execution('pays', 'pass')])
    expect(buildReport([{ ...run!, name: 'Web' }]).tests[0]!.source).toBeUndefined()
    const both = buildReport([
      { ...run!, name: 'Web' },
      { ...run!, name: 'API' },
    ])
    expect(both.tests.map(({ source }) => source)).toEqual(['Web', 'API'])
  })

  it('counts a failure as flaky when a later try of its file passed', () => {
    const report = buildReport([
      {
        tries: [
          sourceTryOf(batchOf([execution('pays', 'fail')])),
          sourceTryOf(batchOf([execution('adds', 'pass')])),
        ],
      },
    ])
    expect(report.counts).toMatchObject({ flaky: 1, failed: 0 })
  })

  it('says when the run did not pass though no test failed', () => {
    const batch = batchOf([execution('adds', 'pass')])
    batch.run.status = 'failed'
    const report = buildReport([{ tries: [sourceTryOf(batch)] }])
    expect(report.run).toMatchObject({ passed: false, failedOutsideTests: true })
  })

  it('does not call a run without tests passed', () => {
    expect(buildReport(runOf([])).run.passed).toBe(false)
  })

  it('leaves the time out when the results do not have it', () => {
    const report = buildReport([
      {
        tries: [
          { executions: [{ ...execution('adds', 'pass'), startedAt: null, durationMs: 1200 }] },
        ],
      },
    ])
    expect(report.run).toMatchObject({ durationMs: 1200, passed: true })
    expect(report.run.startedAt).toBeUndefined()
    expect(report.tests[0]!.tries[0]!.startMs).toBeUndefined()
  })
})

describe('the errors of a report', () => {
  const failure = (title: string, message: string) =>
    execution(title, 'fail', { error: { message } })

  it('puts tests with one error under one cause', () => {
    const { causes, tests } = buildReport(
      runOf([
        failure('a', 'Error: timeout after 500 ms'),
        failure('b', 'Error: timeout after 730 ms'),
        failure('c', 'Error: no such user'),
      ]),
    )
    expect(tests.map(({ cause }) => cause)).toEqual([0, 0, 1])
    expect(causes).toEqual(['Error: timeout after 500 ms', 'Error: no such user'])
  })

  it('tells failed assertions apart by what they looked at', () => {
    const message = (locator: string): string =>
      `Error: expect(locator).toBeVisible() failed\n\nLocator: ${locator}\nExpected: visible`
    const { causes } = buildReport(
      runOf([
        failure('a', message("getByTestId('total')")),
        failure('b', message("getByTestId('menu')")),
        failure('c', 'expect(received).toBe(expected)\n\nExpected: 3\nReceived: 4'),
      ]),
    )
    expect(causes).toEqual([
      "Error: expect(locator).toBeVisible() failed: getByTestId('total')",
      "Error: expect(locator).toBeVisible() failed: getByTestId('menu')",
      'expect(received).toBe(expected): expected 3, received 4',
    ])
  })

  it('removes secrets, home folders and colours from everything it shows', () => {
    const report = buildReport(
      runOf([
        execution('signs in with password=hunter2222', 'fail', {
          error: {
            message: '\u001b[31mError: token=abcdef123456\u001b[39m',
            stack: 'Error: x\n    at /home/andrii/app/a.ts:1:1',
          },
          spans: [
            {
              spanId: '1',
              name: 'GET /?api_key=abcdef123456',
              kind: 'http',
              status: 'error',
              startedAt: STARTED,
              durationMs: 5,
              error: { message: 'secret=abcdef123456' },
            },
          ],
        }),
      ]),
    )
    const text = JSON.stringify(report)
    for (const leak of ['hunter2222', 'abcdef123456', 'andrii', '\\u001b']) {
      expect(text).not.toContain(leak)
    }
  })

  it('cuts a huge error and says how much is missing', () => {
    const { tests } = buildReport(runOf([failure('a', `Error: ${'x '.repeat(20_000)}`)]))
    const { message } = tests[0]!.tries[0]!.error!
    expect(message.length).toBeLessThan(20_100)
    expect(message).toMatch(/\d+ more characters were left out$/)
  })

  it('keeps the frames of a stack without the message and the checkout', () => {
    const { tests } = buildReport(
      runOf([
        execution('a', 'fail', {
          error: {
            message: 'Error: boom',
            stack: 'Error: boom\n    at pay (/srv/ci/shop/tests/basket.spec.ts:3:1)',
          },
        }),
      ]),
    )
    expect(tests[0]!.tries[0]!.error!.stack).toBe('    at pay (tests/basket.spec.ts:3:1)')
  })

  const DIFF =
    'Error: not equal\n\n- Expected\n+ Received\n\n  Object {\n-   "a": 2,\n+   "a": 1,\n  }'
  const IN_ONE_LINE = 'Error: not equal - Expected + Received Object { - "a": 2, + "a": 1, }'
  const shown = (message: string, stack: string) =>
    buildReport(runOf([execution('a', 'fail', { error: { message, stack } })])).tests[0]!.tries[0]!
      .error

  it('gives the lines back to a message that a runner joined into one', () => {
    const frames = '    at pay (tests/basket.spec.ts:3:1)'
    const error = { headline: 'Error: not equal', message: DIFF, stack: frames }
    expect(shown(IN_ONE_LINE, `${DIFF}\n\n${frames}`)).toEqual(error)
    expect(shown(IN_ONE_LINE.slice(0, 40), `${DIFF}\n\n${frames}`)).toEqual(error)
    expect(shown(IN_ONE_LINE, DIFF)).toEqual({ headline: 'Error: not equal', message: DIFF })
  })

  it('keeps a message that the stack does not have', () => {
    const stack = 'java.lang.AssertionError: no\n  at a.b(C.java:1)'
    expect(shown('no', stack)).toEqual({ headline: 'no', message: 'no', stack })
    expect(shown('Error: a b', 'Error: a\nb\nand a long log')).toMatchObject({
      message: 'Error: a b',
      stack: 'Error: a\nb\nand a long log',
    })
  })
})

describe('the steps of a try', () => {
  const span = (spanId: string, parentSpanId?: string) => ({
    spanId,
    parentSpanId,
    name: `step ${spanId}`,
    kind: 'step' as const,
    status: 'ok' as const,
    startedAt: after(10),
    durationMs: 5,
  })

  it('points at the parent by position, and never at itself or at nothing', () => {
    const { tests } = buildReport(
      runOf([
        execution('a', 'pass', {
          spans: [span('1'), span('2', '1'), span('3', '9'), span('4', '4')],
        }),
      ]),
    )
    expect(tests[0]!.tries[0]!.spans!.map(({ parent }) => parent)).toEqual([
      undefined,
      0,
      undefined,
      undefined,
    ])
  })

  it('drops the steps of passed tests first when there are too many', () => {
    const spans = Array.from({ length: 500 }, (_, index) => span(String(index)))
    const passed = Array.from({ length: 130 }, (_, index) =>
      execution(`p${index}`, 'pass', { spans }),
    )
    const { tests } = buildReport(runOf([...passed, execution('failed', 'fail', { spans })]))
    expect(tests.at(-1)!.tries[0]!.spans).toHaveLength(500)
    const left = tests.filter(({ tries }) => tries[0]!.spansLeftOut)
    expect(left).toHaveLength(11)
    expect(left[0]!.tries[0]).toMatchObject({ spansLeftOut: 500 })
  })
})

describe('the history of a test', () => {
  const past = (days: number, ...executions: ReturnType<typeof execution>[]) =>
    runOf(executions, { startedAt: daysAgo(days) })

  it('lists earlier results from the oldest, with the errors they had', () => {
    const report = buildReport(runOf([execution('pays', 'fail')]), {
      history: [
        past(1, execution('pays', 'fail'), execution('gone', 'pass')),
        past(3, execution('pays', 'pass')),
        past(2, execution('other', 'pass')),
      ],
    })
    expect(report.pastRuns.map(({ failed }) => failed)).toEqual([false, false, true])
    const [pays] = report.tests
    expect(pays!.past).toEqual([
      { run: 0, outcome: 'passed', durationMs: 100 },
      { run: 2, outcome: 'failed', durationMs: 100, error: 0 },
    ])
    expect(pays!.sameErrorBefore).toBe(1)
    expect(report.pastErrors).toEqual(['Error: boom'])
  })

  it('knows a test whose path has the other slashes', () => {
    const onWindows = execution('pays', 'fail', { filePath: 'tests\\basket.spec.ts' })
    const { tests } = buildReport(runOf([execution('pays', 'pass')]), {
      history: [past(1, onWindows)],
    })
    expect(tests[0]!.past).toMatchObject([{ outcome: 'failed' }])
  })

  it('keeps the newest runs when there are too many', () => {
    const history = Array.from({ length: MAX_PAST_RUNS + 5 }, (_, index) =>
      past(index + 1, execution('pays', 'pass')),
    )
    const { pastRuns } = buildReport(runOf([execution('pays', 'pass')]), { history })
    expect(pastRuns).toHaveLength(MAX_PAST_RUNS)
    expect(pastRuns.at(-1)!.startedAt).toBe(daysAgo(1).toISOString())
  })
})

describe('tests whose names differ in private data only', () => {
  const admin = 'logs in as admin@shop.com'
  const guest = 'logs in as guest@shop.com'
  const past = (days: number, ...executions: ReturnType<typeof execution>[]) =>
    runOf(executions, { startedAt: daysAgo(days) })

  it('do not get the results of one another', () => {
    const report = buildReport(
      runOf([execution(admin, 'pass'), execution(guest, 'fail'), execution('pays', 'pass')]),
      {
        history: [
          past(3, execution(guest, 'fail'), execution(admin, 'pass'), execution('pays', 'pass')),
          past(2, execution(guest, 'fail')),
          past(1, execution('pays', 'pass')),
        ],
      },
    )
    const [first, second, pays] = report.tests
    for (const test of [first!, second!]) {
      expect(test.past).toBeUndefined()
      expect(test.sameNameRuns).toEqual([0, 1])
      expect(test.sameErrorBefore).toBeUndefined()
    }
    expect(pays!.past).toHaveLength(2)
    expect(pays!.sameNameRuns).toBeUndefined()
    expect(JSON.stringify(report)).not.toContain('shop.com')
  })

  it('are told apart by the earlier run too', () => {
    const { tests } = buildReport(runOf([execution(admin, 'pass')]), {
      history: [
        past(2, execution(guest, 'fail'), execution(admin, 'pass')),
        past(1, execution(admin, 'pass')),
      ],
    })
    expect(tests[0]!.sameNameRuns).toEqual([0])
    expect(tests[0]!.past).toMatchObject([{ run: 1, outcome: 'passed' }])
  })
})

describe('the links of a report', () => {
  it('keeps web addresses only', () => {
    const { links } = buildReport(runOf([]), {
      links: [
        { label: 'CI', url: 'https://ci.test/1' },
        { label: 'bad', url: 'javascript:alert(1)' },
      ],
    })
    expect(links).toEqual([{ label: 'CI', url: 'https://ci.test/1' }])
  })
})

describe('what the results do not say', () => {
  const file = (name: string | undefined, title: string, status: 'pass' | 'fail') => ({
    ...(name === undefined ? {} : { name }),
    tries: [sourceTryOf(batchOf([execution(title, status)]))],
  })
  const earlier = (name: string | undefined, status: 'pass' | 'fail') => ({
    ...(name === undefined ? {} : { name }),
    tries: [sourceTryOf(batchOf([execution('login', status)], { startedAt: daysAgo(1) }))],
  })
  const now = [file('Chrome', 'login', 'pass'), file('Firefox', 'login', 'fail')]

  it('does not give the results of one suite to another', () => {
    const unnamed = buildReport(now, {
      history: [[earlier(undefined, 'pass'), earlier(undefined, 'fail')]],
    })
    for (const test of unnamed.tests) {
      expect(test.past).toBeUndefined()
      expect(test.unclearRuns).toEqual([0])
    }

    const named = buildReport(now, {
      history: [[earlier('Chrome', 'pass'), earlier('Firefox', 'fail')]],
    })
    expect(named.tests.map(({ past }) => past!.map(({ outcome }) => outcome))).toEqual([
      ['passed'],
      ['failed'],
    ])
  })

  it('does not trust the name of a suite that has the test twice', () => {
    const twice = [file('Android', 'login', 'pass'), file('Android', 'login', 'fail')]
    const { tests } = buildReport(twice, { history: [[earlier('Android', 'fail')]] })
    expect(tests.map(({ past, unclearRuns }) => [past, unclearRuns])).toEqual([
      [undefined, [0]],
      [undefined, [0]],
    ])
  })

  it('marks a test whose format keeps one try', () => {
    const { tests } = buildReport([
      { tries: [{ executions: [execution('a', 'pass')] }] },
      { tries: [sourceTryOf(batchOf([execution('b', 'pass')]))] },
    ])
    expect(tests.map(({ otherTriesUnknown }) => otherTriesUnknown)).toEqual([true, undefined])
  })

  it('does not pass a run with missing results', () => {
    const report = buildReport(runOf([execution('a', 'pass')]), { missingInputs: 1 })
    expect(report.run).toMatchObject({ passed: false, missingInputs: 1 })
    expect(summaryText(report)).toBe('some results are missing, 1 passed')
  })
})

describe('an error in the history', () => {
  const failed = (title: string, message: string, extra = {}) =>
    execution(title, 'fail', { error: { message }, ...extra })

  it('is known when any try of an earlier run had it', () => {
    const { tests } = buildReport(runOf([failed('a', 'Error: timeout')]), {
      history: [
        runOf(
          [
            failed('a', 'Error: timeout'),
            failed('a', 'Error: refused', { attempt: 2, retryOfIndex: 0 }),
            execution('a', 'flaky', { attempt: 3, retryOfIndex: 0 }),
          ],
          { startedAt: daysAgo(1) },
        ),
      ],
    })
    expect(tests[0]!.sameErrorBefore).toBe(1)
  })

  it('is written as this test had it', () => {
    const history = [
      runOf(
        [
          failed('plan', "Error: expected 'free' to be 'pro'"),
          failed('currency', "Error: expected 'usd' to be 'eur'"),
        ],
        { startedAt: daysAgo(1) },
      ),
    ]
    const now = runOf([failed('currency', "Error: expected 'usd' to be 'uah'")])
    const { tests, pastErrors } = buildReport(now, { history })
    expect(pastErrors[tests[0]!.past![0]!.error!]).toBe("Error: expected 'usd' to be 'eur'")
    expect(tests[0]).toMatchObject({ similarErrorBefore: 1 })
    expect(tests[0]!.sameErrorBefore).toBeUndefined()
  })
})
