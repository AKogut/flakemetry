import type { LlmProvider, LlmRequest, LlmResult } from '@flakemetry/ai'
import { KNOWN_ISSUE_MODEL } from '@flakemetry/contracts'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createEventBus, type DomainEventMap } from '../events'
import { type FailureRecord, processFailures } from '../rca'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOW = new Date('2026-07-27T12:00:00Z')

const RCA_JSON =
  '{"summary":"network flake","likelyCause":"slow upstream","suggestedAction":"add retry","confidence":0.6}'

const fakeProvider = (text = RCA_JSON, inputTokens = 80): LlmProvider => ({
  name: 'fake',
  model: 'fake-model',
  complete: vi.fn(async () => ({ text, inputTokens, outputTokens: 20 })),
})

const seed = async () => {
  const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: 'Web', slug: `web-${Date.now()}` },
  })
  const tenant = { orgId: org.id, projectId: project.id }
  const identity = await prisma.testIdentity.create({
    data: {
      ...tenant,
      fingerprint: `fp-${Date.now()}`,
      filePath: 'e2e/login.spec.ts',
      suite: 'auth',
      title: 'logs in',
    },
  })
  const run = await prisma.run.create({
    data: {
      ...tenant,
      idempotencyKey: `run-${Date.now()}`,
      commitSha: 'abc1234',
      branch: 'main',
      ciProvider: 'github_actions',
      trigger: 'push',
      status: 'failed',
      startedAt: NOW,
    },
  })
  const execution = await prisma.testExecution.create({
    data: {
      ...tenant,
      runId: run.id,
      testIdentityId: identity.id,
      attempt: 1,
      status: 'fail',
      durationMs: 1800,
      errorMessage: 'Timeout 30000ms exceeded for andrii@example.com',
      startedAt: NOW,
    },
  })
  return { ...tenant, executionId: execution.id }
}

const seedExecution = async (
  tenant: { orgId: string; projectId: string },
  errorMessage: string,
): Promise<string> => {
  const identity = await prisma.testIdentity.findFirstOrThrow({
    where: { projectId: tenant.projectId },
  })
  const run = await prisma.run.findFirstOrThrow({ where: { projectId: tenant.projectId } })
  const execution = await prisma.testExecution.create({
    data: {
      orgId: tenant.orgId,
      projectId: tenant.projectId,
      runId: run.id,
      testIdentityId: identity.id,
      attempt: 1,
      status: 'fail',
      durationMs: 1200,
      errorMessage,
      startedAt: NOW,
    },
    select: { id: true },
  })
  return execution.id
}

const failure = (
  executionId: string,
  message = 'Timeout 30000ms exceeded for andrii@example.com',
): FailureRecord => ({
  executionId,
  filePath: 'e2e/login.spec.ts',
  suite: 'auth',
  title: 'logs in',
  errorType: 'TimeoutError',
  errorMessage: message,
  errorStack: null,
})

