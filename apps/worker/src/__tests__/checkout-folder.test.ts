import { randomUUID } from 'node:crypto'

import { type LlmProvider, scrubText } from '@flakemetry/ai'
import { computeErrorSignature } from '@flakemetry/core'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { type FailureRecord, processFailures } from '../rca'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const NOW = new Date('2026-12-18T12:00:00.000Z')
const MESSAGE = 'expected undefined to be defined'
const FILE = 'tests/cart.test.ts'
const stackIn = (root: string): string =>
  [
    `AssertionError: ${MESSAGE}`,
    `    at total (${root}/src/cart.ts:12:9)`,
    `    at ${root}/${FILE}:8:3`,
  ].join('\n')

const GITHUB = stackIn('/home/runner/work/shop/shop')
const GITLAB = stackIn('/builds/acme/shop')
const WINDOWS = stackIn('D:/a/shop/shop').replaceAll('/', '\\')

const provider = () =>
  ({
    name: 'fake',
    model: 'fake-model',
    complete: vi.fn(async () => ({
      text: '{"summary":"s","likelyCause":"c","suggestedAction":"a","confidence":0.6}',
      inputTokens: 90,
      outputTokens: 10,
    })),
  }) satisfies LlmProvider

describe.skipIf(!hasDb)('one failure in several checkout folders', () => {
  beforeEach(async () => {
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const seed = async () => {
    const slug = `acme-${randomUUID()}`
    const org = await prisma.org.create({ data: { name: 'Acme', slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: 'Shop', slug } })
    return { orgId: org.id, projectId: project.id }
  }
  type Tenant = Awaited<ReturnType<typeof seed>>

  const failed = async (tenant: Tenant, errorStack: string): Promise<FailureRecord> => {
    const test = { filePath: FILE, suite: 'cart', title: 'adds up' }
    const run = await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: randomUUID(),
        commitSha: 'abc1234',
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'push',
        status: 'failed',
        startedAt: NOW,
      },
    })
    const identity = await prisma.testIdentity.upsert({
      where: { projectId_fingerprint: { projectId: tenant.projectId, fingerprint: 'adds up' } },
      create: { ...tenant, ...test, fingerprint: 'adds up' },
      update: {},
    })
    const { id: executionId } = await prisma.testExecution.create({
      data: {
        ...tenant,
        runId: run.id,
        testIdentityId: identity.id,
        attempt: 1,
        status: 'fail',
        durationMs: 10,
        errorMessage: MESSAGE,
        startedAt: NOW,
      },
    })
    return { ...test, executionId, errorType: 'AssertionError', errorMessage: MESSAGE, errorStack }
  }

  const handle = (tenant: Tenant, llm: LlmProvider, failure: FailureRecord): Promise<void> =>
    processFailures(
      prisma,
      { ...tenant, now: NOW, provider: llm, aiEnabled: true, dailyTokenBudget: 1_000_000 },
      [failure],
    )

  const analyse = async (tenant: Tenant, llm: LlmProvider, ...stacks: string[]): Promise<void> => {
    for (const stack of stacks) await handle(tenant, llm, await failed(tenant, stack))
  }

  const signaturesOf = ({ projectId }: Tenant) =>
    prisma.errorSignature.findMany({
      where: { projectId },
      orderBy: { occurrenceCount: 'desc' },
      include: { rcaReports: true, executions: true },
    })

  const storeFormer = async (tenant: Tenant, stack: string, occurrenceCount: number) => {
    const { normalizedHash, stackTemplate } = computeErrorSignature(MESSAGE, scrubText(stack))
    const cluster = await prisma.errorCluster.create({
      data: { ...tenant, label: MESSAGE, knownIssueRef: 'SHOP-1' },
    })
    return prisma.errorSignature.create({
      data: {
        ...tenant,
        normalizedHash,
        stackTemplate,
        sampleMessage: MESSAGE,
        occurrenceCount,
        clusterId: cluster.id,
      },
    })
  }

  it('has one signature and is analysed once', async () => {
    const tenant = await seed()
    const llm = provider()

    await analyse(tenant, llm, GITHUB, GITLAB, WINDOWS)

    const signatures = await signaturesOf(tenant)
    expect(signatures).toHaveLength(1)
    expect(signatures[0]).toMatchObject({ occurrenceCount: 3 })
    expect(signatures[0]?.stackTemplate).toContain('at total (src/cart.ts:N:N)')
    expect(llm.complete).toHaveBeenCalledTimes(1)
  })

  it('keeps the count, the cluster and the analysis of a signature stored before', async () => {
    const tenant = await seed()
    const stored = await storeFormer(tenant, GITHUB, 41)
    const llm = provider()

    await analyse(tenant, llm, GITHUB, GITLAB)

    const signatures = await signaturesOf(tenant)
    expect(signatures).toHaveLength(1)
    expect(signatures[0]).toMatchObject({
      id: stored.id,
      clusterId: stored.clusterId,
      occurrenceCount: 43,
    })
    expect(signatures[0]?.normalizedHash).not.toBe(stored.normalizedHash)
    expect(signatures[0]?.tokens).not.toContain('redacted')
    expect(signatures[0]?.executions).toHaveLength(2)
    expect(llm.complete).not.toHaveBeenCalled()
  })

  it('leaves the second of two stored signatures as it is, with its history', async () => {
    const tenant = await seed()
    const first = await storeFormer(tenant, GITHUB, 41)
    const second = await storeFormer(tenant, GITLAB, 7)

    await analyse(tenant, provider(), GITHUB, GITLAB)

    expect(await signaturesOf(tenant)).toMatchObject([
      { id: first.id, occurrenceCount: 43 },
      { id: second.id, occurrenceCount: 7, normalizedHash: second.normalizedHash },
    ])
  })

  it('moves only one of two stored signatures when workers meet them at the same time', async () => {
    const tenant = await seed()
    await storeFormer(tenant, GITHUB, 41)
    await storeFormer(tenant, GITLAB, 7)

    const failures: FailureRecord[] = []
    for (const stack of [GITHUB, GITLAB, GITHUB, GITLAB]) {
      failures.push(await failed(tenant, stack))
    }

    await Promise.all(failures.map((failure) => handle(tenant, provider(), failure)))

    const signatures = await signaturesOf(tenant)
    expect(signatures).toHaveLength(2)
    expect(signatures.filter(({ executions }) => executions.length > 0)).toHaveLength(1)
    const total = signatures.reduce((sum, { occurrenceCount }) => sum + occurrenceCount, 0)
    expect(total).toBe(41 + 7 + 4)
  })
})
