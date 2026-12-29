import { Prisma, type PrismaClient } from '@flakemetry/db'

import { startOfWindow } from './window'

export interface CostRates {
  ciMinuteCost: number
  developerHourCost: number
  investigationMinutes: number
}

export interface CostTotals {
  rerunCount: number
  rerunMs: number
  flakyOccurrences: number
  ciSpend: number
  peopleSpend: number
  totalSpend: number
}

export interface CostOffender {
  testIdentityId: string
  title: string
  suite: string
  filePath: string
  quarantined: boolean
  rerunCount: number
  rerunMs: number
  flakyOccurrences: number
  spend: number
}

export interface CostDay {
  day: Date
  rerunMs: number
  flakyOccurrences: number
  spend: number
}

export interface FlakinessCost {
  days: number
  rates: CostRates
  totals: CostTotals
  offenders: CostOffender[]
  trend: CostDay[]
  avoided: {
    quarantinedTests: number
    flakyOccurrences: number
    peopleSpend: number
  }
}

const OFFENDER_LIMIT = 10
const MS_PER_MINUTE = 60_000
const MINUTES_PER_HOUR = 60

const round = (value: number): number => Math.round(value * 100) / 100

/**
 * Retry wall-clock is measured, not modelled: an attempt counts only when an earlier attempt
 * of the same test failed, so its duration is CI time a non-flaky suite would not have spent.
 * Money is that number multiplied by the project's rates, which is why the rates travel with
 * the result — a figure whose assumptions are off-screen is not one anybody should take to a
 * budget conversation.
 */
export const ciSpendOf = (rerunMs: number, rates: CostRates): number =>
  (rerunMs / MS_PER_MINUTE) * rates.ciMinuteCost

/**
 * The half that is an estimate. A flaky occurrence is a test that needed a retry to pass,
 * which is the moment somebody looks at a red build that turns out to mean nothing.
 */
export const peopleSpendOf = (flakyOccurrences: number, rates: CostRates): number =>
  ((flakyOccurrences * rates.investigationMinutes) / MINUTES_PER_HOUR) * rates.developerHourCost

const dayString = (date: Date): string => date.toISOString().slice(0, 10)

const dailyCost = (projectId: string, from: string): Prisma.Sql => Prisma.sql`
  WITH held AS (
    SELECT identity.id, min(event.created_at)::date AS started
    FROM test_identity identity
    LEFT JOIN test_health_event event
      ON event.test_identity_id = identity.id
     AND event.kind = 'quarantined'
     AND NOT EXISTS (
       SELECT 1 FROM test_health_event release
       WHERE release.test_identity_id = identity.id
         AND release.kind = 'unquarantined'
         AND release.created_at > event.created_at
     )
    WHERE identity.project_id = ${projectId}::uuid AND identity.quarantined
    GROUP BY identity.id
  ),
  daily AS (
    SELECT stats.test_identity_id, stats.day, stats.rerun_count, stats.rerun_ms, stats.flaky,
           held.id IS NOT NULL AS quarantined,
           CASE WHEN held.id IS NOT NULL AND (held.started IS NULL OR stats.day > held.started)
                THEN stats.flaky ELSE 0 END AS avoided
    FROM daily_test_stats stats
    LEFT JOIN held ON held.id = stats.test_identity_id
    WHERE stats.project_id = ${projectId}::uuid AND stats.day >= ${from}::date
  )
`

interface CandidateRow {
  test_identity_id: string
  title: string
  suite: string
  file_path: string
  quarantined: boolean
  rerun_count: bigint
  rerun_ms: bigint
  flaky: bigint
}

