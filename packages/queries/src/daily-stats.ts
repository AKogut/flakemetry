import { Prisma } from '@flakemetry/db'

import {
  type DailyHistory,
  type DayStats,
  type HistoriesBeforeMerge,
  mergeHistories,
  moveHistory,
  NO_STATS,
  undoMergedHistories,
} from './daily-history'

export interface DailyStatsTenant {
  orgId: string
  projectId: string
}

type Histories = ReadonlyMap<string, DailyHistory>

export interface ExecutionDay extends DayStats {
  testIdentityId: string
  portion: string
  day: string
}

const dayKey = (date: Date): string => date.toISOString().slice(0, 10)

export const RETRIED_AFTER_FAILURE = Prisma.sql`
  e.attempt > 1 AND e.status <> 'skip' AND (
    e.status = 'flaky' OR EXISTS (
      SELECT 1 FROM test_execution earlier
      WHERE earlier.run_id = e.run_id
        AND earlier.test_identity_id = e.test_identity_id
        AND earlier.matched_alias IS NOT DISTINCT FROM e.matched_alias
        AND earlier.attempt < e.attempt
        AND earlier.status = 'fail'
    )
  )
`

export const hasTimedExecution = (runId: Prisma.Sql, day: Prisma.Sql): Prisma.Sql => Prisma.sql`
  EXISTS (
    SELECT 1
    FROM test_execution timed_execution
    WHERE timed_execution.run_id = ${runId}
      AND timed_execution.started_at >= ${day} AND timed_execution.started_at < ${day} + 1
      AND timed_execution.status <> 'skip' AND timed_execution.duration_ms > 0
  )
`

export const COUNTED_COLUMNS = Prisma.sql`
  e.run_id, e.attempt, e.status, e.duration_ms, e.started_at
`

const dailyStats = (executions: Prisma.Sql): Prisma.Sql => Prisma.sql`
  counted AS (${executions}),
  numbered AS (
    SELECT counted.*, started_at::date AS day,
           row_number() OVER (PARTITION BY run_id, started_at::date) AS position_in_run
    FROM counted
  ),
  judged AS (
    SELECT e.*, ${RETRIED_AFTER_FAILURE} AS is_rerun,
           e.status <> 'skip' AND bool_or(
             CASE WHEN e.position_in_run = 1
             THEN ${hasTimedExecution(Prisma.sql`e.run_id`, Prisma.sql`e.day`)} END
           ) OVER (PARTITION BY e.run_id, e.day) AS is_timed
    FROM numbered e
  ),
  stats AS (
    SELECT test_identity_id, portion, day,
           count(*) AS total,
           count(*) FILTER (WHERE status = 'pass') AS passed,
           count(*) FILTER (WHERE status = 'fail') AS failed,
           count(*) FILTER (WHERE status = 'flaky') AS flaky,
           count(*) FILTER (WHERE status = 'skip') AS skipped,
           count(*) FILTER (WHERE is_timed) AS duration_samples,
           coalesce(sum(duration_ms) FILTER (WHERE is_timed), 0) AS duration_ms,
           count(DISTINCT run_id) FILTER (WHERE attempt = 1 AND status <> 'skip')
             AS first_attempt_runs,
           count(DISTINCT run_id) FILTER (WHERE attempt = 1 AND status IN ('fail', 'flaky'))
             AS first_attempt_failed_runs,
           count(*) FILTER (WHERE is_rerun) AS rerun_count,
           coalesce(sum(duration_ms) FILTER (WHERE is_rerun), 0) AS rerun_ms
    FROM judged
    GROUP BY test_identity_id, portion, day
  )
`

const executionsOn = (
  projectId: string,
  testIdentityIds: readonly string[],
  days: readonly string[],
): Prisma.Sql => {
  const sorted = [...days].sort()
  return Prisma.sql`
    SELECT e.test_identity_id, '' AS portion, e.matched_alias, ${COUNTED_COLUMNS}
    FROM test_execution e
    WHERE e.project_id = ${projectId}::uuid
      AND e.test_identity_id = ANY(${[...testIdentityIds]}::uuid[])
      AND e.started_at >= ${sorted[0]}::date AND e.started_at < ${sorted.at(-1)}::date + 1
      AND e.started_at::date = ANY(${sorted}::date[])
  `
}

