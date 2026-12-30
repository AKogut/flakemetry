import { RESOURCE_ATTR } from '@flakemetry/contracts'
import { storedName } from '@flakemetry/core'
import { createPrismaClient, IngestionQueue, OtlpStaging } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { getProgressWithoutRun } from '../commit-progress'
import { getRunSummaryByCommit } from '../summary'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const queue = new IngestionQueue(prisma)

const COMMIT = 'feed673'
const START = new Date('2026-12-18T10:00:00Z')

interface Tenant {
  orgId: string
  projectId: string
}

interface Origin {
  ciRunId?: string
  shardIndex?: number
  shardTotal?: number
  variant?: string
}

const seedProject = async (slug = 'web'): Promise<Tenant> => {
  const org = await prisma.org.create({
    data: { name: slug, slug: `${slug}-${Date.now()}-${Math.random()}` },
  })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  return { orgId: org.id, projectId: project.id }
}

const enqueue = (tenant: Tenant, key: string, origin: Origin = {}, commitSha = COMMIT) =>
  queue.enqueue({
    ...tenant,
    idempotencyKey: key,
    payload: {
      idempotencyKey: key,
      resource: { serviceName: 'web', commitSha, branch: 'main', ...origin },
      executions: [],
    },
  })

const store = async (
  tenant: Tenant,
  key: string,
  origin: Origin = {},
  status: 'pass' | 'fail' = 'pass',
  minute = 0,
) => {
  const startedAt = new Date(START.getTime() + minute * 60_000)
  const run = await prisma.run.create({
    data: {
      ...tenant,
      idempotencyKey: key,
      commitSha: COMMIT,
      branch: 'main',
      ciProvider: origin.ciRunId?.startsWith('9') ? 'github_actions' : 'local',
      trigger: 'push',
      status: status === 'pass' ? 'passed' : 'failed',
      startedAt,
      ...origin,
    },
  })
  const identity = await prisma.testIdentity.create({
    data: { ...tenant, fingerprint: key, filePath: `${key}.spec.ts`, suite: '', title: key },
  })
  await prisma.testExecution.create({
    data: {
      ...tenant,
      runId: run.id,
      testIdentityId: identity.id,
      status,
      attempt: 1,
      startedAt,
      durationMs: 10,
    },
  })
  await prisma.ingestionJob.updateMany({
    where: { projectId: tenant.projectId, idempotencyKey: key },
    data: { status: 'done' },
  })
}

const stage = (
  tenant: Tenant,
  commitSha = COMMIT,
  extra: { run?: boolean; ciRunId?: string } = {},
) =>
  new OtlpStaging(prisma).receive({
    ...tenant,
    traceId: 'a'.repeat(32),
    resources: {
      r1: [
        { key: RESOURCE_ATTR.commitSha, value: { stringValue: commitSha } },
        { key: RESOURCE_ATTR.ciRunId, value: { stringValue: extra.ciRunId ?? '9001' } },
        { key: RESOURCE_ATTR.shardIndex, value: { intValue: '2' } },
        { key: RESOURCE_ATTR.shardTotal, value: { stringValue: '3' } },
      ],
    },
    spans: [
      {
        spanId: '1'.padStart(16, '0'),
        resource: 'r1',
        span: { spanId: '1'.padStart(16, '0'), name: 'test.case' },
        run: extra.run ?? false,
      },
    ],
    declaredSpans: null,
    idempotencyKey: 'otel-run-000001',
    whole: null,
  })