export const getFlakinessCost = async (
  prisma: PrismaClient,
  projectId: string,
  days: number,
  rates: CostRates,
  now: Date = new Date(),
): Promise<FlakinessCost> => {
  const daily = dailyCost(projectId, dayString(startOfWindow(days, now)))

  const [dayRows, candidates, avoidedRows] = await Promise.all([
    prisma.$queryRaw<{ day: Date; rerun_count: bigint; rerun_ms: bigint; flaky: bigint }[]>`
      ${daily}
      SELECT day,
             sum(rerun_count)::bigint AS rerun_count,
             sum(rerun_ms)::bigint AS rerun_ms,
             sum(flaky - avoided)::bigint AS flaky
      FROM daily
      GROUP BY day
      ORDER BY day
    `,
    prisma.$queryRaw<CandidateRow[]>`
      ${daily},
      per_test AS (
        SELECT test_identity_id,
               sum(rerun_count)::bigint AS rerun_count,
               sum(rerun_ms)::bigint AS rerun_ms,
               sum(flaky - avoided)::bigint AS flaky
        FROM daily
        WHERE rerun_count > 0 OR rerun_ms > 0 OR flaky > avoided
        GROUP BY test_identity_id
        HAVING sum(rerun_count) > 0 OR sum(flaky - avoided) > 0
      )
      SELECT per_test.test_identity_id, identity.title, identity.suite, identity.file_path,
             identity.quarantined, per_test.rerun_count, per_test.rerun_ms, per_test.flaky
      FROM per_test
      JOIN test_identity identity ON identity.id = per_test.test_identity_id
    `,
    prisma.$queryRaw<{ quarantined_tests: bigint; flaky: bigint | null }[]>`
      ${daily}
      SELECT count(DISTINCT test_identity_id) AS quarantined_tests, sum(avoided)::bigint AS flaky
      FROM daily
      WHERE quarantined
    `,
  ])

  const totals: CostTotals = {
    rerunCount: 0,
    rerunMs: 0,
    flakyOccurrences: 0,
    ciSpend: 0,
    peopleSpend: 0,
    totalSpend: 0,
  }
  for (const row of dayRows) {
    totals.rerunCount += Number(row.rerun_count)
    totals.rerunMs += Number(row.rerun_ms)
    totals.flakyOccurrences += Number(row.flaky)
  }
  totals.ciSpend = round(ciSpendOf(totals.rerunMs, rates))
  totals.peopleSpend = round(peopleSpendOf(totals.flakyOccurrences, rates))
  totals.totalSpend = round(totals.ciSpend + totals.peopleSpend)

  const offenders = candidates
    .map((row): CostOffender => {
      const rerunMs = Number(row.rerun_ms)
      const flakyOccurrences = Number(row.flaky)
      return {
        testIdentityId: row.test_identity_id,
        title: row.title,
        suite: row.suite,
        filePath: row.file_path,
        quarantined: row.quarantined,
        rerunCount: Number(row.rerun_count),
        rerunMs,
        flakyOccurrences,
        spend: round(ciSpendOf(rerunMs, rates) + peopleSpendOf(flakyOccurrences, rates)),
      }
    })
    .sort(
      (left, right) =>
        right.spend - left.spend ||
        right.rerunMs - left.rerunMs ||
        (left.testIdentityId < right.testIdentityId ? -1 : 1),
    )
    .slice(0, OFFENDER_LIMIT)

  // A quarantined test still runs, so its CI minutes are not saved. What quarantine
  // removes is the interruption: it no longer fails anybody's build. Claiming the CI
  // time back as well would be the kind of number that falls apart when questioned.
  const avoidedFlaky = Number(avoidedRows[0]?.flaky ?? 0)

  return {
    days,
    rates,
    totals,
    offenders,
    trend: dayRows.map((row) => {
      const rerunMs = Number(row.rerun_ms)
      const flakyOccurrences = Number(row.flaky)
      return {
        day: row.day,
        rerunMs,
        flakyOccurrences,
        spend: round(ciSpendOf(rerunMs, rates) + peopleSpendOf(flakyOccurrences, rates)),
      }
    }),
    avoided: {
      quarantinedTests: Number(avoidedRows[0]?.quarantined_tests ?? 0),
      flakyOccurrences: avoidedFlaky,
      peopleSpend: round(peopleSpendOf(avoidedFlaky, rates)),
    },
  }
}
