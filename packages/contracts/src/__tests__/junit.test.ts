import { describe, expect, it } from 'vitest'

import { ingestRunBatchSchema } from '../ingestion'
import { junitToIngestBatch, parseJunitXml, runHasFailure } from '../junit'

const PYTEST = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
  <testsuite name="pytest" timestamp="2026-07-16T10:00:00" tests="4" failures="1" errors="1" skipped="1" time="0.5">
    <testcase classname="tests.test_login" name="test_logs_in" file="tests/test_login.py" time="0.012" />
    <testcase classname="tests.test_login" name="test_rejects_bad_password" file="tests/test_login.py" time="0.03">
      <failure message="assert 500 == 200" type="AssertionError">tests/test_login.py:12: AssertionError</failure>
    </testcase>
    <testcase classname="tests.test_login" name="test_explodes" file="tests/test_login.py" time="0.01">
      <error message="boom" type="RuntimeError">Traceback ...</error>
    </testcase>
    <testcase classname="tests.test_login" name="test_wip" file="tests/test_login.py">
      <skipped />
    </testcase>
  </testsuite>
</testsuites>`

describe('parseJunitXml', () => {
  it.each([
    {
      classname: 'tests/smoke/bookings.test.ts',
      file: undefined,
      path: 'tests/smoke/bookings.test.ts',
    },
    { classname: 'com.acme.LoginTest', file: undefined, path: 'com/acme/LoginTest' },
    { classname: 'com.acme.LoginTest', file: 'src/login.py', path: 'src/login.py' },
  ])('derives the path $path from classname $classname', ({ classname, file, path }) => {
    const run = parseJunitXml(
      `<testsuite name="s"><testcase classname="${classname}"${file ? ` file="${file}"` : ''} name="t" time="1"/></testsuite>`,
    )
    expect(run.executions[0]?.filePath).toBe(path)
  })

  it('maps pytest cases with file, classname, status and duration', () => {
    const run = parseJunitXml(PYTEST)
    expect(run.startedAt).toBe('2026-07-16T10:00:00')
    expect(run.executions).toHaveLength(4)

    const byTitle = new Map(run.executions.map((execution) => [execution.title, execution]))
    const pass = byTitle.get('test_logs_in')
    expect(pass?.status).toBe('pass')
    expect(pass?.filePath).toBe('tests/test_login.py')
    expect(pass?.suite).toBe('tests.test_login')
    expect(pass?.durationMs).toBe(12)

    expect(byTitle.get('test_rejects_bad_password')?.status).toBe('fail')
    expect(byTitle.get('test_rejects_bad_password')?.error?.message).toBe('assert 500 == 200')
    expect(byTitle.get('test_explodes')?.status).toBe('fail')
    expect(byTitle.get('test_explodes')?.error?.type).toBe('RuntimeError')
    expect(byTitle.get('test_wip')?.status).toBe('skip')
  })

  it('handles a single root testsuite and derives a path from classname when file is absent', () => {
    const xml = `<testsuite name="suite" tests="1">
      <testcase classname="com.acme.LoginTest" name="logsIn" time="1" />
    </testsuite>`
    const run = parseJunitXml(xml)
    expect(run.executions).toHaveLength(1)
    expect(run.executions[0]?.filePath).toBe('com/acme/LoginTest')
    expect(run.executions[0]?.suite).toBe('com.acme.LoginTest')
    expect(run.executions[0]?.durationMs).toBe(1000)
  })

  it('returns an empty run for a report with no testcases', () => {
    expect(parseJunitXml('<testsuites></testsuites>').executions).toEqual([])
  })
})

const SUREFIRE_FLAKY = `<testsuite name="com.acme.CheckoutTest" tests="1" failures="0" flakes="2" time="1.2">
  <testcase name="paysWithCard" classname="com.acme.CheckoutTest" time="0.4">
    <flakyFailure message="expected 200 but was 503" type="java.lang.AssertionError">
      <stackTrace>java.lang.AssertionError: expected 200 but was 503
        at com.acme.CheckoutTest.paysWithCard(CheckoutTest.java:42)</stackTrace>
      <system-out>first attempt</system-out>
    </flakyFailure>
    <flakyFailure message="expected 200 but was 502" type="java.lang.AssertionError" time="0.25">
      <stackTrace>java.lang.AssertionError: expected 200 but was 502</stackTrace>
    </flakyFailure>
  </testcase>
