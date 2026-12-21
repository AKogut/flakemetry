import type {
  ArtifactRef,
  JsonRecord,
  RunCounts,
  RunDetail,
  RunsListInput,
  RunsListResult,
} from '@flakemetry/contracts'
import { storedName } from '@flakemetry/core'
import type { CiProvider, PrismaClient } from '@flakemetry/db'

import { analysedExecutionIds } from './rca'
import { failureSetAside, loadRunFailures } from './run-failures'

interface StoredCounts {
  passedCount: number
  failedCount: number
  skippedCount: number
  flakyCount: number
}

export const storedRunCounts = (run: StoredCounts): RunCounts => ({
  total: run.passedCount + run.failedCount + run.skippedCount + run.flakyCount,
  passed: run.passedCount,
  failed: run.failedCount,
  skipped: run.skippedCount,
  flaky: run.flakyCount,
})

const STORED_COUNTS = {
  passedCount: true,
  failedCount: true,
  skippedCount: true,
  flakyCount: true,
} as const

const GITHUB_REPOSITORY = /^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/

export const ciRunUrl = (
  run: { ciProvider: CiProvider; ciRunId: string | null },
  repository: string | null,
): string | null => {
  if (run.ciProvider !== 'github_actions' || !run.ciRunId || !/^\d+$/.test(run.ciRunId)) {
    return null
  }
  const match = repository ? GITHUB_REPOSITORY.exec(repository.trim()) : null
  return match ? `https://github.com/${match[1]}/actions/runs/${run.ciRunId}` : null
}

const SUSPECT_RUN_MS = 1000

interface DurationEvidenceRow {
  run_id: string
  starts: number
  total_ms: bigint
  longest_ms: bigint
  span_ms: bigint | null
}

export interface RunDurationEvidence {
  starts: number
  totalMs: number
  longestMs: number
  spanMs: number
}

const durationEvidence = async (
  prisma: PrismaClient,
  runIds: string[],
): Promise<Map<string, RunDurationEvidence>> => {
  if (runIds.length === 0) return new Map()
  const rows = await prisma.$queryRaw<DurationEvidenceRow[]>`
    SELECT run_id::text AS run_id,
           count(DISTINCT started_at)::int AS starts,
           coalesce(sum(duration_ms), 0)::bigint AS total_ms,
           coalesce(max(duration_ms), 0)::bigint AS longest_ms,
           (extract(epoch FROM max(started_at + duration_ms * interval '1 millisecond') - min(started_at)) * 1000)::bigint AS span_ms
    FROM test_execution
    WHERE run_id = ANY(${runIds}::uuid[]) AND status <> 'skip'
    GROUP BY run_id
  `
  return new Map(
    rows.map((row) => [
      row.run_id,
      {
        starts: row.starts,
        totalMs: Number(row.total_ms),
        longestMs: Number(row.longest_ms),
        spanMs: Number(row.span_ms ?? 0),
      },
    ]),
  )
}

const needsDurationEvidence = (stored: number | null): boolean =>
  stored === null || stored < SUSPECT_RUN_MS

export const resolveRunDuration = (
  stored: number | null,
  evidence: RunDurationEvidence | undefined,
): { durationMs: number | null; durationEstimated: boolean } => {
  if (stored !== null && (!evidence || stored >= evidence.longestMs)) {
    return { durationMs: stored, durationEstimated: false }
  }
  if (evidence && evidence.totalMs > 0) {
    return evidence.starts > 1
      ? { durationMs: evidence.spanMs, durationEstimated: false }
      : { durationMs: evidence.totalMs, durationEstimated: true }
  }
  return { durationMs: stored, durationEstimated: false }
}

