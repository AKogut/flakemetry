import { randomUUID } from 'node:crypto'

import { UNKNOWN_COMMIT } from '@flakemetry/contracts'
import {
  countStatuses,
  createPrismaAdapter,
  createPrismaClient,
  PrismaClient,
  runCountFields,
} from '@flakemetry/db'
import { afterAll, describe, expect, it } from 'vitest'

import { getFlakeBisect } from '../bisect'
import {
  failureSetAside,
  loadPassedElsewhere,
  loadRunFailures,
  type SharedFailure,
} from '../run-failures'
import { computeIdentityScores } from '../scoring'
import { getTestCaseMatrix } from '../test-cases'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOW = new Date('2026-09-20T12:00:00Z')
const OUTAGE_ERROR = 'AssertionError: expected 500 to be 200 // Object.is equality'

interface Outcome {
  test: number
  status: 'fail' | 'flaky' | 'pass' | 'skip'
  attempt?: number
  message?: string
}

const seedSuite = async (size: number) => {
  const slug = `shared-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const tenant = { orgId: org.id, projectId: project.id }

  const tests: string[] = []
  for (let index = 0; index < size; index += 1) {
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: `fp-${index}-${slug}`,
        filePath: 'api.spec.ts',
        suite: 'api',
        title: `TC-API-${String(index).padStart(3, '0')} a test`,
        params: { variant: 'live' },
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      },
    })
    tests.push(identity.id)
  }

  let runs = 0
  const addRun = async (sha: string, outcomes: readonly Outcome[] = []): Promise<string> => {
    runs += 1
    const startedAt = new Date(NOW.getTime() + runs * 3_600_000)
    const named = new Set(outcomes.map((outcome) => outcome.test))
    const passing = tests.flatMap((_, test) =>
      named.has(test) ? [] : [{ test, status: 'pass' as const }],
    )
    const executions = [...outcomes, ...passing]
    const run = await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: `run-${runs}-${slug}`,
        commitSha: sha,
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'schedule',
        status: outcomes.some((outcome) => outcome.status === 'fail') ? 'failed' : 'passed',
        startedAt,
        ...runCountFields(countStatuses(executions.map((execution) => execution.status))),
        storedExecutions: executions.length,
      },
    })
    await prisma.testExecution.createMany({
      data: executions.map((execution, ordinal) => ({
        ...tenant,
        runId: run.id,
        testIdentityId: tests[execution.test] as string,
        ordinal,
        attempt: 'attempt' in execution ? (execution.attempt ?? 1) : 1,
        status: execution.status,
        errorMessage: 'message' in execution ? (execution.message ?? null) : null,
        durationMs: 10,
        startedAt,
      })),
    })
    return run.id
  }

  const addPassingRuns = async (count: number): Promise<void> => {
    const first = runs
    runs += count
    await prisma.$executeRaw`
      WITH new_run AS (
        INSERT INTO run (id, org_id, project_id, idempotency_key, commit_sha, branch, ci_provider,
                         trigger, status, started_at, passed_count, stored_executions)
        SELECT gen_random_uuid(), ${tenant.orgId}::uuid, ${tenant.projectId}::uuid,
               'run-' || (${first}::int + n) || '-' || ${slug}, 'history-' || n, 'main',
               'github_actions', 'schedule', 'passed',
               TIMESTAMP '2026-01-01' + make_interval(hours => ${first}::int + n),
               ${tests.length}::int, ${tests.length}::int
        FROM generate_series(1, ${count}::int) AS n
        RETURNING id, started_at
      )
      INSERT INTO test_execution (id, org_id, project_id, run_id, test_identity_id, ordinal,
                                  attempt, status, duration_ms, started_at)
      SELECT gen_random_uuid(), ${tenant.orgId}::uuid, ${tenant.projectId}::uuid, new_run.id,
             test.id, test.ordinal - 1, 1, 'pass', 10, new_run.started_at
      FROM new_run
      CROSS JOIN unnest(${tests}::uuid[]) WITH ORDINALITY AS test(id, ordinal)
    `
  }

  return { ...tenant, tests, addRun, addPassingRuns }
}

const failing = (count: number, message = OUTAGE_ERROR, from = 0): Outcome[] =>
  Array.from({ length: count }, (_, index) => ({
    test: from + index,
    status: 'fail' as const,
    message,
  }))

const passedElsewhereAcrossHistory = async (
  projectId: string,
  shared: readonly SharedFailure[],
): Promise<Set<string>> => {
  const rows = await prisma.$queryRaw<{ run_id: string; test_identity_id: string }[]>`
    SELECT DISTINCT shared.run_id, shared.test_identity_id
    FROM unnest(
      ${shared.map((failure) => failure.runId)}::uuid[],
      ${shared.map((failure) => failure.testIdentityId)}::uuid[],
      ${shared.map((failure) => failure.commitSha)}::text[]
    ) AS shared(run_id, test_identity_id, commit_sha)
    JOIN test_execution e
      ON e.test_identity_id = shared.test_identity_id
     AND e.project_id = ${projectId}::uuid
     AND e.run_id <> shared.run_id
     AND e.status IN ('pass', 'flaky')
    JOIN run r ON r.id = e.run_id AND r.commit_sha = shared.commit_sha
  `
  return new Set(rows.map((row) => `${row.run_id}:${row.test_identity_id}`))
}

interface Statement {
  query: string
  params: string
}

interface PlanNode {
  'Node Type': string
  'Relation Name'?: string
  'Index Name'?: string
  'Actual Rows': number
  'Actual Loops': number
  'Rows Removed by Filter'?: number
  'Rows Removed by Index Recheck'?: number
  Plans?: PlanNode[]
}

const READ_RELATIONS = ['run', 'test_execution'] as const
type ReadRelation = (typeof READ_RELATIONS)[number]

const JOIN_METHODS: Record<string, readonly string[]> = {
  "the planner's choice": [],
  'a hash join': ['enable_nestloop = off', 'enable_mergejoin = off'],
  'a merge join': ['enable_nestloop = off', 'enable_hashjoin = off'],
  'a nested loop': ['enable_hashjoin = off', 'enable_mergejoin = off'],
}

const analyzedPlan = (
  { query, params }: Statement,
  settings: readonly string[],
): Promise<PlanNode> =>
  prisma.$transaction(async (tx) => {
    for (const setting of settings) await tx.$executeRawUnsafe(`SET LOCAL ${setting}`)
    const [row] = await tx.$queryRawUnsafe<{ 'QUERY PLAN': unknown }[]>(
      `EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
      ...(JSON.parse(params) as unknown[]),
    )
    const explained = row?.['QUERY PLAN']
    const [root] = (typeof explained === 'string' ? JSON.parse(explained) : explained) as {
      Plan: PlanNode
    }[]
    if (!root) throw new Error(`no plan for ${query}`)
    return root.Plan
  })

