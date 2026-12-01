import { randomUUID } from 'node:crypto'

import { KNOWN_ISSUE_MODEL } from '@flakemetry/contracts'
import { createPrismaClient } from '@flakemetry/db'
import type { TrackerProvider } from '@flakemetry/notify'
import { afterAll, describe, expect, it } from 'vitest'

import { syncProjectTracker } from '../tracker'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const NOW = new Date('2026-08-05T12:00:00Z')
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)

const ENV = { FLAKEMETRY_TRACKER_TOKEN: 'test-token' }

interface Recorded {
  created: { title: string; body: string }[]
  closed: string[]
  reopened: string[]
  updated: { externalId: string; body: string }[]
}

const fakeProvider = (): { provider: TrackerProvider; log: Recorded } => {
  const log: Recorded = { created: [], closed: [], reopened: [], updated: [] }
  let next = 100
  return {
    log,
    provider: {
      name: 'github',
      create: async (input) => {
        log.created.push({ title: input.title, body: input.body })
        next += 1
        return { externalId: String(next), url: `https://example.test/issues/${next}` }
      },
      update: async (externalId, body) => {
        log.updated.push({ externalId, body })
      },
      comment: async () => {},
      close: async (externalId) => {
        log.closed.push(externalId)
      },
      reopen: async (externalId) => {
        log.reopened.push(externalId)
      },
    },
  }
}

