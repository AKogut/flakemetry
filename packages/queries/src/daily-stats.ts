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
import { HOOK_TITLE } from './trends'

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

const startedOn = (days: readonly string[]): Prisma.Sql => {
  const sorted = [...days].sort()
  return Prisma.sql`
    e.started_at >= ${sorted[0]}::date AND e.started_at < ${sorted.at(-1)}::date + 1
    AND e.started_at::date = ANY(${sorted}::date[])
  `
}

const executionsOn = (
  projectId: string,
  testIdentityIds: readonly string[],
  days: readonly string[],
): Prisma.Sql => Prisma.sql`
  SELECT e.test_identity_id, '' AS portion, e.matched_alias, ${COUNTED_COLUMNS}
  FROM test_execution e
  WHERE e.project_id = ${projectId}::uuid
    AND e.test_identity_id = ANY(${[...testIdentityIds]}::uuid[])
    AND ${startedOn(days)}
`

interface TestDays {
  testIdentityIds: string[]
  days: string[]
}

const changedTestDays = (...changes: (readonly ExecutionDay[])[]): TestDays => {
  const pairs = new Map(changes.flat().map((row) => [`${row.testIdentityId} ${row.day}`, row]))
  return {
    testIdentityIds: [...pairs.values()].map(({ testIdentityId }) => testIdentityId),
    days: [...pairs.values()].map(({ day }) => day),
  }
}

const wantedDays = ({ testIdentityIds, days }: TestDays): Prisma.Sql => Prisma.sql`
  unnest(${testIdentityIds}::uuid[], ${days}::date[]) AS wanted(test_identity_id, day)
`

const lockDailyRows = async (
  prisma: Prisma.TransactionClient,
  projectId: string,
  testIdentityIds: readonly string[],
): Promise<void> => {
  await prisma.$queryRaw`
    SELECT id FROM test_identity WHERE id = ANY(${[...testIdentityIds]}::uuid[])
    ORDER BY id FOR KEY SHARE
  `
  await prisma.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtextextended(${`daily-rows:${projectId}`}, 0))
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

export const readRunDays = (
  prisma: Prisma.TransactionClient,
  runId: string,
): Promise<ExecutionDay[]> =>
  readExecutionDays(
    prisma,
    Prisma.sql`
      SELECT e.test_identity_id, '' AS portion, e.matched_alias, ${COUNTED_COLUMNS}
      FROM test_execution e
      WHERE e.run_id = ${runId}::uuid
    `,
  )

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

interface StoredDuration {
  avgDurationMs: number
  durationSamples: number
  durationMs: number | null
}

type StoredDay = Omit<ExecutionDay, 'durationMs'> & StoredDuration

const durationOf = ({ avgDurationMs, durationSamples, durationMs }: StoredDuration): number =>
  durationMs !== null && Math.round(durationMs / durationSamples) === avgDurationMs
    ? durationMs
    : avgDurationMs * durationSamples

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
      durationMs: durationOf(row),
    })),
  )
}

const readShownDays = async (
  prisma: Prisma.TransactionClient,
  projectId: string,
  changed: TestDays,
): Promise<Histories> =>
  groupHistories(
    await readExecutionDays(
      prisma,
      Prisma.sql`
        SELECT e.test_identity_id, '' AS portion, e.matched_alias, ${COUNTED_COLUMNS}
        FROM ${wantedDays(changed)}
        JOIN test_execution e ON e.test_identity_id = wanted.test_identity_id
          AND e.started_at >= wanted.day AND e.started_at < wanted.day + 1
        WHERE e.project_id = ${projectId}::uuid
      `,
    ),
  )

const readStoredDays = async (
  prisma: Prisma.TransactionClient,
  changed: TestDays,
): Promise<Histories> => {
  const rows = await prisma.$queryRaw<StoredDay[]>`
    SELECT stored.test_identity_id::text AS "testIdentityId", '' AS portion,
           to_char(stored.day, 'YYYY-MM-DD') AS day, stored.total, stored.passed, stored.failed,
           stored.flaky, stored.skipped, stored.avg_duration_ms AS "avgDurationMs",
           stored.duration_samples AS "durationSamples", stored.duration_ms AS "durationMs",
           stored.first_attempt_runs AS "firstAttemptRuns",
           stored.first_attempt_failed_runs AS "firstAttemptFailedRuns",
           stored.rerun_count AS "rerunCount", stored.rerun_ms AS "rerunMs"
    FROM ${wantedDays(changed)}
    JOIN daily_test_stats stored ON stored.test_identity_id = wanted.test_identity_id
      AND stored.day = wanted.day
  `
  return groupHistories(rows.map((row) => ({ ...row, durationMs: durationOf(row) })))
}

const rowsOf = (histories: Histories): string =>
  JSON.stringify(
    [...histories].flatMap(([key, history]) =>
      [...history].map(([day, stats]) => ({ key, day, ...stats })),
    ),
  )

