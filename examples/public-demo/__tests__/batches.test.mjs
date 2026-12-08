import { computeFingerprint, hashParams } from '@flakemetry/core'
import { describe, expect, it } from 'vitest'

import {
  allureBatch,
  expectedFailuresAsPasses,
  noTestsBatch,
  ownTestsBatch,
  restfulReporterBatch,
  wdioBatch,
  withJobConclusion,
  withoutTargetIndependentTests,
} from '../lib/batches.mjs'

const meta = {
  slug: 'restful-booker',
  runId: 1,
  sha: 'abc1234',
  branch: 'main',
  event: 'schedule',
  startedAt: '2026-11-04T03:00:00Z',
}

const execution = (overrides) => ({
  filePath: 'tests/smoke/rooms.test.ts',
  suite: 'room service @smoke',
  title: 'returns a created room by id',
  status: 'flaky',
  attempt: 1,
  ...overrides,
})

describe('restfulReporterBatch', () => {
  it('names a test the way its JUnit history does, so the history stays attached', () => {
    const batch = restfulReporterBatch(
      { resource: {}, executions: [execution()] },
      meta,
      'live',
      'r1-live',
    )

    expect(batch.executions[0]).toMatchObject({
      filePath: 'tests/smoke/rooms.test.ts',
      suite: 'tests/smoke/rooms.test.ts',
      title: 'room service @smoke > returns a created room by id',
      status: 'flaky',
      params: { variant: 'live' },
    })
    expect(batch.resource.variant).toBe('live')
  })

  it('leaves out unit and contract tests, because they say nothing about a target', () => {
    const batch = restfulReporterBatch(
      {
        resource: {},
        executions: [
          execution(),
          execution({ filePath: 'tests/unit/a.test.ts' }),
          execution({ filePath: 'tests/pact/b.test.ts' }),
        ],
      },
      meta,
      'live',
      'r1-live',
    )
    expect(batch.executions).toHaveLength(1)
  })
})

describe('withJobConclusion', () => {
  const passed = { contractVersion: '0.1.0', run: { status: 'passed', startedAt: 'x' } }

  it('turns a green run with a failed job red', () => {
    expect(withJobConclusion(passed, 'failure').run.status).toBe('failed')
  })

  it('turns a red run with a successful job green', () => {
    const failed = { ...passed, run: { ...passed.run, status: 'failed' } }
    expect(withJobConclusion(failed, 'success').run.status).toBe('passed')
  })

  it('records a cancelled job as cancelled, whatever its tests did', () => {
    expect(withJobConclusion(passed, 'cancelled').run.status).toBe('canceled')
    expect(withJobConclusion(noTestsBatch(meta, 'xcuitest', 'r1'), 'cancelled').run.status).toBe(
      'canceled',
    )
  })

  it('leaves the status alone when the job has no verdict', () => {
    expect(withJobConclusion(passed, null)).toBe(passed)
    expect(withJobConclusion(passed, undefined)).toBe(passed)
    expect(withJobConclusion(passed, 'skipped')).toBe(passed)
  })

  it('passes on an empty result', () => {
    expect(withJobConclusion(null, 'failure')).toBeNull()
  })

  it('keeps the bytes of a batch whose status is already right', () => {
    expect(JSON.stringify(withJobConclusion(passed, 'success'))).toBe(JSON.stringify(passed))
  })
})

describe('expectedFailuresAsPasses', () => {
  const playwrightRun = (status, executions) => ({
    contractVersion: '0.1.0',
    run: { status, startedAt: '2026-12-07T17:52:30Z' },
    executions,
  })
  const statuses = (batch) => batch.executions.map((attempt) => attempt.status)
  const defect = { message: 'Expected: 6, Received: 1' }

  it('reads a failure that ends a passed run as one the test expected, without its error', () => {
    const batch = expectedFailuresAsPasses(
      playwrightRun('passed', [
        execution({ status: 'pass' }),
        execution({ title: 'sorts the products', status: 'fail', error: defect }),
      ]),
    )

    expect(statuses(batch)).toEqual(['pass', 'pass'])
    expect(batch.executions[1].error).toBeUndefined()
  })

  it('reads a pass before an expected failure as the failure it was, and the retry as flaky', () => {
    const batch = expectedFailuresAsPasses(
      playwrightRun('passed', [
        execution({ status: 'pass' }),
        execution({ status: 'fail', attempt: 2, retryOfIndex: 0, error: defect }),
      ]),
    )

    expect(statuses(batch)).toEqual(['fail', 'flaky'])
    expect(batch.executions[1].error).toBeUndefined()
  })

  it('leaves a failure that a retry passed alone', () => {
    const batch = playwrightRun('passed', [
      execution({ status: 'fail', error: defect }),
      execution({ status: 'flaky', attempt: 2, retryOfIndex: 0 }),
    ])

    expect(expectedFailuresAsPasses(batch)).toBe(batch)
  })

  it('leaves a failed run alone, because a failure in it may be real', () => {
    const batch = playwrightRun('failed', [execution({ status: 'fail', error: defect })])

    expect(expectedFailuresAsPasses(batch)).toBe(batch)
  })
})

