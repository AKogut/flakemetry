import { randomUUID } from 'node:crypto'

import { createPrismaClient, type TestStatus } from '@flakemetry/db'
import { afterAll, describe, expect, it } from 'vitest'

import { analysedExecutionIds, getExecutionRca, getRca } from '../rca'
import { getRun } from '../runs'
import { getTest } from '../tests'
import { getExecutionTrace } from '../trace'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOW = new Date('2026-10-05T12:00:00Z')
const HOUR = 3_600_000
const HISTORY = 60

const at = (hours: number): Date => new Date(NOW.getTime() + hours * HOUR)

const seedProject = async () => {
  const slug = `rca-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const tenant = { orgId: org.id, projectId: project.id }
  let runs = 0

  const test = async (title: string): Promise<string> => {
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: `fp-${title}-${slug}`,
        filePath: 'e2e/checkout.spec.ts',
        suite: 'checkout',
        title,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      },
    })
    return identity.id
  }

  const signature = async (hash: string): Promise<string> => {
    const created = await prisma.errorSignature.create({
      data: {
        ...tenant,
        normalizedHash: `${hash}-${slug}`,
        sampleMessage: hash,
        stackTemplate: '',
      },
    })
    return created.id
  }

  const execution = async (
    testIdentityId: string,
    signatureId: string | null,
    hours: number,
    status: TestStatus = 'fail',
  ): Promise<{ id: string; runId: string; startedAt: Date }> => {
    runs += 1
    const startedAt = at(hours)
    const run = await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: `run-${runs}-${slug}`,
        commitSha: 'abc1234',
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'push',
        status: 'failed',
        startedAt,
      },
    })
    const created = await prisma.testExecution.create({
      data: {
        ...tenant,
        runId: run.id,
        testIdentityId,
        errorSignatureId: signatureId,
        status,
        attempt: 1,
        durationMs: 100,
        startedAt,
        errorMessage: status === 'pass' ? null : 'Timeout 30000ms exceeded',
      },
    })
    return { id: created.id, runId: run.id, startedAt }
  }

  const report = async (
    executionId: string,
    signatureId: string,
    createdAt: Date,
    over: { llmModel?: string; tokenCost?: number; summary?: string } = {},
  ): Promise<string> => {
    const created = await prisma.rcaReport.create({
      data: {
        ...tenant,
        executionId,
        signatureId,
        summary: over.summary ?? 'The cart total is read before the price service answers',
        likelyCause: 'A race between the cart and the price service',
        suggestedAction: 'Wait for the price response before reading the total',
        confidence: 0.7,
        similarPast: [],
        llmModel: over.llmModel ?? 'claude-test',
        tokenCost: over.tokenCost ?? 120,
        createdAt,
      },
    })
    return created.id
  }

  return { projectId: project.id, test, signature, execution, report }
}

describe.skipIf(!hasDb)('root-cause analysis by error signature', () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('shows a repeat failure the analysis written for its first occurrence', async () => {
    const project = await seedProject()
    const test = await project.test('adds an item to the cart')
    const timeout = await project.signature('cart-timeout')
    const first = await project.execution(test, timeout, 0)
    const repeat = await project.execution(test, timeout, 24)
    const reportId = await project.report(first.id, timeout, at(0))

    const shown = await getExecutionRca(prisma, project.projectId, repeat.id, HISTORY)

    expect(shown?.report.id).toBe(reportId)
    expect(shown?.report.executionId).toBe(first.id)
    expect(shown?.writtenFor).toEqual({
      executionId: first.id,
      testIdentityId: test,
      testTitle: 'adds an item to the cart',
      startedAt: first.startedAt,
      reachable: true,
    })
    expect((await getRca(prisma, project.projectId, repeat.id))?.id).toBe(reportId)

    const own = await getExecutionRca(prisma, project.projectId, first.id, HISTORY)
    expect(own?.report.id).toBe(reportId)
    expect(own?.writtenFor).toBeNull()
  })

  it('says there is an analysis wherever a repeat failure lists one', async () => {
    const project = await seedProject()
    const test = await project.test('applies a discount code')
    const timeout = await project.signature('discount-timeout')
    const first = await project.execution(test, timeout, 0)
    const repeat = await project.execution(test, timeout, 24)
    await project.report(first.id, timeout, at(0))

    const history = (await getTest(prisma, project.projectId, test, HISTORY))?.history ?? []
    const trace = await getExecutionTrace(prisma, project.projectId, repeat.id)
    const run = await getRun(prisma, project.projectId, repeat.runId)

    expect(history.map((point) => [point.executionId, point.hasRca])).toEqual([
      [first.id, true],
      [repeat.id, true],
    ])
    expect(trace?.hasRca).toBe(true)
    expect(run?.executions.map((execution) => execution.hasRca)).toEqual([true])
  })

  it('shows no analysis for a failure whose signature was never analysed', async () => {
    const project = await seedProject()
    const test = await project.test('pays with a saved card')
    const analysed = await project.signature('card-declined')
    const fresh = await project.signature('card-timeout')
    const other = await project.execution(test, analysed, 0)
    await project.report(other.id, analysed, at(0))
    const unanalysed = await project.execution(test, fresh, 24)
    const unsigned = await project.execution(test, null, 48)

    expect(await getExecutionRca(prisma, project.projectId, unanalysed.id, HISTORY)).toBeNull()
    expect(await getRca(prisma, project.projectId, unanalysed.id)).toBeNull()
    expect(await getExecutionRca(prisma, project.projectId, unsigned.id, HISTORY)).toBeNull()

    const history = (await getTest(prisma, project.projectId, test, HISTORY))?.history ?? []
    expect(history.map((point) => [point.executionId, point.hasRca])).toEqual([
      [other.id, true],
      [unanalysed.id, false],
      [unsigned.id, false],
    ])
    expect((await getExecutionTrace(prisma, project.projectId, unanalysed.id))?.hasRca).toBe(false)
  })

  it('keeps the report written for an execution and otherwise takes the newest one', async () => {
    const project = await seedProject()
    const test = await project.test('checks out as a guest')
    const timeout = await project.signature('guest-timeout')
    const first = await project.execution(test, timeout, 0)
    const repeat = await project.execution(test, timeout, 24)
    const labelled = await project.execution(test, timeout, 48)
    const analysis = await project.report(first.id, timeout, at(0))
    const knownIssue = await project.report(labelled.id, timeout, at(48), {
      llmModel: 'known-issue',
      tokenCost: 0,
      summary: 'Known issue JIRA-42',
    })

    const onFirst = await getExecutionRca(prisma, project.projectId, first.id, HISTORY)
    const onLabelled = await getExecutionRca(prisma, project.projectId, labelled.id, HISTORY)
    const onRepeat = await getExecutionRca(prisma, project.projectId, repeat.id, HISTORY)

    expect(onFirst?.report.id).toBe(analysis)
    expect(onFirst?.writtenFor).toBeNull()
    expect(onLabelled?.report).toMatchObject({
      id: knownIssue,
      llmModel: 'known-issue',
      tokenCost: 0,
      summary: 'Known issue JIRA-42',
    })
    expect(onLabelled?.writtenFor).toBeNull()
    expect(onRepeat?.report.id).toBe(knownIssue)
    expect(onRepeat?.writtenFor?.executionId).toBe(labelled.id)
  })

  it('names the other test when the signature was first analysed there', async () => {
    const project = await seedProject()
    const login = await project.test('logs in')
    const checkout = await project.test('checks out')
    const outage = await project.signature('api-503')
    const first = await project.execution(login, outage, 0)
    const later = await project.execution(checkout, outage, 6)
    const reportId = await project.report(first.id, outage, at(0))

    const shown = await getExecutionRca(prisma, project.projectId, later.id, HISTORY)

    expect(shown?.report.id).toBe(reportId)
    expect(shown?.writtenFor).toMatchObject({
      executionId: first.id,
      testIdentityId: login,
      testTitle: 'logs in',
      reachable: true,
    })
  })

  it('links the occurrence only when its test page can select it', async () => {
    const project = await seedProject()
    const test = await project.test('removes an item')
    const timeout = await project.signature('remove-timeout')
    const first = await project.execution(test, timeout, 0)
    await project.report(first.id, timeout, at(0))
    await project.execution(test, timeout, 24)
    const latest = await project.execution(test, timeout, 48)

    for (const limit of [1, 2, 3, HISTORY]) {
      const shown = await getExecutionRca(prisma, project.projectId, latest.id, limit)
      const history = (await getTest(prisma, project.projectId, test, limit))?.history ?? []
      const selectable = history.some(
        (point) => point.executionId === first.id && point.status === 'fail',
      )

      expect(shown?.writtenFor?.reachable, `history of ${limit}`).toBe(selectable)
    }
    expect(
      (await getExecutionRca(prisma, project.projectId, latest.id, 2))?.writtenFor,
    ).toMatchObject({ executionId: first.id, reachable: false })
  })

  it('does not link an occurrence the test page never selects', async () => {
    const project = await seedProject()
    const test = await project.test('updates the address')
    const timeout = await project.signature('address-timeout')
    const flaky = await project.execution(test, timeout, 0, 'flaky')
    await project.report(flaky.id, timeout, at(0))
    const failed = await project.execution(test, timeout, 24)

    const shown = await getExecutionRca(prisma, project.projectId, failed.id, HISTORY)

    expect(shown?.writtenFor).toMatchObject({ executionId: flaky.id, reachable: false })
  })

  it('counts an execution as analysed through its signature, inside its project only', async () => {
    const project = await seedProject()
    const test = await project.test('saves a wishlist')
    const timeout = await project.signature('wishlist-timeout')
    const first = await project.execution(test, timeout, 0)
    await project.report(first.id, timeout, at(0))

    const analysed = await analysedExecutionIds(prisma, project.projectId, [
      { id: 'own', errorSignatureId: null, rcaReport: { id: 'r' } },
      { id: 'repeat', errorSignatureId: timeout, rcaReport: null },
      { id: 'unsigned', errorSignatureId: null, rcaReport: null },
    ])
    const elsewhere = await seedProject()
    const fromElsewhere = await analysedExecutionIds(prisma, elsewhere.projectId, [
      { id: 'repeat', errorSignatureId: timeout, rcaReport: null },
    ])

    expect([...analysed].sort()).toEqual(['own', 'repeat'])
    expect([...fromElsewhere]).toEqual([])
  })
})