export const listRuns = async (
  prisma: PrismaClient,
  projectId: string,
  input: RunsListInput,
): Promise<RunsListResult> => {
  const runs = await prisma.run.findMany({
    where: {
      projectId,
      ...(input.branch ? { branch: storedName(input.branch) } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.since || input.until
        ? {
            startedAt: {
              ...(input.since ? { gte: input.since } : {}),
              ...(input.until ? { lte: input.until } : {}),
            },
          }
        : {}),
    },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    take: input.limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      branch: true,
      commitSha: true,
      prNumber: true,
      ciProvider: true,
      status: true,
      variant: true,
      startedAt: true,
      durationMs: true,
      ...STORED_COUNTS,
    },
  })

  const page = runs.slice(0, input.limit)
  const nextCursor = runs.length > input.limit ? (page.at(-1)?.id ?? null) : null
  const evidence = await durationEvidence(
    prisma,
    page.filter((run) => needsDurationEvidence(run.durationMs)).map((run) => run.id),
  )

  return {
    items: page.map((run) => ({
      id: run.id,
      branch: run.branch,
      commitSha: run.commitSha,
      prNumber: run.prNumber,
      ciProvider: run.ciProvider,
      status: run.status,
      variant: run.variant,
      startedAt: run.startedAt,
      ...resolveRunDuration(run.durationMs, evidence.get(run.id)),
      counts: storedRunCounts(run),
    })),
    nextCursor,
  }
}

const tracedExecutionIds = async (
  prisma: PrismaClient,
  projectId: string,
  runId: string,
): Promise<Set<string>> => {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id
    FROM test_execution
    WHERE project_id = ${projectId}::uuid
      AND run_id = ${runId}::uuid
      AND spans @> '[{}]'::jsonb
  `
  return new Set(rows.map((row) => row.id))
}

export const getRun = async (
  prisma: PrismaClient,
  projectId: string,
  runId: string,
): Promise<RunDetail | null> => {
  const run = await prisma.run.findFirst({
    where: { id: runId, projectId },
    select: {
      id: true,
      branch: true,
      commitSha: true,
      prNumber: true,
      ciProvider: true,
      ciRunId: true,
      shardIndex: true,
      shardTotal: true,
      status: true,
      variant: true,
      trigger: true,
      startedAt: true,
      finishedAt: true,
      durationMs: true,
      ...STORED_COUNTS,
      project: { select: { repository: true } },
    },
  })
  if (!run) return null

  const [executions, traced, failures, evidence] = await Promise.all([
    prisma.testExecution.findMany({
      where: { runId, projectId },
      orderBy: [{ startedAt: 'asc' }, { attempt: 'asc' }],
      select: {
        id: true,
        testIdentityId: true,
        status: true,
        attempt: true,
        startedAt: true,
        durationMs: true,
        errorMessage: true,
        errorSignatureId: true,
        artifactsRef: true,
        identity: { select: { filePath: true, suite: true, title: true, params: true } },
        rcaReport: { select: { id: true } },
      },
    }),
    tracedExecutionIds(prisma, projectId, runId),
    loadRunFailures(prisma, projectId, [runId]),
    needsDurationEvidence(run.durationMs)
      ? durationEvidence(prisma, [run.id])
      : Promise.resolve(new Map<string, RunDurationEvidence>()),
  ])
  const analysed = await analysedExecutionIds(prisma, projectId, executions)

  return {
    id: run.id,
    branch: run.branch,
    commitSha: run.commitSha,
    prNumber: run.prNumber,
    ciProvider: run.ciProvider,
    ciRunId: run.ciRunId,
    ciRunUrl: ciRunUrl(run, run.project.repository),
    shardIndex: run.shardIndex,
    shardTotal: run.shardTotal,
    status: run.status,
    variant: run.variant,
    trigger: run.trigger,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    ...resolveRunDuration(run.durationMs, evidence.get(run.id)),
    counts: storedRunCounts(run),
    executions: executions.map((execution) => ({
      id: execution.id,
      testIdentityId: execution.testIdentityId,
      filePath: execution.identity.filePath,
      suite: execution.identity.suite,
      title: execution.identity.title,
      params: execution.identity.params as JsonRecord | null,
      status: execution.status,
      attempt: execution.attempt,
      startedAt: execution.startedAt,
      durationMs: execution.durationMs,
      errorMessage: execution.errorMessage,
      hasRca: analysed.has(execution.id),
      hasSpans: traced.has(execution.id),
      setAside:
        execution.status === 'fail'
          ? failureSetAside(failures, run.id, execution.testIdentityId)
          : null,
      artifacts: (execution.artifactsRef ?? []) as ArtifactRef[],
    })),
  }
}
