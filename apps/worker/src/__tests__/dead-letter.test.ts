import { randomUUID } from 'node:crypto'

import type { FlakemetryPlugin, IngestRunBatch } from '@flakemetry/contracts'
import { createPrismaClient, IngestionQueue } from '@flakemetry/db'
import { getIngestionHealth } from '@flakemetry/queries'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createWorker } from '../runner'
import { workerMetrics } from '../telemetry'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const MAX_ATTEMPTS = 2
const STARTED_AT = new Date('2026-12-01T10:00:00Z')

const run = (): IngestRunBatch => ({
  contractVersion: '0.1.0',
  idempotencyKey: randomUUID(),
  resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
  run: { status: 'passed', startedAt: STARTED_AT },
  executions: [
    {
      filePath: 'e2e/login.spec.ts',
      suite: 'auth',
      title: 'logs in',
      status: 'pass',
      attempt: 1,
      startedAt: STARTED_AT,
      durationMs: 120,
    },
  ],
})

describe.skipIf(!hasDb)('a run that stops the worker', () => {
  const queue = new IngestionQueue(prisma, { maxAttempts: MAX_ATTEMPTS, baseBackoffMs: 0 })
  let tenant = { orgId: '', projectId: '' }

  beforeEach(async () => {
    await prisma.org.deleteMany()
    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${randomUUID()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    tenant = { orgId: org.id, projectId: project.id }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(() => prisma.$disconnect())

  const enqueue = async (payload: unknown = run()): Promise<string> => {
    const { jobId } = await queue.enqueue({
      ...tenant,
      idempotencyKey: randomUUID(),
      payload: JSON.parse(JSON.stringify(payload)),
    })
    return jobId
  }

  const stopTheWorkerOnEveryAttempt = async (): Promise<void> => {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      await queue.dequeue(1)
      await prisma.$executeRaw`
        UPDATE ingestion_job SET visible_at = now() - interval '1 second'
        WHERE status = 'processing'
      `
    }
  }

  const counted = async (work: () => Promise<unknown>) => {
    const failed = vi.fn()
    const deadLettered = vi.fn()
    vi.spyOn(workerMetrics, 'jobsFailed', 'get').mockReturnValue({ add: failed })
    vi.spyOn(workerMetrics, 'jobsDeadLettered', 'get').mockReturnValue({ add: deadLettered })
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    await work()
    const seen = {
      failed: failed.mock.calls,
      deadLettered: deadLettered.mock.calls,
      log: log.mock.calls.map(([line]) => /failed \(\w+\)/.exec(String(line))?.[0]),
    }
    vi.restoreAllMocks()
    return seen
  }

  it('is seen like a run that failed on every attempt', async () => {
    const worker = createWorker(prisma, queue, { provider: null })
    const broken = await enqueue({ broken: true })
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
      vi.spyOn(process.stderr, 'write').mockReturnValue(true)
      const [job] = await queue.dequeue(1)
      expect(job?.id).toBe(broken)
      expect(await queue.fail(job!, 'not a run')).toBe('retry')
    }
    const byFail = await counted(() => worker.tick())

    const deadly = await enqueue()
    await stopTheWorkerOnEveryAttempt()
    const byDequeue = await counted(() => worker.tick())

    expect(byDequeue).toEqual(byFail)
    expect(byDequeue.deadLettered).toEqual([[1]])
    expect(byDequeue.log).toEqual(['failed (dead)'])

    const health = await getIngestionHealth(prisma, tenant.projectId)
    expect(health.failed).toBe(2)
    expect(health.recent.map(({ id, attempts }) => ({ id, attempts }))).toEqual([
      { id: deadly, attempts: MAX_ATTEMPTS },
      { id: broken, attempts: MAX_ATTEMPTS },
    ])
    expect(health.recent[0]?.lastError).toContain('the worker stopped before it finished this run')
    expect(await prisma.run.count({ where: { projectId: tenant.projectId } })).toBe(0)
  })

  it('costs the runs that wait behind it no attempt', async () => {
    const seen: [string, number][][] = []
    const onlooker: FlakemetryPlugin = {
      name: 'onlooker',
      apiVersion: 1,
      analyze: async () => {
        const jobs = await prisma.ingestionJob.findMany({ orderBy: { createdAt: 'asc' } })
        seen.push(jobs.map(({ status, attempts }) => [status, attempts]))
        return []
      },
    }
    for (let job = 0; job < 3; job += 1) await enqueue()

    await createWorker(prisma, queue, { provider: null, plugins: [onlooker] }).tick()

    expect(seen[0]).toEqual([
      ['processing', 1],
      ['pending', 0],
      ['pending', 0],
    ])
    expect(seen).toHaveLength(3)
  })

  it('is not counted as failed when another worker finished it first', async () => {
    const worker = createWorker(prisma, queue, { provider: null })
    const job = await enqueue({ broken: true })
    const fail = queue.fail.bind(queue)

    const seen = await counted(() => {
      vi.spyOn(queue, 'fail').mockImplementation(async (claimed, error) => {
        await queue.complete(claimed)
        return fail(claimed, error)
      })
      return worker.tick()
    })

    expect(seen).toEqual({ failed: [], deadLettered: [], log: [undefined] })
    expect(await prisma.ingestionJob.findUniqueOrThrow({ where: { id: job } })).toMatchObject({
      status: 'done',
      payload: null,
      lastError: null,
    })
  })
})
