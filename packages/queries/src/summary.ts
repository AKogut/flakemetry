import type { ReasonCode } from '@flakemetry/contracts'
import type { CiProvider, PrismaClient, RunStatus } from '@flakemetry/db'

import { fitComment } from './comment'
import {
  type CommitProgress,
  findUnreportedBatches,
  isOutsideCi,
  progressOf,
  shardKeyOf,
} from './commit-progress'
import { codeCell, inlineCode } from './markdown'
import { variantOf } from './params'

export interface RunSummaryTest {
  testIdentityId: string
  filePath: string
  suite: string
  title: string
  variant: string | null
  status: 'fail' | 'flaky'
  errorMessage: string | null
  score: number | null
  quarantined: boolean
  topReason: string | null
  knownIssueRef: string | null
}

export interface RunSummary {
  commitSha: string
  branch: string
  prNumber: number | null
  runStatus: RunStatus
  failed: number
  flaky: number
  tests: RunSummaryTest[]
  progress: CommitProgress
}

const PR_COMMENT_MARKER = '<!-- flakemetry:pr-comment -->'

interface IdentityRollup {
  filePath: string
  suite: string
  title: string
  variant: string | null
  quarantined: boolean
  lastStatus: string
  hasFlaky: boolean
  errorMessage: string | null
  knownIssueRef: string | null
}

const SHARDS_OUTSIDE_CI_LIMIT = 1_000

const JOB_SELECT = {
  id: true,
  ciProvider: true,
  ciRunId: true,
  idempotencyKey: true,
  shardIndex: true,
  shardTotal: true,
  variant: true,
} as const

interface Job {
  id: string
  ciProvider: CiProvider
  ciRunId: string | null
  idempotencyKey: string
  shardIndex: number | null
  shardTotal: number | null
  variant: string | null
}

const latestOfEachShard = (newestFirst: readonly Job[]): Job[] => {
  const newest = new Map<string, Job>()
  return newestFirst.filter(isOutsideCi).filter((job) => {
    const key = shardKeyOf(job)
    const latest = newest.get(key) ?? job
    newest.set(key, latest)
    return latest === job || (job.ciRunId !== null && latest.ciRunId === job.ciRunId)
  })
}

const jobsOfTheSameRun = async (
  prisma: PrismaClient,
  projectId: string,
  commitSha: string,
  latest: Job,
): Promise<Job[]> => {
  if (isOutsideCi(latest) && (latest.shardTotal ?? 0) > 1) {
    return latestOfEachShard(
      await prisma.run.findMany({
        where: {
          projectId,
          commitSha,
          ciProvider: latest.ciProvider,
          shardTotal: latest.shardTotal,
        },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: SHARDS_OUTSIDE_CI_LIMIT,
        select: JOB_SELECT,
      }),
    )
  }
  if (latest.ciRunId === null) return [latest]
  return prisma.run.findMany({
    where: { projectId, commitSha, ciRunId: latest.ciRunId },
    select: JOB_SELECT,
  })
}

