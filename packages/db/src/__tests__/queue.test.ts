import { randomUUID } from 'node:crypto'

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createPrismaClient } from '../index'
import { clearDeadPayloads, clearFinishedPayloads, IngestionQueue } from '../queue'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const seedProject = async () => {
  const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${randomUUID()}` } })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: 'Web', slug: 'web' },
  })
  return { orgId: org.id, projectId: project.id }
}

const payload = (key: string) => ({ idempotencyKey: key, executions: [] })

describe.skipIf(!hasDb)('IngestionQueue', () => {
  beforeEach(async () => {
    await prisma.ingestionJob.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('enqueues a job and deduplicates by idempotency key', async () => {
    const { orgId, projectId } = await seedProject()
    const queue = new IngestionQueue(prisma)

    const first = await queue.enqueue({
      orgId,
      projectId,
      idempotencyKey: 'run-1',
      payload: payload('run-1'),
    })
    const second = await queue.enqueue({
      orgId,
      projectId,
      idempotencyKey: 'run-1',
      payload: payload('run-1'),
    })

    expect(first.deduplicated).toBe(false)
    expect(second.deduplicated).toBe(true)
    expect(second.jobId).toBe(first.jobId)
    expect(await prisma.ingestionJob.count()).toBe(1)
  })

  it('stores no credential from an error, its stack or a span', async () => {
    const { orgId, projectId } = await seedProject()
    const error = {
      type: 'Error',
      message: 'login as a@example.com with password=hunter2longsecret',
      stack: 'at call (postgres://user:p4ss@db:5432/app)',
    }
    const batch = {
      idempotencyKey: 'run-secret',
      executions: [
        { title: 'logs in', error, spans: [{ name: 'POST /login', error }] },
        { title: 'passes', error: null },
      ],
    }

    await new IngestionQueue(prisma).enqueue({
      orgId,
      projectId,
      idempotencyKey: 'run-secret',
      payload: batch,
    })

    const scrubbed = {
      type: 'Error',
      message: 'login as a@example.com with password=[REDACTED]',
      stack: 'at call (postgres://[REDACTED]@db:5432/app)',
    }
    const job = await prisma.ingestionJob.findFirstOrThrow()
    expect(job.payload).toEqual({
      idempotencyKey: 'run-secret',
      executions: [
        { title: 'logs in', error: scrubbed, spans: [{ name: 'POST /login', error: scrubbed }] },
        { title: 'passes', error: null },
      ],
    })
  })

  it.each([
    ['a NUL', '\0'],
    ['the first half of a surrogate pair', '\ud83d'],
    ['the second half of a surrogate pair', '\ude00'],
  ])('replaces %s in every string of a batch, its keys included', async (_kind, character) => {
    const { orgId, projectId } = await seedProject()
    const queue = new IngestionQueue(prisma)
    const batchWith = (text: string) => ({
      idempotencyKey: `run${text}1`,
      resource: { branch: `main${text}` },
      executions: [
        {
          title: `reads ${text} 😀`,
          params: {
            [`case${text}`]: [`a${text}`, { [`deep${text}`]: text }],
            count: 1,
            none: null,
          },
          error: { message: `got ${text}${text}`, stack: `at ${text}` },
          spans: [{ name: text, attributes: { [text]: text } }],
        },
      ],
    })
    const received = batchWith(character)
    const job = { orgId, projectId, idempotencyKey: received.idempotencyKey, payload: received }

    const first = await queue.enqueue(job)
    const retried = await queue.enqueue(job)

    const stored = await prisma.ingestionJob.findFirstOrThrow()
    expect(stored.payload).toEqual(batchWith('\ufffd'))
    expect(stored.idempotencyKey).toBe('run\ufffd1')
    expect(first.deduplicated).toBe(false)
    expect(retried).toEqual({ jobId: first.jobId, deduplicated: true })
  })

  describe('a repeated key with different results', () => {
    const job = (key: string, title: string, durationMs = 100) => ({
      idempotencyKey: key,
      executions: [
        { filePath: 'a.spec.ts', suite: '', title, status: 'pass', attempt: 1, durationMs },
      ],
    })

    it('stores every job of a matrix instead of dropping them as re-deliveries', async () => {
      const { orgId, projectId } = await seedProject()
      const queue = new IngestionQueue(prisma)
      const key = 'github_actions-1-1'

      const results = []
      for (const durationMs of [100, 200, 300]) {
        results.push(
          await queue.enqueue({
            orgId,
            projectId,
            idempotencyKey: key,
            payload: job(key, 'logs in', durationMs),
          }),
        )
      }

      expect(results.map((result) => result.deduplicated)).toEqual([false, false, false])
      expect(new Set(results.map((result) => result.jobId)).size).toBe(3)
    })

    it('keeps the stored key and the key inside the batch in step, since the worker reads the latter', async () => {
      const { orgId, projectId } = await seedProject()
      const queue = new IngestionQueue(prisma)
      const key = 'github_actions-2-1'

      await queue.enqueue({ orgId, projectId, idempotencyKey: key, payload: job(key, 'first') })
      await queue.enqueue({ orgId, projectId, idempotencyKey: key, payload: job(key, 'second') })

      const jobs = await prisma.ingestionJob.findMany({ where: { projectId } })
      expect(jobs).toHaveLength(2)
      for (const row of jobs) {
        expect((row.payload as { idempotencyKey: string }).idempotencyKey).toBe(row.idempotencyKey)
      }
    })

    it('still deduplicates when any job of the matrix is delivered again', async () => {
      const { orgId, projectId } = await seedProject()
      const queue = new IngestionQueue(prisma)
      const key = 'github_actions-3-1'
      const send = (title: string) =>
        queue.enqueue({ orgId, projectId, idempotencyKey: key, payload: job(key, title) })

      const first = await send('first')
      const second = await send('second')
      const firstAgain = await send('first')
      const secondAgain = await send('second')

      expect(firstAgain).toEqual({ jobId: first.jobId, deduplicated: true })
      expect(secondAgain).toEqual({ jobId: second.jobId, deduplicated: true })
      expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(2)
    })

    it('stays within the longest key the batch schema accepts', async () => {
      const { orgId, projectId } = await seedProject()
      const queue = new IngestionQueue(prisma)
      const key = 'k'.repeat(128)

      await queue.enqueue({ orgId, projectId, idempotencyKey: key, payload: job(key, 'first') })
      await queue.enqueue({ orgId, projectId, idempotencyKey: key, payload: job(key, 'second') })

      const jobs = await prisma.ingestionJob.findMany({ where: { projectId } })
      expect(jobs).toHaveLength(2)
      expect(Math.max(...jobs.map((row) => row.idempotencyKey.length))).toBeLessThanOrEqual(128)
    })

    it('treats a job stored before digests existed as the same batch', async () => {
      const { orgId, projectId } = await seedProject()
      const queue = new IngestionQueue(prisma)
      const key = 'github_actions-4-1'
      await prisma.ingestionJob.create({
        data: { orgId, projectId, idempotencyKey: key, payload: job(key, 'old') },
      })

      const result = await queue.enqueue({
        orgId,
        projectId,
        idempotencyKey: key,
        payload: job(key, 'new'),
      })

      expect(result.deduplicated).toBe(true)
    })
  })

  it('dequeues with skip-locked, marks processing and hides the job from a second dequeue', async () => {
    const { orgId, projectId } = await seedProject()
    const queue = new IngestionQueue(prisma)
    await queue.enqueue({ orgId, projectId, idempotencyKey: 'a', payload: payload('a') })
    await queue.enqueue({ orgId, projectId, idempotencyKey: 'b', payload: payload('b') })

    const batch = await queue.dequeue(2)
    expect(batch).toHaveLength(2)
    expect(batch[0]?.attempts).toBe(1)

    const empty = await queue.dequeue(2)
    expect(empty).toHaveLength(0)
  })

  it('hands back a batch oldest first, so a replay is processed in the order it was sent', async () => {
    const { orgId, projectId } = await seedProject()
    const queue = new IngestionQueue(prisma)

    const keys = Array.from({ length: 40 }, (_, index) => `run-${index}`)
    for (const key of keys) {
      await queue.enqueue({ orgId, projectId, idempotencyKey: key, payload: payload(key) })
      await new Promise((resolve) => setTimeout(resolve, 3))
    }

    const processed: string[] = []
    for (;;) {
      const jobs = await queue.dequeue(5)
      if (jobs.length === 0) break
      expect(jobs.length).toBeLessThanOrEqual(5)
      processed.push(...jobs.map((job) => job.idempotencyKey))
    }

    expect(processed).toEqual(keys)
  })

  it('goes round the projects, so a long queue of one does not hold up the others', async () => {
    const queue = new IngestionQueue(prisma)
    const enqueue = async (tenant: { orgId: string; projectId: string }, key: string) => {
      await queue.enqueue({ ...tenant, idempotencyKey: key, payload: payload(key) })
      await new Promise((resolve) => setTimeout(resolve, 3))
    }
    const [busy, quiet, late] = [await seedProject(), await seedProject(), await seedProject()]
    for (const key of ['busy-1', 'busy-2', 'busy-3', 'busy-4']) await enqueue(busy, key)
    for (const key of ['quiet-1', 'quiet-2']) await enqueue(quiet, key)

    const taken: string[] = []
    const takeOne = async () => {
      const [job] = await queue.dequeue(1)
      taken.push(job!.idempotencyKey)
    }
    for (let turn = 0; turn < 3; turn += 1) await takeOne()
    await enqueue(late, 'late-1')
    for (let turn = 0; turn < 4; turn += 1) await takeOne()

    expect(taken).toEqual(['busy-1', 'quiet-1', 'busy-2', 'late-1', 'quiet-2', 'busy-3', 'busy-4'])
  })

  const endLeases = () => prisma.$executeRaw`
    UPDATE ingestion_job SET visible_at = now() - interval '1 second' WHERE status = 'processing'
  `

  describe('the lease of a job', () => {
    const claimed = async (queue: IngestionQueue) => {
      const tenant = await seedProject()
      await queue.enqueue({ ...tenant, idempotencyKey: 'run', payload: payload('run') })
      const [job] = await queue.dequeue(1)
      return job!
    }
    const stored = (id: string) => prisma.ingestionJob.findUniqueOrThrow({ where: { id } })

    it('lasts longer when the worker renews it', async () => {
      const queue = new IngestionQueue(prisma)
      const job = await claimed(queue)
      await endLeases()

      expect(await queue.renew(job)).toBe(true)

      expect(await new IngestionQueue(prisma).dequeue(1)).toEqual([])
      await expect(queue.confirm(job)).resolves.toBeUndefined()
      await queue.complete(job)
      expect(await stored(job.id)).toMatchObject({ status: 'done', attempts: 1 })
    })

    it('is not renewed once the job waits for its next try', async () => {
      const queue = new IngestionQueue(prisma, { baseBackoffMs: 0 })
      const job = await claimed(queue)
      expect(await queue.fail(job, 'boom')).toBe('retry')

      expect(await queue.renew(job)).toBe(false)
      expect(await queue.dequeue(1)).toMatchObject([{ id: job.id, attempts: 2 }])
    })

    it('belongs to the worker that took the job last', async () => {
      const queue = new IngestionQueue(prisma)
      const first = await claimed(queue)
      await endLeases()
      const [second] = await new IngestionQueue(prisma).dequeue(1)

      expect(await queue.renew(first)).toBe(false)
      await expect(queue.confirm(first)).rejects.toThrow('no longer holds the run')
      await queue.complete(first)
      expect(await queue.fail(first, 'late')).toBe('taken')

      expect(await stored(first.id)).toMatchObject({
        status: 'processing',
        attempts: 2,
        lastError: null,
      })
      await queue.complete(second!)
      expect(await stored(first.id)).toMatchObject({ status: 'done' })
    })
  })

  describe('a job whose worker died every time', () => {
    const enqueued = async (queue: IngestionQueue, key: string): Promise<string> => {
      const { orgId, projectId } = await seedProject()
      const { jobId } = await queue.enqueue({
        orgId,
        projectId,
        idempotencyKey: key,
        payload: payload(key),
      })
      return jobId
    }

    const dieUntilTheLimit = async (queue: IngestionQueue, jobId: string, attempts: number) => {
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        expect(await queue.dequeue(1)).toMatchObject([{ id: jobId, attempts: attempt }])
        expect(await queue.dequeue(1)).toEqual([])
        await endLeases()
      }
    }

    it('goes to the dead letter queue instead of to the next worker', async () => {
      const queue = new IngestionQueue(prisma, { maxAttempts: 3 })
      const jobId = await enqueued(queue, 'poison')
      await dieUntilTheLimit(queue, jobId, 3)
      const untilNow = await prisma.ingestionJob.findUniqueOrThrow({ where: { id: jobId } })
      expect(untilNow.status).toBe('processing')

      const deadLettered = vi.fn()
      expect(await queue.dequeue(1, deadLettered)).toEqual([])

      const dead = await prisma.ingestionJob.findUniqueOrThrow({ where: { id: jobId } })
      expect(dead.status).toBe('dead')
      expect(dead.attempts).toBe(3)
      expect(dead.lastError).toContain('no attempts left')
      expect(dead.payload).toEqual(untilNow.payload)
      expect(dead.updatedAt.getTime()).toBeGreaterThan(untilNow.updatedAt.getTime())
      expect(deadLettered.mock.calls).toEqual([[{ id: jobId, attempts: 3, error: dead.lastError }]])

      expect(await queue.depth()).toBe(0)
      expect(await queue.dequeue(1, deadLettered)).toEqual([])
      expect(deadLettered).toHaveBeenCalledTimes(1)
    })

    it('does not hold up the job behind it', async () => {
      const queue = new IngestionQueue(prisma, { maxAttempts: 1 })
      await dieUntilTheLimit(queue, await enqueued(queue, 'poison'), 1)
      const next = await enqueued(queue, 'healthy')

      expect(await queue.dequeue(1)).toMatchObject([{ id: next, attempts: 1 }])
    })

    it('is given up on once when two workers look at the same time', async () => {
      const queue = new IngestionQueue(prisma, { maxAttempts: 1 })
      await dieUntilTheLimit(queue, await enqueued(queue, 'poison'), 1)

      const deadLettered = vi.fn()
      await Promise.all([1, 2, 3, 4].map(() => queue.dequeue(1, deadLettered)))

      expect(deadLettered).toHaveBeenCalledTimes(1)
    })
  })

  it('completes a job and reflects it in depth', async () => {
    const { orgId, projectId } = await seedProject()
    const queue = new IngestionQueue(prisma)
    const { jobId } = await queue.enqueue({
      orgId,
      projectId,
      idempotencyKey: 'c',
      payload: payload('c'),
    })

    expect(await queue.depth()).toBe(1)
    await queue.complete({ id: jobId, attempts: 0 })
    expect(await queue.depth()).toBe(0)
  })

  it('makes a freshly enqueued job immediately visible to dequeue', async () => {
    const { orgId, projectId } = await seedProject()
    const queue = new IngestionQueue(prisma)

    for (let round = 0; round < 25; round += 1) {
      await queue.enqueue({
        orgId,
        projectId,
        idempotencyKey: `immediate-${round}`,
        payload: payload('immediate'),
      })
      const batch = await queue.dequeue(1)
      expect(batch).toHaveLength(1)
      await queue.complete(batch[0]!)
    }
  })

  it('counts in-flight jobs in depth so backpressure sees the real backlog', async () => {
    const { orgId, projectId } = await seedProject()
    const queue = new IngestionQueue(prisma)
    const { jobId } = await queue.enqueue({
      orgId,
      projectId,
      idempotencyKey: 'inflight',
      payload: payload('inflight'),
    })

    const [job] = await queue.dequeue(1)
    expect(job?.id).toBe(jobId)
    expect(await queue.depth()).toBe(1)

    await queue.complete(job!)
    expect(await queue.depth()).toBe(0)
  })

  it('retries below the attempt cap and dead-letters at the cap', async () => {
    const { orgId, projectId } = await seedProject()
    const queue = new IngestionQueue(prisma, { maxAttempts: 2, baseBackoffMs: 5_000 })
    const { jobId } = await queue.enqueue({
      orgId,
      projectId,
      idempotencyKey: 'd',
      payload: payload('d'),
    })

    await prisma.ingestionJob.update({ where: { id: jobId }, data: { attempts: 1 } })
    const beforeFail = Date.now()
    expect(await queue.fail({ id: jobId, attempts: 1 }, 'boom')).toBe('retry')
    const retried = await prisma.ingestionJob.findUniqueOrThrow({ where: { id: jobId } })
    expect(retried.status).toBe('pending')
    expect(retried.visibleAt.getTime()).toBeGreaterThanOrEqual(beforeFail)

    await prisma.ingestionJob.update({ where: { id: jobId }, data: { attempts: 2 } })
    expect(await queue.fail({ id: jobId, attempts: 2 }, 'boom again')).toBe('dead')

    const dead = await prisma.ingestionJob.findUniqueOrThrow({ where: { id: jobId } })
    expect(dead.status).toBe('dead')
    expect(dead.lastError).toBe('boom again')
  })

  describe('the payload of a settled job', () => {
    const report = (title: string) => ({
      idempotencyKey: 'run-1',
      executions: [
        {
          filePath: 'e2e/login.spec.ts',
          suite: 'auth',
          title,
          status: 'fail',
          attempt: 1,
          durationMs: 10,
          error: { message: 'expected the cart to be empty', stack: 'at cart.ts:1' },
        },
      ],
    })

    it('is gone when the job is done, and the same run sent again is still recognised', async () => {
      const { orgId, projectId } = await seedProject()
      const queue = new IngestionQueue(prisma)
      const input = { orgId, projectId, idempotencyKey: 'run-1' }
      const { jobId } = await queue.enqueue({ ...input, payload: report('logs in') })
      const queued = await prisma.ingestionJob.findUniqueOrThrow({ where: { id: jobId } })
      const [job] = await queue.dequeue(1)

      await queue.complete(job!)

      expect(await prisma.ingestionJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({
        status: 'done',
        payload: null,
        idempotencyKey: 'run-1',
        contentDigest: queued.contentDigest,
      })
      expect(queued.contentDigest).toEqual(expect.any(String))
      expect(await queue.enqueue({ ...input, payload: report('logs in') })).toEqual({
        jobId,
        deduplicated: true,
      })
      expect(await queue.depth()).toBe(0)
      const other = await queue.enqueue({ ...input, payload: report('logs out') })
      expect(other.deduplicated).toBe(false)
      expect(other.jobId).not.toBe(jobId)
    })

    it.each([
      ['with attempts left', 5],
      ['on its last attempt', 1],
    ])('a job another worker finished stays done when this one fails %s', async (_name, limit) => {
      const { orgId, projectId } = await seedProject()
      const queue = new IngestionQueue(prisma, { maxAttempts: limit })
      const { jobId } = await queue.enqueue({
        orgId,
        projectId,
        idempotencyKey: 'run-1',
        payload: report('logs in'),
      })
      const [job] = await queue.dequeue(1)
      await queue.complete(job!)

      expect(await queue.fail(job!, 'too late')).toBe('taken')

      expect(await prisma.ingestionJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({
        status: 'done',
        lastError: null,
      })
    })

    const seedJobs = async (status: string, count: number, updatedAt = new Date()) => {
      const tenant = await seedProject()
      await prisma.$executeRaw`
        INSERT INTO ingestion_job (
          id, org_id, project_id, idempotency_key, payload, content_digest, status, updated_at
        )
        SELECT gen_random_uuid(), ${tenant.orgId}::uuid, ${tenant.projectId}::uuid, 'run-' || n,
               jsonb_build_object('run', n), 'digest-' || n, ${status}::"IngestionJobStatus",
               ${updatedAt}::timestamp
        FROM generate_series(1, ${count}::int) AS n
      `
      return tenant.projectId
    }
    const withPayload = (projectId: string) =>
      prisma.$queryRaw<{ kept: number }[]>`
        SELECT count(payload)::int AS kept FROM ingestion_job
        WHERE project_id = ${projectId}::uuid
      `.then(([row]) => row?.kept)

    it('is cleared for jobs an earlier version finished, in as many batches as it takes', async () => {
      const finishedAt = new Date('2026-10-01T08:00:00Z')
      const finished = await seedJobs('done', 450, finishedAt)
      const unsettled = await Promise.all([
        seedJobs('pending', 2),
        seedJobs('processing', 2),
        seedJobs('dead', 2),
      ])

      expect(await clearFinishedPayloads(prisma)).toBe(450)

      expect(await withPayload(finished)).toBe(0)
      for (const projectId of unsettled) expect(await withPayload(projectId)).toBe(2)
      const jobs = await prisma.ingestionJob.findMany({
        where: { projectId: finished },
        select: { idempotencyKey: true, contentDigest: true, status: true, updatedAt: true },
      })
      expect(new Set(jobs.map(({ idempotencyKey }) => idempotencyKey)).size).toBe(450)
      expect(jobs.every(({ contentDigest }) => contentDigest?.startsWith('digest-'))).toBe(true)
      expect(jobs.every(({ status }) => status === 'done')).toBe(true)
      expect(jobs.every(({ updatedAt }) => updatedAt.getTime() === finishedAt.getTime())).toBe(true)
      expect(await clearFinishedPayloads(prisma)).toBe(0)
    })

    it('is kept for a dead job until the day it is asked for, in its own project', async () => {
      const died = await seedJobs('dead', 3, new Date('2026-11-01T00:00:00Z'))
      const elsewhere = await seedJobs('dead', 3, new Date('2026-11-01T00:00:00Z'))

      expect(await clearDeadPayloads(prisma, died, new Date('2026-11-01T00:00:00Z'))).toBe(0)
      expect(await clearDeadPayloads(prisma, died, new Date('2026-11-01T00:00:01Z'))).toBe(3)

      expect(await withPayload(died)).toBe(0)
      expect(await withPayload(elsewhere)).toBe(3)
    })

    it('does not wait for a job that another sweep is clearing', async () => {
      const projectId = await seedJobs('done', 2)
      const [held] = await prisma.ingestionJob.findMany({ where: { projectId }, take: 1 })

      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM ingestion_job WHERE id = ${held!.id}::uuid FOR UPDATE
        `
        expect(await clearFinishedPayloads(prisma)).toBe(1)
      })

      expect(await clearFinishedPayloads(prisma)).toBe(1)
    })
  })
})