describe('withoutTargetIndependentTests', () => {
  it('passes on an empty result', () => {
    expect(withoutTargetIndependentTests(null)).toBeNull()
  })
})

describe('ownTestsBatch', () => {
  const report = (classname, name) =>
    `<testsuites><testsuite name="s"><testcase classname="${classname}" name="${name}" time="1"/></testsuite></testsuites>`

  it('merges the report of every package, with paths that cannot collide', () => {
    const batch = ownTestsBatch(
      [
        { directory: 'packages/core', xml: report('src/__tests__/a.test.ts', 'one') },
        { directory: 'apps/api', xml: report('src/__tests__/a.test.ts', 'one') },
      ],
      { ...meta, slug: 'flakemetry' },
      'r1',
    )

    expect(batch.executions.map((execution) => execution.filePath)).toEqual([
      'packages/core/src/__tests__/a.test.ts',
      'apps/api/src/__tests__/a.test.ts',
    ])
    expect(batch.executions[0].params).toBeUndefined()
  })

  it('returns nothing when there are no results', () => {
    expect(ownTestsBatch([], meta, 'r1')).toBeNull()
  })

  const span = (spanId, parentSpanId, name) => ({
    spanId,
    parentSpanId,
    name,
    kind: 'step',
    status: 'ok',
    startedAt: '2026-11-04T03:00:01Z',
    durationMs: 5,
  })

  const browserRun = (status, executions) => ({
    contractVersion: '0.1.0',
    idempotencyKey: 'github_actions-1-1-abc',
    resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main' },
    run: { status, startedAt: '2026-11-04T03:00:00Z', finishedAt: '2026-11-04T03:01:00Z' },
    executions,
  })

  const browserTest = (overrides) => ({
    filePath: 'tests/trace.spec.ts',
    suite: '',
    title: 'opens a span in the drawer',
    status: 'pass',
    attempt: 1,
    startedAt: '2026-11-04T03:00:01Z',
    durationMs: 300,
    spanId: 'x0c',
    spans: [span('x0s0', 'x0c', 'Before Hooks'), span('x0s1', 'x0s0', 'Fixture "page"')],
    ...overrides,
  })

  it('adds the browser tests the reporter recorded, with their steps', () => {
    const batch = ownTestsBatch(
      [{ directory: 'packages/core', xml: report('src/__tests__/a.test.ts', 'one') }],
      { ...meta, slug: 'flakemetry' },
      'r1',
      [
        {
          directory: 'apps/web-e2e',
          batch: browserRun('passed', [browserTest({ suite: 'a visitor' })]),
        },
      ],
    )

    expect(batch.idempotencyKey).toBe('demo-flakemetry-r1')
    expect(batch.executions).toHaveLength(2)
    expect(batch.executions[1]).toMatchObject({
      filePath: 'apps/web-e2e/tests/trace.spec.ts',
      suite: 'apps/web-e2e/tests/trace.spec.ts',
      title: 'a visitor > opens a span in the drawer',
      spanId: 'x0c',
    })
    expect(batch.executions[1].spans.map((step) => step.name)).toEqual([
      'Before Hooks',
      'Fixture "page"',
    ])
  })

  it('points a browser retry at its first attempt, after the unit tests ahead of it', () => {
    const batch = ownTestsBatch(
      [{ directory: 'packages/core', xml: report('src/__tests__/a.test.ts', 'one') }],
      meta,
      'r1',
      [
        {
          directory: 'apps/web-e2e',
          batch: browserRun('passed', [
            browserTest({ status: 'fail' }),
            browserTest({ status: 'flaky', attempt: 2, retryOfIndex: 0 }),
          ]),
        },
      ],
    )

    expect(batch.executions[2]).toMatchObject({ attempt: 2, retryOfIndex: 1 })
    expect(batch.executions[1].retryOfIndex).toBeUndefined()
    expect(batch.run.status).toBe('passed')
  })

  it('takes the verdict of the browser run, so an expected failure leaves it green', () => {
    const recorded = (status) => [
      { directory: 'apps/web-e2e', batch: browserRun(status, [browserTest({ status: 'fail' })]) },
    ]
    const unit = [{ directory: 'packages/core', xml: report('src/__tests__/a.test.ts', 'one') }]

    expect(ownTestsBatch(unit, meta, 'r1', recorded('passed')).run.status).toBe('passed')
    expect(ownTestsBatch(unit, meta, 'r1', recorded('failed')).run.status).toBe('failed')
  })

  it('keeps a red unit run red whatever the browser run says', () => {
    const failing = `<testsuites><testsuite name="s"><testcase classname="src/a.test.ts" name="one" time="1"><failure message="boom"/></testcase></testsuite></testsuites>`
    const batch = ownTestsBatch([{ directory: 'packages/core', xml: failing }], meta, 'r1', [
      { directory: 'apps/web-e2e', batch: browserRun('passed', [browserTest()]) },
    ])

    expect(batch.run.status).toBe('failed')
  })

  it('builds a run from the browser tests alone when no unit report was written', () => {
    const batch = ownTestsBatch([], meta, 'r1', [
      { directory: 'apps/web-e2e', batch: browserRun('passed', [browserTest()]) },
    ])

    expect(batch.executions.map((execution) => execution.filePath)).toEqual([
      'apps/web-e2e/tests/trace.spec.ts',
    ])
    expect(batch.run.finishedAt).toBeNull()
  })
})