const rowsRead = (node: PlanNode, relation: ReadRelation): number =>
  (node['Relation Name'] === relation
    ? (node['Actual Rows'] +
        (node['Rows Removed by Filter'] ?? 0) +
        (node['Rows Removed by Index Recheck'] ?? 0)) *
      node['Actual Loops']
    : 0) + (node.Plans ?? []).reduce((sum, child) => sum + rowsRead(child, relation), 0)

const planShape = (node: PlanNode): string =>
  [
    [node['Node Type'], node['Relation Name'], node['Index Name']].filter(Boolean).join(' '),
    ...(node.Plans ?? []).map(planShape),
  ].join(' > ')

describe.skipIf(!hasDb)('failures that many tests share in one run', () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  const verdictOf = async (
    suite: Awaited<ReturnType<typeof seedSuite>>,
    runId: string,
    test: number,
  ) =>
    failureSetAside(
      await loadRunFailures(prisma, suite.projectId, [runId]),
      runId,
      suite.tests[test] as string,
    )

  it('sets them aside when the same commit passed before', async () => {
    const suite = await seedSuite(20)
    await suite.addRun('nightly')
    const outage = await suite.addRun('nightly', failing(6))

    expect(await verdictOf(suite, outage, 0)).toBe('shared')
    expect(await verdictOf(suite, outage, 6)).toBeNull()
  })

  it('sets them aside once the same commit passes again', async () => {
    const suite = await seedSuite(20)
    const outage = await suite.addRun('nightly', failing(6))
    expect(await verdictOf(suite, outage, 0)).toBeNull()

    await suite.addRun('nightly')
    expect(await verdictOf(suite, outage, 0)).toBe('shared')
  })

  it('keeps counting them when no commit says the code was the same', async () => {
    const suite = await seedSuite(20)
    await suite.addRun(UNKNOWN_COMMIT)
    const outage = await suite.addRun(UNKNOWN_COMMIT, failing(6))
    await suite.addRun(UNKNOWN_COMMIT)

    expect(await verdictOf(suite, outage, 0)).toBeNull()
  })

  it('reads different numbers in one error as the same error', async () => {
    const suite = await seedSuite(20)
    await suite.addRun('nightly')
    const outage = await suite.addRun('nightly', [
      ...failing(3, 'AssertionError: expected 500 to be 200 // Object.is equality'),
      ...failing(3, 'AssertionError: expected 403 to be 202 // Object.is equality', 3),
    ])

    expect(await verdictOf(suite, outage, 0)).toBe('shared')
    expect(await verdictOf(suite, outage, 5)).toBe('shared')
  })

  it('leaves another error in that run counted', async () => {
    const suite = await seedSuite(20)
    await suite.addRun('nightly')
    const outage = await suite.addRun('nightly', [
      ...failing(6),
      ...failing(1, 'Error: Test timed out in 45000ms.', 6),
    ])

    expect(await verdictOf(suite, outage, 6)).toBeNull()
  })

  it('keeps counting a bug that fails the same tests on every run of its commit', async () => {
    const suite = await seedSuite(20)
    await suite.addRun('before-the-bug')
    const first = await suite.addRun('the-bug', failing(6))
    const second = await suite.addRun('the-bug', failing(6))
    await suite.addRun('the-fix')

    expect(await verdictOf(suite, first, 0)).toBeNull()
    expect(await verdictOf(suite, second, 0)).toBeNull()
  })

  it('decides per test, so a test that never passed on that commit stays counted', async () => {
    const suite = await seedSuite(20)
    await suite.addRun('nightly', failing(1, 'Error: only this test', 0))
    const outage = await suite.addRun('nightly', failing(6))

    expect(await verdictOf(suite, outage, 0)).toBeNull()
    expect(await verdictOf(suite, outage, 1)).toBe('shared')
  })

  it('keeps counting failures a retry rescued in the same run', async () => {
    const suite = await seedSuite(53)
    await suite.addRun('nightly')
    const rescued = await suite.addRun(
      'nightly',
      Array.from({ length: 6 }, (_, test) => [
        { test, status: 'fail' as const, attempt: 1, message: 'Add task form did not open' },
        { test, status: 'flaky' as const, attempt: 2 },
      ]).flat(),
    )

    expect(await verdictOf(suite, rescued, 0)).toBeNull()
  })

  it('keeps counting four tests that fail alike', async () => {
    const suite = await seedSuite(144)
    await suite.addRun('nightly')
    const run = await suite.addRun('nightly', failing(4, 'expected 404 to be 200'))

    expect(await verdictOf(suite, run, 0)).toBeNull()
  })

  it('keeps counting a cluster that is a small part of a large suite', async () => {
    const suite = await seedSuite(61)
    await suite.addRun('nightly')
    const run = await suite.addRun('nightly', failing(6))

    expect(await verdictOf(suite, run, 0)).toBeNull()
  })

  it('still reports a run where most of the suite failed as a mass failure', async () => {
    const suite = await seedSuite(10)
    await suite.addRun('nightly')
    const crash = await suite.addRun('nightly', failing(8))

    expect(await verdictOf(suite, crash, 0)).toBe('mass')
  })

  it('takes a test off the board and leaves its flake on another night counted', async () => {
    const suite = await seedSuite(20)
    await suite.addRun('nightly')
    await suite.addRun('nightly', failing(6))
    await suite.addRun('nightly', failing(1, 'Error: only this test', 1))
    await suite.addRun('nightly')

    const scored = await computeIdentityScores(
      prisma,
      suite.orgId,
      suite.projectId,
      [suite.tests[0] as string, suite.tests[1] as string],
      { now: new Date(NOW.getTime() + 100 * 3_600_000) },
    )

    const onlyInOutage = scored.get(suite.tests[0] as string)
    expect(onlyInOutage?.result.sameShaVariance).toBe(0)
    expect(onlyInOutage?.result.flipRate).toBe(0)
    expect(onlyInOutage?.result.reasonCodes.map((reason) => reason.code)).toEqual([
      'SHARED_FAILURES_SET_ASIDE',
    ])
    expect(onlyInOutage?.data.lastFlakedAt).toBeNull()

    const alsoFlaked = scored.get(suite.tests[1] as string)
    expect(alsoFlaked?.result.score).toBeGreaterThan(0)
    expect(alsoFlaked?.result.reasonCodes.map((reason) => reason.code)).toEqual(
      expect.arrayContaining(['SAME_SHA_VARIANCE', 'SHARED_FAILURES_SET_ASIDE']),
    )
    expect(alsoFlaked?.data.lastFlakedAt).not.toBeNull()
  })

  it('names no onset when the only failure came in such a run', async () => {
    const suite = await seedSuite(20)
    for (let night = 0; night < 6; night += 1) await suite.addRun('nightly')
    await suite.addRun('nightly', failing(6))
    await suite.addRun('nightly')

    const bisect = await getFlakeBisect(prisma, suite.projectId, suite.tests[0] as string)

    expect(bisect.window).toBeNull()
    expect(bisect.reason).toContain('set aside')
  })

  it('still names an onset for a bug that keeps failing on its commit', async () => {
    const suite = await seedSuite(20)
    for (let night = 0; night < 6; night += 1) await suite.addRun(`commit-${night}`)
    await suite.addRun('the-bug', failing(6))

    const bisect = await getFlakeBisect(prisma, suite.projectId, suite.tests[0] as string)

    expect(bisect.window?.firstBadRun.commitSha).toBe('the-bug')
  })

  it('leaves those failures out of the test case matrix, as the score does', async () => {
    const suite = await seedSuite(20)
    await suite.addRun('nightly')
    await suite.addRun('nightly', [
      ...failing(6),
      ...failing(1, 'Error: Test timed out in 45000ms.', 6),
    ])

    const matrix = await getTestCaseMatrix(prisma, suite.projectId)
    const cell = (id: string) =>
      matrix.cases.find((row) => row.caseId === id)?.cells.find((item) => item.variant === 'live')

    expect(cell('TC-API-000')).toMatchObject({ passed: 1, failed: 0 })
    expect(cell('TC-API-006')).toMatchObject({ passed: 1, failed: 1 })
  })

  it('returns nothing when asked about no runs', async () => {
    const suite = await seedSuite(1)
    expect(await loadRunFailures(prisma, suite.projectId, [])).toEqual(new Map())
  })

  it('finds the same passes on the commit as reading every pass of the test did', async () => {
    const suite = await seedSuite(20)
    const other = await seedSuite(20)
    const onlyThisTest = 'Error: only this test'
    const runs = [
      await suite.addRun('nightly', [
        ...failing(1, onlyThisTest, 2),
        { test: 3, status: 'fail', attempt: 1, message: onlyThisTest },
        { test: 3, status: 'flaky', attempt: 2 },
        { test: 4, status: 'skip' },
      ]),
      await suite.addRun('nightly', [...failing(2, onlyThisTest, 2), { test: 4, status: 'skip' }]),
      await suite.addRun('nightly', failing(8)),
      await suite.addRun('nightly', failing(8, OUTAGE_ERROR, 2)),
      await suite.addRun('release'),
      await suite.addRun('lonely'),
      await other.addRun('nightly'),
      await other.addRun('nightly', failing(8)),
    ]
    const [, , first = '', second = '', , lonely = '', elsewhere = ''] = runs
    const test = (index: number) => suite.tests[index] as string

    const failures = await loadRunFailures(prisma, suite.projectId, [first, second])
    expect(failureSetAside(failures, first, test(0))).toBe('shared')
    expect(failureSetAside(failures, first, test(2))).toBeNull()
    expect(failureSetAside(failures, first, test(3))).toBe('shared')
    expect(failureSetAside(failures, first, test(4))).toBeNull()
    expect(failureSetAside(failures, second, test(9))).toBe('shared')

    for (const commitSha of ['nightly', 'release', 'lonely', 'unknown']) {
      const shared = runs.flatMap((runId) =>
        [...suite.tests, ...other.tests].map((testIdentityId) => ({
          runId,
          testIdentityId,
          commitSha,
        })),
      )
      const before = await passedElsewhereAcrossHistory(suite.projectId, shared)

      expect(await loadPassedElsewhere(prisma, suite.projectId, shared), commitSha).toEqual(before)
      if (commitSha === 'nightly') {
        expect(before.has(`${first}:${test(0)}`)).toBe(true)
        expect(before.has(`${first}:${test(2)}`)).toBe(false)
        expect(before.has(`${first}:${test(3)}`)).toBe(true)
        expect(before.has(`${first}:${test(4)}`)).toBe(false)
        expect(before.has(`${elsewhere}:${test(0)}`)).toBe(true)
        expect(before.has(`${elsewhere}:${other.tests[0]}`)).toBe(false)
      }
      if (commitSha === 'lonely') {
        expect(before.has(`${first}:${test(0)}`)).toBe(true)
        expect(before.has(`${lonely}:${test(0)}`)).toBe(false)
      }
    }
  })

  describe('cost', () => {
    const counted = new PrismaClient({
      adapter: createPrismaAdapter(),
      log: [{ emit: 'event', level: 'query' }],
    })
    const statements: Statement[] = []
    counted.$on('query', ({ query, params }) => {
      statements.push({ query, params })
    })

    afterAll(async () => {
      await counted.$disconnect()
    })

    it(
      'reads only the runs on the commit and their executions, not all of history',
      { timeout: 120_000 },
      async () => {
        const suite = await seedSuite(20)
        const historyRuns = 3000
        const runsOnCommit = 3
        const commitSha = randomUUID()
        await suite.addPassingRuns(historyRuns)
        await suite.addRun(commitSha, failing(1, 'Error: only this test', 5))
        await suite.addRun(commitSha, failing(1, 'Error: only this test', 5))
        const outage = await suite.addRun(commitSha, failing(6))
        await prisma.$executeRaw`ANALYZE run`
        await prisma.$executeRaw`ANALYZE test_execution`

        try {
          const failures = await loadRunFailures(counted, suite.projectId, [outage])

          expect(failureSetAside(failures, outage, suite.tests[0] as string)).toBe('shared')
          expect(failureSetAside(failures, outage, suite.tests[5] as string)).toBeNull()

          const needed: Record<ReadRelation, number> = {
            run: runsOnCommit,
            test_execution: runsOnCommit * suite.tests.length,
          }
          const reading = statements.filter(({ query }) => /\b(run|test_execution)\b/.test(query))
          expect(reading).toHaveLength(2)
          for (const statement of reading) {
            const opening = statement.query.replace(/\s+/g, ' ').trim().slice(0, 60)
            for (const [method, settings] of Object.entries(JOIN_METHODS)) {
              const plan = await analyzedPlan(statement, settings)
              for (const relation of READ_RELATIONS) {
                expect(
                  rowsRead(plan, relation),
                  `${relation} in ${opening} with ${method}: ${planShape(plan)}`,
                ).toBeLessThanOrEqual(2 * needed[relation])
              }
            }
          }
        } finally {
          await prisma.project.delete({ where: { id: suite.projectId } })
        }
      },
    )
  })
})