const storeDailyStats = (tenant: DailyStatsTenant, source: Prisma.Sql): Prisma.Sql => Prisma.sql`
  INSERT INTO daily_test_stats (
    test_identity_id, org_id, project_id, day, total, passed, failed, flaky, skipped,
    avg_duration_ms, duration_samples, first_attempt_runs, first_attempt_failed_runs,
    rerun_count, rerun_ms, updated_at
  )
  SELECT test_identity_id, ${tenant.orgId}::uuid, ${tenant.projectId}::uuid, day, total, passed,
         failed, flaky, skipped, coalesce(round(duration_ms::numeric / nullif(duration_samples, 0)), 0),
         duration_samples, first_attempt_runs, first_attempt_failed_runs, rerun_count, rerun_ms, now()
  FROM ${source}
  WHERE total > 0
  ORDER BY test_identity_id, day
  ON CONFLICT (test_identity_id, day) DO UPDATE SET
    total = EXCLUDED.total, passed = EXCLUDED.passed, failed = EXCLUDED.failed,
    flaky = EXCLUDED.flaky, skipped = EXCLUDED.skipped,
    avg_duration_ms = EXCLUDED.avg_duration_ms,
    duration_samples = EXCLUDED.duration_samples,
    first_attempt_runs = EXCLUDED.first_attempt_runs,
    first_attempt_failed_runs = EXCLUDED.first_attempt_failed_runs,
    rerun_count = EXCLUDED.rerun_count,
    rerun_ms = EXCLUDED.rerun_ms, updated_at = now()
`

export const rollupDailyStats = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  date: Date,
  testIdentityIds: readonly string[],
): Promise<void> => {
  if (testIdentityIds.length === 0) return
  const day = dayKey(date)
  await prisma.$executeRaw`
    WITH ${dailyStats(executionsOn(tenant.projectId, testIdentityIds, [day]))},
    emptied AS (
      DELETE FROM daily_test_stats AS stored
      WHERE stored.test_identity_id = ANY(${[...testIdentityIds]}::uuid[])
        AND stored.day = ${day}::date
        AND NOT EXISTS (SELECT 1 FROM stats WHERE stats.test_identity_id = stored.test_identity_id)
    )
    ${storeDailyStats(tenant, Prisma.sql`stats`)}
  `
}

export const readExecutionDays = (
  prisma: Prisma.TransactionClient,
  executions: Prisma.Sql,
): Promise<ExecutionDay[]> => prisma.$queryRaw<ExecutionDay[]>`
  WITH ${dailyStats(executions)}
  SELECT test_identity_id::text AS "testIdentityId", portion, to_char(day, 'YYYY-MM-DD') AS day,
         total::int, passed::int, failed::int, flaky::int, skipped::int,
         duration_samples::int AS "durationSamples", duration_ms::float8 AS "durationMs",
         first_attempt_runs::int AS "firstAttemptRuns",
         first_attempt_failed_runs::int AS "firstAttemptFailedRuns",
         rerun_count::int AS "rerunCount", rerun_ms::float8 AS "rerunMs"
  FROM stats
`

const STATS = Object.keys(NO_STATS) as (keyof DayStats)[]

const statsOf = (row: DayStats): DayStats =>
  Object.fromEntries(STATS.map((name) => [name, row[name]])) as unknown as DayStats

const historyOf = (days: readonly ExecutionDay[]): DailyHistory =>
  new Map(days.map((day) => [day.day, statsOf(day)]))

const groupBy = <T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(keyOf(item)) ?? []
    group.push(item)
    groups.set(keyOf(item), group)
  }
  return groups
}

const groupHistories = (days: readonly ExecutionDay[]): Histories =>
  new Map(
    [...groupBy(days, ({ testIdentityId }) => testIdentityId)].map(([id, ofTest]) => [
      id,
      historyOf(ofTest),
    ]),
  )

const readShownHistories = async (
  prisma: Prisma.TransactionClient,
  projectId: string,
  testIdentityIds: readonly string[],
  days: readonly string[],
): Promise<Histories> =>
  days.length === 0
    ? new Map()
    : groupHistories(
        await readExecutionDays(prisma, executionsOn(projectId, testIdentityIds, days)),
      )

const readStoredHistories = async (
  prisma: Prisma.TransactionClient,
  testIdentityIds: readonly string[],
  days?: readonly string[],
): Promise<Histories> => {
  const rows = await prisma.dailyTestStats.findMany({
    where: {
      testIdentityId: { in: [...testIdentityIds] },
      ...(days ? { day: { in: days.map((day) => new Date(day)) } } : {}),
    },
  })
  return groupHistories(
    rows.map((row) => ({
      ...row,
      portion: '',
      day: dayKey(row.day),
      durationMs: row.avgDurationMs * row.durationSamples,
    })),
  )
}

