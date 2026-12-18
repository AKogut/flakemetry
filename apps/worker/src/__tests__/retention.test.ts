import type { LlmProvider } from '@flakemetry/ai'
import { createPrismaClient, refreshRunCounts } from '@flakemetry/db'
import { getExecutionRca, getTest } from '@flakemetry/queries'
import {
  createMemoryObjectStore,
  type ObjectStore,
  projectArtifactPrefix,
} from '@flakemetry/storage'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type FailureRecord, processFailures } from '../rca'
import {
  DEAD_PAYLOAD_DAYS,
  MEGABYTE,
  parseRetentionGlobals,
  resolveRetentionPlan,
  runRetentionSweep,
} from '../retention'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOW = new Date('2026-07-30T12:00:00Z')
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)

describe('resolveRetentionPlan', () => {
  const globals = { executionDays: 30, artifactDays: 60 }

  it('prefers a per-project override over the global default', () => {
    const plan = resolveRetentionPlan(
      { projectId: 'p', orgId: 'o', executionRetentionDays: 7, artifactRetentionDays: null },
      globals,
    )
    expect(plan.executionDays).toBe(7)
    expect(plan.artifactDays).toBe(60)
  })

  it('falls back to the global default when there is no override', () => {
    const plan = resolveRetentionPlan(
      { projectId: 'p', orgId: 'o', executionRetentionDays: null, artifactRetentionDays: null },
      globals,
    )
    expect(plan.executionDays).toBe(30)
  })

  it('never lets artifacts expire before executions', () => {
    const plan = resolveRetentionPlan(
      { projectId: 'p', orgId: 'o', executionRetentionDays: 90, artifactRetentionDays: 10 },
      { executionDays: null, artifactDays: null },
    )
    expect(plan.artifactDays).toBe(90)
  })

  it('keeps artifacts forever when executions are kept forever', () => {
    const plan = resolveRetentionPlan(
      { projectId: 'p', orgId: 'o', executionRetentionDays: null, artifactRetentionDays: 30 },
      { executionDays: null, artifactDays: null },
    )
    expect(plan.executionDays).toBeNull()
    expect(plan.artifactDays).toBeNull()
  })

  it('treats missing config as "keep everything"', () => {
    const plan = resolveRetentionPlan(
      { projectId: 'p', orgId: 'o', executionRetentionDays: null, artifactRetentionDays: null },
      { executionDays: null, artifactDays: null },
    )
    expect(plan.executionDays).toBeNull()
    expect(plan.artifactDays).toBeNull()
  })
})

describe('parseRetentionGlobals', () => {
  it('reads positive day counts and ignores junk', () => {
    expect(
      parseRetentionGlobals({
        FLAKEMETRY_EXECUTION_RETENTION_DAYS: '14',
        FLAKEMETRY_ARTIFACT_RETENTION_DAYS: '0',
      }),
    ).toEqual({ executionDays: 14, artifactDays: null })
  })
})