const seed = async (options: {
  flaky: boolean
  flakedDaysAgo?: number
  stableDaysAgo?: number
}) => {
  const slug = `tracker-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: slug, slug, repository: 'acme/web' },
  })
  const tenant = { orgId: org.id, projectId: project.id }

  await prisma.projectPolicy.create({
    data: { ...tenant, trackerEnabled: true, trackerAfterDays: 3, trackerRecoveryDays: 7 },
  })

  const identity = await prisma.testIdentity.create({
    data: {
      ...tenant,
      fingerprint: randomUUID(),
      filePath: 'e2e/login.spec.ts',
      suite: 'auth',
      title: 'logs in',
    },
  })

  await prisma.flakyScore.create({
    data: {
      ...tenant,
      testIdentityId: identity.id,
      score: options.flaky ? 0.86 : 0.1,
      flipRate: 0.4,
      passOnRerunRate: 0.85,
      sameShaVariance: 0.6,
      entropy: 0.9,
      failIsolation: 0.8,
      reasonCodes: [{ code: 'PASS_ON_RERUN', message: 'passed on rerun' }],
      quarantineCandidate: options.flaky,
      modelVersion: '0.1.0',
    },
  })

  if (options.flakedDaysAgo !== undefined) {
    await prisma.testHealthEvent.create({
      data: {
        ...tenant,
        testIdentityId: identity.id,
        kind: 'flaked',
        createdAt: daysAgo(options.flakedDaysAgo),
      },
    })
  }
  if (options.stableDaysAgo !== undefined) {
    await prisma.testHealthEvent.create({
      data: {
        ...tenant,
        testIdentityId: identity.id,
        kind: 'stabilized',
        createdAt: daysAgo(options.stableDaysAgo),
      },
    })
  }

  return { ...tenant, identityId: identity.id }
}

type Seeded = Awaited<ReturnType<typeof seed>>

const addSignature = async (
  seeded: Seeded,
  tracked?: { knownIssueRef: string | null },
): Promise<string> => {
  const cluster = tracked
    ? await prisma.errorCluster.create({
        data: { orgId: seeded.orgId, projectId: seeded.projectId, label: 'timeouts', ...tracked },
      })
    : null
  const signature = await prisma.errorSignature.create({
    data: {
      orgId: seeded.orgId,
      projectId: seeded.projectId,
      normalizedHash: randomUUID(),
      sampleMessage: 'Timeout',
      stackTemplate: '',
      clusterId: cluster?.id ?? null,
    },
  })
  return signature.id
}

const addFailure = async (
  seeded: Seeded,
  signatureId: string,
  startedAt: Date,
): Promise<string> => {
  const tenant = { orgId: seeded.orgId, projectId: seeded.projectId }
  const run = await prisma.run.create({
    data: {
      ...tenant,
      idempotencyKey: randomUUID(),
      commitSha: 'abc1234',
      branch: 'main',
      ciProvider: 'github_actions',
      trigger: 'push',
      status: 'failed',
      startedAt,
    },
  })
  const execution = await prisma.testExecution.create({
    data: {
      ...tenant,
      runId: run.id,
      testIdentityId: seeded.identityId,
      errorSignatureId: signatureId,
      status: 'fail',
      attempt: 1,
      durationMs: 100,
      startedAt,
      errorMessage: 'Timeout 30000ms exceeded',
    },
  })
  return execution.id
}

const addReport = async (
  seeded: Seeded,
  executionId: string,
  signatureId: string,
  over: { summary?: string; llmModel?: string; tokenCost?: number } = {},
): Promise<string> => {
  const { startedAt } = await prisma.testExecution.findUniqueOrThrow({
    where: { id: executionId },
    select: { startedAt: true },
  })
  const report = await prisma.rcaReport.create({
    data: {
      orgId: seeded.orgId,
      projectId: seeded.projectId,
      executionId,
      executionStartedAt: startedAt,
      signatureId,
      summary: over.summary ?? 'The login button is clicked before hydration finishes.',
      likelyCause: 'A race between hydration and the click',
      suggestedAction: 'Wait for the page to hydrate before clicking',
      confidence: 0.7,
      similarPast: [],
      llmModel: over.llmModel ?? 'claude-test',
      tokenCost: over.tokenCost ?? 120,
    },
  })
  return report.id
}

const SUGGESTED_CAUSE = '### Suggested cause'
const FROM_A_MODEL = 'Generated by a language model.'

describe.skipIf(!hasDb)('tracker sync', () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('files one issue for a persistent flake and records it', async () => {
    const { projectId, identityId } = await seed({ flaky: true, flakedDaysAgo: 5 })
    const { provider, log } = fakeProvider()

    const result = await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })

    expect(result.opened).toBe(1)
    expect(log.created).toHaveLength(1)
    expect(log.created[0]?.title).toContain('logs in')

    const stored = await prisma.trackerIssue.findUniqueOrThrow({
      where: { testIdentityId: identityId },
    })
    expect(stored.state).toBe('open')
  })

  it('is safe to run again — the second sweep files nothing', async () => {
    const { projectId } = await seed({ flaky: true, flakedDaysAgo: 5 })
    const { provider, log } = fakeProvider()

    await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })
    const second = await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })

    // The sweep runs hourly. If it were not idempotent it would file an issue every hour.
    expect(second.opened).toBe(0)
    expect(log.created).toHaveLength(1)
  })

  it('closes the issue when the test recovers, then reopens the same one', async () => {
    // Flaked three weeks ago so that a recovery eight days ago is still long enough to
    // clear the policy — the order of the events is what decides, not their count.
    const seeded = await seed({ flaky: true, flakedDaysAgo: 21 })
    const { projectId, identityId, orgId } = seeded
    const { provider, log } = fakeProvider()

    await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })
    const opened = await prisma.trackerIssue.findUniqueOrThrow({
      where: { testIdentityId: identityId },
    })

    await prisma.flakyScore.update({
      where: { testIdentityId: identityId },
      data: { quarantineCandidate: false, score: 0.05 },
    })
    await prisma.testHealthEvent.create({
      data: {
        orgId,
        projectId,
        testIdentityId: identityId,
        kind: 'stabilized',
        createdAt: daysAgo(8),
      },
    })

    const closing = await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })
    expect(closing.closed).toBe(1)
    expect(log.closed).toEqual([opened.externalId])

    await prisma.flakyScore.update({
      where: { testIdentityId: identityId },
      data: { quarantineCandidate: true, score: 0.9 },
    })
    await prisma.testHealthEvent.create({
      data: {
        orgId,
        projectId,
        testIdentityId: identityId,
        kind: 'flaked',
        createdAt: daysAgo(4),
      },
    })
    const timeout = await addSignature(seeded)
    const failure = await addFailure(seeded, timeout, daysAgo(2))
    const reportId = await addReport(seeded, failure, timeout)

    const reopening = await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })
    expect(reopening.reopened).toBe(1)
    expect(log.reopened).toEqual([opened.externalId])
    // The same ticket, not a second one — history stays in one place.
    expect(log.created).toHaveLength(1)
    const reopened = await prisma.trackerIssue.findUniqueOrThrow({
      where: { testIdentityId: identityId },
    })
    expect(reopened.lastRcaReportId).toBe(reportId)
  })

  it('does nothing when the policy is off', async () => {
    const { projectId } = await seed({ flaky: true, flakedDaysAgo: 5 })
    await prisma.projectPolicy.update({
      where: { projectId },
      data: { trackerEnabled: false },
    })
    const { provider, log } = fakeProvider()

    const result = await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })

    expect(result.opened).toBe(0)
    expect(log.created).toEqual([])
  })

  it('files nothing without a token, even with the policy on', async () => {
    const { projectId } = await seed({ flaky: true, flakedDaysAgo: 5 })

    // No provider injected and no credentials: the feature has to stay inert rather than
    // half-file anything.
    const result = await syncProjectTracker(prisma, projectId, { env: {}, now: NOW })

    expect(result).toEqual({ opened: 0, reopened: 0, closed: 0, updated: 0, failed: 0 })
  })

  it('explains a repeat failure with the analysis of its error, and says which failure it was written for', async () => {
    const seeded = await seed({ flaky: true, flakedDaysAgo: 5 })
    const timeout = await addSignature(seeded)
    const first = await addFailure(seeded, timeout, daysAgo(5))
    await addFailure(seeded, timeout, daysAgo(1))
    await addReport(seeded, first, timeout)
    const { provider, log } = fakeProvider()

    await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW })

    const body = log.created[0]?.body ?? ''
    expect(body).toContain(SUGGESTED_CAUSE)
    expect(body).toContain('The login button is clicked before hydration finishes.')
    expect(body).toContain(
      'Written for an earlier failure with the same error, on 2026-07-31 12:00 UTC.',
    )
    expect(body).toContain(FROM_A_MODEL)

    const again = await syncProjectTracker(prisma, seeded.projectId, {
      provider,
      env: ENV,
      now: NOW,
    })
    expect(again.updated).toBe(0)
  })

  it('says an explanation taken from a known issue came from the known issue', async () => {
    const seeded = await seed({ flaky: true, flakedDaysAgo: 5 })
    const tracked = await addSignature(seeded, { knownIssueRef: 'JIRA-42' })
    const latest = await addFailure(seeded, tracked, daysAgo(1))
    await addReport(seeded, latest, tracked, {
      summary: 'Known issue JIRA-42',
      llmModel: KNOWN_ISSUE_MODEL,
      tokenCost: 0,
    })
    const { provider, log } = fakeProvider()

    await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW })

    const body = log.created[0]?.body ?? ''
    expect(body).toContain(SUGGESTED_CAUSE)
    expect(body).toContain(
      "Taken from known issue `JIRA-42`, which this error's cluster is tracked as. No language model was asked about this failure.",
    )
    expect(body).not.toContain(FROM_A_MODEL)
    expect(body).not.toContain('Written for')
  })

  it('files an issue without a suggested cause when nothing has been analysed', async () => {
    const seeded = await seed({ flaky: true, flakedDaysAgo: 5 })
    const timeout = await addSignature(seeded)
    await addFailure(seeded, timeout, daysAgo(1))
    const { provider, log } = fakeProvider()

    await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW })

    const body = log.created[0]?.body ?? ''
    expect(body).toContain('Timeout 30000ms exceeded')
    expect(body).not.toContain(SUGGESTED_CAUSE)
    expect(body).not.toContain(FROM_A_MODEL)
  })

  it('updates an open issue once when an analysis appears, though the score has not moved', async () => {
    const seeded = await seed({ flaky: true, flakedDaysAgo: 5 })
    const timeout = await addSignature(seeded)
    const first = await addFailure(seeded, timeout, daysAgo(5))
    await addFailure(seeded, timeout, daysAgo(1))
    const { provider, log } = fakeProvider()

    await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW })
    expect(log.created[0]?.body).not.toContain(SUGGESTED_CAUSE)

    const reportId = await addReport(seeded, first, timeout)
    const found = await syncProjectTracker(prisma, seeded.projectId, {
      provider,
      env: ENV,
      now: NOW,
    })
    const again = await syncProjectTracker(prisma, seeded.projectId, {
      provider,
      env: ENV,
      now: NOW,
    })

    expect(found.updated).toBe(1)
    expect(log.updated).toHaveLength(1)
    expect(log.updated[0]?.body).toContain(SUGGESTED_CAUSE)
    expect(log.updated[0]?.body).toContain('Written for an earlier failure')
    expect(again.updated).toBe(0)
    expect(log.updated).toHaveLength(1)
    const stored = await prisma.trackerIssue.findUniqueOrThrow({
      where: { testIdentityId: seeded.identityId },
    })
    expect(stored).toMatchObject({ lastScore: 0.86, lastRcaReportId: reportId })
  })

  it('leaves an issue that shows an analysis alone when a later batch brings another report', async () => {
    const seeded = await seed({ flaky: true, flakedDaysAgo: 5 })
    const tracked = await addSignature(seeded, { knownIssueRef: 'JIRA-42' })
    const first = await addFailure(seeded, tracked, daysAgo(5))
    await addReport(seeded, first, tracked)
    const { provider, log } = fakeProvider()
    await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW })

    for (const day of [3, 2, 1]) {
      const later = await addFailure(seeded, tracked, daysAgo(day))
      await addReport(seeded, later, tracked, {
        summary: 'Known issue JIRA-42',
        llmModel: KNOWN_ISSUE_MODEL,
        tokenCost: 0,
      })
      const sweep = await syncProjectTracker(prisma, seeded.projectId, {
        provider,
        env: ENV,
        now: NOW,
      })
      expect(sweep.updated).toBe(0)
    }
    expect(log.created).toHaveLength(1)
    expect(log.updated).toEqual([])
  })

  it('records nothing when the provider rejects the request', async () => {
    const { projectId, identityId } = await seed({ flaky: true, flakedDaysAgo: 5 })
    const { provider } = fakeProvider()
    const failing: TrackerProvider = {
      ...provider,
      create: async () => {
        throw new Error('403 from the tracker')
      },
    }

    const result = await syncProjectTracker(prisma, projectId, {
      provider: failing,
      env: ENV,
      now: NOW,
    })

    expect(result.failed).toBe(1)
    // A row claiming an issue exists when it does not would suppress every future attempt.
    expect(
      await prisma.trackerIssue.findUnique({ where: { testIdentityId: identityId } }),
    ).toBeNull()
  })
})
