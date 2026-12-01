import { MAX_SPANS_PER_EXECUTION } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import { WdioCollector, type WdioHook, type WdioTest } from '../collector'

const ROOT = '/repo'
const SPEC = '/repo/test/specs/login.e2e.ts'

const clock = () => {
  let now = 1_000
  return { now: () => now, tick: (ms: number) => (now += ms) }
}

const makeTest = (uid: string, title: string, extra: Partial<WdioTest> = {}): WdioTest => ({
  uid,
  title,
  start: new Date(1_000),
  duration: 25,
  ...extra,
})

const hook = (uid: string, title: string, extra: Partial<WdioHook> = {}): WdioHook => ({
  uid,
  title,
  start: new Date(1_000),
  duration: 3,
  ...extra,
})

const inSuite = (collector: WdioCollector, title = 'login', uid = 'suite-0-0') => {
  collector.setSpecs([`file://${SPEC}`])
  collector.suiteStart({ uid, title, file: SPEC })
  return uid
}

describe('one execution per attempt', () => {
  it('records a pass, a failure and a skipped test with their suite and file', () => {
    const collector = new WdioCollector()
    const suite = inSuite(collector)
    collector.testStart(makeTest('test-00-0', 'signs in'))
    collector.testPass(makeTest('test-00-0', 'signs in'))
    collector.testEnd(makeTest('test-00-0', 'signs in'))
    collector.testStart(makeTest('test-00-1', 'rejects a bad password'))
    collector.testFail(
      makeTest('test-00-1', 'rejects a bad password', {
        error: { name: 'Error', message: 'boom', stack: 'Error: boom\n    at spec.ts:1:1' },
      }),
    )
    collector.testEnd(makeTest('test-00-1', 'rejects a bad password'))
    collector.testSkip(makeTest('test-00-2', 'is not ready'))
    collector.testEnd(makeTest('test-00-2', 'is not ready'))
    collector.suiteEnd({ uid: suite, title: 'login' })

    const recorded = collector.finish({ rootDir: ROOT })
    expect(recorded.map((entry) => [entry.title, entry.status, entry.attempt])).toEqual([
      ['signs in', 'pass', 1],
      ['rejects a bad password', 'fail', 1],
      ['is not ready', 'skip', 1],
    ])
    expect(recorded[0]).toMatchObject({
      filePath: 'test/specs/login.e2e.ts',
      suite: 'login',
      durationMs: 25,
      error: null,
    })
    expect(recorded[1]?.error).toEqual({
      type: 'Error',
      message: 'boom',
      stack: 'Error: boom\n    at spec.ts:1:1',
    })
  })

  it('nests suites with the same separator as the other reporters', () => {
    const collector = new WdioCollector()
    inSuite(collector, 'checkout', 'suite-0-0')
    collector.suiteStart({ uid: 'suite-1-0', title: 'with a coupon', file: SPEC })
    collector.testStart(makeTest('test-10-0', 'applies the discount'))
    collector.testPass(makeTest('test-10-0', 'applies the discount'))
    collector.testEnd(makeTest('test-10-0', 'applies the discount'))

    expect(collector.finish({ rootDir: ROOT })[0]?.suite).toBe('checkout > with a coupon')
  })

  it('gives every execution the variant it is handed', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.testStart(makeTest('test-00-0', 'signs in'))
    collector.testPass(makeTest('test-00-0', 'signs in'))
    collector.testEnd(makeTest('test-00-0', 'signs in'))

    expect(collector.finish({ rootDir: ROOT, variant: 'Android Pixel 8' })[0]?.variant).toBe(
      'Android Pixel 8',
    )
  })
})