export const getRunSummaryByCommit = async (
  prisma: PrismaClient,
  projectId: string,
  commitSha: string,
): Promise<RunSummary | null> => {
  const unreported = await findUnreportedBatches(prisma, projectId, commitSha)
  const run = await prisma.run.findFirst({
    where: { projectId, commitSha },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    select: {
      ...JOB_SELECT,
      commitSha: true,
      branch: true,
      prNumber: true,
      status: true,
      startedAt: true,
    },
  })
  if (!run) return null

  const jobs = await jobsOfTheSameRun(prisma, projectId, commitSha, run)

  const executions = await prisma.testExecution.findMany({
    where: { runId: { in: jobs.map((job) => job.id) }, projectId },
    orderBy: [{ run: { startedAt: 'asc' } }, { attempt: 'asc' }],
    select: {
      testIdentityId: true,
      status: true,
      attempt: true,
      errorMessage: true,
      identity: {
        select: { filePath: true, suite: true, title: true, params: true, quarantined: true },
      },
      errorSignature: { select: { cluster: { select: { knownIssueRef: true } } } },
    },
  })

  const rollups = new Map<string, IdentityRollup>()
  for (const execution of executions) {
    const current = rollups.get(execution.testIdentityId)
    if (!current) {
      rollups.set(execution.testIdentityId, {
        filePath: execution.identity.filePath,
        suite: execution.identity.suite,
        title: execution.identity.title,
        variant: variantOf(execution.identity.params),
        quarantined: execution.identity.quarantined,
        lastStatus: execution.status,
        hasFlaky: execution.status === 'flaky',
        errorMessage: execution.status === 'fail' ? execution.errorMessage : null,
        knownIssueRef: execution.errorSignature?.cluster?.knownIssueRef ?? null,
      })
      continue
    }
    current.knownIssueRef ??= execution.errorSignature?.cluster?.knownIssueRef ?? null
    if (execution.status === 'flaky') current.hasFlaky = true
    current.lastStatus = execution.status
    if (execution.status === 'fail') current.errorMessage = execution.errorMessage
  }

  const notable: { id: string; status: 'fail' | 'flaky'; rollup: IdentityRollup }[] = []
  for (const [id, rollup] of rollups) {
    if (rollup.hasFlaky) notable.push({ id, status: 'flaky', rollup })
    else if (rollup.lastStatus === 'fail') notable.push({ id, status: 'fail', rollup })
  }

  const scores =
    notable.length > 0
      ? await prisma.flakyScore.findMany({
          where: { projectId, testIdentityId: { in: notable.map((item) => item.id) } },
          select: { testIdentityId: true, score: true, reasonCodes: true },
        })
      : []
  const scoreById = new Map(scores.map((row) => [row.testIdentityId, row]))

  const tests: RunSummaryTest[] = notable.map(({ id, status, rollup }) => {
    const score = scoreById.get(id)
    const reasons = (score?.reasonCodes ?? []) as ReasonCode[]
    return {
      testIdentityId: id,
      filePath: rollup.filePath,
      suite: rollup.suite,
      title: rollup.title,
      variant: rollup.variant,
      status,
      errorMessage: rollup.errorMessage,
      score: score?.score ?? null,
      quarantined: rollup.quarantined,
      topReason: reasons[0]?.message ?? null,
      knownIssueRef: rollup.knownIssueRef,
    }
  })

  tests.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'fail' ? -1 : 1
    return (b.score ?? 0) - (a.score ?? 0)
  })

  const anyJobFailing = tests.some((test) => test.status === 'fail')

  return {
    commitSha: run.commitSha,
    branch: run.branch,
    prNumber: run.prNumber,
    runStatus: anyJobFailing ? 'failed' : run.status,
    failed: tests.filter((test) => test.status === 'fail').length,
    flaky: tests.filter((test) => test.status === 'flaky').length,
    tests,
    progress: progressOf(unreported, { latest: run, runs: jobs }),
  }
}

export const testLabel = (test: { title: string; variant: string | null }): string =>
  test.variant ? `${test.title} · ${test.variant}` : test.title

const shortSha = (sha: string): string => sha.slice(0, 7)

export const incompleteNote = (progress: CommitProgress): string => {
  const reason = (progress.reason ?? '').replace(/([\\`*_[\]<>|~])/g, '\\$1').replace(/\s+/g, ' ')
  return `⏳ **Incomplete:** ${reason}. The results below do not cover the whole commit.`
}

const escapeCell = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ')

const displayPath = (filePath: string): string => filePath.replaceAll('\\', '/')

export const renderPrComment = (summary: RunSummary): string => {
  const head: string[] = [PR_COMMENT_MARKER, '', '### Flakemetry — test report', '']
  const { progress } = summary
  if (!progress.complete) head.push(incompleteNote(progress), '')

  if (summary.tests.length === 0) {
    head.push(
      `No flaky or failing tests${progress.complete ? '' : ' so far'} in \`${shortSha(summary.commitSha)}\` on ${inlineCode(summary.branch)}.`,
    )
    return head.join('\n')
  }

  const parts: string[] = []
  if (summary.failed > 0) parts.push(`**${summary.failed} failed**`)
  if (summary.flaky > 0) parts.push(`${summary.flaky} flaky`)
  head.push(
    `\`${shortSha(summary.commitSha)}\` on ${inlineCode(summary.branch)} — ${parts.join(' · ')}`,
    '',
    '| Test | In this run | Flaky score |',
    '| --- | --- | --- |',
  )

  const rows = summary.tests.map((test) => {
    const label = `${codeCell(displayPath(test.filePath))} › ${codeCell(testLabel(test))}`
    const state = test.status === 'fail' ? 'failed' : 'flaked'
    const score =
      test.score === null ? '—' : `${test.score.toFixed(2)}${test.quarantined ? ' 🔒' : ''}`
    const known = test.knownIssueRef ? ` · known issue ${escapeCell(test.knownIssueRef)}` : ''
    return `| ${label} | ${state}${known} | ${score} |`
  })

  const reasoned = summary.tests.find((test) => test.topReason)
  const foot = reasoned?.topReason ? ['', `<sub>Why: ${escapeCell(reasoned.topReason)}</sub>`] : []

  return fitComment({ head, rows, foot })
}
