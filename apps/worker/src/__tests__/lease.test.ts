import { randomUUID } from 'node:crypto'

import type { LlmProvider, LlmRequest, LlmResult } from '@flakemetry/ai'
import type { FlakemetryPlugin, IngestRunBatch } from '@flakemetry/contracts'
import { createPrismaClient, IngestionQueue } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createEventBus } from '../events'
import { processJob } from '../processor'
import { createWorker, RCA_SHARE_OF_LEASE } from '../runner'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const LEASE_MS = 2_000
const STARTED_AT = new Date('2026-11-30T10:00:00Z')

const failingRun = (message: string): IngestRunBatch => ({
  contractVersion: '0.1.0',
  idempotencyKey: randomUUID(),
  resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
  run: { status: 'failed', startedAt: STARTED_AT },
  executions: [
    {
      filePath: 'tests/data-driven/rooms.data.test.ts',
      suite: 'room creation dataset',
      title: `room case ${message}`,
      status: 'fail',
      attempt: 1,
      startedAt: STARTED_AT,
      durationMs: 120,
      error: { type: 'AssertionError', message },
    },
  ],
})

const neverAnswering = (): LlmProvider => ({
  name: 'slow',
  model: 'slow-model',
  complete: vi.fn(
    (request: LlmRequest) =>
      new Promise<LlmResult>((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => reject(request.signal?.reason))
      }),
  ),
})

describe.skipIf(!hasDb)('a slow analysis and the queue lease', () => {
  beforeEach(async () => {
    await prisma.rcaReport.deleteMany()
    await prisma.errorSignature.deleteMany()
    await prisma.errorCluster.deleteMany()
    await prisma.flakyScore.deleteMany()
    await prisma.testExecution.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.run.deleteMany()
    await prisma.ingestionJob.deleteMany()
    await prisma.projectPolicy.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('neither hands a job to a second worker nor dead-letters it while analyses run long', async () => {
    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${randomUUID()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Booker', slug: 'booker' },
    })
    await prisma.projectPolicy.create({
      data: {
        orgId: org.id,
        projectId: project.id,
        aiRcaEnabled: true,
        aiDailyTokenBudget: 100_000,
      },
    })

    const queue = new IngestionQueue(prisma, { visibilityTimeoutMs: LEASE_MS })
    const secondWorker = new IngestionQueue(prisma, { visibilityTimeoutMs: LEASE_MS })
    for (const message of [
      'room creation answered with an unexpected status',
      'booking lookup lost its connection to the server',
    ]) {
      await queue.enqueue({
        orgId: org.id,
        projectId: project.id,
        idempotencyKey: randomUUID(),
        payload: JSON.parse(JSON.stringify(failingRun(message))),
      })
    }

    const provider = neverAnswering()
    const worker = createWorker(prisma, queue, { provider, batchSize: 5 })
    const started = Date.now()
    const ticking = worker.tick()
    await new Promise((resolve) => setTimeout(resolve, LEASE_MS * 1.2))
    const stolen = await secondWorker.dequeue(5)
    const processed = await ticking

    expect(processed).toBe(2)
    expect(stolen).toEqual([])
    expect(provider.complete).toHaveBeenCalledTimes(2)
    expect(Date.now() - started).toBeLessThan(LEASE_MS * (1 + RCA_SHARE_OF_LEASE) + 1_000)

    const jobs = await prisma.ingestionJob.findMany({ where: { projectId: project.id } })
    expect(jobs.map((job) => [job.status, job.attempts, job.lastError])).toEqual([
      ['done', 1, null],
      ['done', 1, null],
    ])
    expect(await secondWorker.dequeue(5)).toEqual([])
  })

  const seedJob = async (queue: IngestionQueue) => {
    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${randomUUID()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Booker', slug: 'booker' },
    })
    const tenant = { orgId: org.id, projectId: project.id }
    const batch = failingRun('room creation answered with an unexpected status')
    const { jobId } = await queue.enqueue({
      ...tenant,
      idempotencyKey: batch.idempotencyKey,
      payload: JSON.parse(JSON.stringify(batch)),
    })
    return { tenant, batch, jobId }
  }

  const pluginThat = (work: () => Promise<unknown>): FlakemetryPlugin => ({
    name: 'slow-step',
    apiVersion: 1,
    analyze: async () => {
      await work()
      return []
    },
  })

  const endLease = () => prisma.$executeRaw`
    UPDATE ingestion_job SET visible_at = now() - interval '1 second' WHERE status = 'processing'
  `

  it('keeps a job for as long as the worker is busy with it', async () => {
    const leaseMs = 600
    const queue = new IngestionQueue(prisma, { visibilityTimeoutMs: leaseMs })
    const secondWorker = new IngestionQueue(prisma, { visibilityTimeoutMs: leaseMs })
    const { jobId } = await seedJob(queue)
    const stolen: unknown[] = []
    const slowStep = pluginThat(async () => {
      for (let look = 0; look < 10; look += 1) {
        await new Promise((resolve) => setTimeout(resolve, leaseMs / 4))
        stolen.push(...(await secondWorker.dequeue(1)))
      }
    })

    await createWorker(prisma, queue, { provider: null, plugins: [slowStep] }).tick()

    expect(stolen).toEqual([])
    expect(await prisma.ingestionJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({
      status: 'done',
      attempts: 1,
    })
  })

  it('leaves a job to the worker that took it over', async () => {
    const queue = new IngestionQueue(prisma)
    const { jobId } = await seedJob(queue)
    const takeOver = pluginThat(async () => {
      await endLease()
      expect(await new IngestionQueue(prisma).dequeue(1)).toMatchObject([{ id: jobId }])
    })
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const events = createEventBus()
    const processed = vi.fn()
    events.on('run.processed', processed)

    await createWorker(prisma, queue, { provider: null, plugins: [takeOver], events }).tick()
    const logged = log.mock.calls.map(([line]) => String(line)).join('')
    log.mockRestore()

    expect(processed).not.toHaveBeenCalled()
    expect(logged).toContain('another worker had taken it')
    expect(await prisma.ingestionJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({
      status: 'processing',
      attempts: 2,
      lastError: null,
    })
  })

  it('stores nothing of a run that another worker has taken over', async () => {
    const queue = new IngestionQueue(prisma)
    const { tenant, batch } = await seedJob(queue)
    const [claimed] = await queue.dequeue(1)
    await endLease()
    const [takenOver] = await new IngestionQueue(prisma).dequeue(1)
    const processAs = (job: typeof claimed) =>
      processJob(prisma, batch, {
        ...tenant,
        now: STARTED_AT,
        confirmLease: (client) => queue.confirm(job!, client),
      })

    await expect(processAs(claimed)).rejects.toThrow('no longer holds the run')
    expect(await prisma.run.count()).toBe(0)
    expect(await prisma.testIdentity.count()).toBe(0)

    await processAs(takenOver)
    expect(await prisma.run.count()).toBe(1)
  })
})
