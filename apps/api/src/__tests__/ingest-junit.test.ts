import { ingestRunBatchSchema } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken } from '@flakemetry/db'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { buildApp } from '../app'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const JUNIT = `<testsuites>
  <testsuite name="pytest" timestamp="2026-07-16T10:00:00" tests="2">
    <testcase classname="tests.test_login" name="test_logs_in" file="tests/test_login.py" time="0.01" />
    <testcase classname="tests.test_login" name="test_fails" file="tests/test_login.py" time="0.02">
      <failure message="boom" type="AssertionError">tests/test_login.py:9</failure>
    </testcase>
  </testsuite>
</testsuites>`

const SUREFIRE_FLAKY = `<testsuite name="com.acme.CheckoutTest" tests="1" failures="0" flakes="1" time="0.9">
  <testcase name="paysWithCard" classname="com.acme.CheckoutTest" time="0.4">
    <flakyFailure message="expected 200 but was 503" type="java.lang.AssertionError">
      <stackTrace>java.lang.AssertionError: expected 200 but was 503</stackTrace>
    </flakyFailure>
  </testcase>
</testsuite>`

const body = (overrides: Record<string, unknown> = {}) => ({
  idempotencyKey: 'junit-run-0001',
  resource: {
    ciProvider: 'github_actions',
    commitSha: 'abc1234',
    branch: 'main',
    trigger: 'push',
  },
  xml: JUNIT,
  ...overrides,
})

const seedToken = async () => {
  const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: 'Web', slug: 'web' } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(raw) },
  })
  return { raw, projectId: project.id }
}

