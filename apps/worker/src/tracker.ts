import { testLabel } from '@flakemetry/contracts'
import { matchCodeowners, parseCodeowners } from '@flakemetry/core'
import type { PrismaClient } from '@flakemetry/db'
import {
  createTrackerFor,
  type FiledIssue,
  isIssueGone,
  resolveTrackerToken,
  type TrackerProvider,
} from '@flakemetry/notify'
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
  type TrackerPolicy,
  trackerTestMarker,
  whileOnlyTrackerSweep,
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

const MAX_TITLE_LENGTH = 255
const SUITE_KEPT = 60

const cut = (text: string, length: number): string =>
  text.length <= length ? text : `${text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, '')}…`

const titleOf = (candidate: TrackerCandidate): string => {
  const { title, suite } = candidate
  const write = (shownTitle: string, shownSuite: string): string =>
    `Flaky test: ${testLabel({ ...candidate, title: shownTitle })}${shownSuite ? ` (${shownSuite})` : ''}`

  const excess = write(title, suite).length - MAX_TITLE_LENGTH
  const shownSuite = cut(suite, Math.max(SUITE_KEPT, suite.length - excess))
  return write(cut(title, MAX_TITLE_LENGTH - write('', shownSuite).length), shownSuite)
}

const ISSUE_LABEL = 'flaky-test'

type FindUnrecordedIssue = (testIdentityId: string) => Promise<FiledIssue | null>

const unrecordedIssueFinder = (
  prisma: PrismaClient,
  provider: TrackerProvider,
  projectId: string,
  actions: readonly TrackerAction[],
): FindUnrecordedIssue => {
  const spellStarts = actions.flatMap(({ kind, candidate }) =>
    kind === 'open' && candidate.flakySince ? [candidate.flakySince.getTime()] : [],
  )
  let filed: Promise<FiledIssue[]> | null = null

  return async (testIdentityId) => {
    filed ??= provider.filedSince(new Date(Math.min(...spellStarts)), ISSUE_LABEL)
    const marker = trackerTestMarker(testIdentityId)
    const issue = (await filed).find(({ body }) => body.includes(marker))
    if (!issue) return null
    const recorded = await prisma.trackerIssue.findFirst({
      where: { projectId, provider: provider.name, externalId: issue.externalId },
      select: { id: true },
    })
    return recorded ? null : issue
  }
}