describe.skipIf(!hasDb)('processFailures', () => {
  beforeEach(async () => {
    await prisma.rcaReport.deleteMany()
    await prisma.errorSignature.deleteMany()
    await prisma.testExecution.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.run.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('creates an error signature, links the execution, and scrubs the sample message', async () => {
    const ctx = await seed()
    await processFailures(prisma, { orgId: ctx.orgId, projectId: ctx.projectId, now: NOW }, [
      failure(ctx.executionId),
    ])

    const signature = await prisma.errorSignature.findFirstOrThrow({
      where: { projectId: ctx.projectId },
    })
    expect(signature.sampleMessage).toContain('[REDACTED_EMAIL]')
    expect(signature.sampleMessage).not.toContain('andrii@example.com')

    const execution = await prisma.testExecution.findUniqueOrThrow({
      where: { id: ctx.executionId },
    })
    expect(execution.errorSignatureId).toBe(signature.id)
  })

  it('generates a budget-gated RCA report for a new signature when AI is enabled', async () => {
    const ctx = await seed()
    const events = createEventBus()
    const seen: DomainEventMap['rca.created'][] = []
    events.on('rca.created', (payload) => seen.push(payload))

    await processFailures(
      prisma,
      {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        now: NOW,
        provider: fakeProvider(),
        aiEnabled: true,
        dailyTokenBudget: 200_000,
        events,
      },
      [failure(ctx.executionId)],
    )

    const report = await prisma.rcaReport.findFirstOrThrow({ where: { projectId: ctx.projectId } })
    expect(report.likelyCause).toBe('slow upstream')
    expect(report.tokenCost).toBe(100)
    expect(report.llmModel).toBe('fake-model')
    expect(seen).toHaveLength(1)
  })

  it('announces that the budget is spent rather than only counting it', async () => {
    const ctx = await seed()
    const events = createEventBus()
    const BUDGET = 5_000
    const announced: DomainEventMap['ai.budget.spent'][] = []
    events.on('ai.budget.spent', (payload) => announced.push(payload))

    // The first report spends the whole budget, so the second failure hits the ceiling.
    const provider = fakeProvider(RCA_JSON, BUDGET)
    await processFailures(
      prisma,
      {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        now: NOW,
        provider,
        aiEnabled: true,
        dailyTokenBudget: BUDGET,
        events,
      },
      [failure(ctx.executionId)],
    )
    await processFailures(
      prisma,
      {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        now: NOW,
        provider,
        aiEnabled: true,
        dailyTokenBudget: BUDGET,
        events,
      },
      [
        failure(
          await seedExecution(ctx, 'AssertionError: expected cart to contain 3 items'),
          'AssertionError: expected cart to contain 3 items',
        ),
      ],
    )

    // Without this the only trace is a metric counter, and a self-hosted instance whose
    // explanations stopped at noon has nothing to tell anyone why.
    expect(announced).toHaveLength(1)
    expect(announced[0]).toMatchObject({ projectId: ctx.projectId, budget: BUDGET })
  })

  it('does not call the model when AI is disabled', async () => {
    const ctx = await seed()
    const provider = fakeProvider()
    await processFailures(
      prisma,
      {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        now: NOW,
        provider,
        aiEnabled: false,
        dailyTokenBudget: 200_000,
      },
      [failure(ctx.executionId)],
    )
    expect(provider.complete).not.toHaveBeenCalled()
    expect(await prisma.rcaReport.count()).toBe(0)
    expect(await prisma.errorSignature.count()).toBe(1)
  })

  it('skips RCA once the daily token budget is already spent', async () => {
    const ctx = await seed()
    const priorSignature = await prisma.errorSignature.create({
      data: {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        normalizedHash: 'prior',
        sampleMessage: 'x',
        stackTemplate: '',
      },
    })
    await prisma.rcaReport.create({
      data: {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        executionId: ctx.executionId,
        signatureId: priorSignature.id,
        summary: 's',
        likelyCause: 'c',
        suggestedAction: 'a',
        confidence: 0.5,
        similarPast: [],
        llmModel: 'x',
        tokenCost: 200_000,
        createdAt: NOW,
      },
    })

    const other = await prisma.testExecution.create({
      data: {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        runId: (await prisma.run.findFirstOrThrow({ where: { projectId: ctx.projectId } })).id,
        testIdentityId: (
          await prisma.testIdentity.findFirstOrThrow({ where: { projectId: ctx.projectId } })
        ).id,
        attempt: 1,
        status: 'fail',
        durationMs: 500,
        errorMessage: 'Element not found in the DOM',
        startedAt: NOW,
      },
    })

    const provider = fakeProvider()
    await processFailures(
      prisma,
      {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        now: NOW,
        provider,
        aiEnabled: true,
        dailyTokenBudget: 200_000,
      },
      [failure(other.id, 'Element not found in the DOM')],
    )
    expect(provider.complete).not.toHaveBeenCalled()
    expect(await prisma.rcaReport.count()).toBe(1)
  })

  it('links prior root causes on the same test as similarPast', async () => {
    const ctx = await seed()
    const provider = fakeProvider()
    const aiCtx = {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      now: NOW,
      provider,
      aiEnabled: true,
      dailyTokenBudget: 200_000,
    }

    await processFailures(prisma, aiCtx, [failure(ctx.executionId)])

    const firstSignature = await prisma.errorSignature.findFirstOrThrow({
      where: { projectId: ctx.projectId },
    })

    const second = await prisma.testExecution.create({
      data: {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        runId: (await prisma.run.findFirstOrThrow({ where: { projectId: ctx.projectId } })).id,
        testIdentityId: (
          await prisma.testIdentity.findFirstOrThrow({ where: { projectId: ctx.projectId } })
        ).id,
        attempt: 1,
        status: 'fail',
        durationMs: 900,
        errorMessage: 'Element not found in the DOM',
        startedAt: NOW,
      },
    })

    await processFailures(prisma, aiCtx, [failure(second.id, 'Element not found in the DOM')])

    const secondReport = await prisma.rcaReport.findFirstOrThrow({
      where: { executionId: second.id },
    })
    const similar = secondReport.similarPast as {
      signatureId: string
      summary: string
      resolution: string | null
    }[]
    expect(similar).toHaveLength(1)
    expect(similar[0]?.signatureId).toBe(firstSignature.id)
    expect(similar[0]?.summary).toBe('network flake')
    expect(similar[0]?.resolution).toBe('add retry')
  })

  it('tells the model which run an analysed failure is from, and how the test did before', async () => {
    const ctx = await seed()
    const provider = fakeProvider()
    const aiCtx = {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      now: NOW,
      provider,
      aiEnabled: true,
      dailyTokenBudget: 200_000,
    }
    const { runId, testIdentityId } = await prisma.testExecution.findUniqueOrThrow({
      where: { id: ctx.executionId },
    })
    const executionIn = async (
      run: string,
      hours: number,
      status: 'pass' | 'flaky' | 'fail' | 'skip',
      attempt = 1,
    ) =>
      prisma.testExecution.create({
        data: {
          orgId: ctx.orgId,
          projectId: ctx.projectId,
          runId: run,
          testIdentityId,
          attempt,
          status,
          durationMs: 10,
          startedAt: new Date(NOW.getTime() + hours * 3_600_000),
        },
      })
    const runAt = async (hours: number) =>
      (
        await prisma.run.create({
          data: {
            orgId: ctx.orgId,
            projectId: ctx.projectId,
            idempotencyKey: `run-at-${hours}-${Date.now()}`,
            commitSha: 'abc1234',
            branch: 'main',
            ciProvider: 'github_actions',
            trigger: 'push',
            status: 'passed',
            startedAt: new Date(NOW.getTime() + hours * 3_600_000),
          },
        })
      ).id
    await executionIn(await runAt(-72), -72, 'fail')
    await executionIn(await runAt(-48), -48, 'pass')
    await executionIn(await runAt(-30), -30, 'skip')
    const retried = await runAt(-24)
    await executionIn(retried, -24, 'fail')
    await executionIn(retried, -23.9, 'flaky', 2)
    await executionIn(await runAt(24), 24, 'pass')
    const asked = () =>
      (provider.complete as ReturnType<typeof vi.fn>).mock.calls.map(
        ([request]) => (request as { prompt: string }).prompt,
      )

    await processFailures(prisma, aiCtx, [failure(ctx.executionId)])
    expect(asked()[0]).toContain(
      'Runs before this one (the last 3): passed 1, passed on a retry 1, failed 1. ' +
        'The latest of them passed on a retry.',
    )
    expect(asked()[0]).not.toMatch(/same run|other runs/)

    const neighbour = await executionIn(runId, 0, 'fail', 2)
    await processFailures(prisma, aiCtx, [failure(neighbour.id, 'Element not found in the DOM')])
    expect(asked()[1]).toContain('Other failures in the same run (1):')
    expect(asked()[1]).not.toContain('other runs of this project')

    const later = await executionIn(await runAt(72), 72, 'fail')
    await processFailures(prisma, aiCtx, [failure(later.id, 'expected 201 to be 500')])
    expect(asked()[2]).toContain('Failures in other runs of this project (2):')
    expect(asked()[2]).toContain('Failed 3 days before this one.')
    expect(asked()[2]).not.toContain('same run')

    const stored = await prisma.rcaReport.findUniqueOrThrow({ where: { executionId: later.id } })
    expect(Object.keys((stored.similarPast as object[])[0]!).sort()).toEqual([
      'resolution',
      'signatureId',
      'summary',
    ])
  })

  it('clusters near-duplicate signatures together and keeps unrelated ones apart', async () => {
    const ctx = await seed()
    const run = await prisma.run.findFirstOrThrow({ where: { projectId: ctx.projectId } })
    const identity = await prisma.testIdentity.findFirstOrThrow({
      where: { projectId: ctx.projectId },
    })
    const makeExecution = async (message: string) =>
      prisma.testExecution.create({
        data: {
          orgId: ctx.orgId,
          projectId: ctx.projectId,
          runId: run.id,
          testIdentityId: identity.id,
          attempt: 1,
          status: 'fail',
          durationMs: 500,
          errorMessage: message,
          startedAt: NOW,
        },
      })

    const loginMsg = 'Element #login is not visible in the viewport'
    const logoutMsg = 'Element #logout is not visible in the viewport'
    const httpMsg = 'Request failed with status code 500 Internal Server Error'
    const a = await makeExecution(loginMsg)
    const b = await makeExecution(logoutMsg)
    const c = await makeExecution(httpMsg)

    await processFailures(prisma, { orgId: ctx.orgId, projectId: ctx.projectId, now: NOW }, [
      failure(a.id, loginMsg),
      failure(b.id, logoutMsg),
      failure(c.id, httpMsg),
    ])

    const signatures = await prisma.errorSignature.findMany({
      where: { projectId: ctx.projectId },
      select: { sampleMessage: true, clusterId: true },
    })
    expect(signatures).toHaveLength(3)
    const clusterOf = (needle: string) =>
      signatures.find((row) => row.sampleMessage.includes(needle))?.clusterId

    expect(clusterOf('#login')).toBeTruthy()
    expect(clusterOf('#login')).toBe(clusterOf('#logout'))
    expect(clusterOf('status code')).not.toBe(clusterOf('#login'))
  })

  it('reads the words of an old signature again when its error comes back', async () => {
    const ctx = await seed()
    const tenant = { orgId: ctx.orgId, projectId: ctx.projectId }
    const known = 'Schaltfläche „Bezahlen“ für Überweisung nicht verfügbar'
    const similar = 'Schaltfläche „Zahlen“ für Überweisung nicht verfügbar'
    const cluster = await prisma.errorCluster.create({
      data: { ...tenant, label: known, firstSeenAt: NOW, lastSeenAt: NOW },
    })
    await processFailures(prisma, { ...tenant, now: NOW }, [
      failure(await seedExecution(ctx, known), known),
    ])
    const seen = { projectId: ctx.projectId, sampleMessage: known }
    await prisma.errorSignature.updateMany({
      where: seen,
      data: {
        clusterId: cluster.id,
        tokens: ['schaltfl', 'che', 'bezahlen', 'berweisung', 'nicht', 'verf', 'gbar'],
      },
    })

    await processFailures(prisma, { ...tenant, now: NOW }, [
      failure(await seedExecution(ctx, known), known),
      failure(await seedExecution(ctx, similar), similar),
    ])

    const signatures = await prisma.errorSignature.findMany({
      where: { projectId: ctx.projectId },
      select: { sampleMessage: true, clusterId: true, tokens: true },
    })
    expect(signatures).toHaveLength(2)
    expect(signatures.map(({ clusterId }) => clusterId)).toEqual([cluster.id, cluster.id])
    expect(signatures.find((row) => row.sampleMessage === known)?.tokens).toContain('überweisung')
  })

  it('stores one signature when two workers meet the same new error at once', async () => {
    const ctx = await seed()
    const message = 'connect ECONNREFUSED while loading the cart'
    const executionIds = [await seedExecution(ctx, message), await seedExecution(ctx, message)]
    const workers = [createPrismaClient(), createPrismaClient()]
    const waiting = async (): Promise<number> => {
      const [row] = await prisma.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'
      `
      return row!.count
    }

    const work = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE error_cluster IN SHARE MODE`
        const processed = Promise.allSettled(
          workers.map((worker, index) =>
            processFailures(worker, { orgId: ctx.orgId, projectId: ctx.projectId, now: NOW }, [
              failure(executionIds[index]!, message),
            ]),
          ),
        )
        await vi.waitFor(async () => expect(await waiting()).toBe(2), { timeout: 5_000 })
        return { processed }
      },
      { timeout: 10_000 },
    )
    const outcomes = await work.processed
    await Promise.all(workers.map((worker) => worker.$disconnect()))

    expect(outcomes.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled'])
    const signatures = await prisma.errorSignature.findMany({
      where: { projectId: ctx.projectId },
      select: { id: true, clusterId: true, occurrenceCount: true },
    })
    expect(signatures).toMatchObject([{ occurrenceCount: 2 }])
    const clusters = await prisma.errorCluster.findMany({ where: { projectId: ctx.projectId } })
    expect(clusters.map(({ id }) => id)).toEqual([signatures[0]!.clusterId])
    const executions = await prisma.testExecution.findMany({ where: { id: { in: executionIds } } })
    expect(executions.map(({ errorSignatureId }) => errorSignatureId)).toEqual([
      signatures[0]!.id,
      signatures[0]!.id,
    ])
  })

  it('dedupes a repeated signature and only reports it once', async () => {
    const ctx = await seed()
    const second = await prisma.testExecution.create({
      data: {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        runId: (await prisma.run.findFirstOrThrow({ where: { projectId: ctx.projectId } })).id,
        testIdentityId: (
          await prisma.testIdentity.findFirstOrThrow({ where: { projectId: ctx.projectId } })
        ).id,
        attempt: 1,
        status: 'fail',
        durationMs: 1200,
        errorMessage: 'Timeout 45000ms exceeded for bob@example.com',
        startedAt: NOW,
      },
    })
    const provider = fakeProvider()

    await processFailures(
      prisma,
      {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        now: NOW,
        provider,
        aiEnabled: true,
        dailyTokenBudget: 200_000,
      },
      [
        failure(ctx.executionId),
        failure(second.id, 'Timeout 45000ms exceeded for bob@example.com'),
      ],
    )

    expect(await prisma.errorSignature.count()).toBe(1)
    const signature = await prisma.errorSignature.findFirstOrThrow({
      where: { projectId: ctx.projectId },
    })
    expect(signature.occurrenceCount).toBe(2)
    expect(await prisma.rcaReport.count()).toBe(1)
    expect(provider.complete).toHaveBeenCalledTimes(1)
  })
})

describe.skipIf(!hasDb)('known-issue fast path', () => {
  beforeEach(async () => {
    await prisma.rcaReport.deleteMany()
    await prisma.errorSignature.deleteMany()
    await prisma.testExecution.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.run.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const markClusterKnown = async (projectId: string, ref: string) => {
    const cluster = await prisma.errorCluster.findFirstOrThrow({ where: { projectId } })
    await prisma.errorCluster.update({ where: { id: cluster.id }, data: { knownIssueRef: ref } })
    return cluster.id
  }

  it('explains a repeat failure from the known issue without calling the provider', async () => {
    const first = await seed()
    const provider = fakeProvider()
    const spy = vi.spyOn(provider, 'complete')

    await processFailures(
      prisma,
      {
        orgId: first.orgId,
        projectId: first.projectId,
        now: NOW,
        provider,
        aiEnabled: true,
        dailyTokenBudget: 10_000,
      },
      [failure(first.executionId)],
    )
    expect(spy).toHaveBeenCalledTimes(1)

    await markClusterKnown(first.projectId, 'JIRA-42')

    const second = await seedExecution(first, 'Timeout 30000ms exceeded for someone@example.com')
    await processFailures(
      prisma,
      {
        orgId: first.orgId,
        projectId: first.projectId,
        now: NOW,
        provider,
        aiEnabled: true,
        dailyTokenBudget: 10_000,
      },
      [failure(second, 'Timeout 30000ms exceeded for someone@example.com')],
    )

    // The provider must not be consulted a second time: the cluster already has an answer.
    expect(spy).toHaveBeenCalledTimes(1)

    const report = await prisma.rcaReport.findUniqueOrThrow({ where: { executionId: second } })
    expect(report.llmModel).toBe(KNOWN_ISSUE_MODEL)
    expect(report.tokenCost).toBe(0)
  })

  it('keeps on each report when the failure it was written for started', async () => {
    const first = await seed()
    const options = {
      orgId: first.orgId,
      projectId: first.projectId,
      now: new Date(NOW.getTime() + 60_000),
      provider: fakeProvider(),
      aiEnabled: true,
      dailyTokenBudget: 10_000,
    }
    await processFailures(prisma, options, [failure(first.executionId)])
    await markClusterKnown(first.projectId, 'JIRA-42')
    const second = await seedExecution(first, 'Timeout 30000ms exceeded for someone@example.com')
    await processFailures(prisma, options, [
      failure(second, 'Timeout 30000ms exceeded for someone@example.com'),
    ])

    const reports = await prisma.rcaReport.findMany({
      where: { projectId: first.projectId },
      orderBy: { llmModel: 'asc' },
      select: { llmModel: true, executionStartedAt: true },
    })

    expect(reports).toEqual([
      { llmModel: 'fake-model', executionStartedAt: NOW },
      { llmModel: KNOWN_ISSUE_MODEL, executionStartedAt: NOW },
    ])
  })

  it('labels a known failure even when no provider is configured at all', async () => {
    const ctx = await seed()
    await processFailures(prisma, { orgId: ctx.orgId, projectId: ctx.projectId, now: NOW }, [
      failure(ctx.executionId),
    ])
    await markClusterKnown(ctx.projectId, 'JIRA-7')

    const next = await seedExecution(ctx, 'Timeout 30000ms exceeded for other@example.com')
    await processFailures(prisma, { orgId: ctx.orgId, projectId: ctx.projectId, now: NOW }, [
      failure(next, 'Timeout 30000ms exceeded for other@example.com'),
    ])

    const report = await prisma.rcaReport.findUniqueOrThrow({ where: { executionId: next } })
    expect(report.summary).toContain('JIRA-7')
    expect(report.tokenCost).toBe(0)
  })

  it('still pays for analysis when the cluster is not a known issue', async () => {
    const ctx = await seed()
    const provider = fakeProvider()
    const spy = vi.spyOn(provider, 'complete')
    const options = {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      now: NOW,
      provider,
      aiEnabled: true,
      dailyTokenBudget: 10_000,
    }

    await processFailures(prisma, options, [failure(ctx.executionId)])
    const next = await seedExecution(ctx, 'Connection refused reaching payments upstream')
    await processFailures(prisma, options, [
      failure(next, 'Connection refused reaching payments upstream'),
    ])

    expect(spy).toHaveBeenCalledTimes(2)
  })
})

describe.skipIf(!hasDb)('grounding analysis in history', () => {
  beforeEach(async () => {
    await prisma.rcaReport.deleteMany()
    await prisma.errorSignature.deleteMany()
    await prisma.testExecution.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.run.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('shows the model what it already concluded about this test', async () => {
    const ctx = await seed()
    const provider = fakeProvider()
    const spy = vi.spyOn(provider, 'complete')
    const options = {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      now: NOW,
      provider,
      aiEnabled: true,
      dailyTokenBudget: 10_000,
    }

    await processFailures(prisma, options, [failure(ctx.executionId)])

    const second = await seedExecution(ctx, 'Connection refused reaching payments upstream')
    await processFailures(prisma, options, [
      failure(second, 'Connection refused reaching payments upstream'),
    ])

    // The second call must carry the first analysis. Retrieval was already stored on the
    // report before this, but it never reached the prompt — the "augmented" half of
    // retrieval-augmented was missing.
    const secondPrompt = spy.mock.calls[1]?.[0]?.prompt ?? ''
    expect(secondPrompt).toContain('Other failures in the same run')
    expect(secondPrompt).toContain('add retry')
  })

  it('sends no history for the very first failure it ever sees', async () => {
    const ctx = await seed()
    const provider = fakeProvider()
    const spy = vi.spyOn(provider, 'complete')

    await processFailures(
      prisma,
      {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        now: NOW,
        provider,
        aiEnabled: true,
        dailyTokenBudget: 10_000,
      },
      [failure(ctx.executionId)],
    )

    expect(spy.mock.calls[0]?.[0]?.prompt ?? '').not.toContain('Earlier failures')
  })
})

describe.skipIf(!hasDb)("analysing inside the job's lease", () => {
  beforeEach(async () => {
    await prisma.rcaReport.deleteMany()
    await prisma.errorSignature.deleteMany()
    await prisma.testExecution.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.run.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const neverAnswering = () => {
    const aborted: unknown[] = []
    const provider: LlmProvider = {
      name: 'slow',
      model: 'slow-model',
      complete: vi.fn(
        (request: LlmRequest) =>
          new Promise<LlmResult>((_resolve, reject) => {
            request.signal?.addEventListener('abort', () => {
              aborted.push(request.signal?.reason)
              reject(request.signal?.reason)
            })
          }),
      ),
    }
    return { provider, aborted }
  }

  it('cuts a slow analysis off at the deadline instead of waiting the provider out', async () => {
    const ctx = await seed()
    const { provider, aborted } = neverAnswering()
    const started = Date.now()

    await processFailures(
      prisma,
      {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        now: NOW,
        provider,
        aiEnabled: true,
        dailyTokenBudget: 10_000,
        deadline: new Date(started + 300),
      },
      [failure(ctx.executionId)],
    )

    expect(provider.complete).toHaveBeenCalledTimes(1)
    expect(String(aborted[0])).toContain('lease')
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(await prisma.errorSignature.count({ where: { projectId: ctx.projectId } })).toBe(1)
    expect(await prisma.rcaReport.count()).toBe(0)
  })

  it('starts no analysis once the deadline has passed, and still records the signature', async () => {
    const ctx = await seed()
    const { provider } = neverAnswering()

    await processFailures(
      prisma,
      {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        now: NOW,
        provider,
        aiEnabled: true,
        dailyTokenBudget: 10_000,
        deadline: new Date(Date.now() - 1),
      },
      [failure(ctx.executionId)],
    )

    expect(provider.complete).not.toHaveBeenCalled()
    expect(await prisma.errorSignature.count({ where: { projectId: ctx.projectId } })).toBe(1)
  })
})
