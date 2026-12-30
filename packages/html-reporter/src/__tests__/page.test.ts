import { describe, expect, it } from 'vitest'

import { buildReport } from '../build-report'
import { belowHeadline } from '../page/error-text'
import { formatDuration, formatTick, tickStep } from '../page/format'
import { historyText, isNewProblem, whyNoResult } from '../page/history'
import { labelSides } from '../page/label-sides'
import { barAt, layOut, MAX_LANES } from '../page/run-map'
import { stepTree, visibleSteps } from '../page/steps'
import {
  EMPTY_VIEW,
  formatView,
  inChunks,
  listEntries,
  longestTest,
  parseView,
  searchTexts,
  selectTests,
  type View,
  whyEmpty,
  withoutFolded,
} from '../page/view'
import { execution, runOf, STARTED } from './samples'

const at = (ms: number): Date => new Date(STARTED.getTime() + ms)

const failing = (title: string, message: string, extra = {}) =>
  execution(title, 'fail', { error: { message }, ...extra })

const data = buildReport(
  runOf([
    execution('opens', 'pass', { durationMs: 900, filePath: 'tests/a.spec.ts' }),
    failing('alone', 'Error: no such user', { startedAt: at(100), durationMs: 50 }),
    failing('pays by card', 'Error: no network', { startedAt: at(200) }),
    failing('pays by link', 'Error: no network', { startedAt: at(1000) }),
    execution('later', 'skip', { durationMs: 0 }),
    execution('shaky', 'flaky', { startedAt: at(2000), durationMs: 400 }),
  ]),
)

const select = (view: Partial<View>): string[] =>
  selectTests(data, searchTexts(data), { ...EMPTY_VIEW, ...view }).map(
    (index) => data.tests[index]!.title,
  )

describe('the address of a view', () => {
  it('gives back the same view', () => {
    const view: View = {
      query: 'pays & "more" #1',
      outcomes: ['failed', 'flaky'],
      order: 'slowest',
      test: 'abc',
      tryNumber: 2,
    }
    expect(parseView(formatView(view))).toEqual(view)
    expect(formatView(EMPTY_VIEW)).toBe('#')
  })

  it('ignores what it does not know', () => {
    expect(parseView('#order=constructor&show=owned,failed&try=-1&test=')).toEqual({
      ...EMPTY_VIEW,
      outcomes: ['failed'],
    })
  })
})

describe('the list of tests', () => {
  it('has the problems first', () => {
    expect(select({})).toEqual(['alone', 'pays by card', 'pays by link', 'shaky', 'opens', 'later'])
  })

  it('finds every word in names, files and errors', () => {
    expect(select({ query: 'NETWORK card' })).toEqual(['pays by card'])
    expect(select({ query: 'a.spec' })).toEqual(['opens'])
    expect(select({ outcomes: ['flaky', 'skipped'] })).toEqual(['shaky', 'later'])
  })

  it('sorts by time', () => {
    expect(select({ order: 'slowest' }).slice(0, 2)).toEqual(['opens', 'shaky'])
  })

  it('puts tests that share an error together, above the ones that failed alone', () => {
    const entries = listEntries(data, selectTests(data, searchTexts(data), EMPTY_VIEW), 'problems')
    const heads = entries.flatMap((entry) => (entry.kind === 'head' ? [entry.title] : []))
    expect(heads).toEqual([
      'Error: no network',
      'Failed on their own',
      'Flaky',
      'Passed',
      'Skipped',
    ])
    const open = withoutFolded(entries, new Set(['passed', 'cause-1']))
    const rows = open.flatMap((entry) => (entry.kind === 'test' ? [entry.index] : []))
    expect(rows.map((index) => data.tests[index]!.title)).toEqual(['alone', 'shaky', 'later'])
  })

  const problemsOf = (tests: ReturnType<typeof execution>[], view: Partial<View> = {}) => {
    const built = buildReport(runOf(tests))
    const found = selectTests(built, searchTexts(built), { ...EMPTY_VIEW, ...view })
    return listEntries(built, found, 'problems').map((entry) =>
      entry.kind === 'head' ? [entry.title, entry.detail] : [entry.inGroup, entry.error],
    )
  }

  it('says that tests share an error only when it is the same one', () => {
    const network = failing('a', 'Error: no network')
    expect(problemsOf([network, failing('b', 'Error: no network')])).toEqual([
      ['Error: no network', '2 tests failed with this error'],
      [true, undefined],
      [true, undefined],
    ])
    const plan = failing('names the plan', "Error: expected 'free' to be 'pro'")
    const currency = failing('names the currency', "Error: expected 'usd' to be 'eur'")
    expect(problemsOf([plan, currency])).toEqual([
      ["Error: expected 'free' to be 'pro'", '2 tests failed with errors like this one'],
      [true, undefined],
      [true, "Error: expected 'usd' to be 'eur'"],
    ])
  })

  it('shows the own error of a test that the search left alone, and of a flaky one', () => {
    const plan = failing('names the plan', "Error: expected 'free' to be 'pro'")
    const currency = failing('names the currency', "Error: expected 'usd' to be 'eur'")
    const alone = [
      ['Failed', undefined],
      [false, "Error: expected 'usd' to be 'eur'"],
    ]
    expect(problemsOf([plan, currency], { query: 'currency' })).toEqual(alone)
    expect(problemsOf([plan, currency], { query: 'eur' })).toEqual(alone)

    const shaky = failing('is shaky', "Error: expected 'b' to be 'c'")
    const passed = execution('is shaky', 'flaky', { attempt: 2, retryOfIndex: 1 })
    expect(problemsOf([plan, shaky, passed]).at(-1)).toEqual([
      false,
      "Error: expected 'b' to be 'c'",
    ])
  })

  it('finds an error by all the words the list shows', () => {
    const message = "Error: failed\n\nLocator: getByTestId('total')"
    expect(problemsOf([failing('a', message)], { query: 'gettestid' })).toEqual([])
    expect(problemsOf([failing('a', message)], { query: 'getbytestid' })).toHaveLength(2)
  })

  it('says why it is empty', () => {
    expect(whyEmpty(data)).toBe('No test matches. Clear the search or a filter.')
    expect(whyEmpty(buildReport(runOf([])))).toBe('There are no tests in this report.')
  })

  it('has room for 200,000 tests', () => {
    const [test] = data.tests
    const tests = Array.from({ length: 200_000 }, (_, durationMs) => ({ ...test!, durationMs }))
    expect(longestTest({ ...data, tests })).toBe(199_999)
    const chunks = inChunks(tests, 120)
    expect(chunks.every(({ length }) => length <= 120)).toBe(true)
    expect(chunks.flat()).toEqual(tests)
  })
})

