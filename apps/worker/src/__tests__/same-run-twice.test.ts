import { randomUUID } from 'node:crypto'

import type { IngestRunBatch } from '@flakemetry/contracts'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import { processJob } from '../processor'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const STARTED_AT = new Date('2026-07-16T10:00:00Z')
const TESTS = 40
const CAUSES = ['Timeout waiting for the cart', 'Database refused the order']

const batch = (): IngestRunBatch => ({
  contractVersion: '0.1.0',
  idempotencyKey: 'run-same-0001',
  resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
  run: { status: 'failed', startedAt: STARTED_AT },
  executions: Array.from({ length: TESTS }, (_, index) => ({
    filePath: 'e2e/orders.spec.ts',
    suite: 'orders',
    title: `order ${index}`,
    status: 'fail',
    attempt: 1,
    startedAt: STARTED_AT,
    durationMs: 100,
    error: { message: CAUSES[index % CAUSES.length]! },
  })),
})

describe.skipIf(!hasDb)('one run that several workers process at the same time', () => {
  let ctx = { orgId: '', projectId: '', now: new Date('2026-07-16T12:00:00Z') }

  beforeEach(async () => {
    const slug = `same-run-${randomUUID().slice(0, 8)}`
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
    ctx = { ...ctx, orgId: org.id, projectId: project.id }
  })

  afterEach(async () => {
    await prisma.org.deleteMany({ where: { id: ctx.orgId } })
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const counted = async () => {
    const { projectId } = ctx
    const [days, suites, signatures, runs, executions] = await Promise.all([
      prisma.dailyTestStats.aggregate({ where: { projectId }, _sum: { total: true } }),
      prisma.suiteDaily.aggregate({ where: { projectId }, _sum: { total: true } }),
      prisma.errorSignature.findMany({ where: { projectId } }),
      prisma.run.count({ where: { projectId } }),
      prisma.testExecution.count({ where: { projectId, errorSignatureId: { not: null } } }),
    ])
    return {
      runs,
      executions,
      days: days._sum.total,
      suites: suites._sum.total,
      occurrences: signatures.map(({ occurrenceCount }) => occurrenceCount),
    }
  }

  const once = {
    runs: 1,
    executions: TESTS,
    days: TESTS,
    suites: TESTS,
    occurrences: CAUSES.map(() => TESTS / CAUSES.length),
  }

  it('is counted once in the daily figures and in the errors', async () => {
    await Promise.all([1, 2, 3].map(() => processJob(prisma, batch(), ctx)))
    expect(await counted()).toEqual(once)
  })

  it('is counted once when it is processed again', async () => {
    await processJob(prisma, batch(), ctx)
    await processJob(prisma, batch(), ctx)
    expect(await counted()).toEqual(once)
  })
})
