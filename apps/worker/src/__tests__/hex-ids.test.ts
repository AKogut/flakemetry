import { randomUUID } from 'node:crypto'

import type { LlmProvider } from '@flakemetry/ai'
import { computeErrorSignature } from '@flakemetry/core'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { processFailures } from '../rca'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOW = new Date('2026-12-21T12:00:00.000Z')
const TEST = { filePath: 'com/app/CartTest', suite: 'CartTest', title: 'pays' }

const failure = (id: string) => ({
  message: `expected:<com.app.User@${id}> but was:<null>`,
  stack: `AssertionError: expected:<com.app.User@${id}>\n    at com.app.CartTest.pays(CartTest.java:12)`,
})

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

describe.skipIf(!hasDb)('one failure whose message holds a new id each time', () => {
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
    const tenant = { orgId: org.id, projectId: project.id }
    const identity = await prisma.testIdentity.create({
      data: { ...tenant, ...TEST, fingerprint: 'pays' },
    })
    return { tenant, testIdentityId: identity.id }
  }

  const failWith = async (
    { tenant, testIdentityId }: Awaited<ReturnType<typeof seed>>,
    llm: LlmProvider,
    id: string,
  ): Promise<void> => {
    const { message, stack } = failure(id)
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
    const { id: executionId } = await prisma.testExecution.create({
      data: {
        ...tenant,
        runId: run.id,
        testIdentityId,
        attempt: 1,
        status: 'fail',
        durationMs: 10,
        errorMessage: message,
        startedAt: NOW,
      },
    })
    await processFailures(
      prisma,
      { ...tenant, now: NOW, provider: llm, aiEnabled: true, dailyTokenBudget: 1_000_000 },
      [
        {
          ...TEST,
          executionId,
          errorType: 'AssertionError',
          errorMessage: message,
          errorStack: stack,
        },
      ],
    )
  }

  it('is one error group and is analysed once', async () => {
    const seeded = await seed()
    const llm = provider()

    for (const id of ['1a2b3c4', '5e9f23b4', '61664211']) await failWith(seeded, llm, id)

    expect(await prisma.errorSignature.findMany()).toMatchObject([{ occurrenceCount: 3 }])
    expect(llm.complete).toHaveBeenCalledTimes(1)
  })

  it('goes on in the group an earlier release made for it', async () => {
    const seeded = await seed()
    const llm = provider()
    const { message, stack } = failure('1a2b3c4')
    const { formerHashes, stackTemplate } = computeErrorSignature(message, stack)
    const cluster = await prisma.errorCluster.create({
      data: { ...seeded.tenant, label: message, knownIssueRef: 'SHOP-1' },
    })
    const stored = await prisma.errorSignature.create({
      data: {
        ...seeded.tenant,
        normalizedHash: formerHashes.at(-1)!,
        stackTemplate,
        sampleMessage: message,
        occurrenceCount: 41,
        clusterId: cluster.id,
      },
    })

    await failWith(seeded, llm, '1a2b3c4')
    await failWith(seeded, llm, '5e9f23b4')

    expect(await prisma.errorSignature.findMany()).toMatchObject([
      { id: stored.id, clusterId: cluster.id, occurrenceCount: 43 },
    ])
    expect(llm.complete).not.toHaveBeenCalled()
  })
})
