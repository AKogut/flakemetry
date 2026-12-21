import { computeFlakyScore, type ExecutionPoint, type FlakyScoreResult } from '@flakemetry/core'
import type { Prisma, PrismaClient } from '@flakemetry/db'

import { failureSetAside, loadRunFailures, type RunFailures } from './run-failures'

export const SCORING_WINDOW = 500
export const EXECUTIONS_AT_ONCE = 25_000

export interface ScoringOptions {
  now: Date
  threshold?: number
  minSamples?: number
  executionsAtOnce?: number
}

export interface ScoredExecution {
  status: ExecutionPoint['status']
  attempt: number
  startedAt: Date
  runId: string
  run: { commitSha: string; ciRunId: string | null }
}

export interface ScoredIdentity {
  result: FlakyScoreResult
  asOf: Date
  data: {
    orgId: string
    projectId: string
    score: number
    flipRate: number
    passOnRerunRate: number
    sameShaVariance: number
    entropy: number
    failIsolation: number
    reasonCodes: Prisma.InputJsonValue
    quarantineCandidate: boolean
    lastFlakedAt: Date | null
    modelVersion: string
  }
  executions: ScoredExecution[]
  identity: {
    title: string
    params: Prisma.JsonValue
    suite: string
    filePath: string
    quarantined: boolean
    quarantineOverride: string | null
  } | null
  previousQuarantineCandidate: boolean
}

interface ExecutionRow {
  test_identity_id: string
  status: ExecutionPoint['status']
  attempt: number
  started_at: Date
  run_id: string
  commit_sha: string
  ci_run_id: string | null
}

const chunkByWeight = <T>(
  items: readonly T[],
  weightOf: (item: T) => number,
  limit: number,
): T[][] => {
  const chunks: T[][] = []
  let weight = Infinity
  for (const item of items) {
    const added = weightOf(item)
    if (weight + added > limit) {
      chunks.push([])
      weight = 0
    }
    chunks.at(-1)!.push(item)
    weight += added
  }
  return chunks
}

const countWindows = async (
  prisma: PrismaClient,
  identityIds: readonly string[],
): Promise<Map<string, number>> => {
  const rows = await prisma.$queryRaw<{ id: string; executions: number }[]>`
    SELECT wanted.id::text AS id, held.executions
    FROM unnest(${identityIds as string[]}::uuid[]) AS wanted(id)
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS executions
      FROM (
        SELECT 1 FROM test_execution e
        WHERE e.test_identity_id = wanted.id
        LIMIT ${SCORING_WINDOW}
      ) newest
    ) held
  `
  return new Map(rows.map(({ id, executions }) => [id, executions]))
}

const chunkByHistory = async (
  prisma: PrismaClient,
  identityIds: readonly string[],
  executionsAtOnce: number,
): Promise<string[][]> => {
  const executions = await countWindows(prisma, identityIds)
  return chunkByWeight(identityIds, (id) => executions.get(id) ?? 0, executionsAtOnce)
}

const loadWindows = async (
  prisma: PrismaClient,
  projectId: string,
  identityIds: readonly string[],
): Promise<Map<string, ScoredExecution[]>> => {
  const rows = await prisma.$queryRaw<ExecutionRow[]>`
    SELECT wanted.id AS test_identity_id, e.status, e.attempt, e.started_at, e.run_id,
           r.commit_sha, r.ci_run_id
    FROM unnest(${identityIds as string[]}::uuid[]) AS wanted(id)
    CROSS JOIN LATERAL (
      SELECT newest.status::text AS status, newest.attempt, newest.started_at, newest.run_id
      FROM test_execution newest
      WHERE newest.test_identity_id = wanted.id AND newest.project_id = ${projectId}::uuid
      ORDER BY newest.started_at DESC
      LIMIT ${SCORING_WINDOW}
    ) e
    JOIN run r ON r.id = e.run_id
    ORDER BY wanted.id, e.started_at ASC, e.attempt ASC
  `

  const byIdentity = new Map<string, ScoredExecution[]>()
  for (const row of rows) {
    const list = byIdentity.get(row.test_identity_id) ?? []
    list.push({
      status: row.status,
      attempt: Number(row.attempt),
      startedAt: row.started_at,
      runId: row.run_id,
      run: { commitSha: row.commit_sha, ciRunId: row.ci_run_id },
    })
    byIdentity.set(row.test_identity_id, list)
  }
  return byIdentity
}

const asOfNewestExecution = (executions: readonly ScoredExecution[], now: Date): Date => {
  const newest = executions.at(-1)?.startedAt
  return newest && newest < now ? newest : now
}

interface RunVerdict extends Pick<RunFailures, 'massFailure' | 'sharedFailures'> {
  failingTestsOfCiRun: number
}

const NOTHING_FAILED: Pick<RunFailures, 'massFailure' | 'sharedFailures'> = {
  massFailure: false,
  sharedFailures: new Set(),
}

const distinct = <T>(values: readonly T[]): T[] => [...new Set(values)]