describe('mocha retries', () => {
  const retried = (secondOutcome: 'pass' | 'fail') => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.testStart(makeTest('test-00-0', 'loads the dashboard'))
    collector.testRetry(
      makeTest('test-00-0', 'loads the dashboard', { error: { message: 'first attempt' } }),
    )
    collector.testStart(makeTest('test-00-1', 'loads the dashboard'))
    if (secondOutcome === 'pass') collector.testPass(makeTest('test-00-1', 'loads the dashboard'))
    else
      collector.testFail(
        makeTest('test-00-1', 'loads the dashboard', { error: { message: 'second attempt' } }),
      )
    collector.testEnd(makeTest('test-00-1', 'loads the dashboard'))
    return collector.finish({ rootDir: ROOT })
  }

  it('records a pass after a failed attempt as flaky, linked to the first attempt', () => {
    expect(
      retried('pass').map((entry) => ({
        status: entry.status,
        attempt: entry.attempt,
        retryOfIndex: entry.retryOfIndex,
        error: entry.error?.message ?? null,
      })),
    ).toEqual([
      { status: 'fail', attempt: 1, retryOfIndex: null, error: 'first attempt' },
      { status: 'flaky', attempt: 2, retryOfIndex: 0, error: null },
    ])
  })

  it('records every failed attempt when the retry fails too', () => {
    expect(retried('fail').map((entry) => [entry.status, entry.attempt])).toEqual([
      ['fail', 1],
      ['fail', 2],
    ])
  })

  it('does not call a test with the same title in another suite a retry', () => {
    const collector = new WdioCollector()
    inSuite(collector, 'first', 'suite-0-0')
    collector.testStart(makeTest('test-00-0', 'works'))
    collector.testRetry(makeTest('test-00-0', 'works', { error: { message: 'x' } }))
    collector.suiteEnd({ uid: 'suite-0-0', title: 'first' })
    collector.suiteStart({ uid: 'suite-0-1', title: 'second', file: SPEC })
    collector.testStart(makeTest('test-01-0', 'works'))
    collector.testPass(makeTest('test-01-0', 'works'))
    collector.testEnd(makeTest('test-01-0', 'works'))

    expect(collector.finish({ rootDir: ROOT }).at(-1)).toMatchObject({
      suite: 'second',
      status: 'pass',
      attempt: 1,
    })
  })
})

describe('a test that never ran because a hook failed', () => {
  it('records the hook as the failure and the test it stopped as skipped (WebdriverIO 9)', () => {
    const collector = new WdioCollector()
    const suite = inSuite(collector, 'before each fails')
    collector.testStart(makeTest('test-02-0', 'c'))
    collector.hookStart(hook('hook-02-0', '"before each" hook for before each fails'))
    collector.hookEnd(
      hook('hook-02-0', '"before each" hook for before each fails', {
        error: { message: 'before each boom' },
        state: 'failed',
      }),
    )
    collector.suiteEnd({ uid: suite, title: 'before each fails' })

    expect(
      collector.finish({ rootDir: ROOT }).map((entry) => [entry.title, entry.status, entry.error]),
    ).toEqual([
      [
        '"before each" hook for before each fails',
        'fail',
        { type: null, message: 'before each boom', stack: null },
      ],
      ['c', 'skip', null],
    ])
  })

  it.each([
    'Test skipped due to failure in hook ""before all" hook for "a"": before all boom',
    'Not run because a beforeAll function failed. The beforeAll failure will be reported on the suite that caused it.',
  ])('reads "%s" as skipped, not failed', (message) => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.testStart(makeTest('test-01-0', 'a'))
    collector.testFail(makeTest('test-01-0', 'a', { error: { message } }))
    collector.testEnd(makeTest('test-01-0', 'a'))

    expect(collector.finish({ rootDir: ROOT })[0]).toMatchObject({ status: 'skip', error: null })
  })

  it('still calls a real failure a failure, whatever else the message says', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.testStart(makeTest('test-00-0', 'a'))
    collector.testFail(
      makeTest('test-00-0', 'a', {
        error: { message: 'expected "Test skipped due to failure in hook" to be gone' },
      }),
    )
    collector.testEnd(makeTest('test-00-0', 'a'))

    expect(collector.finish({ rootDir: ROOT })[0]?.status).toBe('fail')
  })

  it('keeps one execution when WebdriverIO 10.0 starts the stopped test again', () => {
    const collector = new WdioCollector()
    const suite = inSuite(collector, 'before each fails')
    collector.testStart(makeTest('test-02-0', 'c'))
    collector.hookStart(hook('hook-02-0', '"before each" hook for before each fails'))
    collector.hookEnd(
      hook('hook-02-0', '"before each" hook for before each fails', {
        error: { message: 'boom' },
      }),
    )
    collector.testStart(makeTest('test-02-1', 'c'))
    collector.testFail(
      makeTest('test-02-1', 'c', {
        error: { message: 'Test skipped due to failure in hook "x": boom' },
      }),
    )
    collector.testEnd(makeTest('test-02-1', 'c'))
    collector.suiteEnd({ uid: suite, title: 'before each fails' })

    expect(collector.finish({ rootDir: ROOT }).map((entry) => [entry.title, entry.status])).toEqual(
      [
        ['"before each" hook for before each fails', 'fail'],
        ['c', 'skip'],
      ],
    )
  })

  it('records a failing before all hook that no test reached', () => {
    const collector = new WdioCollector()
    inSuite(collector, 'before all fails')
    collector.hookStart(hook('hook-01-0', '"before all" hook for before all fails'))
    collector.hookEnd(
      hook('hook-01-0', '"before all" hook for before all fails', {
        errors: [{ message: 'before all boom' }],
      }),
    )

    expect(collector.finish({ rootDir: ROOT })[0]).toMatchObject({
      suite: 'before all fails',
      title: '"before all" hook for before all fails',
      status: 'fail',
      error: { message: 'before all boom' },
    })
  })

  it('leaves out a hook whose error a test or a retry already carries', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.hookStart(hook('hook-0', 'each'))
    collector.hookEnd(hook('hook-0', 'each', { error: { message: 'x' }, failedTestUid: 't-1' }))
    collector.hookStart(hook('hook-1', 'each'))
    collector.hookEnd(hook('hook-1', 'each', { error: { message: 'x' }, retried: true }))

    expect(collector.finish({ rootDir: ROOT })).toEqual([])
  })

  it('leaves out a hook that passed outside any test', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.hookStart(hook('hook-0', '"before all" hook'))
    collector.hookEnd(hook('hook-0', '"before all" hook'))

    expect(collector.finish({ rootDir: ROOT })).toEqual([])
  })
})