const changedRows = (histories: Histories): Prisma.Sql => Prisma.sql`
  changed AS (
    SELECT key, day, total, passed, failed, flaky, skipped,
           "durationSamples" AS duration_samples, "durationMs" AS duration_ms,
           coalesce(round("durationMs"::numeric / nullif("durationSamples", 0)), 0)
             AS avg_duration_ms,
           "firstAttemptRuns" AS first_attempt_runs,
           "firstAttemptFailedRuns" AS first_attempt_failed_runs,
           "rerunCount" AS rerun_count, "rerunMs" AS rerun_ms
    FROM jsonb_to_recordset(${rowsOf(histories)}::jsonb) AS row(
      key text, day date, total int, passed int, failed int, flaky int, skipped int,
      "durationSamples" int, "durationMs" float8, "firstAttemptRuns" int,
      "firstAttemptFailedRuns" int, "rerunCount" int, "rerunMs" float8
    )
  )
`

const WRITTEN = Prisma.sql`
  total = EXCLUDED.total, passed = EXCLUDED.passed, failed = EXCLUDED.failed,
  flaky = EXCLUDED.flaky, skipped = EXCLUDED.skipped,
  avg_duration_ms = EXCLUDED.avg_duration_ms,
  duration_samples = EXCLUDED.duration_samples, duration_ms = EXCLUDED.duration_ms,
  rerun_count = EXCLUDED.rerun_count, rerun_ms = EXCLUDED.rerun_ms, updated_at = now()
`

const writeHistories = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  histories: Histories,
): Promise<void> => {
  if (histories.size === 0) return
  await prisma.$executeRaw`
    WITH ${changedRows(histories)},
    emptied AS (
      DELETE FROM daily_test_stats AS stored USING changed
      WHERE changed.total = 0
        AND stored.test_identity_id = changed.key::uuid AND stored.day = changed.day
    )
    INSERT INTO daily_test_stats (
      test_identity_id, org_id, project_id, day, total, passed, failed, flaky, skipped,
      avg_duration_ms, duration_samples, duration_ms, first_attempt_runs,
      first_attempt_failed_runs, rerun_count, rerun_ms, updated_at
    )
    SELECT key::uuid, ${tenant.orgId}::uuid, ${tenant.projectId}::uuid, day, total, passed, failed,
           flaky, skipped, avg_duration_ms, duration_samples, duration_ms, first_attempt_runs,
           first_attempt_failed_runs, rerun_count, rerun_ms, now()
    FROM changed
    WHERE total > 0
    ON CONFLICT (test_identity_id, day) DO UPDATE SET
      first_attempt_runs = EXCLUDED.first_attempt_runs,
      first_attempt_failed_runs = EXCLUDED.first_attempt_failed_runs,
      ${WRITTEN}
  `
}

const readShownSuites = async (
  prisma: Prisma.TransactionClient,
  projectId: string,
  suites: readonly string[],
  days: readonly string[],
): Promise<Histories> => {
  const rows = await prisma.$queryRaw<ExecutionDay[]>`
    WITH ${dailyStats(Prisma.sql`
      SELECT e.test_identity_id, i.suite AS portion, e.matched_alias, ${COUNTED_COLUMNS}
      FROM test_execution e
      JOIN test_identity i ON i.id = e.test_identity_id
      WHERE e.project_id = ${projectId}::uuid AND ${startedOn(days)}
        AND i.suite = ANY(${[...suites]}::text[]) AND i.title !~ ${HOOK_TITLE}
    `)}
    SELECT portion AS "testIdentityId", '' AS portion, to_char(day, 'YYYY-MM-DD') AS day,
           sum(total)::int AS total, sum(passed)::int AS passed, sum(failed)::int AS failed,
           sum(flaky)::int AS flaky, sum(skipped)::int AS skipped,
           sum(duration_samples)::int AS "durationSamples", sum(duration_ms)::float8 AS "durationMs",
           0 AS "firstAttemptRuns", 0 AS "firstAttemptFailedRuns",
           sum(rerun_count)::int AS "rerunCount", sum(rerun_ms)::float8 AS "rerunMs"
    FROM stats
    GROUP BY 1, 3
  `
  return groupHistories(rows)
}

const readStoredSuites = async (
  prisma: Prisma.TransactionClient,
  projectId: string,
  suites: readonly string[],
  days: readonly string[],
): Promise<Histories> => {
  const rows = await prisma.suiteDaily.findMany({
    where: {
      projectId,
      suite: { in: [...suites] },
      day: { in: days.map((day) => new Date(day)) },
    },
  })
  return groupHistories(
    rows.map((row) => ({
      ...NO_STATS,
      ...row,
      testIdentityId: row.suite,
      portion: '',
      day: dayKey(row.day),
      durationMs: durationOf(row),
    })),
  )
}