</testsuite>`

const SUREFIRE_FAILED = `<testsuite name="com.acme.CheckoutTest" tests="1" failures="1" time="2.1">
  <testcase name="refunds" classname="com.acme.CheckoutTest" time="0.7">
    <failure message="expected 200 but was 500" type="java.lang.AssertionError">java.lang.AssertionError: expected 200 but was 500</failure>
    <rerunFailure message="expected 200 but was 500" type="java.lang.AssertionError">
      <stackTrace>java.lang.AssertionError: second attempt</stackTrace>
    </rerunFailure>
    <rerunError message="Read timed out" type="java.net.SocketTimeoutException">
      <stackTrace>java.net.SocketTimeoutException: Read timed out</stackTrace>
    </rerunError>
  </testcase>
</testsuite>`

const GRADLE_RETRY = `<testsuite name="com.acme.CartTest" tests="2" failures="1" time="0.9">
  <testcase name="addsItem" classname="com.acme.CartTest" time="0.5">
    <failure message="cart was empty" type="org.opentest4j.AssertionFailedError">org.opentest4j.AssertionFailedError: cart was empty</failure>
  </testcase>
  <testcase name="addsItem" classname="com.acme.CartTest" time="0.4" />
</testsuite>`

const GOTESTSUM_RERUN = `<testsuites>
  <testsuite name="example.com/shop/cart" tests="3" failures="1" time="0.06" timestamp="2026-07-16T10:00:00Z">
    <testcase classname="example.com/shop/cart" name="TestA" time="0.02">
      <failure message="Failed" type="">cart_test.go:14: got 0 items, want 1</failure>
    </testcase>
    <testcase classname="example.com/shop/cart" name="TestB" time="0.01" />
    <testcase classname="example.com/shop/cart" name="TestA" time="0.03" />
  </testsuite>