describe('commands as spans', () => {
  it('times each command and nests the polling of an assertion under it', () => {
    const time = clock()
    const collector = new WdioCollector(time.now)
    inSuite(collector)
    collector.testStart(makeTest('test-00-0', 'signs in'))
    collector.beforeCommand({
      command: 'navigateTo',
      method: 'POST',
      endpoint: '/session/:sessionId/url',
    })
    time.tick(30)
    collector.afterCommand({
      command: 'navigateTo',
      method: 'POST',
      endpoint: '/session/:sessionId/url',
      result: { value: null },
    })
    collector.beforeAssertion({ matcherName: 'toHaveText' })
    collector.beforeCommand({ command: 'getElementText', endpoint: '/e/1/text' })
    time.tick(5)
    collector.afterCommand({
      command: 'getElementText',
      endpoint: '/e/1/text',
      result: { value: 'x' },
    })
    time.tick(1)
    collector.afterAssertion({ matcherName: 'toHaveText', result: { pass: true } })
    collector.testPass(makeTest('test-00-0', 'signs in'))
    collector.testEnd(makeTest('test-00-0', 'signs in'))

    const [recorded] = collector.finish({ rootDir: ROOT })
    expect(recorded?.steps).toEqual([
      {
        name: 'navigateTo',
        kind: 'browser',
        startedAt: new Date(1_000),
        durationMs: 30,
        status: 'ok',
        error: null,
        attributes: {
          'wdio.command': 'navigateTo',
          'http.request.method': 'POST',
          'url.path': '/session/:sessionId/url',
        },
      },
      {
        name: 'expect.toHaveText',
        kind: 'step',
        startedAt: new Date(1_030),
        durationMs: 6,
        status: 'unset',
        attributes: { 'wdio.assertion.pass': true },
        children: [
          expect.objectContaining({ name: 'getElementText', durationMs: 5, status: 'ok' }),
        ],
      },
    ])
  })

  it('marks a command the driver answered with an error', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.testStart(makeTest('test-00-0', 'a'))
    collector.beforeCommand({ command: 'getElementText', endpoint: '/e/x/text' })
    collector.afterCommand({
      command: 'getElementText',
      endpoint: '/e/x/text',
      result: {
        value: {
          error: 'no such element',
          message:
            'no such element: the element id string is malformed\n  (Session info: chrome=158)',
        },
      },
    })
    collector.beforeCommand({ command: 'elementClick', endpoint: '/e/y/click' })
    collector.afterCommand({
      command: 'elementClick',
      endpoint: '/e/y/click',
      result: { error: new TypeError('socket hang up') },
    })
    collector.testEnd(makeTest('test-00-0', 'a'))

    expect(
      collector.finish({ rootDir: ROOT })[0]?.steps?.map((step) => [step.status, step.error]),
    ).toEqual([
      [
        'error',
        { type: 'no such element', message: 'no such element: the element id string is malformed' },
      ],
      ['error', { type: 'TypeError', message: 'socket hang up' }],
    ])
  })

  it('attaches a passing hook inside a test as a step with its commands', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.testStart(makeTest('test-00-0', 'a'))
    collector.hookStart(hook('hook-0', '"before each" hook for login'))
    collector.beforeCommand({ command: 'deleteAllCookies' })
    collector.afterCommand({ command: 'deleteAllCookies', result: { value: null } })
    collector.hookEnd(hook('hook-0', '"before each" hook for login'))
    collector.beforeCommand({ command: 'navigateTo' })
    collector.afterCommand({ command: 'navigateTo', result: { value: null } })
    collector.testPass(makeTest('test-00-0', 'a'))
    collector.testEnd(makeTest('test-00-0', 'a'))

    const steps = collector.finish({ rootDir: ROOT })[0]?.steps ?? []
    expect(
      steps.map((step) => [step.name, step.kind, step.children?.map((child) => child.name)]),
    ).toEqual([
      ['"before each" hook for login', 'step', ['deleteAllCookies']],
      ['navigateTo', 'browser', undefined],
    ])
  })

  it('stops collecting at the span cap of an execution', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.testStart(makeTest('test-00-0', 'polls for a long time'))
    for (let index = 0; index < MAX_SPANS_PER_EXECUTION + 50; index += 1) {
      collector.beforeCommand({ command: 'getElementText' })
      collector.afterCommand({ command: 'getElementText', result: { value: '' } })
    }
    collector.testEnd(makeTest('test-00-0', 'polls for a long time'))

    expect(collector.finish({ rootDir: ROOT })[0]?.steps).toHaveLength(MAX_SPANS_PER_EXECUTION)
  })

  it('drops commands that run between tests', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.beforeCommand({ command: 'deleteSession' })
    collector.afterCommand({ command: 'deleteSession', result: { value: null } })
    collector.testStart(makeTest('test-00-0', 'a'))
    collector.testEnd(makeTest('test-00-0', 'a'))

    expect(collector.finish({ rootDir: ROOT })[0]?.steps).toBeNull()
  })

  it('gives each command to the test of its browsing context when tests run in parallel', () => {
    const collector = new WdioCollector()
    collector.suiteStart({ uid: 'suite-0', title: 'parallel', file: SPEC, parentUid: null })
    collector.testStart(makeTest('t-1', 'first', { contextId: 'ctx-1', parentUid: 'suite-0' }))
    collector.testStart(makeTest('t-2', 'second', { contextId: 'ctx-2', parentUid: 'suite-0' }))
    collector.beforeCommand({ command: 'navigateTo', contextId: 'ctx-1' })
    collector.beforeCommand({ command: 'elementClick', contextId: 'ctx-2' })
    collector.afterCommand({ command: 'navigateTo', contextId: 'ctx-1', result: { value: null } })
    collector.afterCommand({ command: 'elementClick', contextId: 'ctx-2', result: { value: null } })
    collector.testPass(makeTest('t-2', 'second'))
    collector.testEnd(makeTest('t-2', 'second'))
    collector.testPass(makeTest('t-1', 'first'))
    collector.testEnd(makeTest('t-1', 'first'))

    expect(
      collector
        .finish({ rootDir: ROOT })
        .map((entry) => [entry.title, entry.suite, entry.steps?.map((step) => step.name)]),
    ).toEqual([
      ['second', 'parallel', ['elementClick']],
      ['first', 'parallel', ['navigateTo']],
    ])
  })
})