const writeHistories = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  histories: Histories,
): Promise<void> => {
  const rows = [...histories].flatMap(([testIdentityId, history]) =>
    [...history].map(([day, stats]) => ({ testIdentityId, day, ...stats })),
  )
  if (rows.length === 0) return
  await prisma.$executeRaw`
    WITH changed AS (
      SELECT "testIdentityId" AS test_identity_id, day, total, passed, failed, flaky, skipped,
             "durationSamples" AS duration_samples, "durationMs" AS duration_ms,
             "firstAttemptRuns" AS first_attempt_runs,
             "firstAttemptFailedRuns" AS first_attempt_failed_runs,
             "rerunCount" AS rerun_count, "rerunMs" AS rerun_ms
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS row(
        "testIdentityId" uuid, day date, total int, passed int, failed int, flaky int, skipped int,
        "durationSamples" int, "durationMs" bigint, "firstAttemptRuns" int,
        "firstAttemptFailedRuns" int, "rerunCount" int, "rerunMs" int
      )
    ),
    emptied AS (
      DELETE FROM daily_test_stats AS stored USING changed
      WHERE changed.total = 0
        AND stored.test_identity_id = changed.test_identity_id AND stored.day = changed.day
    )
    ${storeDailyStats(tenant, Prisma.sql`changed`)}
  `
}

const NO_HISTORY: DailyHistory = new Map()

const daysOf = (moved: readonly ExecutionDay[]): string[] => [
  ...new Set(moved.map(({ day }) => day)),
]

export const mergeDailyStats = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  sourceId: string,
  targetId: string,
  moved: readonly ExecutionDay[],
): Promise<HistoriesBeforeMerge> => {
  const source = (await readStoredHistories(prisma, [sourceId])).get(sourceId) ?? NO_HISTORY
  const days = [...new Set([...source.keys(), ...daysOf(moved)])]
  const target = (await readStoredHistories(prisma, [targetId], days)).get(targetId) ?? NO_HISTORY
  const shown = await readShownHistories(prisma, tenant.projectId, [targetId], days)
  const before = { source, target }
  const merged = mergeHistories(
    before,
    groupHistories(moved).get(sourceId) ?? NO_HISTORY,
    shown.get(targetId) ?? NO_HISTORY,
  )
  await writeHistories(prisma, tenant, new Map([[targetId, merged]]))
  return before
}

export const divideDailyStats = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  moved: readonly ExecutionDay[],
): Promise<void> => {
  const days = daysOf(moved)
  if (days.length === 0) return
  const movements = groupBy(moved, ({ testIdentityId, portion }) => `${testIdentityId} ${portion}`)
  const gained = new Map<string, DailyHistory[]>()
  const lost = new Map<string, DailyHistory[]>()
  for (const movement of movements.values()) {
    const { testIdentityId: from, portion: to } = movement[0]!
    const history = historyOf(movement)
    lost.set(from, [...(lost.get(from) ?? []), history])
    gained.set(to, [...(gained.get(to) ?? []), history])
  }
  const ids = [...new Set([...lost.keys(), ...gained.keys()])]
  const stored = await readStoredHistories(prisma, ids, days)
  const shown = await readShownHistories(prisma, tenant.projectId, ids, days)
  const histories = ids.map((id): [string, DailyHistory] => [
    id,
    moveHistory(
      stored.get(id) ?? NO_HISTORY,
      shown.get(id) ?? NO_HISTORY,
      gained.get(id) ?? [],
      lost.get(id) ?? [],
    ),
  ])
  await writeHistories(prisma, tenant, new Map(histories))
}

export const MERGED = 'merged'
export const ARRIVED_AFTER_MERGE = 'arrived'

export const undoMergedDailyStats = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  targetId: string,
  restoredId: string,
  moved: readonly ExecutionDay[],
  before: HistoriesBeforeMerge,
): Promise<void> => {
  const days = [...new Set([...before.source.keys(), ...daysOf(moved)])]
  const stored = await readStoredHistories(prisma, [targetId], days)
  const shown = await readShownHistories(prisma, tenant.projectId, [targetId, restoredId], days)
  const portions = groupBy(moved, ({ portion }) => portion)
  const { target, restored } = undoMergedHistories({
    before,
    rows: stored.get(targetId) ?? NO_HISTORY,
    shown: shown.get(targetId) ?? NO_HISTORY,
    restoredShown: shown.get(restoredId) ?? NO_HISTORY,
    merged: historyOf(portions.get(MERGED) ?? []),
    arrived: historyOf(portions.get(ARRIVED_AFTER_MERGE) ?? []),
  })
  await writeHistories(
    prisma,
    tenant,
    new Map([
      [targetId, target],
      [restoredId, restored],
    ]),
  )
}
