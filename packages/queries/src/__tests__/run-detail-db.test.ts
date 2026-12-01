import { randomUUID } from 'node:crypto'

import {
  countStatuses,
  createPrismaClient,
  deleteExecutions,
  executionsWithIds,
  type Prisma,
  runCountFields,
} from '@flakemetry/db'
import { afterAll, describe, expect, it } from 'vitest'

import { inTestHistory } from '../history'
import { getRun, listRuns } from '../runs'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOW = new Date('2026-11-30T15:52:21Z')
const OUTAGE_ERROR = 'AssertionError: expected 500 to be 200 // Object.is equality'

interface Outcome {
  test: number
  status: 'fail' | 'flaky' | 'pass' | 'skip'
  attempt?: number
  message?: string
  spans?: Prisma.InputJsonValue
}

const seedProject = async (size: number, repository: string | null = 'acme/web') => {
  const slug = `run-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: slug, slug, repository },
  })
  const tenant = { orgId: org.id, projectId: project.id }

  const tests: string[] = []
  for (let index = 0; index < size; index += 1) {
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: `fp-${index}-${slug}`,
        filePath: `e2e/${index}.spec.ts`,
        suite: 'e2e',
        title: `test ${index}`,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      },
    })
    tests.push(identity.id)
  }

  let runs = 0
  const addRun = async (
    sha: string,
    outcomes: readonly Outcome[],
    run: Partial<Prisma.RunUncheckedCreateInput> = {},
  ) => {
    runs += 1
    const startedAt = new Date(NOW.getTime() + runs * 3_600_000)
    const named = new Set(outcomes.map((outcome) => outcome.test))
    const executions: Outcome[] = [
      ...outcomes,
      ...tests.flatMap((_, test) => (named.has(test) ? [] : [{ test, status: 'pass' as const }])),
    ]
    const created = await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: `run-${runs}-${slug}`,
        commitSha: sha,
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'schedule',
        status: 'failed',
        startedAt,
        ...runCountFields(countStatuses(executions.map((execution) => execution.status))),
        storedExecutions: executions.length,
        ...run,
      },
    })
    await prisma.testExecution.createMany({
      data: executions.map((execution, ordinal) => ({
        ...tenant,
        runId: created.id,
        testIdentityId: tests[execution.test] as string,
        ordinal,
        attempt: execution.attempt ?? 1,
        status: execution.status,
        errorMessage: execution.message ?? (execution.status === 'fail' ? 'boom' : null),
        durationMs: 10,
        startedAt: new Date(startedAt.getTime() + (execution.attempt ?? 1) * 1000),
        ...(execution.spans === undefined ? {} : { spans: execution.spans }),
      })),
    })
    return created.id
  }

  return { ...tenant, tests, addRun }
}

const failing = (count: number, message = OUTAGE_ERROR): Outcome[] =>
  Array.from({ length: count }, (_, test) => ({ test, status: 'fail' as const, message }))

const SPAN = {
  spanId: 'root',
  name: 'test',
  kind: 'step',
  status: 'ok',
  startedAt: NOW.toISOString(),
  durationMs: 5,
}

describe.skipIf(!hasDb)('getRun', { timeout: 60_000 }, () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('counts what the runs list counts, from the run, after retention took executions', async () => {
    const project = await seedProject(4)
    const runId = await project.addRun('a1b2c3d', [
      { test: 0, status: 'fail', attempt: 1 },
      { test: 0, status: 'fail', attempt: 2 },
      { test: 0, status: 'flaky', attempt: 3 },
      { test: 1, status: 'skip' },
    ])
    const pruned = await prisma.testExecution.findFirst({
      where: { runId, status: 'skip' },
      select: { id: true },
    })
    await deleteExecutions(prisma, executionsWithIds([pruned?.id as string]))

    const run = await getRun(prisma, project.projectId, runId)
    const listed = await listRuns(prisma, project.projectId, { limit: 20 })

    expect(run?.counts).toEqual({ total: 6, passed: 2, failed: 2, skipped: 1, flaky: 1 })
    expect(run?.counts).toEqual(listed.items[0]?.counts)
    expect(run?.executions).toHaveLength(5)
  })

  it('carries the CI run, a link to it and the shard', async () => {
    const project = await seedProject(1)
    const runId = await project.addRun('a1b2c3d', [], {
      ciRunId: '46455293884',
      shardIndex: 2,
      shardTotal: 4,
    })

    expect(await getRun(prisma, project.projectId, runId)).toMatchObject({
      ciRunId: '46455293884',
      ciRunUrl: 'https://github.com/acme/web/actions/runs/46455293884',
      shardIndex: 2,
      shardTotal: 4,
    })
  })

  it('links no CI run it cannot address', async () => {
    const withoutRepository = await seedProject(1, null)
    const gitlab = await seedProject(1, 'gitlab:acme/web')
    const unset = await withoutRepository.addRun('a1b2c3d', [], { ciRunId: '1' })
    const onGitlab = await gitlab.addRun('a1b2c3d', [], { ciRunId: '1', ciProvider: 'gitlab_ci' })

    expect(await getRun(prisma, withoutRepository.projectId, unset)).toMatchObject({
      ciRunId: '1',
      ciRunUrl: null,
      shardIndex: null,
    })
    expect((await getRun(prisma, gitlab.projectId, onGitlab))?.ciRunUrl).toBeNull()
  })

  it('says which executions recorded spans', async () => {
    const project = await seedProject(3)
    const runId = await project.addRun('a1b2c3d', [
      { test: 0, status: 'fail', spans: [SPAN] },
      { test: 1, status: 'pass', spans: [] },
    ])

    const run = await getRun(prisma, project.projectId, runId)
    const traced = Object.fromEntries(
      (run?.executions ?? []).map((execution) => [execution.title, execution.hasSpans]),
    )

    expect(traced).toEqual({ 'test 0': true, 'test 1': false, 'test 2': false })
  })

  it('marks the failures of a run where most of the suite failed as set aside', async () => {
    const project = await seedProject(8)
    const runId = await project.addRun('a1b2c3d', failing(6, 'Could not start a session'))

    const run = await getRun(prisma, project.projectId, runId)
    const setAside = (run?.executions ?? []).map((execution) => [
      execution.status,
      execution.setAside,
    ])

    expect(setAside.filter(([status]) => status === 'fail')).toEqual(
      Array.from({ length: 6 }, () => ['fail', 'mass']),
    )
    expect(setAside.filter(([status]) => status === 'pass')).toEqual([
      ['pass', null],
      ['pass', null],
    ])
  })

  it('marks a partial outage only for the tests that passed on that commit in another run', async () => {
    const project = await seedProject(20)
    const outage = await project.addRun('d4e5f6a', [
      ...failing(5),
      { test: 10, status: 'fail', message: 'TypeError: cart is undefined' },
    ])
    const before = await getRun(prisma, project.projectId, outage)
    await project.addRun('d4e5f6a', [], { status: 'passed' })
    const after = await getRun(prisma, project.projectId, outage)

    const setAsideOf = (run: typeof after) =>
      Object.fromEntries(
        (run?.executions ?? [])
          .filter((execution) => execution.status === 'fail')
          .map((execution) => [execution.title, execution.setAside]),
      )

    expect(Object.values(setAsideOf(before))).toEqual(Array.from({ length: 6 }, () => null))
    expect(setAsideOf(after)).toEqual({
      'test 0': 'shared',
      'test 1': 'shared',
      'test 2': 'shared',
      'test 3': 'shared',
      'test 4': 'shared',
      'test 10': null,
    })
  })
})

describe.skipIf(!hasDb)('inTestHistory', { timeout: 60_000 }, () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('finds an execution among the latest its test page lists, and not an older one', async () => {
    const project = await seedProject(1)
    const runs = [
      await project.addRun('a1b2c3d', [{ test: 0, status: 'fail' }]),
      await project.addRun('a1b2c3d', [
        { test: 0, status: 'fail', attempt: 1 },
        { test: 0, status: 'flaky', attempt: 2 },
      ]),
    ]
    const executions = await prisma.testExecution.findMany({
      where: { runId: { in: runs } },
      orderBy: [{ startedAt: 'asc' }],
      select: { id: true, testIdentityId: true },
    })
    const [oldest, retried, rescued] = executions.map((execution) => execution.id)

    const listed = await inTestHistory(prisma, project.projectId, executions, 2)

    expect(listed).toEqual(new Set([retried, rescued]))
    expect(listed.has(oldest as string)).toBe(false)
    expect(await inTestHistory(prisma, project.projectId, executions, 3)).toEqual(
      new Set([oldest, retried, rescued]),
    )
    expect(await inTestHistory(prisma, project.projectId, [], 60)).toEqual(new Set())
  })

  it('looks an execution up only inside the project it was asked about', async () => {
    const mine = await seedProject(1)
    const theirs = await seedProject(1)
    await theirs.addRun('a1b2c3d', [{ test: 0, status: 'fail' }])
    const foreign = await prisma.testExecution.findMany({
      where: { projectId: theirs.projectId },
      select: { id: true, testIdentityId: true },
    })

    expect(await inTestHistory(prisma, mine.projectId, foreign, 60)).toEqual(new Set())
    expect((await inTestHistory(prisma, theirs.projectId, foreign, 60)).size).toBe(1)
  })
})
