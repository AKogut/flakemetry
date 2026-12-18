import { describe, expect, it, vi } from 'vitest'

import { runJunitUpload } from '../commands/junit'

const JUNIT = `<testsuites>
  <testsuite name="pytest" timestamp="2026-07-16T10:00:00" tests="2">
    <testcase classname="tests.test_login" name="test_logs_in" file="tests/test_login.py" time="0.01" />
    <testcase classname="tests.test_login" name="test_fails" file="tests/test_login.py" time="0.02">
      <failure message="boom" type="AssertionError">tests/test_login.py:9</failure>
    </testcase>
  </testsuite>
</testsuites>`

const GOTESTSUM_RERUN = `<testsuites>
  <testsuite name="example.com/shop/cart" tests="3" failures="1" time="0.06">
    <testcase classname="example.com/shop/cart" name="TestA" time="0.02">
      <failure message="Failed" type="">cart_test.go:14: got 0 items, want 1</failure>
    </testcase>
    <testcase classname="example.com/shop/cart" name="TestB" time="0.01" />
    <testcase classname="example.com/shop/cart" name="TestA" time="0.03" />
  </testsuite>
</testsuites>`

const okFetch = () =>
  vi.fn(async () => ({
    ok: true,
    status: 202,
    json: async () => ({ receiptId: 'receipt-1', acceptedExecutions: 2 }),
  })) as unknown as typeof fetch

const withFile = (contents: string) => ({
  readFile: () => contents,
  fileExists: () => true,
})

describe('runJunitUpload', () => {
  it('skips without endpoint or token', async () => {
    const outcome = await runJunitUpload({
      file: 'junit.xml',
      endpoint: '',
      token: 'fmk_x',
      env: {},
      ...withFile(JUNIT),
    })
    expect(outcome.status).toBe('skipped')
  })

  it('parses JUnit XML and uploads a contract-valid batch', async () => {
    const fetchImpl = okFetch()
    const outcome = await runJunitUpload({
      file: 'junit.xml',
      endpoint: 'https://api.test',
      token: 'fmk_x',
      env: { FLAKEMETRY_PROJECT: 'acme/web', FLAKEMETRY_COMMIT_SHA: 'deadbeef' },
      fetchImpl,
      ...withFile(JUNIT),
    })

    expect(outcome.status).toBe('uploaded')
    expect(outcome.acceptedExecutions).toBe(2)
    expect(fetchImpl).toHaveBeenCalledOnce()
    const call = (fetchImpl as unknown as { mock: { calls: [string, { body: string }][] } }).mock
      .calls[0]
    const body = JSON.parse(call![1].body) as {
      run: { status: string }
      executions: { status: string }[]
    }
    expect(body.executions).toHaveLength(2)
    expect(body.run.status).toBe('failed')
    expect(body.executions[1]?.status).toBe('fail')
  })

  it.each([
    { age: 'a week', days: 7 },
    { age: 'seven years', days: 7 * 365 },
  ])('ends the run of a report from $age ago when its tests ended', async ({ days }) => {
    const startedAt = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    const fetchImpl = okFetch()
    const outcome = await runJunitUpload({
      file: 'junit.xml',
      endpoint: 'https://api.test',
      token: 'fmk_x',
      env: {},
      fetchImpl,
      ...withFile(JUNIT.replace('2026-07-16T10:00:00', startedAt.toISOString())),
    })

    expect(outcome.status).toBe('uploaded')
    const [, init] = vi.mocked(fetchImpl).mock.calls[0]!
    expect(JSON.parse(String(init?.body))).toMatchObject({
      run: {
        startedAt: startedAt.toISOString(),
        finishedAt: new Date(startedAt.getTime() + 30).toISOString(),
      },
    })
  })

  it('uploads a report with more tests than one batch takes', async () => {
    const tests = Array.from({ length: 5400 }, (_, i) => `<testcase name="t${i}" classname="a"/>`)
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const { executions } = JSON.parse(String(init.body)) as { executions: unknown[] }
      const ack = { receiptId: 'receipt-1', acceptedExecutions: executions.length }
      return new Response(JSON.stringify(ack), { status: 202 })
    }) as unknown as typeof fetch

    const outcome = await runJunitUpload({
      file: 'junit.xml',
      endpoint: 'https://api.test',
      token: 'fmk_x',
      env: {},
      fetchImpl,
      ...withFile(`<testsuite name="s">${tests.join('')}</testsuite>`),
    })

    expect(outcome).toMatchObject({ status: 'uploaded', acceptedExecutions: 5400 })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('uploads a rerun that passed as a flaky second attempt of a passed run', async () => {
    const fetchImpl = okFetch()
    const outcome = await runJunitUpload({
      file: 'junit.xml',
      endpoint: 'https://api.test',
      token: 'fmk_x',
      env: { FLAKEMETRY_PROJECT: 'acme/web', FLAKEMETRY_COMMIT_SHA: 'deadbeef' },
      fetchImpl,
      ...withFile(GOTESTSUM_RERUN),
    })

    expect(outcome.status).toBe('uploaded')
    const call = (fetchImpl as unknown as { mock: { calls: [string, { body: string }][] } }).mock
      .calls[0]
    const body = JSON.parse(call![1].body) as {
      run: { status: string }
      executions: { title: string; status: string; attempt: number; retryOfIndex?: number }[]
    }
    expect(body.run.status).toBe('passed')
    expect(body.executions).toHaveLength(3)
    expect(body.executions[0]).toMatchObject({ title: 'TestA', status: 'fail', attempt: 1 })
    expect(body.executions[2]).toMatchObject({
      title: 'TestA',
      status: 'flaky',
      attempt: 2,
      retryOfIndex: 0,
    })
  })

  it('fails when the file is missing', async () => {
    const outcome = await runJunitUpload({
      file: 'nope.xml',
      endpoint: 'https://api.test',
      token: 'fmk_x',
      env: {},
      fileExists: () => false,
    })
    expect(outcome.status).toBe('failed')
  })
})