describe('where a test lives', () => {
  it('uses the suite file when the test has none, and ignores a framework file', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.testStart(
      makeTest('spec0', 'passes', { file: '/repo/node_modules/@wdio/utils/build/index.js' }),
    )
    collector.testEnd(makeTest('spec0', 'passes'))

    expect(collector.finish({ rootDir: ROOT })[0]?.filePath).toBe('test/specs/login.e2e.ts')
  })

  it('falls back to the spec of the worker for a test outside every suite', () => {
    const collector = new WdioCollector()
    collector.setSpecs(['file:///repo/test/specs/root.e2e.ts'])
    collector.testStart(makeTest('test-0-0', 'top level'))
    collector.testEnd(makeTest('test-0-0', 'top level'))

    expect(collector.finish({ rootDir: ROOT })[0]).toMatchObject({
      filePath: 'test/specs/root.e2e.ts',
      suite: '',
    })
  })

  it('keeps a file outside the root as it is', () => {
    const collector = new WdioCollector()
    collector.suiteStart({ uid: 's', title: 'shared', file: '/elsewhere/shared.e2e.ts' })
    collector.testStart(makeTest('t', 'a'))
    collector.testEnd(makeTest('t', 'a'))

    expect(collector.finish({ rootDir: ROOT })[0]?.filePath).toBe('/elsewhere/shared.e2e.ts')
  })

  it('closes a test that never ended when the worker finishes', () => {
    const collector = new WdioCollector()
    inSuite(collector)
    collector.testStart(makeTest('test-00-0', 'hangs'))

    expect(collector.finish({ rootDir: ROOT })[0]?.status).toBe('skip')
  })
})
