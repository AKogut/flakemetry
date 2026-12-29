import { randomUUID } from 'node:crypto'

import type { IngestRunBatch } from '@flakemetry/contracts'
import { createPrismaClient } from '@flakemetry/db'
import { mergeIdentities, unmergeIdentity } from '@flakemetry/queries'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import { processJob } from '../processor'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const STARTED_AT = new Date('2026-07-16T10:00:00Z')
const PAIRS = 20
const WORKERS = 3
const RUNS_PER_WORKER = 6

const titles = Array.from({ length: PAIRS }, (_, index) => [
  `pays the order ${index}`,
  `lists every invoice of ${index}`,
]).flat()

const batch = (key: string): IngestRunBatch => ({
  contractVersion: '0.1.0',
  idempotencyKey: key,
  resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
  run: { status: 'passed', startedAt: STARTED_AT },
  executions: titles.map((title) => ({
    filePath: 'e2e/orders.spec.ts',
    suite: 'orders',
    title,
    status: 'pass',
    attempt: 1,
    startedAt: STARTED_AT,
    durationMs: 100,
  })),
})

describe.skipIf(!hasDb)('tests merged while runs with them are processed', () => {
  let ctx = { orgId: '', projectId: '', now: new Date('2026-07-16T12:00:00Z') }

  beforeEach(async () => {
    const slug = `merge-runs-${randomUUID().slice(0, 8)}`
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

  it('loses no run, refuses no merge and counts every execution once', async () => {
    const { orgId, projectId } = ctx
    await processJob(prisma, batch('run-first-0001'), ctx)
    const tests = await prisma.testIdentity.findMany({ where: { projectId } })
    const idOf = (title: string): string => tests.find((test) => test.title === title)!.id
    const errors: string[] = []
    const keep = (error: unknown): void => {
      errors.push(String(error).split('\n').at(-1)!)
    }

    let working = true
    const merging = Promise.all(
      [0, 1].map(async (half) => {
        for (let turn = half; working; turn += 2) {
          const pair = turn % PAIRS
          const [targetIdentityId, sourceIdentityId] = [
            titles[pair * 2]!,
            titles[pair * 2 + 1]!,
          ].map(idOf) as [string, string]
          const tenant = { orgId, projectId, targetIdentityId }
          await mergeIdentities(prisma, { ...tenant, sourceIdentityId }).catch(keep)
          await unmergeIdentity(prisma, tenant).catch(keep)
        }
      }),
    )
    await Promise.all(
      Array.from({ length: WORKERS }, async (_, worker) => {
        for (let run = 0; run < RUNS_PER_WORKER; run += 1) {
          await processJob(prisma, batch(`run-${worker}-${run}-0001`), ctx).catch(keep)
        }
      }),
    )
    working = false
    await merging

    expect(errors).toEqual([])
    const [days, executions] = await Promise.all([
      prisma.dailyTestStats.aggregate({ where: { projectId }, _sum: { total: true } }),
      prisma.testExecution.count({ where: { projectId } }),
    ])
    expect(executions).toBe(titles.length * (WORKERS * RUNS_PER_WORKER + 1))
    expect(days._sum.total).toBe(executions)
  }, 60_000)
})