describe('wdioBatch', () => {
  const night = { ...meta, slug: 'mobile', runId: 7, event: 'schedule' }
  const smoke = {
    filePath: 'src/tests/auth/auth.smoke.spec.ts',
    suite: 'Authentication — Smoke',
    title: 'TC-AUTH-001 — Successful login with valid credentials',
  }

  const attempt = (overrides) => ({
    ...smoke,
    params: { variant: 'appium-android' },
    status: 'pass',
    attempt: 1,
    startedAt: '2026-12-01T03:10:00.000Z',
    durationMs: 900,
    ...overrides,
  })

  const worker = (executions) => ({
    contractVersion: '0.1.0',
    idempotencyKey: 'github_actions-7-1-appium-android-w0-0',
    resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main' },
    run: { status: 'passed', startedAt: executions[0].startedAt, finishedAt: null },
    executions,
  })

  const identityOf = (execution) =>
    computeFingerprint({
      filePath: execution.filePath,
      suite: execution.suite,
      title: execution.title,
      paramsHash: hashParams(execution.params),
    })

  it('names a test the way its Allure history does, so the history stays attached', () => {
    const fromAllure = allureBatch(
      [
        {
          name: smoke.title,
          historyId: 'h1',
          status: 'passed',
          start: Date.parse('2026-12-01T03:10:00Z'),
          stop: Date.parse('2026-12-01T03:10:01Z'),
          fullName: `${smoke.filePath}#${smoke.suite}.${smoke.title}`,
          labels: [{ name: 'parentSuite', value: smoke.suite }],
          parameters: [{ name: 'device', value: 'emulator-5554' }],
        },
      ],
      night,
      'appium-android',
      'r7-appium-android',
    )
    const fromReporter = wdioBatch(
      [worker([attempt({ params: undefined })])],
      night,
      'appium-android',
      'r7-appium-android',
    )

    expect(identityOf(fromReporter.executions[0])).toBe(identityOf(fromAllure.executions[0]))
    expect(fromReporter.executions[0].params).toEqual({ variant: 'appium-android' })
    expect(fromReporter.idempotencyKey).toBe(fromAllure.idempotencyKey)
    expect(fromReporter.resource).toEqual(fromAllure.resource)
    expect(fromReporter.run.startedAt).toEqual(fromAllure.run.startedAt)
  })

  it('numbers the attempts of a retried spec file across its workers, as Allure does', () => {
    const batch = wdioBatch(
      [
        worker([
          attempt({ status: 'fail', error: { message: 'first' } }),
          attempt({
            status: 'fail',
            attempt: 2,
            retryOfIndex: 0,
            startedAt: '2026-12-01T03:11:00.000Z',
          }),
        ]),
        worker([attempt({ title: 'another test', startedAt: '2026-12-01T03:12:00.000Z' })]),
        worker([attempt({ startedAt: '2026-12-01T03:40:00.000Z' })]),
      ],
      night,
      'appium-android',
      'r7-appium-android',
    )

    expect(
      batch.executions.map(({ title, status, attempt: number, retryOfIndex }) => [
        title,
        status,
        number,
        retryOfIndex,
      ]),
    ).toEqual([
      [smoke.title, 'fail', 1, undefined],
      [smoke.title, 'fail', 2, 0],
      [smoke.title, 'flaky', 3, 0],
      ['another test', 'pass', 1, undefined],
    ])
    expect(batch.run.status).toBe('passed')
  })

  it('keeps a run red when the last attempt of a test failed', () => {
    const batch = wdioBatch(
      [worker([attempt({ status: 'fail' })])],
      night,
      'appium-android',
      'r7-appium-android',
    )

    expect(batch.run.status).toBe('failed')
  })

  it('keeps the WebdriverIO commands of each attempt as its trace', () => {
    const spans = [
      {
        spanId: 'x0s0',
        parentSpanId: 'x0c',
        name: 'findElement',
        kind: 'browser',
        status: 'ok',
        startedAt: '2026-12-01T03:10:00.100Z',
        durationMs: 40,
        attributes: { 'wdio.command': 'findElement' },
      },
    ]
    const batch = wdioBatch(
      [worker([attempt({ spanId: 'x0c', spans })])],
      night,
      'appium-android',
      'r7-appium-android',
    )

    expect(batch.executions[0]).toMatchObject({ spanId: 'x0c', spans })
  })

  it('returns nothing when no worker recorded a test', () => {
    expect(wdioBatch([], night, 'appium-ios', 'r7-appium-ios')).toBeNull()
    expect(
      wdioBatch([{ ...worker([attempt()]), executions: [] }], night, 'appium-ios', 'r7-appium-ios'),
    ).toBeNull()
  })
})