describe.skipIf(!hasDb)('POST /v1/ingest/junit', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    await prisma.ingestionJob.deleteMany()
    await prisma.ingestToken.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
    app = buildApp({ prisma })
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const post = (token: string, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/v1/ingest/junit',
      headers: { authorization: `Bearer ${token}` },
      payload,
    })

  it('parses the report server-side and enqueues the same batch the CLI would send', async () => {
    const { raw, projectId } = await seedToken()
    const response = await post(raw, body())

    expect(response.statusCode).toBe(202)
    expect(response.json()).toMatchObject({ acceptedExecutions: 2 })

    const job = await prisma.ingestionJob.findFirstOrThrow({ where: { projectId } })
    const payload = job.payload as {
      run: { status: string }
      executions: { title: string; status: string; attempt: number }[]
    }
    expect(job.idempotencyKey).toBe('junit-run-0001')
    // One case failed, so the run failed.
    expect(payload.run.status).toBe('failed')
    expect(payload.executions).toHaveLength(2)
    expect(payload.executions.map((execution) => execution.status).sort()).toEqual(['fail', 'pass'])
    expect(payload.executions.every((execution) => execution.attempt === 1)).toBe(true)
  })

  it('enqueues the failed attempt and the flaky pass of a retried test, linked', async () => {
    const { raw, projectId } = await seedToken()
    const response = await post(raw, body({ xml: SUREFIRE_FLAKY }))

    expect(response.statusCode).toBe(202)
    expect(response.json()).toMatchObject({ acceptedExecutions: 2 })

    const job = await prisma.ingestionJob.findFirstOrThrow({ where: { projectId } })
    const payload = job.payload as {
      run: { status: string }
      executions: { status: string; attempt: number; retryOfIndex?: number }[]
    }
    expect(payload.run.status).toBe('passed')
    expect(payload.executions).toHaveLength(2)
    expect(payload.executions[0]).toMatchObject({ status: 'fail', attempt: 1 })
    expect(payload.executions[1]).toMatchObject({ status: 'flaky', attempt: 2, retryOfIndex: 0 })
  })

  it('deduplicates a replayed upload rather than double-counting the run', async () => {
    const { raw, projectId } = await seedToken()
    await post(raw, body())
    const second = await post(raw, body())

    expect(second.statusCode).toBe(202)
    expect(second.json()).toMatchObject({ deduplicated: true })
    expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(1)
  })

  it('rejects an unparseable report and one with no test cases', async () => {
    const { raw } = await seedToken()

    const empty = await post(raw, body({ xml: '<testsuites></testsuites>' }))
    expect(empty.statusCode).toBe(400)
    expect(empty.json()).toMatchObject({ error: 'empty_report' })

    const malformed = await post(raw, body({ xml: 'not xml at all' }))
    expect(malformed.statusCode).toBe(400)
  })

  it('takes a report with empty fields, and queues what the worker can store', async () => {
    const { raw, projectId } = await seedToken()
    const before = Date.now()
    const response = await post(
      raw,
      body({
        xml: `<testsuites><testsuite name="pytest" timestamp="yesterday"><testsuite name="inner">
          <testcase classname="" name="tests.test_a"><error message=""/></testcase>
          <testcase classname="a" name=""><failure message=""/></testcase>
        </testsuite></testsuite></testsuites>`,
      }),
    )

    expect(response.statusCode).toBe(202)
    expect(response.json()).toMatchObject({ acceptedExecutions: 2 })
    const job = await prisma.ingestionJob.findFirstOrThrow({ where: { projectId } })
    const batch = ingestRunBatchSchema.parse(job.payload)
    expect(batch.executions.map(({ title, error }) => [title, error?.message])).toEqual([
      ['tests.test_a', 'test errored'],
      ['(no title)', 'test failed'],
    ])
    expect(batch.run.startedAt.getTime()).toBeGreaterThanOrEqual(before)
  })

  it('stores a report over the limit of one batch in parts of one CI run', async () => {
    const { raw, projectId } = await seedToken()
    const tests = Array.from({ length: 5400 }, (_, i) => `<testcase classname="a" name="t${i}"/>`)
    const xml = `<testsuite name="s">${tests.join('')}</testsuite>`

    const first = await post(raw, body({ xml }))
    const replayed = await post(raw, body({ xml }))

    expect(first.statusCode).toBe(202)
    expect(first.json()).toMatchObject({ acceptedExecutions: 5400, deduplicated: false })
    expect(replayed.json()).toEqual({ ...first.json(), deduplicated: true })
    const jobs = await prisma.ingestionJob.findMany({
      where: { projectId },
      orderBy: { idempotencyKey: 'asc' },
    })
    expect(jobs.map((job) => job.idempotencyKey)).toEqual([
      'junit-run-0001-part1',
      'junit-run-0001-part2',
    ])
    expect(first.json()).toMatchObject({ receiptId: jobs[0]?.id })
    const batches = jobs.map((job) => ingestRunBatchSchema.parse(job.payload))
    expect(batches.map((batch) => batch.executions.length)).toEqual([5000, 400])
    expect(batches.map((batch) => batch.resource.ciRunId)).toEqual([
      'junit-run-0001',
      'junit-run-0001',
    ])
  })

  it('answers 400 with the reason for what cannot be stored, and queues nothing', async () => {
    const { raw, projectId } = await seedToken()
    const attempts = '<flakyFailure message="no"/>'.repeat(5001)

    const longKey = await post(raw, body({ idempotencyKey: 'k'.repeat(129) }))
    const oneTest = await post(
      raw,
      body({
        xml: `<testsuite name="s"><testcase classname="a" name="t">${attempts}</testcase></testsuite>`,
      }),
    )

    expect(longKey.statusCode).toBe(400)
    expect(longKey.json()).toMatchObject({
      error: 'invalid_payload',
      issues: [{ path: 'idempotencyKey' }],
    })
    expect(oneTest.statusCode).toBe(400)
    expect(oneTest.json()).toEqual({
      error: 'invalid_payload',
      issues: [
        {
          path: 'executions',
          message: 'one test has more than 5000 attempts, which is the most that can be stored',
        },
      ],
    })
    expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(0)
  })

  it('rejects a payload without run context and an unauthenticated caller', async () => {
    const { raw } = await seedToken()

    const noResource = await post(raw, { idempotencyKey: 'junit-run-0002', xml: JUNIT })
    expect(noResource.statusCode).toBe(400)
    expect(noResource.json()).toMatchObject({ error: 'invalid_payload' })

    const unauthorized = await post('fmk_not_a_real_token', body())
    expect(unauthorized.statusCode).toBe(401)
  })
})
