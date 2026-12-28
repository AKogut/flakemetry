import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { KNOWN_ISSUE_MODEL } from '@flakemetry/contracts'
import { createPrismaClient } from '@flakemetry/db'
import type { FiledIssue, TrackerProvider } from '@flakemetry/notify'
import { mergeIdentities, unmergeIdentity } from '@flakemetry/queries'
import { afterAll, describe, expect, it } from 'vitest'

import { syncAllTrackers, syncProjectTracker } from '../tracker'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const NOW = new Date('2026-08-05T12:00:00Z')
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)

const ENV = { FLAKEMETRY_TRACKER_TOKEN: 'test-token' }

interface Recorded {
  created: { title: string; body: string }[]
  filed: FiledIssue[]
  lookups: { since: Date; label: string }[]
  closed: string[]
  closingComments: string[]
  reopened: string[]
  updated: { externalId: string; body: string }[]
}

const fakeProvider = (): { provider: TrackerProvider; log: Recorded } => {
  const log: Recorded = {
    created: [],
    filed: [],
    lookups: [],
    closed: [],
    closingComments: [],
    reopened: [],
    updated: [],
  }
  let next = 100
  return {
    log,
    provider: {
      name: 'github',
      holds: () => true,
      find: async (externalId) =>
        log.filed.find((issue) => issue.externalId === externalId) ?? null,
      filedSince: async (since, label) => {
        log.lookups.push({ since, label })
        return [...log.filed]
      },
      create: async (input) => {
        log.created.push({ title: input.title, body: input.body })
        next += 1
        const ticket = { externalId: String(next), url: `https://example.test/issues/${next}` }
        log.filed.push({ ...ticket, body: input.body })
        return ticket
      },
      update: async (externalId, body) => {
        log.updated.push({ externalId, body })
      },
      comment: async () => {},
      close: async (externalId, comment) => {
        log.closed.push(externalId)
        log.closingComments.push(comment)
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

  it('names the parameters of the test in the title of its issue', async () => {
    const { projectId, identityId } = await seed({ flaky: true, flakedDaysAgo: 5 })
    await prisma.testIdentity.update({
      where: { id: identityId },
      data: { params: { browser: 'firefox' }, paramsHash: 'abc' },
    })
    const { provider, log } = fakeProvider()

    await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })

    expect(log.created[0]?.title).toBe('Flaky test: logs in · browser="firefox" (auth)')
    expect(log.created[0]?.body).toContain('**`logs in · browser="firefox"`**')
  })

  it('keeps the title of an issue within what GitHub and GitLab take', async () => {
    const { projectId, identityId } = await seed({ flaky: true, flakedDaysAgo: 5 })
    const titleFor = async (title: string, suite: string): Promise<string> => {
      await prisma.trackerIssue.deleteMany({ where: { projectId } })
      await prisma.testIdentity.update({
        where: { id: identityId },
        data: { title, suite, params: { browser: 'firefox' }, paramsHash: 'abc' },
      })
      const { provider, log } = fakeProvider()
      await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })
      return log.created[0]!.title
    }

    const longSuite = await titleFor('logs in', `auth ${'s'.repeat(995)}`)
    expect(longSuite).toHaveLength(255)
    expect(longSuite).toMatch(/^Flaky test: logs in · browser="firefox" \(auth s+…\)$/)

    const longBoth = await titleFor(`logs in ${'t'.repeat(992)}`, `auth ${'s'.repeat(995)}`)
    expect(longBoth).toHaveLength(255)
    expect(longBoth).toMatch(/^Flaky test: logs in t+… · browser="firefox" \(auth s{54}…\)$/)

    for (const start of ['', 'x']) {
      const emoji = await titleFor(`${start}${'😀'.repeat(240)}`, 'auth')
      expect(emoji.length).toBeLessThanOrEqual(255)
      expect(emoji.length).toBeGreaterThanOrEqual(254)
      expect(emoji).toMatch(/😀… · browser="firefox" \(auth\)$/u)
    }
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

  describe('when a project is large or busy', () => {
    const addTests = async (
      { orgId, projectId }: Seeded,
      count: number,
      test: { score: number; flaky: boolean; flakedDaysAgo?: number; lastScore?: number },
    ): Promise<string[]> => {
      const tenant = { orgId, projectId }
      const identities = Array.from({ length: count }, (_, index) => ({
        ...tenant,
        id: randomUUID(),
        fingerprint: randomUUID(),
        filePath: 'e2e/many.spec.ts',
        suite: 'many',
        title: `test ${index}`,
      }))
      await prisma.testIdentity.createMany({ data: identities })
      await prisma.flakyScore.createMany({
        data: identities.map(({ id }, index) => ({
          ...tenant,
          testIdentityId: id,
          score: test.score - index / 10_000,
          flipRate: 0,
          passOnRerunRate: 0,
          sameShaVariance: 0,
          entropy: 0,
          failIsolation: 0,
          reasonCodes: [],
          quarantineCandidate: test.flaky,
          modelVersion: '0.1.0',
        })),
      })
      if (test.flakedDaysAgo !== undefined) {
        const createdAt = daysAgo(test.flakedDaysAgo)
        await prisma.testHealthEvent.createMany({
          data: identities.map(({ id }) => ({
            ...tenant,
            testIdentityId: id,
            kind: 'flaked',
            createdAt,
          })),
        })
      }
      const { lastScore } = test
      if (lastScore !== undefined) {
        await prisma.trackerIssue.createMany({
          data: identities.map(({ id }, index) => ({
            ...tenant,
            testIdentityId: id,
            externalId: String(5000 + index),
            url: `https://example.test/issues/${5000 + index}`,
            lastScore,
            lastSyncedAt: new Date(NOW.getTime() - index * 1000),
          })),
        })
      }
      return identities.map(({ id }) => id)
    }

    const RECOVERED_ISSUE = '77'
    const seedRecovered = async (): Promise<Seeded> => {
      const seeded = await seed({ flaky: false, flakedDaysAgo: 30, stableDaysAgo: 9 })
      await prisma.trackerIssue.create({
        data: {
          orgId: seeded.orgId,
          projectId: seeded.projectId,
          testIdentityId: seeded.identityId,
          externalId: RECOVERED_ISSUE,
          url: 'https://example.test/issues/77',
          lastScore: 0.9,
        },
      })
      return seeded
    }

    it('closes the issue of a recovered test that more than 200 tests score above', async () => {
      const seeded = await seedRecovered()
      await addTests(seeded, 250, { score: 0.6, flaky: false })
      const { provider, log } = fakeProvider()

      const result = await syncProjectTracker(prisma, seeded.projectId, {
        provider,
        env: ENV,
        now: NOW,
      })

      expect(result).toMatchObject({ closed: 1, failed: 0 })
      expect(log.closed).toEqual([RECOVERED_ISSUE])
    })

    it('closes the issue of a recovered test in a sweep that has more updates than it may make', async () => {
      const seeded = await seedRecovered()
      await addTests(seeded, 30, { score: 0.95, flaky: true, flakedDaysAgo: 9, lastScore: 0.5 })
      const { provider, log } = fakeProvider()

      const result = await syncProjectTracker(prisma, seeded.projectId, {
        provider,
        env: ENV,
        now: NOW,
      })

      expect(log.closed).toEqual([RECOVERED_ISSUE])
      expect(result).toMatchObject({ closed: 1, updated: 19 })
    })

    it('brings every open issue up to date in turn, the one that waited longest first', async () => {
      const seeded = await seed({ flaky: false })
      await addTests(seeded, 30, { score: 0.95, flaky: true, flakedDaysAgo: 9, lastScore: 0.5 })
      const { provider, log } = fakeProvider()

      await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW })
      await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW })

      expect(log.updated[0]?.externalId).toBe('5029')
      expect(new Set(log.updated.map(({ externalId }) => externalId)).size).toBe(30)
    })

    it('files an issue for a flaky test though 200 flakier ones already have theirs', async () => {
      const seeded = await seed({ flaky: true, flakedDaysAgo: 5 })
      await addTests(seeded, 201, { score: 0.99, flaky: true, flakedDaysAgo: 9, lastScore: 0.98 })
      const { provider, log } = fakeProvider()

      await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW })

      expect(log.created.map(({ title }) => title)).toEqual(['Flaky test: logs in (auth)'])
    })
  })

  describe('when two workers sweep at once', () => {
    const otherWorker = createPrismaClient()
    afterAll(() => otherWorker.$disconnect())

    const gate = () => {
      let open = (): void => undefined
      const opened = new Promise<void>((resolve) => {
        open = resolve
      })
      return { open, opened }
    }

    it('files one issue, because the second worker leaves the project to the first', async () => {
      const { projectId } = await seed({ flaky: true, flakedDaysAgo: 5 })
      const { provider, log } = fakeProvider()
      const asked = gate()
      const answered = gate()
      const slow: TrackerProvider = {
        ...provider,
        create: async (input) => {
          const ticket = await provider.create(input)
          asked.open()
          await answered.opened
          return ticket
        },
      }

      const first = syncProjectTracker(prisma, projectId, { provider: slow, env: ENV, now: NOW })
      await asked.opened
      const second = await syncProjectTracker(otherWorker, projectId, {
        provider,
        env: ENV,
        now: NOW,
      })
      answered.open()

      expect(second).toEqual({ opened: 0, reopened: 0, closed: 0, updated: 0, failed: 0 })
      expect(await first).toMatchObject({ opened: 1, failed: 0 })
      expect(log.created).toHaveLength(1)
    })

    it('sweeps two projects at the same time', async () => {
      const one = await seed({ flaky: true, flakedDaysAgo: 5 })
      const other = await seed({ flaky: true, flakedDaysAgo: 5 })
      const { provider } = fakeProvider()
      let nested: Awaited<ReturnType<typeof syncProjectTracker>> | null = null
      const meanwhile: TrackerProvider = {
        ...provider,
        create: async (input) => {
          nested = await syncProjectTracker(otherWorker, other.projectId, {
            provider,
            env: ENV,
            now: NOW,
          })
          return provider.create(input)
        },
      }

      await syncProjectTracker(prisma, one.projectId, { provider: meanwhile, env: ENV, now: NOW })

      expect(nested).toMatchObject({ opened: 1 })
    })

    it('stops when it is no longer the only sweep', async () => {
      const seeded = await seed({ flaky: true, flakedDaysAgo: 5 })
      const { id: second } = await prisma.testIdentity.create({
        data: {
          orgId: seeded.orgId,
          projectId: seeded.projectId,
          fingerprint: randomUUID(),
          filePath: 'e2e/second.spec.ts',
          suite: 'auth',
          title: 'logs out',
        },
      })
      await prisma.trackerIssue.createMany({
        data: [seeded.identityId, second].map((testIdentityId, index) => ({
          orgId: seeded.orgId,
          projectId: seeded.projectId,
          testIdentityId,
          externalId: String(index + 1),
          url: `https://example.test/issues/${index + 1}`,
          lastScore: 0.9,
        })),
      })
      await prisma.testHealthEvent.createMany({
        data: [seeded.identityId, second].map((testIdentityId) => ({
          orgId: seeded.orgId,
          projectId: seeded.projectId,
          testIdentityId,
          kind: 'stabilized',
          createdAt: daysAgo(1),
        })),
      })
      await prisma.flakyScore.updateMany({
        where: { projectId: seeded.projectId },
        data: { quarantineCandidate: false },
      })
      await prisma.projectPolicy.update({
        where: { projectId: seeded.projectId },
        data: { trackerRecoveryDays: 1 },
      })
      const { provider, log } = fakeProvider()
      const cutOff: TrackerProvider = {
        ...provider,
        close: async (externalId, comment) => {
          await otherWorker.$queryRaw`
            SELECT pg_terminate_backend(pid) FROM pg_locks
            WHERE locktype = 'advisory'
              AND ((classid::bigint << 32) | objid::bigint)
                = hashtextextended(${`tracker-sweep:${seeded.projectId}`}, 0)
          `
          await provider.close(externalId, comment)
        },
      }

      await expect(
        syncProjectTracker(prisma, seeded.projectId, { provider: cutOff, env: ENV, now: NOW }),
      ).rejects.toThrow()

      expect(log.closed).toHaveLength(1)
      expect(
        await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW }),
      ).toMatchObject({ closed: 1 })
      expect([...log.closed].sort()).toEqual(['1', '2'])
    })

    it('starts nothing after its time is up, and leaves the rest to the next sweep', async () => {
      const { projectId } = await seed({ flaky: true, flakedDaysAgo: 5 })
      const { provider, log } = fakeProvider()

      await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW, lastStartMs: 0 })
      expect(log.created).toEqual([])

      await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })
      expect(log.created).toHaveLength(1)
    })
  })

  describe('when a worker stops between filing an issue and recording it', () => {
    const fileWithoutRecording = async (projectId: string) => {
      const { provider, log } = fakeProvider()
      const stopped: TrackerProvider = {
        ...provider,
        create: async (input) => {
          await provider.create(input)
          throw new Error('the worker stopped here')
        },
      }
      await syncProjectTracker(prisma, projectId, { provider: stopped, env: ENV, now: NOW })
      expect(log.created).toHaveLength(1)
      return { provider, log }
    }

    it('goes on with that issue instead of filing a second one', async () => {
      const { projectId, identityId } = await seed({ flaky: true, flakedDaysAgo: 5 })
      const { provider, log } = await fileWithoutRecording(projectId)
      await prisma.flakyScore.update({
        where: { testIdentityId: identityId },
        data: { score: 0.71 },
      })

      const result = await syncProjectTracker(prisma, projectId, { provider, env: ENV, now: NOW })

      expect(result).toMatchObject({ opened: 1, failed: 0 })
      expect(log.created).toHaveLength(1)
      expect(log.lookups.at(-1)).toEqual({ since: daysAgo(5), label: 'flaky-test' })
      expect(log.updated).toEqual([
        { externalId: log.filed[0]?.externalId, body: expect.stringContaining('**0.71**') },
      ])
      expect(
        await prisma.trackerIssue.findUniqueOrThrow({ where: { testIdentityId: identityId } }),
      ).toMatchObject({ externalId: log.filed[0]?.externalId, state: 'open', lastScore: 0.71 })
    })

    it('files nothing while it cannot tell whether there is one', async () => {
      const { projectId } = await seed({ flaky: true, flakedDaysAgo: 5 })
      const { provider, log } = await fileWithoutRecording(projectId)
      const unreadable: TrackerProvider = {
        ...provider,
        filedSince: async () => {
          throw new Error('502 from the tracker')
        },
      }

      const result = await syncProjectTracker(prisma, projectId, {
        provider: unreadable,
        env: ENV,
        now: NOW,
      })

      expect(result).toMatchObject({ opened: 0, failed: 1 })
      expect(log.created).toHaveLength(1)
    })

    it('does not take an issue that is recorded for another test', async () => {
      const seeded = await seed({ flaky: true, flakedDaysAgo: 5 })
      const { provider, log } = await fileWithoutRecording(seeded.projectId)
      const { id: other } = await prisma.testIdentity.create({
        data: {
          orgId: seeded.orgId,
          projectId: seeded.projectId,
          fingerprint: randomUUID(),
          filePath: 'e2e/other.spec.ts',
          suite: 'auth',
          title: 'signs in',
        },
      })
      await prisma.trackerIssue.create({
        data: {
          orgId: seeded.orgId,
          projectId: seeded.projectId,
          testIdentityId: other,
          externalId: log.filed[0]!.externalId,
          url: log.filed[0]!.url,
        },
      })

      await syncProjectTracker(prisma, seeded.projectId, { provider, env: ENV, now: NOW })

      expect(log.created).toHaveLength(2)
    })

    it('asks the tracker once for all the issues of a sweep, and only when it files one', async () => {
      const { provider, log } = fakeProvider()
      const quiet = await seed({ flaky: false })
      await syncProjectTracker(prisma, quiet.projectId, { provider, env: ENV, now: NOW })
      expect(log.lookups).toEqual([])

      const seeded = await seed({ flaky: true, flakedDaysAgo: 5 })
      const { id: longer } = await prisma.testIdentity.create({
        data: {
          orgId: seeded.orgId,
          projectId: seeded.projectId,
          fingerprint: randomUUID(),
          filePath: 'e2e/longer.spec.ts',
          suite: 'auth',
          title: 'has been flaky for longer',
        },
      })
      const score = await prisma.flakyScore.findUniqueOrThrow({
        where: { testIdentityId: seeded.identityId },
      })
      await prisma.flakyScore.create({
        data: { ...score, reasonCodes: [], testIdentityId: longer, score: 0.8 },
      })
      await prisma.testHealthEvent.create({
        data: {
          orgId: seeded.orgId,
          projectId: seeded.projectId,
          testIdentityId: longer,
          kind: 'flaked',
          createdAt: daysAgo(20),
        },
      })

      const result = await syncProjectTracker(prisma, seeded.projectId, {
        provider,
        env: ENV,
        now: NOW,
      })

      expect(result).toMatchObject({ opened: 2 })
      expect(log.lookups).toEqual([{ since: daysAgo(20), label: 'flaky-test' }])
    })
  })

  it('goes on with the other projects when one cannot be swept', async () => {
    await prisma.projectPolicy.updateMany({ data: { trackerEnabled: false } })
    const broken = await seed({ flaky: true, flakedDaysAgo: 5 })
    const fine = await seed({ flaky: true, flakedDaysAgo: 5 })
    const pointAt = ({ projectId }: Seeded, repository: string) =>
      prisma.project.update({ where: { id: projectId }, data: { repository } })
    await pointAt(broken, 'not a repository')
    await pointAt(fine, 'gitlab:acme/web')
    const gitlab = createServer((request, response) => {
      response.setHeader('content-type', 'application/json')
      response.end(
        request.method === 'GET' ? '[]' : '{"iid":7,"web_url":"https://example.test/issues/7"}',
      )
    })
    await new Promise<void>((resolve) => {
      gitlab.listen(0, '127.0.0.1', resolve)
    })
    const { port } = gitlab.address() as AddressInfo

    try {
      const result = await syncAllTrackers(prisma, {
        env: { ...ENV, FLAKEMETRY_TRACKER_GITLAB_URL: `http://127.0.0.1:${port}` },
        now: NOW,
      })

      expect(result).toMatchObject({ opened: 1, failed: 1 })
      expect(
        await prisma.trackerIssue.findUniqueOrThrow({
          where: { testIdentityId: fine.identityId },
        }),
      ).toMatchObject({ provider: 'gitlab', externalId: '7' })
    } finally {
      gitlab.close()
    }
  })

  describe('when two tests are merged', () => {
    const TARGET_ISSUE = '11'
    const SOURCE_ISSUE = '22'
    type State = 'open' | 'closed' | null

    const seedPair = async (states: { target: State; source: State }) => {
      const { orgId, projectId, identityId: target } = await seed({ flaky: true, flakedDaysAgo: 5 })
      const tenant = { orgId, projectId }
      const { id: source } = await prisma.testIdentity.create({
        data: {
          ...tenant,
          fingerprint: randomUUID(),
          filePath: 'e2e/sign-in.spec.ts',
          suite: 'auth',
          title: 'signs in',
        },
      })
      const issue = (testIdentityId: string, externalId: string, state: State) =>
        state
          ? prisma.trackerIssue.create({
              data: {
                ...tenant,
                testIdentityId,
                externalId,
                url: `https://github.com/acme/web/issues/${externalId}`,
                state,
                lastScore: 0.8,
              },
            })
          : null
      await issue(target, TARGET_ISSUE, states.target)
      await issue(source, SOURCE_ISSUE, states.source)
      return { ...tenant, target, source }
    }
    type Pair = Awaited<ReturnType<typeof seedPair>>

    const merge = async ({ orgId, projectId, target, source }: Pair) => {
      const outcome = await mergeIdentities(prisma, {
        orgId,
        projectId,
        targetIdentityId: target,
        sourceIdentityId: source,
      })
      expect(outcome.status).toBe('merged')
    }

    const undo = async ({ orgId, projectId, target }: Pair): Promise<string> => {
      const outcome = await unmergeIdentity(prisma, {
        orgId,
        projectId,
        targetIdentityId: target,
      })
      if (outcome.status !== 'unmerged') throw new Error(outcome.reason)
      return outcome.restoredIdentityId
    }

    const isFlaky = (testIdentityId: string) =>
      prisma.flakyScore.update({
        where: { testIdentityId },
        data: { quarantineCandidate: true, score: 0.8 },
      })

    const sync = (pair: Pair, provider: TrackerProvider, maxActions?: number) =>
      syncProjectTracker(prisma, pair.projectId, { provider, env: ENV, now: NOW, maxActions })

    const issueOf = (testIdentityId: string) =>
      prisma.trackerIssue.findUnique({
        where: { testIdentityId },
        select: { externalId: true, state: true, supersededById: true },
      })

    it('closes the second open issue once, and says where it continues', async () => {
      const pair = await seedPair({ target: 'open', source: 'open' })
      await merge(pair)
      const { provider, log } = fakeProvider()

      const result = await sync(pair, provider)
      await sync(pair, provider)

      expect(result).toMatchObject({ closed: 1, failed: 0 })
      expect(log.closed).toEqual([SOURCE_ISSUE])
      expect(log.closingComments[0]).toContain('https://github.com/acme/web/issues/11')
      expect(await issueOf(pair.target)).toMatchObject({ externalId: TARGET_ISSUE, state: 'open' })
    })

    it('tries again at the next sync when closing fails, and within the limit of one sync', async () => {
      const pair = await seedPair({ target: 'open', source: 'open' })
      await merge(pair)
      await isFlaky(pair.target)
      await prisma.trackerIssue.updateMany({
        where: { testIdentityId: pair.target },
        data: { lastScore: 0.1 },
      })
      const { provider, log } = fakeProvider()
      const failing: TrackerProvider = {
        ...provider,
        close: async () => {
          throw new Error('502 from the tracker')
        },
      }

      expect(await sync(pair, failing, 1)).toMatchObject({ failed: 1, closed: 0, updated: 0 })
      expect(await sync(pair, provider, 1)).toMatchObject({ failed: 0, closed: 1, updated: 0 })
      expect(await sync(pair, provider, 1)).toMatchObject({ failed: 0, closed: 0, updated: 1 })
      expect(log.closed).toEqual([SOURCE_ISSUE])
    })

    it('waits while the tracker is off', async () => {
      const pair = await seedPair({ target: 'open', source: 'open' })
      await merge(pair)
      const { provider, log } = fakeProvider()
      const setTracker = (trackerEnabled: boolean) =>
        prisma.projectPolicy.update({
          where: { projectId: pair.projectId },
          data: { trackerEnabled },
        })

      await setTracker(false)
      await sync(pair, provider)
      expect(log.closed).toEqual([])

      await setTracker(true)
      await sync(pair, provider)
      expect(log.closed).toEqual([SOURCE_ISSUE])
    })

    it('leaves an issue of another provider alone', async () => {
      const pair = await seedPair({ target: 'open', source: 'open' })
      await merge(pair)
      const { provider, log } = fakeProvider()

      await sync(pair, { ...provider, name: 'gitlab' })

      expect(log.closed).toEqual([])
    })

    it('goes on with the only issue, and brings its text up to date', async () => {
      const pair = await seedPair({ target: null, source: 'open' })
      await merge(pair)
      await isFlaky(pair.target)
      const { provider, log } = fakeProvider()

      const result = await sync(pair, provider)

      expect(result).toMatchObject({ opened: 0, updated: 1, closed: 0 })
      expect(log.updated[0]).toMatchObject({
        externalId: SOURCE_ISSUE,
        body: expect.stringContaining('**`logs in`** in `e2e/login.spec.ts`'),
      })
    })

    it('goes on with the open issue when the one of the remaining test is closed', async () => {
      const pair = await seedPair({ target: 'closed', source: 'open' })
      await merge(pair)
      const { provider, log } = fakeProvider()

      await sync(pair, provider)

      expect(await issueOf(pair.target)).toMatchObject({ externalId: SOURCE_ISSUE, state: 'open' })
      expect(log).toMatchObject({ closed: [], reopened: [] })

      const restored = await undo(pair)

      expect(await issueOf(pair.target)).toEqual({
        externalId: TARGET_ISSUE,
        state: 'closed',
        supersededById: null,
      })
      expect(await issueOf(restored)).toMatchObject({ externalId: SOURCE_ISSUE, state: 'open' })
    })

    it('keeps the issue of the remaining test when both are closed', async () => {
      const pair = await seedPair({ target: 'closed', source: 'closed' })
      await merge(pair)
      const { provider, log } = fakeProvider()

      await sync(pair, provider)

      expect(await issueOf(pair.target)).toMatchObject({ externalId: TARGET_ISSUE })
      expect(log.closed).toEqual([])
    })

    it('closes nothing when the merge is undone before the next sync', async () => {
      const pair = await seedPair({ target: 'open', source: 'open' })
      await merge(pair)
      const restored = await undo(pair)
      const { provider, log } = fakeProvider()

      await sync(pair, provider)

      expect(log.closed).toEqual([])
      expect(await issueOf(restored)).toEqual({
        externalId: SOURCE_ISSUE,
        state: 'open',
        supersededById: null,
      })
      expect(await issueOf(pair.target)).toMatchObject({ externalId: TARGET_ISSUE, state: 'open' })
    })

    it('reopens the issue it closed when the merge is undone and the test is still flaky', async () => {
      const pair = await seedPair({ target: 'open', source: 'open' })
      await prisma.testHealthEvent.create({
        data: {
          orgId: pair.orgId,
          projectId: pair.projectId,
          testIdentityId: pair.source,
          kind: 'flaked',
          createdAt: daysAgo(5),
        },
      })
      await merge(pair)
      const { provider, log } = fakeProvider()
      await sync(pair, provider)

      const restored = await undo(pair)
      await isFlaky(restored)
      await sync(pair, provider)

      expect(log.reopened).toEqual([SOURCE_ISSUE])
      expect(log.created).toEqual([])
    })

    it('keeps an issue that was opened for the merged test with that test', async () => {
      const pair = await seedPair({ target: null, source: null })
      await merge(pair)
      await isFlaky(pair.target)
      const { provider } = fakeProvider()
      expect(await sync(pair, provider)).toMatchObject({ opened: 1 })

      const restored = await undo(pair)

      expect(await issueOf(pair.target)).toMatchObject({ state: 'open' })
      expect(await issueOf(restored)).toBeNull()
    })
  })
})