</testsuites>`

const attemptsOf = (xml: string) =>
  parseJunitXml(xml).executions.map((execution) => ({
    title: execution.title,
    status: execution.status,
    attempt: execution.attempt ?? 1,
    retryOfIndex: execution.retryOfIndex ?? null,
    durationMs: execution.durationMs,
  }))

describe('parseJunitXml with retries', () => {
  it('expands a Surefire flaky test into its failed attempts and a flaky pass', () => {
    const run = parseJunitXml(SUREFIRE_FLAKY)

    expect(attemptsOf(SUREFIRE_FLAKY)).toEqual([
      { title: 'paysWithCard', status: 'fail', attempt: 1, retryOfIndex: null, durationMs: 0 },
      { title: 'paysWithCard', status: 'fail', attempt: 2, retryOfIndex: 0, durationMs: 250 },
      { title: 'paysWithCard', status: 'flaky', attempt: 3, retryOfIndex: 0, durationMs: 400 },
    ])
    expect(run.executions[0]?.error).toEqual({
      type: 'java.lang.AssertionError',
      message: 'expected 200 but was 503',
      stack: expect.stringContaining('CheckoutTest.java:42'),
    })
    expect(run.executions[0]?.error?.stack).not.toContain('first attempt')
    expect(run.executions[1]?.error?.message).toBe('expected 200 but was 502')
    expect(run.executions[2]?.error).toBeNull()
    expect(run.executions[2]?.filePath).toBe('com/acme/CheckoutTest')
    expect(runHasFailure(run.executions)).toBe(false)
  })

  it('expands a Surefire test that kept failing into one failed attempt per rerun', () => {
    const run = parseJunitXml(SUREFIRE_FAILED)

    expect(attemptsOf(SUREFIRE_FAILED)).toEqual([
      { title: 'refunds', status: 'fail', attempt: 1, retryOfIndex: null, durationMs: 700 },
      { title: 'refunds', status: 'fail', attempt: 2, retryOfIndex: 0, durationMs: 0 },
      { title: 'refunds', status: 'fail', attempt: 3, retryOfIndex: 0, durationMs: 0 },
    ])
    expect(run.executions[0]?.error?.stack).toContain('expected 200 but was 500')
    expect(run.executions[1]?.error?.stack).toBe('java.lang.AssertionError: second attempt')
    expect(run.executions[2]?.error).toEqual({
      type: 'java.net.SocketTimeoutException',
      message: 'Read timed out',
      stack: 'java.net.SocketTimeoutException: Read timed out',
    })
    expect(runHasFailure(run.executions)).toBe(true)
  })

  it('takes the stack of a flaky failure from its text when it has no stackTrace', () => {
    const run = parseJunitXml(
      `<testsuite name="s"><testcase classname="a.B" name="t" time="1">
        <flakyError type="java.io.IOException">java.io.IOException: broken pipe</flakyError>
      </testcase></testsuite>`,
    )

    expect(run.executions.map((execution) => execution.status)).toEqual(['fail', 'flaky'])
    expect(run.executions[0]?.error).toEqual({
      type: 'java.io.IOException',
      message: 'java.io.IOException: broken pipe',
      stack: 'java.io.IOException: broken pipe',
    })
  })

  it('reads a testcase repeated after a failure as its retry', () => {
    expect(attemptsOf(GRADLE_RETRY)).toEqual([
      { title: 'addsItem', status: 'fail', attempt: 1, retryOfIndex: null, durationMs: 500 },
      { title: 'addsItem', status: 'flaky', attempt: 2, retryOfIndex: 0, durationMs: 400 },
    ])
    expect(runHasFailure(parseJunitXml(GRADLE_RETRY).executions)).toBe(false)
  })

  it('links a rerun that is not next to its first attempt', () => {
    expect(attemptsOf(GOTESTSUM_RERUN)).toEqual([
      { title: 'TestA', status: 'fail', attempt: 1, retryOfIndex: null, durationMs: 20 },
      { title: 'TestB', status: 'pass', attempt: 1, retryOfIndex: null, durationMs: 10 },
      { title: 'TestA', status: 'flaky', attempt: 2, retryOfIndex: 0, durationMs: 30 },
    ])
  })

  it('keeps a testcase repeated after a pass as a test of its own', () => {
    const twice = (second: string) =>
      `<testsuite name="s"><testcase classname="a.B" name="t" time="1" />${second}</testsuite>`
    const passes = attemptsOf(twice('<testcase classname="a.B" name="t" time="2" />'))
    const fails = parseJunitXml(
      twice('<testcase classname="a.B" name="t" time="2"><failure message="no" /></testcase>'),
    )

    expect(passes.map((execution) => execution.status)).toEqual(['pass', 'pass'])
    expect(passes.map((execution) => execution.retryOfIndex)).toEqual([null, null])
    expect(fails.executions.map((execution) => execution.status)).toEqual(['pass', 'fail'])
    expect(fails.executions[1]?.retryOfIndex).toBeUndefined()
    expect(runHasFailure(fails.executions)).toBe(true)
  })

  it('keeps the same testcase in another testsuite as a test of its own', () => {
    const run = parseJunitXml(`<testsuites>
      <testsuite name="s"><testcase classname="a.B" name="t" time="1">
        <failure message="no" />
      </testcase></testsuite>
      <testsuite name="s"><testcase classname="a.B" name="t" time="2" /></testsuite>
    </testsuites>`)

    expect(run.executions.map((execution) => execution.status)).toEqual(['fail', 'pass'])
    expect(run.executions[1]?.retryOfIndex).toBeUndefined()
    expect(runHasFailure(run.executions)).toBe(true)
  })
})

describe('junitToIngestBatch', () => {
  const resource = {
    ciProvider: 'github_actions' as const,
    commitSha: 'abc1234',
    branch: 'main',
    trigger: 'push' as const,
  }

  it('produces a batch the ingestion contract accepts', () => {
    const batch = junitToIngestBatch(parseJunitXml(PYTEST), {
      idempotencyKey: 'junit-run-0001',
      resource,
    })

    expect(ingestRunBatchSchema.safeParse(batch).success).toBe(true)
    expect(batch.executions).toHaveLength(4)
    expect(batch.executions.every((execution) => execution.attempt === 1)).toBe(true)
    expect(batch.run.startedAt.toISOString()).toBe(new Date('2026-07-16T10:00:00').toISOString())
  })

  it('fails the run when any case failed, and passes it otherwise', () => {
    const failing = junitToIngestBatch(parseJunitXml(PYTEST), {
      idempotencyKey: 'junit-run-0001',
      resource,
    })
    expect(failing.run.status).toBe('failed')

    const passing = junitToIngestBatch(
      parseJunitXml(
        '<testsuite name="s" tests="1"><testcase classname="a.B" name="ok" time="1" /></testsuite>',
      ),
      { idempotencyKey: 'junit-run-0002', resource, startedAt: new Date('2026-07-16T10:00:00Z') },
    )
    expect(passing.run.status).toBe('passed')
    expect(passing.executions[0]?.durationMs).toBe(1000)
  })

  it('keeps the attempts of a retried test and passes a run whose retries ended green', () => {
    const batch = junitToIngestBatch(parseJunitXml(GOTESTSUM_RERUN), {
      idempotencyKey: 'junit-run-0003',
      resource,
    })

    expect(ingestRunBatchSchema.safeParse(batch).success).toBe(true)
    expect(batch.run.status).toBe('passed')
    expect(batch.executions.map((execution) => execution.status)).toEqual(['fail', 'pass', 'flaky'])
    expect(batch.executions.map((execution) => execution.attempt)).toEqual([1, 1, 2])
    expect(batch.executions[0]?.retryOfIndex).toBeUndefined()
    expect(batch.executions[2]?.retryOfIndex).toBe(0)
  })
})
