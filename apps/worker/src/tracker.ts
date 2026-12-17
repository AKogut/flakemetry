import { matchCodeowners, parseCodeowners } from '@flakemetry/core'
import type { PrismaClient } from '@flakemetry/db'
import { createTrackerFor, resolveTrackerToken, type TrackerProvider } from '@flakemetry/notify'
import {
  collectSupersededIssues,
  collectTrackerCandidates,
  getEffectiveProjectPolicy,
  getExecutionRca,
  planTrackerSync,
  renderTrackerIssue,
  type SupersededIssue,
  type TrackerAction,
  type TrackerCandidate,
  type TrackerEvidence,
} from '@flakemetry/queries'

export interface TrackerSyncResult {
  opened: number
  reopened: number
  closed: number
  updated: number
  failed: number
}

const empty = (): TrackerSyncResult => ({
  opened: 0,
  reopened: 0,
  closed: 0,
  updated: 0,
  failed: 0,
})

const HISTORY_DAYS = 14
const TEST_PAGE_HISTORY = 60

const gatherEvidence = async (
  prisma: PrismaClient,
  projectId: string,
  candidate: TrackerCandidate,
  dashboardUrl: string | null,
): Promise<TrackerEvidence> => {
  const { testIdentityId, latestFailureId } = candidate
  const [score, history, failure, rca, owner] = await Promise.all([
    prisma.flakyScore.findFirst({
      where: { projectId, testIdentityId },
      select: { reasonCodes: true },
    }),
    prisma.dailyTestStats.findMany({
      where: { projectId, testIdentityId },
      orderBy: { day: 'desc' },
      take: HISTORY_DAYS,
      select: { day: true, flaky: true, total: true },
    }),
    latestFailureId
      ? prisma.testExecution.findFirst({
          where: { id: latestFailureId, projectId },
          select: { errorMessage: true, startedAt: true },
        })
      : null,
    latestFailureId ? getExecutionRca(prisma, projectId, latestFailureId, TEST_PAGE_HISTORY) : null,
    prisma.project.findUnique({ where: { id: projectId }, select: { codeowners: true } }),
  ])

  const owners = owner?.codeowners
    ? matchCodeowners(parseCodeowners(owner.codeowners), candidate.filePath)
    : []

  const reasonCodes = Array.isArray(score?.reasonCodes)
    ? (score.reasonCodes as { code: string; message: string }[])
    : []

  return {
    reasonCodes,
    owner: owners.length > 0 ? owners.join(', ') : null,
    topError: failure?.errorMessage ?? null,
    cause:
      rca && failure
        ? {
            reportId: rca.report.id,
            summary: rca.report.summary,
            failureStartedAt: failure.startedAt,
            writtenFor: rca.writtenFor,
            knownIssue: rca.knownIssue,
          }
        : null,
    history: history.reverse(),
    dashboardUrl,
  }
}

const titleOf = (candidate: TrackerCandidate): string =>
  `Flaky test: ${candidate.title}${candidate.suite ? ` (${candidate.suite})` : ''}`

const apply = async (
  prisma: PrismaClient,
  provider: TrackerProvider,
  projectId: string,
  orgId: string,
  action: TrackerAction,
  evidence: TrackerEvidence,
): Promise<keyof TrackerSyncResult> => {
  const { candidate } = action
  const body = renderTrackerIssue(candidate, evidence)
  const lastRcaReportId = evidence.cause?.reportId ?? null

  if (action.kind === 'open') {
    const ticket = await provider.create({
      title: titleOf(candidate),
      body,
      labels: ['flaky-test'],
    })
    await prisma.trackerIssue.create({
      data: {
        orgId,
        projectId,
        testIdentityId: candidate.testIdentityId,
        provider: provider.name,
        externalId: ticket.externalId,
        url: ticket.url,
        state: 'open',
        lastScore: candidate.score,
        lastRcaReportId,
      },
    })
    return 'opened'
  }

  if (action.kind === 'reopen') {
    await provider.reopen(
      action.externalId,
      `Flaked again — score is back to **${candidate.score.toFixed(2)}**.\n\n${body}`,
    )
    await prisma.trackerIssue.update({
      where: { testIdentityId: candidate.testIdentityId },
      data: {
        state: 'open',
        closedAt: null,
        lastScore: candidate.score,
        lastRcaReportId,
        lastSyncedAt: new Date(),
      },
    })
    return 'reopened'
  }

  if (action.kind === 'close') {
    await provider.close(
      action.externalId,
      `Stable again — closing. Flakemetry will reopen this issue rather than file a new one if it comes back.`,
    )
    await prisma.trackerIssue.update({
      where: { testIdentityId: candidate.testIdentityId },
      data: {
        state: 'closed',
        closedAt: new Date(),
        lastScore: candidate.score,
        lastSyncedAt: new Date(),
      },
    })
    return 'closed'
  }

  await provider.update(action.externalId, body)
  await prisma.trackerIssue.update({
    where: { testIdentityId: candidate.testIdentityId },
    data: { lastScore: candidate.score, lastRcaReportId, lastSyncedAt: new Date() },
  })
  return 'updated'
}

