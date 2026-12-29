import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getClusterImpact } from '../cluster'
import { getPrGate } from '../gate'
import { getTestHealthMetrics } from '../health'
import { getParamBuckets } from '../params'
import { collectTrackerCandidates } from '../tracker'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const TESTS = 33_000
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date()
const YESTERDAY = new Date(NOW.getTime() - DAY_MS)

describe.skipIf(!hasDb)('a project with more tests than one statement takes values', () => {
  let orgId: string
  let projectId: string
  let firstTestId: string
  let firstExecutionId: string

  beforeAll(async () => {
    const slug = `large-${Date.now()}`
    orgId = (await prisma.org.create({ data: { name: slug, slug } })).id
    projectId = (await prisma.project.create({ data: { orgId, name: slug, slug } })).id
    await prisma.project.update({ where: { id: projectId }, data: { codeowners: '* @everyone' } })
    const cluster = await prisma.errorCluster.create({ data: { orgId, projectId, label: 'x' } })
    const run = (branch: string, ciRunId: string) =>
      prisma.run.create({
        data: {
          orgId,
          projectId,
          idempotencyKey: `${slug}-${branch}`,
          ciRunId,
          commitSha: branch === 'main' ? 'aaaaaaa' : 'bbbbbbb',
          branch,
          ciProvider: 'github_actions',
          trigger: 'push',
          status: 'failed',
          startedAt: YESTERDAY,
          finishedAt: YESTERDAY,
        },
      })
    const runs = [await run('main', '1'), await run('feature', '2')]

    await prisma.$executeRaw`
      INSERT INTO test_identity (id, org_id, project_id, fingerprint, file_path, suite, title,
                                 params_hash, params, quarantined)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, 'fp-' || n, 'e2e/a.spec.ts',
             'orders', 'pays', 'hash-' || n, jsonb_build_object('row', n), true
      FROM generate_series(1, ${TESTS}::int) n
    `
    await prisma.$executeRaw`
      INSERT INTO error_signature (id, org_id, project_id, normalized_hash, sample_message,
                                   stack_template, cluster_id)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, fingerprint, 'x', '',
             ${cluster.id}::uuid
      FROM test_identity WHERE project_id = ${projectId}::uuid
    `
    await prisma.$executeRaw`ANALYZE test_identity, error_signature`
    for (const { id } of runs) {
      await prisma.$executeRaw`
        INSERT INTO test_execution (id, org_id, project_id, run_id, test_identity_id, ordinal,
                                    status, duration_ms, error_message, error_signature_id,
                                    started_at)
        SELECT gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, ${id}::uuid, t.id,
               row_number() OVER (ORDER BY t.id), 'fail', 10, 'x', s.id,
               ${YESTERDAY}::timestamp(3)
        FROM test_identity t
        JOIN error_signature s ON s.project_id = t.project_id AND s.normalized_hash = t.fingerprint
        WHERE t.project_id = ${projectId}::uuid
      `
    }
    await prisma.$executeRaw`
      INSERT INTO flaky_score (test_identity_id, org_id, project_id, score, flip_rate,
                               pass_on_rerun_rate, same_sha_variance, entropy, fail_isolation,
                               reason_codes, quarantine_candidate, model_version, updated_at)
      SELECT id, org_id, project_id, 0.7, 0, 0, 0, 0, 0, '[]', true, 'test', now()
      FROM test_identity WHERE project_id = ${projectId}::uuid
    `
    await prisma.$executeRaw`
      INSERT INTO test_health_event (id, org_id, project_id, test_identity_id, kind, created_at)
      SELECT gen_random_uuid(), org_id, project_id, id, kind,
             ${YESTERDAY}::timestamp(3) + step * interval '1 hour'
      FROM test_identity, (VALUES ('flaked', 0), ('stabilized', 2), ('quarantined', 3)) e(kind, step)
      WHERE project_id = ${projectId}::uuid
    `
    await prisma.$executeRaw`
      INSERT INTO daily_test_stats (project_id, org_id, test_identity_id, day, total, passed,
                                    failed, flaky, updated_at)
      SELECT project_id, org_id, id, ${YESTERDAY}::date, 4, 2, 1, 1, now()
      FROM test_identity WHERE project_id = ${projectId}::uuid
    `
    await prisma.$executeRaw`
      INSERT INTO tracker_issue (org_id, project_id, test_identity_id, external_id, url)
      SELECT org_id, project_id, id, fingerprint, 'https://example.test/' || fingerprint
      FROM test_identity WHERE project_id = ${projectId}::uuid
    `
    await prisma.$executeRaw`ANALYZE test_execution, tracker_issue, daily_test_stats`
    const execution = await prisma.testExecution.findFirstOrThrow({
      where: { projectId, runId: runs[1]!.id },
      select: { id: true, testIdentityId: true },
    })
    firstExecutionId = execution.id
    firstTestId = execution.testIdentityId
  }, 120_000)

  afterAll(async () => {
    await prisma.org.deleteMany({ where: { id: orgId } })
    await prisma.$disconnect()
  }, 120_000)

  it('shows the health of all the tests one owner has', { timeout: 60_000 }, async () => {
    const health = await getTestHealthMetrics(prisma, projectId, 30, '@everyone')

    expect(health.quarantine.currentBacklog).toBe(TESTS)
    expect(health.quarantine.trend.at(-1)?.count).toBe(TESTS)
    expect(health.mttr).toMatchObject({ resolvedCount: TESTS, medianMs: 2 * 60 * 60 * 1000 })
    expect(health.passedOnRetry).toBe(TESTS)
    expect(health.highestScore).toBeCloseTo(0.7)
    expect(health.reliabilityTrend).toMatchObject([{ total: TESTS * 4, passRate: 0.5 }])
  })

  it('answers the gate of a commit where every test failed', { timeout: 60_000 }, async () => {
    const gate = await getPrGate(prisma, projectId, 'bbbbbbb', {
      baseBranch: 'main',
      now: NOW,
    })

    expect(gate?.tests).toHaveLength(TESTS)
    expect(gate?.tests.every(({ baseFailRate }) => baseFailRate === 1)).toBe(true)
  })

  it('compares every variant of a test', { timeout: 60_000 }, async () => {
    const group = await getParamBuckets(prisma, projectId, firstTestId)

    expect(group?.buckets).toHaveLength(TESTS)
    expect(group?.buckets.every(({ total }) => total === 4)).toBe(true)
  })

  it('counts the tests that fail with one cause', { timeout: 60_000 }, async () => {
    const impact = await getClusterImpact(prisma, projectId, firstExecutionId)

    expect(impact?.occurrenceCount).toBe(TESTS)
    expect(impact?.tests).toHaveLength(25)
    expect(impact?.sameRunTestCount).toBe(TESTS - 1)
  })

  it('looks at every test with an open issue', { timeout: 60_000 }, async () => {
    const candidates = await collectTrackerCandidates(prisma, projectId)

    expect(candidates).toHaveLength(TESTS)
    expect(candidates.every(({ stableSince }) => stableSince !== null)).toBe(true)
  })
})
