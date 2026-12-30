import type {
  FlakyBoardInput,
  FlakyBoardResult,
  FlakyTrend,
  JsonRecord,
} from '@flakemetry/contracts'
import { matchCodeowners, parseCodeowners } from '@flakemetry/core'
import { Prisma, type PrismaClient } from '@flakemetry/db'

import { variantOf } from './params'

const TREND_EPSILON = 0.15
const MOST_RISING_TESTS = 30_000

const scoreSelect = Prisma.validator<Prisma.FlakyScoreSelect>()({
  testIdentityId: true,
  score: true,
  flipRate: true,
  passOnRerunRate: true,
  quarantineCandidate: true,
  lastFlakedAt: true,
  identity: {
    select: { filePath: true, suite: true, title: true, params: true, quarantined: true },
  },
})

type ScoreRow = Prisma.FlakyScoreGetPayload<{ select: typeof scoreSelect }>

const trendOf = (change: number | undefined): FlakyTrend => {
  if (change === undefined) return 'stable'
  if (change > TREND_EPSILON) return 'rising'
  if (change < -TREND_EPSILON) return 'falling'
  return 'stable'
}

const changeByTest = (projectId: string, tests: Prisma.Sql): Prisma.Sql => Prisma.sql`
  SELECT test_identity_id,
         avg(badness) FILTER (WHERE position > days / 2)
           - avg(badness) FILTER (WHERE position <= days / 2) AS change
  FROM (
    SELECT test_identity_id,
           CASE WHEN total > skipped
                THEN (failed + flaky)::float8 / (total - skipped)
                ELSE 0 END AS badness,
           row_number() OVER (PARTITION BY test_identity_id ORDER BY day) AS position,
           count(*) OVER (PARTITION BY test_identity_id) AS days
    FROM daily_test_stats
    WHERE project_id = ${projectId}::uuid AND test_identity_id IN (${tests})
  ) per_day
  WHERE days > 1
  GROUP BY test_identity_id
`

const trendByIdentity = async (
  prisma: PrismaClient,
  projectId: string,
  identityIds: string[],
): Promise<Map<string, FlakyTrend>> => {
  if (identityIds.length === 0) return new Map()
  const rows = await prisma.$queryRaw<{ test_identity_id: string; change: number }[]>(
    changeByTest(projectId, Prisma.sql`SELECT unnest(${identityIds}::uuid[])`),
  )
  return new Map(rows.map((row) => [row.test_identity_id, trendOf(row.change)]))
}

const risingTests = async (prisma: PrismaClient, projectId: string): Promise<string[]> => {
  const scored = Prisma.sql`
    SELECT test_identity_id FROM flaky_score
    WHERE project_id = ${projectId}::uuid AND last_flaked_at IS NOT NULL
  `
  const rows = await prisma.$queryRaw<{ test_identity_id: string }[]>`
    SELECT changes.test_identity_id
    FROM (${changeByTest(projectId, scored)}) changes
    JOIN flaky_score score ON score.test_identity_id = changes.test_identity_id
    WHERE changes.change > ${TREND_EPSILON}
    ORDER BY score.score DESC, score.last_flaked_at DESC, score.test_identity_id
    LIMIT ${MOST_RISING_TESTS}
  `
  return rows.map((row) => row.test_identity_id)
}

const quarantineFilter = (input: FlakyBoardInput): Prisma.FlakyScoreWhereInput => {
  if (input.quarantinedOnly) return { identity: { quarantined: true } }
  if (!input.includeQuarantined) return { identity: { quarantined: false } }
  return {}
}

export const countTestsWithoutSignal = (prisma: PrismaClient, projectId: string): Promise<number> =>
  prisma.flakyScore.count({ where: { projectId, lastFlakedAt: null } })

export type FlakyBoardFilter = 'candidates' | 'rising'

export const flakyBoard = async (
  prisma: PrismaClient,
  projectId: string,
  input: FlakyBoardInput,
  filter?: FlakyBoardFilter,
): Promise<FlakyBoardResult> => {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { codeowners: true },
  })
  const rules = project?.codeowners ? parseCodeowners(project.codeowners) : []

  const where: Prisma.FlakyScoreWhereInput = {
    projectId,
    score: { gte: input.minScore },
    ...(input.withSignalOnly ? { lastFlakedAt: { not: null } } : {}),
    ...quarantineFilter(input),
    ...(filter === 'candidates' ? { quarantineCandidate: true } : {}),
    ...(filter === 'rising'
      ? { testIdentityId: { in: await risingTests(prisma, projectId) } }
      : {}),
  }
  const orderBy: Prisma.FlakyScoreOrderByWithRelationInput[] = input.withSignalOnly
    ? [{ score: 'desc' }, { lastFlakedAt: 'desc' }, { testIdentityId: 'asc' }]
    : [{ score: 'desc' }, { testIdentityId: 'asc' }]

  let scores: ScoreRow[]
  if (input.owner) {
    const owner = input.owner
    const collected: ScoreRow[] = []
    const PAGE = 200
    let cursor: string | undefined
    while (collected.length < input.limit) {
      const page = await prisma.flakyScore.findMany({
        where,
        orderBy,
        take: PAGE,
        ...(cursor ? { skip: 1, cursor: { testIdentityId: cursor } } : {}),
        select: scoreSelect,
      })
      if (page.length === 0) break
      for (const row of page) {
        if (matchCodeowners(rules, row.identity.filePath).includes(owner)) {
          collected.push(row)
          if (collected.length >= input.limit) break
        }
      }
      cursor = page[page.length - 1]!.testIdentityId
      if (page.length < PAGE) break
    }
    scores = collected
  } else {
    scores = await prisma.flakyScore.findMany({
      where,
      orderBy,
      take: input.limit,
      select: scoreSelect,
    })
  }

  const trends = await trendByIdentity(
    prisma,
    projectId,
    scores.map((score) => score.testIdentityId),
  )

  const items = scores.map((score) => ({
    testIdentityId: score.testIdentityId,
    filePath: score.identity.filePath,
    suite: score.identity.suite,
    title: score.identity.title,
    variant: variantOf(score.identity.params),
    params: score.identity.params as JsonRecord | null,
    score: score.score,
    flipRate: score.flipRate,
    passOnRerunRate: score.passOnRerunRate,
    trend: trends.get(score.testIdentityId) ?? 'stable',
    lastFlakedAt: score.lastFlakedAt,
    quarantineCandidate: score.quarantineCandidate,
    quarantined: score.identity.quarantined,
    owners: matchCodeowners(rules, score.identity.filePath),
  }))

  return { items }
}