const closeSuperseded = async (
  prisma: PrismaClient,
  provider: TrackerProvider,
  { id, externalId, continuedBy }: SupersededIssue,
): Promise<keyof TrackerSyncResult> => {
  await provider.close(
    externalId,
    `This test was merged into another one in Flakemetry, so this issue is closed. It continues in ${continuedBy.url || `#${continuedBy.externalId}`}.`,
  )
  await prisma.trackerIssue.update({
    where: { id },
    data: { state: 'closed', closedAt: new Date(), lastSyncedAt: new Date() },
  })
  return 'closed'
}

export interface TrackerSyncOptions {
  provider?: TrackerProvider
  env?: Record<string, string | undefined>
  now?: Date
  maxActions?: number
}

/**
 * A sweep rather than an event handler. Persistence is a statement about elapsed time, and
 * nothing fires an event on the day a test has been flaky for long enough — so the check has
 * to run on a clock, and it has to be safe to run repeatedly.
 */
export const syncProjectTracker = async (
  prisma: PrismaClient,
  projectId: string,
  options: TrackerSyncOptions = {},
): Promise<TrackerSyncResult> => {
  const env = options.env ?? process.env
  const now = options.now ?? new Date()
  const result = empty()

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { orgId: true, repository: true },
  })
  if (!project) return result

  const { effective } = await getEffectiveProjectPolicy(prisma, projectId, env)
  if (!effective.trackerEnabled.value) return result

  let provider = options.provider ?? null
  if (!provider) {
    const token = resolveTrackerToken(env)
    if (!token || !project.repository) return result
    provider = createTrackerFor({ repository: project.repository, token, env })
  }

  const candidates = await collectTrackerCandidates(prisma, projectId)
  const actions = planTrackerSync(
    candidates,
    {
      afterDays: effective.trackerAfterDays.value,
      recoveryDays: effective.trackerRecoveryDays.value,
    },
    now,
  )

  const dashboard = env.FLAKEMETRY_DASHBOARD_URL?.replace(/\/$/, '') ?? null
  const superseded = await collectSupersededIssues(prisma, projectId, provider.name)
  const tasks = [
    ...superseded.map((issue) => ({
      subject: `superseded issue ${issue.externalId}`,
      run: () => closeSuperseded(prisma, provider, issue),
    })),
    ...actions.map((action) => ({
      subject: action.candidate.testIdentityId,
      run: async () => {
        const evidence = await gatherEvidence(
          prisma,
          projectId,
          action.candidate,
          dashboard
            ? `${dashboard}/projects/${projectId}/tests/${action.candidate.testIdentityId}`
            : null,
        )
        return apply(prisma, provider, projectId, project.orgId, action, evidence)
      },
    })),
  ].slice(0, options.maxActions ?? 20)

  for (const { subject, run } of tasks) {
    try {
      result[await run()] += 1
    } catch (error) {
      // One repository being misconfigured must not stop the rest of the sweep, and a
      // failure here must never leave a row claiming an issue exists when it does not.
      result.failed += 1
      process.stderr.write(`worker: tracker sync failed for ${subject}: ${String(error)}\n`)
    }
  }

  return result
}

export const syncAllTrackers = async (
  prisma: PrismaClient,
  options: TrackerSyncOptions = {},
): Promise<TrackerSyncResult> => {
  const projects = await prisma.project.findMany({ select: { id: true } })
  const total = empty()
  for (const project of projects) {
    const result = await syncProjectTracker(prisma, project.id, options)
    total.opened += result.opened
    total.reopened += result.reopened
    total.closed += result.closed
    total.updated += result.updated
    total.failed += result.failed
  }
  return total
}

const TRACKER_INTERVAL_MS = 60 * 60 * 1000

export const startTrackerSync = (
  prisma: PrismaClient,
  env: Record<string, string | undefined> = process.env,
): void => {
  const sweep = (): void => {
    void syncAllTrackers(prisma, { env })
      .then((result) => {
        const touched = result.opened + result.reopened + result.closed + result.updated
        if (touched > 0) {
          process.stdout.write(
            `worker: tracker opened ${result.opened}, reopened ${result.reopened}, closed ${result.closed}, updated ${result.updated}\n`,
          )
        }
      })
      .catch((error: unknown) => {
        process.stderr.write(`worker: tracker sweep failed ${String(error)}\n`)
      })
  }

  sweep()
  setInterval(sweep, TRACKER_INTERVAL_MS).unref()
}
