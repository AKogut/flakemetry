import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createPrismaClient, type Prisma } from '@flakemetry/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { listAuditEvents } from '../audit'
import { getBadgeMetrics } from '../badge'
import { getFlakeBisect } from '../bisect'
import { listChannels, requestChannelTest } from '../channels'
import { getClusterImpact, getExecutionCluster, setClusterKnownIssue } from '../cluster'
import { findUnreportedBatches, getProgressWithoutRun } from '../commit-progress'
import { getFlakinessCost } from '../cost'
import { listDataRequests } from '../data-request'
import { buildEvalSetFromFeedback } from '../feedback'
import { countTestsWithoutSignal, flakyBoard } from '../flaky'
import { getPrGate } from '../gate'
import { getTeamHealthLeaderboard, getTestHealthMetrics } from '../health'
import { inTestHistory, recentOutcomes, shownFailures } from '../history'
import { findMergeCandidates, listIdentityChanges } from '../identity'
import { getIngestionHealth } from '../ingestion'
import { getParamBuckets } from '../params'
import { listPluginSignals } from '../plugins'
import { getEffectiveProjectPolicy, listPolicyChanges } from '../policy'
import { setQuarantine } from '../quarantine'
import {
  analysedExecutionIds,
  getExecutionRca,
  getMissingAnalysis,
  getRca,
  shownReportIds,
} from '../rca'
import { planHistoricalRestitch } from '../restitch'
import { loadPassedElsewhere, loadRunFailures } from '../run-failures'
import { getRun, listRuns } from '../runs'
import { computeIdentityScore } from '../scoring'
import { searchProject } from '../search'
import { getRunSummaryByCommit } from '../summary'
import { getTestCaseMatrix, hasTestCaseComparison } from '../test-cases'
import { getTest } from '../tests'
import { getExecutionTrace } from '../trace'
import { collectSupersededIssues, collectTrackerCandidates } from '../tracker'
import {
  getDailyTrend,
  getFlakyTrend,
  getProjectHealthKpis,
  getSuiteHealth,
  getTestLeaderboards,
} from '../trends'
import { getProjectUsage, tokensSpentSince } from '../usage'
import { getWorkspaceUsage } from '../workspace-usage'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOW = new Date('2026-08-18T12:00:00Z')
const COMMIT = 'abc1234'

interface Tenant {
  orgId: string
  projectId: string
  runId: string
  identityId: string
  executionId: string
  signatureId: string
  clusterId: string
  reportId: string
  channelId: string
  userId: string
  ids: string[]
}

/**
 * Both tenants get structurally identical data — same commit sha, same file path, same
 * suite and title. A leak between two tenants that look different is easy to miss; between
 * two that look the same, the only thing distinguishing them is the id, which is exactly
 * what every assertion here checks.
 */