const apply = async (
  prisma: PrismaClient,
  provider: TrackerProvider,
  projectId: string,
  orgId: string,
  action: TrackerAction,
  evidence: TrackerEvidence,
  findUnrecordedIssue: FindUnrecordedIssue,
): Promise<keyof TrackerSyncResult> => {
  const { candidate } = action
  const body = renderTrackerIssue(candidate, evidence)
  const lastRcaReportId = evidence.cause?.reportId ?? null

  if (action.kind === 'open') {
    const unrecorded = await findUnrecordedIssue(candidate.testIdentityId)
    if (unrecorded) await provider.update(unrecorded.externalId, body)
    const ticket =
      unrecorded ??
      (await provider.create({ title: titleOf(candidate), body, labels: [ISSUE_LABEL] }))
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

const currentUrl = async (
  provider: TrackerProvider,
  testIdentityId: string,
  issue: { externalId: string; url: string },
): Promise<string | null> => {
  if (provider.holds(issue.url)) return issue.url
  const found = await provider.find(issue.externalId)
  return found?.body.includes(trackerTestMarker(testIdentityId)) ? found.url : null
}

const forgetIssue = async (
  prisma: PrismaClient,
  testIdentityId: string,
  url: string,
  reason: string,
): Promise<null> => {
  await prisma.trackerIssue.deleteMany({ where: { testIdentityId } })
  process.stderr.write(`worker: tracker forgot ${url}: ${reason}\n`)
  return null
}

const applyToOwnIssue = async (
  prisma: PrismaClient,
  provider: TrackerProvider,
  { candidate: { testIdentityId, issue } }: TrackerAction,
  applyAction: () => Promise<keyof TrackerSyncResult>,
): Promise<keyof TrackerSyncResult | null> => {
  if (!issue) return applyAction()

  const url = await currentUrl(provider, testIdentityId, issue)
  if (url === null) {
    return forgetIssue(prisma, testIdentityId, issue.url, 'the project has another repository now')
  }
  if (url !== issue.url) {
    await prisma.trackerIssue.update({ where: { testIdentityId }, data: { url } })
  }

  try {
    return await applyAction()
  } catch (error) {
    if (!isIssueGone(error)) throw error
    return forgetIssue(prisma, testIdentityId, issue.url, 'it was deleted')
  }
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

interface SweepSettings {
  now: Date
  dashboard: string | null
  maxActions: number
  lastStart: number
}

const sweepProject = async (
  prisma: PrismaClient,
  provider: TrackerProvider,
  project: { id: string; orgId: string },
  policy: TrackerPolicy,
  stillOnlySweep: () => Promise<void>,
  { now, dashboard, maxActions, lastStart }: SweepSettings,
): Promise<TrackerSyncResult> => {
  const result = empty()
  const actions = planTrackerSync(await collectTrackerCandidates(prisma, project.id), policy, now)
  const superseded = (await collectSupersededIssues(prisma, project.id, provider.name)).filter(
    ({ url }) => provider.holds(url),
  )
  const findUnrecordedIssue = unrecordedIssueFinder(prisma, provider, project.id, actions)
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
          project.id,
          action.candidate,
          dashboard
            ? `${dashboard}/projects/${project.id}/tests/${action.candidate.testIdentityId}`
            : null,
        )
        return applyToOwnIssue(prisma, provider, action, () =>
          apply(prisma, provider, project.id, project.orgId, action, evidence, findUnrecordedIssue),
        )
      },
    })),
  ].slice(0, maxActions)

  for (const { subject, run } of tasks) {
    if (Date.now() >= lastStart) break
    await stillOnlySweep()
    try {
      const done = await run()
      if (done) result[done] += 1
    } catch (error) {
      // One repository being misconfigured must not stop the rest of the sweep, and a
      // failure here must never leave a row claiming an issue exists when it does not.
      result.failed += 1
      process.stderr.write(`worker: tracker sync failed for ${subject}: ${String(error)}\n`)
    }
  }

  return result
}

export interface TrackerSyncOptions {
  provider?: TrackerProvider
  env?: Record<string, string | undefined>
  now?: Date
  maxActions?: number
  lastStartMs?: number
}

const MINUTE_MS = 60 * 1000
const LAST_START_MS = 10 * MINUTE_MS
const SWEEP_LIMITS = { timeout: 15 * MINUTE_MS, maxWait: 15_000 }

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

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { orgId: true, repository: true },
  })
  if (!project) return empty()

  const { effective } = await getEffectiveProjectPolicy(prisma, projectId, env)
  if (!effective.trackerEnabled.value) return empty()

  let provider = options.provider ?? null
  if (!provider) {
    const token = resolveTrackerToken(env)
    if (!token || !project.repository) return empty()
    provider = createTrackerFor({ repository: project.repository, token, env })
  }

  const policy = {
    afterDays: effective.trackerAfterDays.value,
    recoveryDays: effective.trackerRecoveryDays.value,
  }
  const result = await whileOnlyTrackerSweep(prisma, projectId, SWEEP_LIMITS, (stillOnlySweep) =>
    sweepProject(
      prisma,
      provider,
      { id: projectId, orgId: project.orgId },
      policy,
      stillOnlySweep,
      {
        now,
        dashboard: env.FLAKEMETRY_DASHBOARD_URL?.replace(/\/$/, '') ?? null,
        maxActions: options.maxActions ?? 20,
        lastStart: Date.now() + (options.lastStartMs ?? LAST_START_MS),
      },
    ),
  )
  return result ?? empty()
}

export const syncAllTrackers = async (
  prisma: PrismaClient,
  options: TrackerSyncOptions = {},
): Promise<TrackerSyncResult> => {
  const projects = await prisma.project.findMany({ select: { id: true } })
  const total = empty()
  for (const project of projects) {
    try {
      const result = await syncProjectTracker(prisma, project.id, options)
      total.opened += result.opened
      total.reopened += result.reopened
      total.closed += result.closed
      total.updated += result.updated
      total.failed += result.failed
    } catch (error) {
      total.failed += 1
      process.stderr.write(
        `worker: tracker sweep of project ${project.id} failed: ${String(error)}\n`,
      )
    }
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