describe.skipIf(!hasDb)('the progress of a commit in the queue', () => {
  beforeEach(async () => {
    await prisma.ingestionJob.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('counts a batch from the moment it is accepted until its run is stored', async () => {
    const tenant = await seedProject()
    await enqueue(tenant, 'run-1')

    const waiting = await getProgressWithoutRun(prisma, tenant.projectId, COMMIT)
    expect(waiting).toMatchObject({ queuedBatches: 1, waiting: true })

    await store(tenant, 'run-1')
    const summary = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)
    expect(summary?.progress).toMatchObject({ complete: true, queuedBatches: 0 })
  })

  it('puts the shards of a CI run with a long id together, stored, queued and held', async () => {
    const tenant = await seedProject()
    const ciRunId = 'nightly build '.repeat(400)
    const shard = (shardIndex: number, id = ciRunId) => ({ ciRunId: id, shardIndex, shardTotal: 3 })
    await store(tenant, 'shard-1', shard(1, storedName(ciRunId)))
    await stage(tenant, COMMIT, { ciRunId })

    const progress = async () =>
      (await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT))?.progress
    expect(await progress()).toMatchObject({
      queuedBatches: 1,
      missingShards: [{ missing: [3], missingCount: 1 }],
    })

    await enqueue(tenant, 'shard-3', shard(3))
    expect(await progress()).toMatchObject({ queuedBatches: 2, missingShards: [] })
  })

  it('names the shard that has not come, and not the one in the queue', async () => {
    const tenant = await seedProject()
    const shard = (shardIndex: number) => ({ ciRunId: '9001', shardIndex, shardTotal: 3 })
    await enqueue(tenant, 'shard-1', shard(1))
    await store(tenant, 'shard-1', shard(1))
    await enqueue(tenant, 'shard-2', shard(2))

    const summary = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)

    expect(summary?.progress.reason).toBe(
      '1 batch is still in the queue, shard 3 of 3 has not arrived',
    )
  })

  it('says that a batch could not be processed, and stops once the shard is run again', async () => {
    const tenant = await seedProject()
    const shard = (shardIndex: number) => ({ ciRunId: '9001', shardIndex, shardTotal: 2 })
    await store(tenant, 'shard-1', shard(1))
    await enqueue(tenant, 'shard-2', shard(2))
    await prisma.ingestionJob.updateMany({ data: { status: 'dead' } })

    const failed = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)
    expect(failed?.progress).toMatchObject({ waiting: false, failedBatches: 1, complete: false })

    await store(tenant, 'shard-2-again', shard(2))
    const repaired = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)
    expect(repaired?.progress.complete).toBe(true)
  })

  it('does not call a batch failed when its run is stored', async () => {
    const tenant = await seedProject()
    await enqueue(tenant, 'run-1', { ciRunId: '9001' })
    await store(tenant, 'run-1', { ciRunId: '9001' })
    await prisma.ingestionJob.updateMany({ data: { status: 'dead' } })

    const summary = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)

    expect(summary?.progress.complete).toBe(true)
  })

  it('waits for a second run of a commit whose first run is complete', async () => {
    const tenant = await seedProject()
    await store(tenant, 'first', { ciRunId: '9001' })
    await enqueue(tenant, 'second', { ciRunId: '9002' })

    const summary = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)

    expect(summary?.progress).toMatchObject({ waiting: true, queuedBatches: 1 })
  })

  it('counts no batch of another commit or another project', async () => {
    const ours = await seedProject('ours')
    const theirs = await seedProject('theirs')
    await enqueue(ours, 'other-commit', {}, 'beef673')
    await enqueue(theirs, 'run-1')
    await stage(theirs)

    const progress = await getProgressWithoutRun(prisma, ours.projectId, COMMIT)

    expect(progress).toMatchObject({ complete: true, queuedBatches: 0 })
  })

  it('counts a trace that names its commit in upper case', async () => {
    const tenant = await seedProject()
    await stage(tenant, COMMIT.toUpperCase())

    const progress = await getProgressWithoutRun(prisma, tenant.projectId, COMMIT)

    expect(progress).toMatchObject({ complete: false, queuedBatches: 1 })
  })

  it('counts a trace that is still being put together, with its shard', async () => {
    const tenant = await seedProject()
    await store(tenant, 'shard-1', { ciRunId: '9001', shardIndex: 1, shardTotal: 3 })
    await stage(tenant)

    const summary = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)

    expect(summary?.progress.queuedBatches).toBe(1)
    expect(summary?.progress.missingShards).toEqual([
      { variant: null, total: 3, missing: [3], missingCount: 1 },
    ])
  })

  it('stops waiting for a trace that went quiet without its run span', async () => {
    const tenant = await seedProject()
    await stage(tenant)
    await prisma.$executeRaw`UPDATE otlp_trace SET last_span_at = last_span_at - interval '6 minutes'`

    const progress = await getProgressWithoutRun(prisma, tenant.projectId, COMMIT)

    expect(progress.queuedBatches).toBe(0)
  })

  it('still waits for a trace whose run span came, however long ago', async () => {
    const tenant = await seedProject()
    await stage(tenant, COMMIT, { run: true })
    await prisma.$executeRaw`UPDATE otlp_trace SET last_span_at = last_span_at - interval '6 minutes'`

    const progress = await getProgressWithoutRun(prisma, tenant.projectId, COMMIT)

    expect(progress.queuedBatches).toBe(1)
  })

  it('puts the shards of a run without a CI run id together', async () => {
    const tenant = await seedProject()
    await store(tenant, 'laptop-1', { shardIndex: 1, shardTotal: 2 }, 'fail', 1)
    await store(tenant, 'laptop-2', { shardIndex: 2, shardTotal: 2 }, 'pass', 2)

    const summary = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)

    expect(summary?.progress.complete).toBe(true)
    expect(summary?.tests.map((test) => test.title)).toEqual(['laptop-1'])
  })

  it('takes the newest run of each shard when there is no CI run id', async () => {
    const tenant = await seedProject()
    await store(tenant, 'old-1', { shardIndex: 1, shardTotal: 2 }, 'fail', 1)
    await store(tenant, 'new-1', { shardIndex: 1, shardTotal: 2 }, 'pass', 2)
    await store(tenant, 'new-2', { shardIndex: 2, shardTotal: 2 }, 'pass', 3)

    const summary = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)

    expect(summary?.failed).toBe(0)
  })

  it('keeps every part of a large shard that was split outside CI', async () => {
    const tenant = await seedProject()
    const part = { ciRunId: 'big-1', shardIndex: 1, shardTotal: 2 }
    await store(tenant, 'big-1-part1', part, 'fail', 1)
    await store(tenant, 'big-1-part2', part, 'pass', 2)
    await store(tenant, 'small-2', { shardIndex: 2, shardTotal: 2 }, 'pass', 3)

    const summary = await getRunSummaryByCommit(prisma, tenant.projectId, COMMIT)

    expect(summary?.progress.complete).toBe(true)
    expect(summary?.failed).toBe(1)
  })
})