describe('the text of an error', () => {
  it('does not repeat the headline', () => {
    const headline = 'Error: expect(received).toEqual(expected)'
    const below = (message: string): string => belowHeadline({ headline, message })
    expect(below(headline)).toBe('')
    expect(below('Error:  expect(received).toEqual(expected)\r\n\r\n  a\r\n  b\n')).toBe('  a\n  b')
    expect(below(`${headline} and more`)).toBe(`${headline} and more`)
  })
})

describe('the map of a run', () => {
  it('puts tries that overlap on lanes of their own', () => {
    const map = layOut(data)
    expect(map.isMeasured).toBe(true)
    expect(map.lanes).toBe(2)
    expect(map.bars.map(({ test, lane }) => [data.tests[test]!.title, lane])).toEqual([
      ['opens', 0],
      ['alone', 1],
      ['pays by card', 1],
      ['pays by link', 0],
      ['shaky', 0],
    ])
  })

  it('has a limit of lanes', () => {
    const many = Array.from({ length: 40 }, (_, index) =>
      execution(`t${index}`, 'pass', { startedAt: at(index), durationMs: 5_000 }),
    )
    expect(layOut(buildReport(runOf(many))).lanes).toBe(MAX_LANES)
  })

  it('lines the tests up when the results have no times', () => {
    const map = layOut(
      buildReport([
        {
          tries: [
            {
              executions: [execution('a', 'pass'), execution('b', 'pass')].map((each) => ({
                ...each,
                startedAt: null,
              })),
            },
          ],
        },
      ]),
    )
    expect(map).toMatchObject({ isMeasured: false, lanes: 1, durationMs: 200 })
    expect(map.bars.map(({ startMs }) => startMs)).toEqual([0, 100])
  })

  it('finds the nearest try under the pointer', () => {
    const map = layOut(data)
    expect(barAt(map, 0, 850, 0)).toMatchObject({ test: 0 })
    expect(barAt(map, 0, 980, 50)).toMatchObject({ test: 3 })
    expect(barAt(map, 0, 5_000, 50)).toBeNull()
  })
})

describe('the steps of a try', () => {
  const span = (name: string, startMs: number, parent?: number, failed?: true) => ({
    name,
    kind: 'step' as const,
    startMs,
    durationMs: 1,
    ...(parent === undefined ? {} : { parent }),
    ...(failed ? { failed } : {}),
  })

  it('are a tree in the order of time that opens at the failure', () => {
    const roots = stepTree([
      span('second', 20),
      span('click', 25, 0, true),
      span('first', 0),
      span('goto', 5, 2),
    ])
    const open = visibleSteps(roots, ({ holdsFailure }) => holdsFailure)
    expect(open.map(({ span: { name }, depth }) => [name, depth])).toEqual([
      ['first', 0],
      ['second', 0],
      ['click', 1],
    ])
  })

  it('survive parents that go in a circle', () => {
    const roots = stepTree([span('a', 0, 1), span('b', 1, 0), span('c', 2, 1)])
    const names = visibleSteps(roots, () => true).map(({ span: { name } }) => name)
    expect(names.sort()).toEqual(['a', 'b', 'c'])
  })
})