describe.skipIf(!hasDb)('runRetentionSweep', () => {
  beforeEach(async () => {
    await prisma.testExecution.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.run.deleteMany()
    await prisma.projectPolicy.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const seedProjectWithOldExecution = async (retentionDays: number | null) => {
    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Math.random()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: `web-${Math.random()}` },
    })
    const tenant = { orgId: org.id, projectId: project.id }
    if (retentionDays !== null) {
      await prisma.projectPolicy.create({
        data: { ...tenant, executionRetentionDays: retentionDays },
      })
    }
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: `fp-${Math.random()}`,
        filePath: 'a',
        suite: 's',
        title: 't',
      },
    })
    const run = await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: `run-${Math.random()}`,
        commitSha: 'abc1234',
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'push',
        status: 'failed',
        startedAt: daysAgo(5),
      },
    })
    await prisma.testExecution.create({
      data: {
        ...tenant,
        runId: run.id,
        testIdentityId: identity.id,
        attempt: 1,
        status: 'fail',
        durationMs: 100,
        startedAt: daysAgo(5),
      },
    })
    await refreshRunCounts(prisma, project.id)
    return project.id
  }

  it('prunes each project at its own effective window', async () => {
    const shortLived = await seedProjectWithOldExecution(1)
    const globalDefault = await seedProjectWithOldExecution(null)

    const result = await runRetentionSweep(
      prisma,
      createMemoryObjectStore(),
      { FLAKEMETRY_EXECUTION_RETENTION_DAYS: '30' },
      NOW,
    )

    expect(result.executionsPruned).toBe(1)
    expect(await prisma.testExecution.count({ where: { projectId: shortLived } })).toBe(0)
    expect(await prisma.testExecution.count({ where: { projectId: globalDefault } })).toBe(1)
  })

  const seedCappedProject = async (
    executions: number,
    policy: { storageMaxExecutions?: number; storageMaxArtifactMb?: number },
  ) => {
    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Math.random()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: `web-${Math.random()}` },
    })
    const tenant = { orgId: org.id, projectId: project.id }
    await prisma.projectPolicy.create({ data: { ...tenant, ...policy } })
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: `fp-${Math.random()}`,
        filePath: 'a',
        suite: 's',
        title: 't',
      },
    })
    for (let index = 0; index < executions; index += 1) {
      const run = await prisma.run.create({
        data: {
          ...tenant,
          idempotencyKey: `run-${Math.random()}`,
          commitSha: 'abc1234',
          branch: 'main',
          ciProvider: 'github_actions',
          trigger: 'push',
          status: 'passed',
          startedAt: daysAgo(executions - index),
        },
      })
      await prisma.testExecution.create({
        data: {
          ...tenant,
          runId: run.id,
          testIdentityId: identity.id,
          attempt: 1,
          status: 'pass',
          durationMs: 100,
          startedAt: daysAgo(executions - index),
        },
      })
    }
    await refreshRunCounts(prisma, tenant.projectId)
    return tenant
  }

  it('keeps only the newest executions when a project is over its execution cap', async () => {
    const capped = await seedCappedProject(5, { storageMaxExecutions: 3 })
    const uncapped = await seedCappedProject(5, {})

    const result = await runRetentionSweep(prisma, null, {}, NOW)

    expect(result.executionsPruned).toBe(2)
    const kept = await prisma.testExecution.findMany({
      where: { projectId: capped.projectId },
      orderBy: { startedAt: 'asc' },
      select: { startedAt: true },
    })
    expect(kept.map((row) => row.startedAt)).toEqual([daysAgo(3), daysAgo(2), daysAgo(1)])
    expect(await prisma.testExecution.count({ where: { projectId: uncapped.projectId } })).toBe(5)
  })

  it('applies an execution cap set in the environment to every project', async () => {
    const project = await seedCappedProject(4, {})

    await runRetentionSweep(prisma, null, { FLAKEMETRY_STORAGE_MAX_EXECUTIONS: '1' }, NOW)

    expect(await prisma.testExecution.count({ where: { projectId: project.projectId } })).toBe(1)
  })

  it('trims the oldest artifacts of a project over its artifact cap', async () => {
    const tenant = await seedCappedProject(0, { storageMaxArtifactMb: 1 })
    let clock = daysAgo(3)
    const store = createMemoryObjectStore({ now: () => clock })
    const prefix = projectArtifactPrefix(tenant.orgId, tenant.projectId)
    await store.put(`${prefix}run/a/0/old.png`, new Uint8Array(MEGABYTE / 2 + 1), 'image/png')
    clock = daysAgo(2)
    await store.put(`${prefix}run/b/0/new.png`, new Uint8Array(MEGABYTE / 2), 'image/png')
    await store.put(
      'org/elsewhere/project/x/run/c/0/other.png',
      new Uint8Array(MEGABYTE),
      'image/png',
    )

    const result = await runRetentionSweep(prisma, store, {}, NOW)

    expect(result.artifactsPruned).toBe(1)
    expect((await store.list(prefix)).map((object) => object.key)).toEqual([
      `${prefix}run/b/0/new.png`,
    ])
    expect(await store.list('org/elsewhere/')).toHaveLength(1)
  })

  const ERROR = 'Timeout 30000ms exceeded waiting for the cart total'

  const analysingProvider = (): LlmProvider => ({
    name: 'fake',
    model: 'fake-model',
    complete: vi.fn(async () => ({
      text: '{"summary":"the cart total is read too early","likelyCause":"a race with the price service","suggestedAction":"wait for the price response","confidence":0.6}',
      inputTokens: 80,
      outputTokens: 20,
    })),
  })

  const seedRepeatedFailure = async (policy: {
    executionRetentionDays?: number
    storageMaxExecutions?: number
  }) => {
    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Math.random()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: `web-${Math.random()}` },
    })
    const tenant = { orgId: org.id, projectId: project.id }
    await prisma.projectPolicy.create({ data: { ...tenant, ...policy } })
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: `fp-${Math.random()}`,
        filePath: 'e2e/cart.spec.ts',
        suite: 'cart',
        title: 'shows the cart total',
      },
    })
    const provider = analysingProvider()
    const ctx = { ...tenant, now: NOW, provider, aiEnabled: true, dailyTokenBudget: 10_000 }

    const fail = async (startedAt: Date) => {
      const run = await prisma.run.create({
        data: {
          ...tenant,
          idempotencyKey: `run-${Math.random()}`,
          commitSha: 'abc1234',
          branch: 'main',
          ciProvider: 'github_actions',
          trigger: 'push',
          status: 'failed',
          startedAt,
        },
      })
      const execution = await prisma.testExecution.create({
        data: {
          ...tenant,
          runId: run.id,
          testIdentityId: identity.id,
          attempt: 1,
          status: 'fail',
          durationMs: 100,
          errorMessage: ERROR,
          startedAt,
        },
      })
      const failure: FailureRecord = {
        executionId: execution.id,
        filePath: 'e2e/cart.spec.ts',
        suite: 'cart',
        title: 'shows the cart total',
        errorType: 'TimeoutError',
        errorMessage: ERROR,
        errorStack: null,
      }
      await processFailures(prisma, ctx, [failure])
      await refreshRunCounts(prisma, project.id)
      return execution
    }

    const first = await fail(daysAgo(5))
    const repeat = await fail(daysAgo(0))
    return { projectId: project.id, testIdentityId: identity.id, provider, first, repeat }
  }

  it.each([
    ['the age window', { executionRetentionDays: 1 }, {}],
    ['the execution cap', { storageMaxExecutions: 1 }, {}],
  ])(
    'keeps the analysis a repeat failure relies on when %s prunes the first one',
    async (_name, policy, env) => {
      const seeded = await seedRepeatedFailure(policy)
      expect(seeded.provider.complete).toHaveBeenCalledTimes(1)
      const analysis = await prisma.rcaReport.findUniqueOrThrow({
        where: { executionId: seeded.first.id },
        select: { id: true },
      })

      const result = await runRetentionSweep(prisma, null, env, NOW)

      expect(result.executionsPruned).toBe(1)
      expect(await prisma.testExecution.count({ where: { id: seeded.first.id } })).toBe(0)
      expect(
        await prisma.rcaReport.findUnique({
          where: { id: analysis.id },
          select: { executionId: true, executionStartedAt: true },
        }),
      ).toEqual({ executionId: null, executionStartedAt: daysAgo(5) })

      const shown = await getExecutionRca(prisma, seeded.projectId, seeded.repeat.id, 60)
      expect(shown?.report.id).toBe(analysis.id)
      expect(shown?.writtenFor).toEqual({ retained: false, startedAt: daysAgo(5) })
      const history = (await getTest(prisma, seeded.projectId, seeded.testIdentityId, 60))?.history
      expect(history?.map((point) => [point.executionId, point.hasRca])).toEqual([
        [seeded.repeat.id, true],
      ])
      expect(seeded.provider.complete).toHaveBeenCalledTimes(1)
    },
  )

  describe('when one project cannot be swept', () => {
    const sweep = async (store: ObjectStore | null, env = {}) => {
      const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
      const result = await runRetentionSweep(prisma, store, env, NOW)
      const lines = log.mock.calls.map(([line]) => String(line))
      log.mockRestore()
      return { result, lines }
    }

    const artifactOf = async (store: ObjectStore, projectId: string): Promise<string> => {
      const { orgId } = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })
      const key = `${projectArtifactPrefix(orgId, projectId)}run/a/0/shot.png`
      await store.put(key, new Uint8Array(1), 'image/png')
      return key
    }

    const unreachable = (store: ObjectStore, isDown: (prefix: string) => boolean): ObjectStore => ({
      ...store,
      list: async (prefix) => {
        if (isDown(prefix)) throw new Error('the bucket does not answer')
        return store.list(prefix)
      },
    })

    it('prunes the executions of every project while the bucket is down', async () => {
      const projects = [
        await seedProjectWithOldExecution(1),
        await seedProjectWithOldExecution(1),
        await seedProjectWithOldExecution(1),
      ]

      const { result, lines } = await sweep(unreachable(createMemoryObjectStore(), () => true))

      expect(result.executionsPruned).toBe(3)
      expect(await prisma.testExecution.count()).toBe(0)
      expect(lines).toHaveLength(3)
      for (const projectId of projects) {
        expect(lines.filter((line) => line.includes(projectId))).toEqual([
          expect.stringContaining('the bucket does not answer'),
        ])
      }
    })

    it('goes on with the artifacts of the other projects', async () => {
      const broken = await seedProjectWithOldExecution(1)
      const healthy = await seedProjectWithOldExecution(1)
      const store = createMemoryObjectStore({ now: () => daysAgo(3) })
      const kept = await artifactOf(store, broken)
      const expired = await artifactOf(store, healthy)

      const { result } = await sweep(unreachable(store, (prefix) => prefix.includes(broken)))

      expect(result.artifactsPruned).toBe(1)
      expect((await store.list('')).map(({ key }) => key)).toEqual([kept])
      expect(expired).not.toBe(kept)
    })

    const refuseToPrune = async (projectId: string) => {
      await prisma.$executeRaw`
        CREATE FUNCTION refuse_delete() RETURNS trigger LANGUAGE plpgsql
        AS 'BEGIN RAISE EXCEPTION ''the executions cannot be deleted''; END'
      `
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER refuse_delete BEFORE DELETE ON test_execution
        FOR EACH ROW WHEN (OLD.project_id = '${projectId}') EXECUTE FUNCTION refuse_delete()
      `)
    }

    afterEach(async () => {
      await prisma.$executeRaw`DROP FUNCTION IF EXISTS refuse_delete() CASCADE`
    })

    it('prunes the others, and keeps the artifacts of executions it could not prune', async () => {
      const broken = await seedProjectWithOldExecution(1)
      const healthy = await seedProjectWithOldExecution(1)
      await refuseToPrune(broken)
      const store = createMemoryObjectStore({ now: () => daysAgo(3) })
      const kept = await artifactOf(store, broken)
      await artifactOf(store, healthy)

      const { result, lines } = await sweep(store)

      expect(result.executionsPruned).toBe(1)
      expect(await prisma.testExecution.count({ where: { projectId: healthy } })).toBe(0)
      expect(await prisma.testExecution.count({ where: { projectId: broken } })).toBe(1)
      expect((await store.list('')).map(({ key }) => key)).toEqual([kept])
      expect(lines.filter((line) => line.includes(broken))).toEqual([
        expect.stringContaining('the executions cannot be deleted'),
      ])
      expect(lines.filter((line) => line.includes(healthy))).toEqual([])
    })
  })

  describe('the ingestion queue', () => {
    const seedJob = async (
      projectId: string,
      status: 'pending' | 'done' | 'dead',
      daysSince: number,
    ): Promise<string> => {
      const { orgId } = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })
      const { id } = await prisma.ingestionJob.create({
        data: {
          orgId,
          projectId,
          idempotencyKey: `run-${Math.random()}`,
          payload: { executions: [{ error: { message: ERROR } }] },
          contentDigest: 'digest',
          status,
          lastError: status === 'dead' ? 'boom' : null,
          updatedAt: daysAgo(daysSince),
        },
      })
      return id
    }
    const payloadOf = async (id: string) =>
      (await prisma.ingestionJob.findUniqueOrThrow({ where: { id } })).payload

    it('keeps no payload of a finished job, and that of a dead one for a set time', async () => {
      const projectId = await seedProjectWithOldExecution(null)
      const finished = await seedJob(projectId, 'done', 0)
      const recentlyDead = await seedJob(projectId, 'dead', DEAD_PAYLOAD_DAYS - 1)
      const longDead = await seedJob(projectId, 'dead', DEAD_PAYLOAD_DAYS + 1)
      const waiting = await seedJob(projectId, 'pending', DEAD_PAYLOAD_DAYS + 1)

      const result = await runRetentionSweep(prisma, null, {}, NOW)

      expect(result.payloadsCleared).toBe(2)
      expect(await payloadOf(finished)).toBeNull()
      expect(await payloadOf(longDead)).toBeNull()
      expect(await payloadOf(recentlyDead)).not.toBeNull()
      expect(await payloadOf(waiting)).not.toBeNull()
      expect(await prisma.ingestionJob.findUnique({ where: { id: longDead } })).toMatchObject({
        status: 'dead',
        contentDigest: 'digest',
        lastError: 'boom',
      })
    })

    it('keeps the payload of a dead job no longer than the project keeps its executions', async () => {
      const shortLived = await seedProjectWithOldExecution(2)
      const recent = await seedJob(shortLived, 'dead', 1)
      const old = await seedJob(shortLived, 'dead', 3)

      await runRetentionSweep(prisma, null, {}, NOW)

      expect(await payloadOf(recent)).not.toBeNull()
      expect(await payloadOf(old)).toBeNull()
    })
  })
})