const judgeNewRuns = async (
  prisma: PrismaClient,
  projectId: string,
  executions: readonly ScoredExecution[],
  verdicts: Map<string, RunVerdict>,
  executionsAtOnce: number,
): Promise<void> => {
  const unjudged = executions.filter(({ runId }) => !verdicts.has(runId))
  if (unjudged.length === 0) return
  const runIds = distinct(unjudged.map(({ runId }) => runId))
  const ciRunIds = distinct(unjudged.flatMap(({ run }) => (run.ciRunId ? [run.ciRunId] : [])))

  const runs = await prisma.run.findMany({
    where: {
      projectId,
      OR: [{ id: { in: runIds } }, ...(ciRunIds.length > 0 ? [{ ciRunId: { in: ciRunIds } }] : [])],
    },
    select: { id: true, ciRunId: true, failedCount: true },
  })
  const byCiRun = new Map<string, typeof runs>()
  for (const run of runs) {
    const key = run.ciRunId ?? run.id
    byCiRun.set(key, [...(byCiRun.get(key) ?? []), run])
  }

  const failuresOf = (ciRun: typeof runs): number =>
    ciRun.reduce((sum, { failedCount }) => sum + failedCount, 0)
  for (const ciRuns of chunkByWeight([...byCiRun.values()], failuresOf, executionsAtOnce)) {
    const failures = await loadRunFailures(
      prisma,
      projectId,
      ciRuns.flat().map(({ id }) => id),
    )
    for (const ciRun of ciRuns) {
      const failingTests = new Set(
        ciRun.flatMap(({ id }) => [...(failures.get(id)?.failingTests ?? [])]),
      )
      for (const { id } of ciRun) {
        const { massFailure, sharedFailures } = failures.get(id) ?? NOTHING_FAILED
        verdicts.set(id, { massFailure, sharedFailures, failingTestsOfCiRun: failingTests.size })
      }
    }
  }
}

export async function* scoreInChunks(
  prisma: PrismaClient,
  orgId: string,
  projectId: string,
  identityIds: readonly string[],
  options: ScoringOptions,
): AsyncGenerator<Map<string, ScoredIdentity>> {
  if (identityIds.length === 0) return
  const executionsAtOnce = options.executionsAtOnce ?? EXECUTIONS_AT_ONCE

  const [chunks, identities, previousScores] = await Promise.all([
    chunkByHistory(prisma, identityIds, executionsAtOnce),
    prisma.testIdentity.findMany({
      where: { id: { in: identityIds as string[] } },
      select: {
        id: true,
        title: true,
        params: true,
        suite: true,
        filePath: true,
        quarantined: true,
        quarantineOverride: true,
      },
    }),
    prisma.flakyScore.findMany({
      where: { testIdentityId: { in: identityIds as string[] } },
      select: { testIdentityId: true, quarantineCandidate: true },
    }),
  ])

  const identityById = new Map(identities.map(({ id, ...rest }) => [id, rest]))
  const previousById = new Map(
    previousScores.map((row) => [row.testIdentityId, row.quarantineCandidate]),
  )
  const verdicts = new Map<string, RunVerdict>()

  for (const chunk of chunks) {
    const windows = await loadWindows(prisma, projectId, chunk)
    await judgeNewRuns(prisma, projectId, [...windows.values()].flat(), verdicts, executionsAtOnce)

    const scored = new Map<string, ScoredIdentity>()
    for (const identityId of chunk) {
      const executions = windows.get(identityId) ?? []
      const setAsideOf = (execution: ScoredExecution) =>
        failureSetAside(verdicts, execution.runId, identityId)

      const history: ExecutionPoint[] = executions.map((execution) => ({
        status: execution.status,
        attempt: execution.attempt,
        startedAt: execution.startedAt,
        commitSha: execution.run.commitSha,
        runId: execution.runId,
        runFailureCount: verdicts.get(execution.runId)?.failingTestsOfCiRun ?? 0,
        inMassFailure: setAsideOf(execution) === 'mass',
        inSharedFailure: setAsideOf(execution) === 'shared',
      }))

      const asOf = asOfNewestExecution(executions, options.now)
      const result = computeFlakyScore(history, {
        now: asOf,
        threshold: options.threshold,
        minSamples: options.minSamples,
        windowSize: SCORING_WINDOW,
      })

      const lastFlakedAt = executions
        .filter((execution) => execution.status === 'fail' || execution.status === 'flaky')
        .filter((execution) => execution.status === 'flaky' || !setAsideOf(execution))
        .map((execution) => execution.startedAt)
        .sort((a, b) => b.getTime() - a.getTime())[0]

      scored.set(identityId, {
        result,
        asOf,
        data: {
          orgId,
          projectId,
          score: result.score,
          flipRate: result.flipRate,
          passOnRerunRate: result.passOnRerunRate,
          sameShaVariance: result.sameShaVariance,
          entropy: result.entropy,
          failIsolation: result.failIsolation,
          reasonCodes: result.reasonCodes as unknown as Prisma.InputJsonValue,
          quarantineCandidate: result.quarantineCandidate,
          lastFlakedAt: lastFlakedAt ?? null,
          modelVersion: result.modelVersion,
        },
        executions,
        identity: identityById.get(identityId) ?? null,
        previousQuarantineCandidate: previousById.get(identityId) ?? false,
      })
    }
    yield scored
  }
}

export const computeIdentityScores = async (
  prisma: PrismaClient,
  orgId: string,
  projectId: string,
  identityIds: readonly string[],
  options: ScoringOptions,
): Promise<Map<string, ScoredIdentity>> => {
  const scored = new Map<string, ScoredIdentity>()
  for await (const chunk of scoreInChunks(prisma, orgId, projectId, identityIds, options)) {
    for (const [identityId, identity] of chunk) scored.set(identityId, identity)
  }
  return scored
}

export const computeIdentityScore = async (
  prisma: PrismaClient,
  orgId: string,
  projectId: string,
  identityId: string,
  options: ScoringOptions,
): Promise<ScoredIdentity> => {
  const scored = await computeIdentityScores(prisma, orgId, projectId, [identityId], options)
  const one = scored.get(identityId)
  if (one) return one

  throw new Error(`scoring produced no result for identity ${identityId}`)
}
