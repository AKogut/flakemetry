import type { IngestRunBatch } from '@flakemetry/contracts'
import {
  createPrismaClient,
  deleteExecutions,
  executionsOlderThan,
  type TestStatus,
} from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { processJob } from '../processor'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const CART = 'src/cart.test.ts'
const LOGIN = 'src/login.test.ts'
const DAY_MS = 86_400_000
const LAST_DAY = 9

const at = (day: number, hour: number): Date =>
  new Date(Date.UTC(2026, 10, 1 + day) + hour * 3_600_000)

describe.skipIf(!hasDb)('the history of two separated tests', { timeout: 30_000 }, () => {
  let ctx = { orgId: '', projectId: '', now: at(LAST_DAY, 12) }
  let runs = 0

  beforeEach(async () => {
    await prisma.org.deleteMany()
    const org = await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    ctx = { ...ctx, orgId: org.id, projectId: project.id }
    runs = 0
  })

  afterAll(() => prisma.$disconnect())

  const ingest = async (startedAt: Date, files: Record<string, TestStatus[]>) => {
    runs += 1
    const batch: IngestRunBatch = {
      contractVersion: '0.1.0',
      idempotencyKey: `run-${runs}`,
      resource: {
        ciProvider: 'github_actions',
        commitSha: `c0117ed${runs}`,
        branch: 'main',
        trigger: 'push',
      },
      run: { status: 'passed', startedAt },
      executions: Object.entries(files).flatMap(([filePath, statuses]) =>
        statuses.map((status, index) => ({
          filePath,
          suite: '',
          title: 'renders',
          status,
          attempt: index + 1,
          startedAt: new Date(startedAt.getTime() + index * 60_000),
          durationMs: status === 'skip' ? 0 : 100 * (index + 1),
        })),
      ),
    }
    await processJob(prisma, batch, ctx)
  }

  const prune = (before: Date) =>
    deleteExecutions(prisma, executionsOlderThan(before, ctx.projectId))

  const historyOf = async (filePath: string) => {
    const { dailyStats } = await prisma.testIdentity.findFirstOrThrow({
      where: { projectId: ctx.projectId, filePath },
      select: { dailyStats: { orderBy: { day: 'asc' } } },
    })
    return dailyStats.map((row) => [
      row.day.getUTCDate() - 1,
      row.total,
      row.failed,
      row.rerunCount,
      row.rerunMs,
      row.firstAttemptRuns,
    ])
  }

  const sumsBeforeTheLastDay = () =>
    prisma.$queryRaw<unknown[]>`
      SELECT day::text, sum(total)::int AS total, sum(passed)::int AS passed,
             sum(failed)::int AS failed, sum(flaky)::int AS flaky, sum(skipped)::int AS skipped,
             sum(duration_samples)::int AS samples, sum(rerun_count)::int AS "rerunCount",
             sum(rerun_ms)::int AS "rerunMs"
      FROM daily_test_stats
      WHERE project_id = ${ctx.projectId}::uuid AND day < ${at(LAST_DAY, 0).toISOString()}::date
      GROUP BY day ORDER BY day
    `

  it('gives the new test what its executions show, and leaves the rest with the old one', async () => {
    await ingest(at(0, 8), { [CART]: ['pass'] })
    await ingest(at(1, 8), { [LOGIN]: ['fail', 'flaky'] })
    await ingest(at(2, 8), { [CART]: ['fail', 'flaky'] })
    await ingest(at(2, 9), { [LOGIN]: ['fail', 'flaky'] })
    await ingest(at(2, 16), { [LOGIN]: ['fail', 'flaky'] })
    await ingest(at(3, 8), { [LOGIN]: ['pass'] })
    await ingest(at(3, 9), { [CART]: ['pass'] })
    expect(await prisma.testIdentity.count()).toBe(1)
    await prune(at(2, 12))

    await ingest(at(LAST_DAY, 8), { [CART]: ['pass'], [LOGIN]: ['pass'] })

    expect(await historyOf(CART)).toEqual([
      [0, 1, 0, 0, 0, 1],
      [1, 2, 1, 1, 200, 1],
      [2, 4, 2, 2, 400, 2],
      [3, 1, 0, 0, 0, 1],
      [LAST_DAY, 1, 0, 0, 0, 1],
    ])
    expect(await historyOf(LOGIN)).toEqual([
      [2, 2, 1, 1, 200, 1],
      [3, 1, 0, 0, 0, 1],
      [LAST_DAY, 1, 0, 0, 0, 1],
    ])
  })

  it.each(Array.from({ length: 10 }, (_, seed) => seed + 1))(
    'separating them changes no sum of an earlier day, seed %i',
    async (seed) => {
      let state = seed
      const upTo = (limit: number): number => {
        state = (state * 48_271) % 2_147_483_647
        return state % limit
      }
      const outcomes: TestStatus[][] = [['pass'], ['skip'], ['fail', 'flaky'], ['fail', 'fail']]
      await ingest(at(0, 1), { [CART]: ['pass'] })
      for (let run = 0; run < 9; run += 1) {
        const file = upTo(2) === 0 ? CART : LOGIN
        await ingest(at(upTo(4), 2 + upTo(20)), { [file]: outcomes[upTo(4)]! })
      }
      await ingest(at(3, 23), { [LOGIN]: ['pass'] })
      expect(await prisma.testIdentity.count()).toBe(1)
      await prune(new Date(at(0, 0).getTime() + (upTo(350) / 100) * DAY_MS))
      const before = await sumsBeforeTheLastDay()

      await ingest(at(LAST_DAY, 8), { [CART]: ['pass'], [LOGIN]: ['pass'] })

      expect(await prisma.testIdentity.count()).toBe(2)
      expect(await sumsBeforeTheLastDay()).toEqual(before)
    },
  )
})
