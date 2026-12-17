import { buildApp } from '@flakemetry/api/app'
import { MAX_REQUEST_BYTES } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken, IngestionQueue } from '@flakemetry/db'
import { exportRunOverOtlp, IngestClient, TestRunRecorder } from '@flakemetry/sdk'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createEventBus, type DomainEventMap } from '../events'
import { createWorker, type Worker } from '../runner'
import { workerMetrics } from '../telemetry'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const drain = async (worker: Worker): Promise<number> => {
  let processed = 0
  for (let attempt = 0; attempt < 20; attempt += 1) {
    processed += await worker.tick()
    const pending = await prisma.ingestionJob.count({ where: { status: { in: ['pending'] } } })
    if (pending === 0) return processed
    await sleep(25)
  }
  return processed
}

const recordRun = (commitSha: string, failFirstAttempt: boolean) => {
  const recorder = new TestRunRecorder({
    project: 'acme/web',
    commitSha,
    branch: 'main',
    ciProvider: 'github_actions',
    trigger: 'push',
    ciRunId: `run-${commitSha}`,
  })
  recorder.startRun(new Date('2026-07-16T10:00:00Z'))
  recorder.record({
    filePath: 'e2e/login.spec.ts',
    suite: 'auth',
    title: 'logs in',
    status: failFirstAttempt ? 'fail' : 'pass',
    attempt: 1,
    startedAt: new Date('2026-07-16T10:00:01Z'),
    durationMs: 1800,
    steps: [
      {
        name: 'open login page',
        kind: 'step',
        startedAt: new Date('2026-07-16T10:00:01Z'),
        durationMs: 200,
        children: [
          {
            name: 'GET /api/session',
            kind: 'http',
            startedAt: new Date('2026-07-16T10:00:01.05Z'),
            durationMs: 50,
            status: failFirstAttempt ? 'error' : 'ok',
          },
        ],
      },
    ],
    ...(failFirstAttempt
      ? { error: { type: 'TimeoutError', message: 'Timeout 30000ms exceeded', stack: 'at login' } }
      : {}),
  })
  if (failFirstAttempt) {
    recorder.record({
      filePath: 'e2e/login.spec.ts',
      suite: 'auth',
      title: 'logs in',
      status: 'flaky',
      attempt: 2,
      retryOfIndex: 0,
      startedAt: new Date('2026-07-16T10:00:03Z'),
      durationMs: 1400,
    })
  }
  recorder.finishRun(failFirstAttempt ? 'failed' : 'passed', new Date('2026-07-16T10:00:05Z'))
  return recorder
}