describe('the words about the history', () => {
  const report = (now: ReturnType<typeof execution>, ...before: ReturnType<typeof execution>[]) => {
    const history = before.map((each, index) =>
      runOf([each], {
        startedAt: at(-86_400_000 * (index + 1)),
        commitSha: index === 0 ? 'abc1234def' : `abc${index}234fff`,
      }),
    )
    const built = buildReport(runOf([now]), { history })
    return { text: historyText(built, built.tests[0]!).join(' '), test: built.tests[0]! }
  }

  it('say nothing when no earlier run was given', () => {
    expect(report(execution('a', 'fail')).text).toBe('')
  })

  it('call a failure new only when every earlier result was a clean pass', () => {
    const fresh = report(execution('a', 'fail'), execution('a', 'pass'), execution('a', 'pass'))
    expect(fresh.text).toContain('New: it passed in all 2 earlier runs.')
    expect(isNewProblem(fresh.test)).toBe(true)

    const known = report(execution('a', 'fail'), execution('a', 'pass'), execution('a', 'fail'))
    expect(known.text).toContain('Failed in 1 of 2 earlier runs.')
    expect(known.text).toContain('The same error was there in 1 earlier run.')
    expect(isNewProblem(known.test)).toBe(false)
  })

  it('say when an earlier error was only like the one now', () => {
    const now = failing('a', "Error: expected 'usd' to be 'eur'")
    const other = failing('a', "Error: expected 'free' to be 'pro'")
    expect(report(now, other, now).text).toContain(
      'An error like this one was there in 2 earlier runs.',
    )
    expect(report(now, now, now).text).toContain('The same error was there in 2 earlier runs.')
    expect(report(now, failing('a', 'Error: no network')).text).toContain(
      'This error is new for it.',
    )
  })

  it('say that a test was skipped before', () => {
    const [now, skipped] = [execution('a', 'pass'), execution('a', 'skip')]
    expect(report(now, skipped, skipped, skipped).text).toBe('Skipped in all 3 earlier runs.')
    expect(report(now, skipped).text).toBe('Skipped in the 1 earlier run.')
    expect(report(now, execution('b', 'skip')).text).toBe(
      'Not in the 1 earlier run given to this report.',
    )
  })

  it('name a commit on which the test both passed and failed', () => {
    const { text } = report(execution('a', 'fail'), execution('a', 'pass'))
    expect(text).toContain('It both passed and failed on commit abc1234.')
    expect(report(execution('a', 'pass'), execution('a', 'pass')).text).not.toContain('commit')
  })
})

describe('the words about results that are not counted', () => {
  it('say why, for each reason', () => {
    const names = ['admin', 'guest'].map((user) => `logs in as ${user}@shop.com`)
    const run = names.map((name) => execution(name, 'pass'))
    const history = [runOf(run, { startedAt: at(-1000) })]
    const built = buildReport(runOf(run), { history })
    expect(historyText(built, built.tests[0]!)).toEqual([
      '1 earlier run not counted: another test has the same name when private data is hidden, and nothing says which result is its own.',
    ])
    expect(whyNoResult(built.tests[0]!, 0)).toBe('two tests with this name')

    const twoFiles = [...runOf(run.slice(0, 1)), ...runOf(run.slice(0, 1))]
    const files = buildReport(twoFiles, { history })
    expect(historyText(files, files.tests[0]!)[0]).toContain('this test is in more than one file')
    expect(whyNoResult(files.tests[0]!, 0)).toBe('in more than one file')
  })
})

describe('the labels of an axis', () => {
  const ticks = (step: number, count: number, width: number) =>
    Array.from({ length: count }, (_, index) => ({ x: index * step, width }))

  it('stay inside when the last tick is close to the end', () => {
    expect(labelSides(ticks(54, 7, 40), 358)).toEqual([...Array<string>(6).fill('after'), 'none'])
    expect(labelSides(ticks(110, 4, 40), 358)).toEqual(['after', 'after', 'after', 'before'])
  })

  it('never cover one another', () => {
    expect(labelSides(ticks(30, 5, 40), 400)).toEqual(['after', 'none', 'after', 'none', 'after'])
  })
})

describe('numbers', () => {
  it('are short', () => {
    expect([0, 999, 1000, 9_940, 59_400, 59_600, 3_725_000].map(formatDuration)).toEqual([
      '0 ms',
      '999 ms',
      '1.0 s',
      '9.9 s',
      '59 s',
      '1 min 0 s',
      '1 h 2 min',
    ])
  })

  it('are shorter still on an axis', () => {
    expect([0, 500, 15_000, 60_000, 75_000, 1_800_000, 3_600_000].map(formatTick)).toEqual([
      '0',
      '500 ms',
      '15 s',
      '1 min',
      '1 min 15 s',
      '30 min',
      '1 h',
    ])
  })

  it('leave room between the ticks', () => {
    expect(tickStep(1_000, 5)).toBe(200)
    expect(tickStep(50 * 60_000, 6)).toBe(600_000)
    expect(tickStep(10 * 3_600_000, 6)).toBe(6_000_000)
  })
})