const writeSuites = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  histories: Histories,
): Promise<void> => {
  if (histories.size === 0) return
  await prisma.$executeRaw`
    WITH ${changedRows(histories)},
    emptied AS (
      DELETE FROM suite_daily AS stored USING changed
      WHERE changed.total = 0 AND stored.project_id = ${tenant.projectId}::uuid
        AND stored.suite = changed.key AND stored.day = changed.day
    )
    INSERT INTO suite_daily (
      suite, org_id, project_id, day, total, passed, failed, flaky, skipped,
      avg_duration_ms, duration_samples, duration_ms, rerun_count, rerun_ms, updated_at
    )
    SELECT key, ${tenant.orgId}::uuid, ${tenant.projectId}::uuid, day, total, passed, failed,
           flaky, skipped, avg_duration_ms, duration_samples, duration_ms, rerun_count, rerun_ms,
           now()
    FROM changed
    WHERE total > 0
    ON CONFLICT (project_id, suite, day) DO UPDATE SET ${WRITTEN}
  `
}

const NO_HISTORY: DailyHistory = new Map()

const daysOf = (...changes: (readonly ExecutionDay[])[]): string[] => [
  ...new Set(changes.flatMap((days) => days.map(({ day }) => day))),
]

export const mergeDailyStats = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  sourceId: string,
  targetId: string,
  moved: readonly ExecutionDay[],
): Promise<HistoriesBeforeMerge> => {
  await lockDailyRows(prisma, tenant.projectId, [sourceId, targetId])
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

interface ChangedDays {
  gained: readonly ExecutionDay[]
  lost: readonly ExecutionDay[]
}

const changeHistories = (
  { gained, lost }: ChangedDays,
  keyOf: (day: ExecutionDay) => string,
  stored: Histories,
  shown: Histories,
): Histories => {
  const gainedBy = groupBy(gained, keyOf)
  const lostBy = groupBy(lost, keyOf)
  const single = (day: ExecutionDay): DailyHistory => historyOf([day])
  return new Map(
    [...new Set([...gainedBy.keys(), ...lostBy.keys()])].map((key) => [
      key,
      moveHistory(
        stored.get(key) ?? NO_HISTORY,
        shown.get(key) ?? NO_HISTORY,
        (gainedBy.get(key) ?? []).map(single),
        (lostBy.get(key) ?? []).map(single),
      ),
    ]),
  )
}

const testOf = ({ testIdentityId }: ExecutionDay): string => testIdentityId

const testsOf = ({ gained, lost }: ChangedDays): string[] => [
  ...new Set([...gained, ...lost].map(testOf)),
]

const divided = (moved: readonly ExecutionDay[]): ChangedDays => ({
  gained: moved.map((day) => ({ ...day, testIdentityId: day.portion })),
  lost: moved,
})

const changeTests = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  changed: ChangedDays,
): Promise<void> => {
  const days = changedTestDays(changed.gained, changed.lost)
  const stored = await readStoredDays(prisma, days)
  const shown = await readShownDays(prisma, tenant.projectId, days)
  await writeHistories(prisma, tenant, changeHistories(changed, testOf, stored, shown))
}

const changeSuites = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  changed: ChangedDays,
): Promise<void> => {
  const tests = await prisma.testIdentity.findMany({
    where: { id: { in: testsOf(changed) } },
    select: { id: true, suite: true, title: true },
  })
  const isHook = new RegExp(HOOK_TITLE)
  const suiteByTest = new Map(
    tests.filter(({ title }) => !isHook.test(title)).map(({ id, suite }) => [id, suite]),
  )
  const suites = [...new Set(suiteByTest.values())]
  if (suites.length === 0) return
  const inSuites = (days: readonly ExecutionDay[]): ExecutionDay[] =>
    days.filter((day) => suiteByTest.has(testOf(day)))
  const days = daysOf(changed.gained, changed.lost)
  const stored = await readStoredSuites(prisma, tenant.projectId, suites, days)
  const shown = await readShownSuites(prisma, tenant.projectId, suites, days)
  const histories = changeHistories(
    { gained: inSuites(changed.gained), lost: inSuites(changed.lost) },
    (day) => suiteByTest.get(testOf(day))!,
    stored,
    shown,
  )
  await writeSuites(prisma, tenant, histories)
}

export const divideDailyStats = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  moved: readonly ExecutionDay[],
): Promise<void> => {
  if (moved.length === 0) return
  const changed = divided(moved)
  await lockDailyRows(prisma, tenant.projectId, testsOf(changed))
  await changeTests(prisma, tenant, changed)
}

export interface ReportedRun {
  before: readonly ExecutionDay[]
  after: readonly ExecutionDay[]
  moved?: readonly ExecutionDay[]
}

export const countRun = async (
  prisma: Prisma.TransactionClient,
  tenant: DailyStatsTenant,
  { before, after, moved = [] }: ReportedRun,
): Promise<void> => {
  const reported = { gained: after, lost: before }
  const { gained, lost } = divided(moved)
  const changed = { gained: [...after, ...gained], lost: [...before, ...lost] }
  if (changed.gained.length + changed.lost.length === 0) return
  await lockDailyRows(prisma, tenant.projectId, testsOf(changed))
  await changeTests(prisma, tenant, changed)
  await changeSuites(prisma, tenant, reported)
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
  await lockDailyRows(prisma, tenant.projectId, [targetId, restoredId])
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