const seedTenant = async (label: string): Promise<Tenant> => {
  const slug = `iso-${label}-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: 'Web', slug, repository: 'acme/web', codeowners: '* @team' },
  })
  const tenant = { orgId: org.id, projectId: project.id }
  const user = await prisma.user.create({ data: { email: `${slug}@example.com` } })
  await prisma.membership.create({ data: { orgId: org.id, userId: user.id, role: 'owner' } })

  await prisma.projectPolicy.create({ data: { ...tenant, flakyThreshold: 0.5 } })
  await prisma.policyChange.create({
    data: { ...tenant, userId: user.id, field: 'flakyThreshold', newValue: '0.5' },
  })
  await prisma.ingestToken.create({
    data: { ...tenant, name: 'ci', tokenHash: `hash-${slug}` },
  })
  const deadJob = await prisma.ingestionJob.create({
    data: {
      ...tenant,
      idempotencyKey: `job-${slug}`,
      payload: {} as Prisma.InputJsonValue,
      status: 'dead',
      lastError: 'boom',
    },
  })
  const expiredTrace = await prisma.otlpTrace.create({
    data: {
      ...tenant,
      traceId: '5b8efff798038103d269b633813fc60c',
      state: 'expired',
      spanCount: 1488,
      settledAt: new Date(),
    },
  })
  await prisma.otlpTrace.create({
    data: {
      ...tenant,
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanCount: 1,
      spans: {
        create: {
          orgId: org.id,
          spanId: '00f067aa0ba902b7',
          resource: 'r1',
          span: { name: 'test.case' },
        },
      },
    },
  })
  await prisma.dataRequest.create({
    data: {
      ...tenant,
      kind: 'export',
      status: 'completed',
      subject: `project ${slug}`,
      actor: 'someone',
      artifactPrefix: `org/${org.id}/proj/${project.id}/`,
    },
  })

  const identity = await prisma.testIdentity.create({
    data: {
      ...tenant,
      fingerprint: `fp-${slug}`,
      filePath: 'e2e/login.spec.ts',
      suite: 'auth',
      title: 'TC-AUTH-001 logs in',
      params: { variant: 'ios' },
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    },
  })

  const run = await prisma.run.create({
    data: {
      ...tenant,
      idempotencyKey: `run-${slug}`,
      commitSha: COMMIT,
      branch: 'main',
      ciProvider: 'github_actions',
      trigger: 'push',
      status: 'failed',
      startedAt: NOW,
      durationMs: 1000,
    },
  })

  const cluster = await prisma.errorCluster.create({ data: { ...tenant, label: 'timeouts' } })
  const signature = await prisma.errorSignature.create({
    data: {
      ...tenant,
      clusterId: cluster.id,
      normalizedHash: `sig-${slug}`,
      sampleMessage: 'Timeout',
      stackTemplate: 'at <anon>',
    },
  })

  const execution = await prisma.testExecution.create({
    data: {
      ...tenant,
      runId: run.id,
      testIdentityId: identity.id,
      errorSignatureId: signature.id,
      ordinal: 0,
      status: 'fail',
      attempt: 1,
      durationMs: 100,
      startedAt: NOW,
      otelTraceId: `trace-${slug}`,
      errorMessage: 'Timeout 30000ms exceeded',
    },
  })

  const report = await prisma.rcaReport.create({
    data: {
      ...tenant,
      executionId: execution.id,
      signatureId: signature.id,
      summary: 'timing',
      likelyCause: 'race',
      suggestedAction: 'await it',
      confidence: 0.7,
      similarPast: [] as Prisma.InputJsonValue,
      llmModel: 'test',
      tokenCost: 10,
    },
  })
  await prisma.rcaFeedback.create({
    data: { ...tenant, reportId: report.id, userId: user.id, verdict: 'helpful', correction: 'x' },
  })

  await prisma.flakyScore.create({
    data: {
      ...tenant,
      testIdentityId: identity.id,
      score: 0.9,
      flipRate: 0.5,
      passOnRerunRate: 0.6,
      sameShaVariance: 0.4,
      entropy: 0.5,
      failIsolation: 1,
      modelVersion: 'test',
      quarantineCandidate: true,
      lastFlakedAt: NOW,
      reasonCodes: [] as Prisma.InputJsonValue,
    },
  })

  const day = new Date('2026-08-18T00:00:00Z')
  await prisma.dailyTestStats.create({
    data: { ...tenant, testIdentityId: identity.id, day, total: 5, passed: 4, flaky: 1 },
  })
  await prisma.suiteDaily.create({
    data: { ...tenant, suite: 'auth', day, total: 5, passed: 4, flaky: 1 },
  })
  await prisma.flakyTrends.create({ data: { ...tenant, day, flakyCount: 1, avgScore: 0.9 } })
  await prisma.testHealthEvent.create({
    data: { ...tenant, testIdentityId: identity.id, kind: 'flaked', score: 0.9 },
  })
  await prisma.identityChange.create({
    data: {
      ...tenant,
      userId: user.id,
      action: 'split',
      sourceIdentityId: identity.id,
      fingerprint: `fp-${slug}`,
    },
  })
  await prisma.identityStitch.create({
    data: {
      ...tenant,
      testIdentityId: identity.id,
      level: 'file',
      fromFingerprint: 'old',
      toFilePath: 'e2e/login.spec.ts',
      toTitle: 'logs in',
    },
  })
  const trackerIssue = await prisma.trackerIssue.create({
    data: {
      ...tenant,
      testIdentityId: identity.id,
      externalId: '1',
      url: 'https://github.com/a/b/issues/1',
    },
  })
  const supersededIssue = await prisma.trackerIssue.create({
    data: {
      ...tenant,
      supersededById: trackerIssue.id,
      externalId: '2',
      url: 'https://github.com/a/b/issues/2',
    },
  })
  await prisma.pluginSignal.create({
    data: {
      ...tenant,
      testIdentityId: identity.id,
      runId: run.id,
      plugin: 'slow-outlier',
      code: 'SLOW_OUTLIER',
      severity: 'warning',
      message: 'took 4.0s',
    },
  })
  await prisma.auditEvent.create({
    data: { ...tenant, action: 'token.created', target: identity.id },
  })
  const channel = await prisma.notificationChannel.create({
    data: { ...tenant, kind: 'slack', target: 'https://hooks.example.com/x' },
  })

  return {
    orgId: org.id,
    projectId: project.id,
    runId: run.id,
    identityId: identity.id,
    executionId: execution.id,
    signatureId: signature.id,
    clusterId: cluster.id,
    reportId: report.id,
    channelId: channel.id,
    userId: user.id,
    ids: [
      org.id,
      project.id,
      run.id,
      identity.id,
      execution.id,
      signature.id,
      cluster.id,
      report.id,
      deadJob.id,
      expiredTrace.id,
      trackerIssue.id,
      supersededIssue.id,
      channel.id,
    ],
  }
}

let a: Tenant
let b: Tenant

const mentionsOther = (value: unknown): string[] => {
  const text = JSON.stringify(value ?? null)
  return b.ids.filter((id) => text.includes(id))
}

describe.skipIf(!hasDb)('tenant isolation', { timeout: 180_000 }, () => {
  beforeAll(async () => {
    a = await seedTenant('a')
    b = await seedTenant('b')
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('seeds two tenants that are indistinguishable apart from their ids', async () => {
    // Guard the guard. Every assertion below looks for one tenant's ids in the other's
    // results, so if the fixtures were empty or identical the whole file would pass while
    // testing nothing.
    expect(a.projectId).not.toBe(b.projectId)
    expect(await prisma.testExecution.count({ where: { projectId: a.projectId } })).toBe(1)
    expect(await prisma.testExecution.count({ where: { projectId: b.projectId } })).toBe(1)
    expect(mentionsOther({ probe: b.executionId })).toEqual([b.executionId])
  })

  describe('reads scoped to a project never surface another tenant', () => {
    const listReads: [string, () => Promise<unknown>][] = [
      [
        'flakyBoard',
        () => flakyBoard(prisma, a.projectId, { limit: 50, minScore: 0, includeQuarantined: true }),
      ],
      ['listRuns', () => listRuns(prisma, a.projectId, { limit: 50 })],
      ['getBadgeMetrics', () => getBadgeMetrics(prisma, a.projectId, NOW)],
      ['listChannels', () => listChannels(prisma, a.projectId)],
      [
        'getFlakinessCost',
        () =>
          getFlakinessCost(prisma, a.projectId, 30, {
            ciMinuteCost: 1,
            developerHourCost: 1,
            investigationMinutes: 1,
          }),
      ],
      ['getTestHealthMetrics', () => getTestHealthMetrics(prisma, a.projectId, 90)],
      ['getTeamHealthLeaderboard', () => getTeamHealthLeaderboard(prisma, a.projectId, 90)],
      ['listIdentityChanges', () => listIdentityChanges(prisma, a.projectId)],
      ['getIngestionHealth', () => getIngestionHealth(prisma, a.projectId)],
      ['listPolicyChanges', () => listPolicyChanges(prisma, a.projectId)],
      ['getEffectiveProjectPolicy', () => getEffectiveProjectPolicy(prisma, a.projectId, {})],
      ['collectTrackerCandidates', () => collectTrackerCandidates(prisma, a.projectId)],
      ['collectSupersededIssues', () => collectSupersededIssues(prisma, a.projectId, 'github')],
      ['getSuiteHealth', () => getSuiteHealth(prisma, a.projectId)],
      ['getFlakyTrend', () => getFlakyTrend(prisma, a.projectId)],
      ['getProjectHealthKpis', () => getProjectHealthKpis(prisma, a.projectId)],
      ['getDailyTrend', () => getDailyTrend(prisma, a.projectId)],
      ['getTestLeaderboards', () => getTestLeaderboards(prisma, a.projectId)],
      ['buildEvalSetFromFeedback', () => buildEvalSetFromFeedback(prisma, a.projectId)],
      ['planHistoricalRestitch', () => planHistoricalRestitch(prisma, a.projectId)],
      ['listDataRequests', () => listDataRequests(prisma, { projectId: a.projectId })],
      ['getProjectUsage', () => getProjectUsage(prisma, a.projectId, 1000)],
      ['listAuditEvents', () => listAuditEvents(prisma, a.orgId)],
      ['getWorkspaceUsage', () => getWorkspaceUsage(prisma, [a.orgId], { env: {} })],
      ['getRunSummaryByCommit', () => getRunSummaryByCommit(prisma, a.projectId, COMMIT)],
      ['findUnreportedBatches', () => findUnreportedBatches(prisma, a.projectId, COMMIT)],
      ['getProgressWithoutRun', () => getProgressWithoutRun(prisma, a.projectId, COMMIT)],
      ['getPrGate', () => getPrGate(prisma, a.projectId, COMMIT, { baseBranch: 'main' })],
      ['getTestCaseMatrix', () => getTestCaseMatrix(prisma, a.projectId)],
      ['hasTestCaseComparison', () => hasTestCaseComparison(prisma, a.projectId)],
      ['shownFailures', () => shownFailures(prisma, a.projectId)],
    ]

    it.each(listReads)('%s', async (_name, call) => {
      expect(mentionsOther(await call())).toEqual([])
    })
  })

  describe('an id belonging to another tenant is not found, not fetched', () => {
    const crossReads: [string, () => Promise<unknown>][] = [
      ['getRun', () => getRun(prisma, a.projectId, b.runId)],
      ['getTest', () => getTest(prisma, a.projectId, b.identityId, 50)],
      ['getExecutionTrace', () => getExecutionTrace(prisma, a.projectId, b.executionId)],
      ['getRca', () => getRca(prisma, a.projectId, b.executionId)],
      ['getExecutionRca', () => getExecutionRca(prisma, a.projectId, b.executionId, 50)],
      [
        'analysedExecutionIds',
        async () => [
          ...(await analysedExecutionIds(prisma, a.projectId, [
            { id: b.executionId, errorSignatureId: b.signatureId, rcaReport: null },
          ])),
        ],
      ],
      [
        'shownReportIds',
        async () => [
          ...(await shownReportIds(prisma, a.projectId, [
            { id: b.executionId, errorSignatureId: b.signatureId },
          ])),
        ],
      ],
      [
        'inTestHistory',
        async () => {
          const theirs = [{ id: b.executionId, testIdentityId: b.identityId }]
          return [...(await inTestHistory(prisma, a.projectId, theirs, 50))]
        },
      ],
      [
        'recentOutcomes',
        async () => {
          const theirs = await recentOutcomes(prisma, a.projectId, [b.identityId])
          return theirs.get(b.identityId)
        },
      ],
      [
        'searchProject',
        async () => {
          const theirs = await prisma.testIdentity.findUniqueOrThrow({
            where: { id: b.identityId },
          })
          const run = await prisma.run.findUniqueOrThrow({ where: { id: b.runId } })
          const found = await Promise.all(
            [theirs.title, run.commitSha].map((text) => searchProject(prisma, a.projectId, text)),
          )
          return found.flatMap(({ tests, runs }) => [...tests, ...runs])
        },
      ],
      ['getExecutionCluster', () => getExecutionCluster(prisma, a.projectId, b.executionId)],
      ['getClusterImpact', () => getClusterImpact(prisma, a.projectId, b.executionId)],
      ['getParamBuckets', () => getParamBuckets(prisma, a.projectId, b.identityId)],
      ['getFlakeBisect', () => getFlakeBisect(prisma, a.projectId, b.identityId)],
      ['findMergeCandidates', () => findMergeCandidates(prisma, a.projectId, b.identityId)],
      ['listPluginSignals', () => listPluginSignals(prisma, a.projectId, b.identityId)],
    ]

    it.each(crossReads)('%s', async (_name, call) => {
      const result = await call()
      // Nothing of the other tenant may come back, and the call must not throw its way
      // into a 500 either — an id from another project is a miss, not an error.
      expect(mentionsOther(result)).toEqual([])
    })

    it('an analysis is found by signature only inside the same project', async () => {
      const c = await seedTenant('c')
      const stray = await prisma.testExecution.create({
        data: {
          orgId: c.orgId,
          projectId: c.projectId,
          runId: c.runId,
          testIdentityId: c.identityId,
          errorSignatureId: b.signatureId,
          ordinal: 1,
          status: 'fail',
          attempt: 1,
          durationMs: 100,
          startedAt: NOW,
          errorMessage: 'Timeout 30000ms exceeded',
        },
      })

      const history = (await getTest(prisma, c.projectId, c.identityId, 50))?.history ?? []

      expect(await getRca(prisma, c.projectId, stray.id)).toBeNull()
      expect(await getExecutionRca(prisma, c.projectId, stray.id, 50)).toBeNull()
      expect(history.find((point) => point.executionId === stray.id)?.hasRca).toBe(false)
      expect((await getExecutionTrace(prisma, c.projectId, stray.id))?.hasRca).toBe(false)
      expect((await getExecutionRca(prisma, c.projectId, c.executionId, 50))?.report.id).toBe(
        c.reportId,
      )
    })

    it('the reason for a missing analysis is found only inside the same project', async () => {
      const e = await seedTenant('e')
      const refused = await prisma.errorSignature.create({
        data: {
          orgId: e.orgId,
          projectId: e.projectId,
          normalizedHash: 'refused',
          sampleMessage: 'too long',
          stackTemplate: '',
          refusedRequests: 1,
          refusedBy: 'their-model',
        },
      })
      const failed = await prisma.testExecution.create({
        data: {
          orgId: e.orgId,
          projectId: e.projectId,
          runId: e.runId,
          testIdentityId: e.identityId,
          errorSignatureId: refused.id,
          ordinal: 1,
          status: 'fail',
          attempt: 1,
          durationMs: 100,
          startedAt: NOW,
          errorMessage: 'too long',
        },
      })

      expect(await getMissingAnalysis(prisma, e.projectId, failed.id)).not.toBeNull()
      expect(await getMissingAnalysis(prisma, a.projectId, failed.id)).toBeNull()
    })

    it('a tracker candidate takes no analysis from another project', async () => {
      const d = await seedTenant('d')
      const stray = await prisma.testExecution.create({
        data: {
          orgId: d.orgId,
          projectId: d.projectId,
          runId: d.runId,
          testIdentityId: d.identityId,
          errorSignatureId: b.signatureId,
          ordinal: 1,
          status: 'fail',
          attempt: 1,
          durationMs: 100,
          startedAt: new Date(NOW.getTime() + 60_000),
          errorMessage: 'Timeout 30000ms exceeded',
        },
      })

      const [candidate] = await collectTrackerCandidates(prisma, d.projectId)

      expect(candidate).toMatchObject({ latestFailureId: stray.id, rcaReportId: null })
      expect(mentionsOther(candidate)).toEqual([])
    })

    it('tokensSpentSince leaves out what another project spent', async () => {
      const since = new Date(0)
      const before = await tokensSpentSince(prisma, a.projectId, since)
      await prisma.rcaUnusedAnswer.create({
        data: {
          orgId: b.orgId,
          projectId: b.projectId,
          signatureId: b.signatureId,
          llmModel: 'test',
          promptVersion: 'v4',
          tokenCost: 999,
        },
      })

      expect(await tokensSpentSince(prisma, a.projectId, since)).toBe(before)
      expect(await tokensSpentSince(prisma, b.projectId, since)).toBe(before + 999)
    })

    it('loadRunFailures finds nothing for a run from another project', async () => {
      const failures = await loadRunFailures(prisma, a.projectId, [b.runId])

      expect(failures.size).toBe(0)
    })

    it('loadPassedElsewhere finds no pass on the same commit in another project', async () => {
      const e = await seedTenant('e')
      const rerun = await prisma.run.create({
        data: {
          orgId: e.orgId,
          projectId: e.projectId,
          idempotencyKey: `rerun-${e.runId}`,
          commitSha: COMMIT,
          branch: 'main',
          ciProvider: 'github_actions',
          trigger: 'push',
          status: 'passed',
          startedAt: NOW,
          durationMs: 1000,
        },
      })
      await prisma.testExecution.create({
        data: {
          orgId: e.orgId,
          projectId: e.projectId,
          runId: rerun.id,
          testIdentityId: e.identityId,
          ordinal: 0,
          status: 'pass',
          attempt: 1,
          durationMs: 100,
          startedAt: NOW,
        },
      })
      const failure = { runId: e.runId, testIdentityId: e.identityId, commitSha: COMMIT }

      expect(await loadPassedElsewhere(prisma, a.projectId, [failure])).toEqual(new Set())
      expect(await loadPassedElsewhere(prisma, e.projectId, [failure])).toEqual(
        new Set([`${e.runId}:${e.identityId}`]),
      )
    })
  })

  describe('writes cannot reach across', () => {
    it('setQuarantine refuses a test from another project', async () => {
      const outcome = await setQuarantine(prisma, {
        orgId: a.orgId,
        projectId: a.projectId,
        testIdentityId: b.identityId,
        decision: 'quarantined',
      })

      expect(outcome).toMatchObject({ status: 'rejected' })
      const untouched = await prisma.testIdentity.findUnique({ where: { id: b.identityId } })
      expect(untouched?.quarantined).toBe(false)
      expect(untouched?.quarantineOverride).toBeNull()
    })

    it('setClusterKnownIssue refuses a cluster from another project', async () => {
      await setClusterKnownIssue(prisma, a.projectId, b.clusterId, 'JIRA-1')

      const untouched = await prisma.errorCluster.findUnique({ where: { id: b.clusterId } })
      expect(untouched?.knownIssueRef).toBeNull()
    })

    it('requestChannelTest refuses a channel from another project', async () => {
      const { projectId } = a
      expect(await requestChannelTest(prisma, { projectId, channelId: b.channelId })).toBe(false)

      const untouched = await prisma.notificationChannel.findUnique({ where: { id: b.channelId } })
      expect(untouched?.testState).toBeNull()
      expect(untouched?.testRequestedAt).toBeNull()

      expect(await requestChannelTest(prisma, { projectId, channelId: a.channelId })).toBe(true)
    })

    it('scoring another tenant identity under this project writes nothing of theirs', async () => {
      const scored = await computeIdentityScore(prisma, a.orgId, a.projectId, b.identityId, {
        now: NOW,
      })

      // The window is filtered by project, so a foreign identity scores on no history at
      // all rather than on the other tenant's.
      expect(scored.executions).toEqual([])
    })
  })

  it('a variant in another project does not make a test case comparable here', async () => {
    await prisma.testIdentity.create({
      data: {
        orgId: b.orgId,
        projectId: b.projectId,
        fingerprint: `fp-android-${b.projectId}`,
        filePath: 'e2e/login.spec.ts',
        suite: 'auth',
        title: 'TC_AUTH_001_logsIn',
        params: { variant: 'android' },
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      },
    })

    expect(await hasTestCaseComparison(prisma, b.projectId)).toBe(true)
    expect(await hasTestCaseComparison(prisma, a.projectId)).toBe(false)
    expect((await getTestCaseMatrix(prisma, a.projectId)).variants).toEqual([
      { variant: 'ios', passed: 0, failed: 1, flaky: 0, cases: 1 },
    ])
  })

  it('a test without a signal in another project is not counted here', async () => {
    const identity = await prisma.testIdentity.create({
      data: {
        orgId: b.orgId,
        projectId: b.projectId,
        fingerprint: `fp-steady-${b.projectId}`,
        filePath: 'e2e/steady.spec.ts',
        suite: 'auth',
        title: 'never flakes',
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      },
    })
    await prisma.flakyScore.create({
      data: {
        orgId: b.orgId,
        projectId: b.projectId,
        testIdentityId: identity.id,
        score: 0,
        flipRate: 0,
        passOnRerunRate: 0,
        sameShaVariance: 0,
        entropy: 0,
        failIsolation: 0,
        modelVersion: 'test',
        reasonCodes: [],
      },
    })

    expect(await countTestsWithoutSignal(prisma, b.projectId)).toBe(1)
    expect(await countTestsWithoutSignal(prisma, a.projectId)).toBe(0)
  })

  it('each tenant still sees its own data', async () => {
    // Without this the file passes if every query returns nothing, which is the failure
    // mode a leak test is most likely to have.
    const board = await flakyBoard(prisma, a.projectId, {
      limit: 50,
      minScore: 0,
      includeQuarantined: true,
    })
    const run = await getRun(prisma, a.projectId, a.runId)
    const trace = await getExecutionTrace(prisma, a.projectId, a.executionId)
    const testCases = await getTestCaseMatrix(prisma, a.projectId)
    const own = [{ id: a.executionId, testIdentityId: a.identityId }]
    const listed = await inTestHistory(prisma, a.projectId, own, 50)

    expect(JSON.stringify(board)).toContain(a.identityId)
    expect(JSON.stringify(testCases)).toContain(a.identityId)
    expect(testCases.coverage).toEqual({ runs: 1, olderRunsLeftOut: false })
    expect(run).not.toBeNull()
    expect(run?.executions.map((execution) => execution.id)).toEqual([a.executionId])
    expect(listed).toEqual(new Set([a.executionId]))
    expect((await recentOutcomes(prisma, a.projectId, [a.identityId])).get(a.identityId)).toEqual([
      'fail',
    ])
    expect(await shownFailures(prisma, a.projectId)).toMatchObject([{ executionId: a.executionId }])
    expect((await searchProject(prisma, a.projectId, 'e')).tests.map(({ id }) => id)).toContain(
      a.identityId,
    )
    expect(trace).not.toBeNull()
  })
})

/**
 * Every project-scoped query has to be exercised here or excluded on purpose. Without this
 * the suite protects the functions that existed the day it was written, and a leak arrives
 * with the next feature rather than with a change to anything already covered.
 */
const COVERAGE_EXCLUSIONS: Readonly<Record<string, string>> = {
  alignQuarantineEvents: 'a step of a merge and its undo, which have already scoped both tests',
  applyHistoricalRestitch: 'a write over candidates that planHistoricalRestitch already scoped',
  computeIdentityScores: 'the batch behind computeIdentityScore, reached through it',
  giveBackPluginSignals: 'a step of unmergeIdentity, which has already scoped both tests',
}

const projectScopedFunctions = (): string[] => {
  const dir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const names: string[] = []

  for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts'))) {
    const source = readFileSync(join(dir, file), 'utf8')
    for (const match of source.matchAll(
      /export const (\w+) = (?:async )?\(([\s\S]*?)\)(?::\s| =>)/g,
    )) {
      const [, name = '', params = ''] = match
      if (/\bprisma\b/.test(params) && /\bprojectId\b/.test(params)) names.push(name)
    }
  }
  return [...new Set(names)]
}

describe('isolation coverage', () => {
  it('exercises every project-scoped query, or says why not', () => {
    const suite = readFileSync(fileURLToPath(import.meta.url), 'utf8')
    const found = projectScopedFunctions()

    // Guard the guard: a parse that stopped matching would report nothing missing.
    expect(found.length).toBeGreaterThan(15)
    expect(found).toEqual(expect.arrayContaining(['getRun', 'countTestsWithoutSignal']))

    const uncovered = found.filter(
      (name) => !(name in COVERAGE_EXCLUSIONS) && !suite.includes(`${name}(prisma`),
    )
    expect(
      uncovered,
      'add these to the isolation suite, or to COVERAGE_EXCLUSIONS with the reason',
    ).toEqual([])
  })
})