describe.skipIf(!hasDb)('full ingestion chain', () => {
  let app: ReturnType<typeof buildApp>
  let endpoint: string
  let token: string
  let orgId: string
  let projectId: string

  beforeEach(async () => {
    await prisma.policyChange.deleteMany()
    await prisma.projectPolicy.deleteMany()
    await prisma.flakyScore.deleteMany()
    await prisma.testExecution.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.run.deleteMany()
    await prisma.ingestionJob.deleteMany()
    await prisma.ingestToken.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()

    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    orgId = org.id
    projectId = project.id
    token = generateToken()
    await prisma.ingestToken.create({
      data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(token) },
    })

    app = buildApp({ prisma })
    endpoint = await app.listen({ port: 0, host: '127.0.0.1' })
  })

  afterEach(async () => {
    await app.close()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('carries a real OTLP export through queue and worker into scored rows', async () => {
    const events = createEventBus()
    const processedEvents: DomainEventMap['run.processed'][] = []
    events.on('run.processed', (payload) => processedEvents.push(payload))

    const worker = createWorker(prisma, new IngestionQueue(prisma), { events })

    await exportRunOverOtlp(recordRun('aaa1111', true), 'e2e-run-000001', { endpoint, token })
    expect(await prisma.ingestionJob.count()).toBe(1)

    expect(await drain(worker)).toBe(1)

    const run = await prisma.run.findFirstOrThrow()
    expect(run.commitSha).toBe('aaa1111')
    expect(run.branch).toBe('main')
    expect(run.status).toBe('failed')

    const executions = await prisma.testExecution.findMany({ orderBy: { attempt: 'asc' } })
    expect(executions).toHaveLength(2)
    expect(executions[0]?.status).toBe('fail')
    expect(executions[0]?.errorMessage).toBe('Timeout 30000ms exceeded')
    expect(executions[1]?.status).toBe('flaky')
    expect(executions[1]?.retryOf).toBe(executions[0]?.id)

    const identity = await prisma.testIdentity.findFirstOrThrow()
    expect(identity.filePath).toBe('e2e/login.spec.ts')
    expect(identity.title).toBe('logs in')

    const score = await prisma.flakyScore.findFirstOrThrow()
    expect(score.testIdentityId).toBe(identity.id)
    expect(score.passOnRerunRate).toBeGreaterThan(0)
    expect((score.reasonCodes as { code: string }[]).length).toBeGreaterThan(0)

    expect(processedEvents).toHaveLength(1)
    expect(processedEvents[0]?.executions).toBe(2)
  })

  it('reconstructs the full span tree through the real OTLP chain', async () => {
    const worker = createWorker(prisma, new IngestionQueue(prisma))
    await exportRunOverOtlp(recordRun('aaa1111', true), 'e2e-run-000001', { endpoint, token })
    await drain(worker)

    const run = await prisma.run.findFirstOrThrow()
    expect(run.otelTraceId).toMatch(/^[0-9a-f]{32}$/)

    const execution = await prisma.testExecution.findFirstOrThrow({ where: { attempt: 1 } })
    expect(execution.otelTraceId).toMatch(/^[0-9a-f]{32}$/)
    expect(execution.otelSpanId).toMatch(/^[0-9a-f]{16}$/)

    const spans = execution.spans as {
      spanId: string
      parentSpanId: string | null
      name: string
      kind: string
      status: string
      durationMs: number
    }[]
    expect(spans).toHaveLength(2)

    const step = spans.find((span) => span.kind === 'step')!
    const http = spans.find((span) => span.kind === 'http')!
    expect(step.parentSpanId).toBe(execution.otelSpanId)
    expect(http.parentSpanId).toBe(step.spanId)
    expect(http.status).toBe('error')
    expect(http.durationMs).toBe(50)
  })

  it('accumulates history across runs and stays idempotent on re-delivery', async () => {
    const worker = createWorker(prisma, new IngestionQueue(prisma))

    await exportRunOverOtlp(recordRun('aaa1111', true), 'e2e-run-000001', { endpoint, token })
    await drain(worker)
    await exportRunOverOtlp(recordRun('bbb2222', false), 'e2e-run-000002', { endpoint, token })
    await drain(worker)

    expect(await prisma.run.count()).toBe(2)
    expect(await prisma.testIdentity.count()).toBe(1)
    expect(await prisma.testExecution.count()).toBe(3)

    await exportRunOverOtlp(recordRun('bbb2222', false), 'e2e-run-000002', { endpoint, token })
    expect(await prisma.ingestionJob.count()).toBe(2)
    await drain(worker)

    expect(await prisma.run.count()).toBe(2)
    expect(await prisma.testExecution.count()).toBe(3)
  })

  it('records how long a run took from acceptance to processed, and only once it is', async () => {
    const original = workerMetrics.timeToProcessed
    const record = vi.fn()
    workerMetrics.timeToProcessed = { record } as unknown as typeof original
    try {
      const worker = createWorker(prisma, new IngestionQueue(prisma))
      await exportRunOverOtlp(recordRun('aaa1111', true), 'e2e-run-000001', { endpoint, token })
      await prisma.ingestionJob.updateMany({ data: { payload: { broken: true } } })
      await drain(worker)
      expect(record).not.toHaveBeenCalled()

      await exportRunOverOtlp(recordRun('bbb2222', false), 'e2e-run-000002', { endpoint, token })
      await drain(worker)

      expect(record).toHaveBeenCalledTimes(1)
      expect(record.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(0)
    } finally {
      workerMetrics.timeToProcessed = original
    }
  })

  it('applies the project policy the worker loads from the database', async () => {
    await prisma.projectPolicy.create({
      data: { projectId, orgId, flakyThreshold: 0.01, minSamples: 1 },
    })

    const worker = createWorker(prisma, new IngestionQueue(prisma))
    await exportRunOverOtlp(recordRun('aaa1111', true), 'e2e-run-000001', { endpoint, token })
    await drain(worker)

    const scored = await prisma.flakyScore.findFirstOrThrow()
    expect(scored.quarantineCandidate).toBe(true)
  })

  it('stores a run larger than one request as one run, and once when it is sent twice', async () => {
    const tests = 200
    const steps = 40
    const body = 'x'.repeat(1_200)
    const startedAt = new Date('2026-07-16T10:00:00Z')
    const recorder = new TestRunRecorder({
      project: 'acme/web',
      commitSha: 'ccc3333',
      branch: 'main',
      ciProvider: 'github_actions',
      trigger: 'push',
      ciRunId: 'run-large',
    })
    recorder.startRun(startedAt)
    for (let index = 0; index < tests; index += 1) {
      recorder.record({
        filePath: `e2e/checkout-${index % 50}.spec.ts`,
        suite: 'checkout',
        title: `checkout ${index}`,
        status: 'pass',
        startedAt,
        durationMs: 90,
        steps: Array.from({ length: steps }, (_, step) => ({
          name: `locator.click(getByRole('button', { name: 'Save ${step}' }))`,
          kind: 'step' as const,
          startedAt,
          durationMs: 1,
          attributes: { body },
        })),
      })
    }
    recorder.finishRun('passed', startedAt)
    const batch = recorder.toIngestBatch('e2e-run-large')
    expect(Buffer.byteLength(JSON.stringify(batch))).toBeGreaterThan(MAX_REQUEST_BYTES)
    const worker = createWorker(prisma, new IngestionQueue(prisma))

    await exportRunOverOtlp(recorder, 'e2e-run-large', { endpoint, token })
    await worker.tick()
    await drain(worker)
    const resent = await new IngestClient({ endpoint, token }).send(batch)
    await worker.tick()
    await drain(worker)

    expect(resent.ok).toBe(true)
    const runs = await prisma.run.findMany({ include: { executions: true } })
    expect(runs).toHaveLength(1)
    expect(runs[0]!.executions).toHaveLength(tests)
    const stored = runs[0]!.executions.map(({ spans }) => (spans as unknown[]).length)
    expect(new Set(stored)).toEqual(new Set([steps]))
  }, 60_000)
})
