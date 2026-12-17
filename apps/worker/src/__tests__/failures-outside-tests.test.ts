import type { IngestRunBatch } from '@flakemetry/contracts'
import { createPrismaClient } from '@flakemetry/db'
import {
  FAILED_TO_LOAD,
  type FailureOutsideTests,
  failuresOutsideTests,
  OUTSIDE_THE_TESTS,
  resolveRunContext,
  TestRunRecorder,
} from '@flakemetry/sdk'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { processJob } from '../processor'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const NOW = new Date('2026-12-17T12:00:00Z')

const failure = (
  filePath: string,
  message: string,
  title: FailureOutsideTests['title'] = FAILED_TO_LOAD,
): FailureOutsideTests => ({ filePath, title, startedAt: NOW, error: { message } })

const batchOf = (key: string, failures: FailureOutsideTests[]): IngestRunBatch => {
  const recorder = new TestRunRecorder(resolveRunContext({}))
  recorder.startRun(NOW)
  for (const test of failuresOutsideTests(failures)) recorder.record(test)
  recorder.finishRun('failed', NOW)
  return recorder.toIngestBatch(key)
}

describe.skipIf(!hasDb)('failures outside the tests, as the reporters record them', () => {
  let ctx: { orgId: string; projectId: string; now: Date }

  const stored = async () => {
    const executions = await prisma.testExecution.findMany({
      where: { projectId: ctx.projectId },
      orderBy: [{ run: { idempotencyKey: 'asc' } }, { ordinal: 'asc' }],
      select: { errorMessage: true, identity: { select: { id: true, filePath: true } } },
    })
    return executions.map(({ errorMessage, identity }) => ({ errorMessage, ...identity }))
  }

  beforeEach(async () => {
    await prisma.testExecution.deleteMany()
    await prisma.run.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    ctx = { orgId: org.id, projectId: project.id, now: NOW }
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('keep each file apart, in one run and from run to run', async () => {
    const [cart, login, search] = ['src/cart.test.ts', 'src/login.test.ts', 'src/search.test.ts']
    await processJob(
      prisma,
      batchOf('run-00000001', [failure(cart!, 'no cart'), failure(login!, 'no login')]),
      ctx,
    )
    await processJob(prisma, batchOf('run-00000002', [failure(search!, 'no search')]), ctx)

    const executions = await stored()
    expect(executions.map(({ filePath, errorMessage }) => [filePath, errorMessage])).toEqual([
      [cart, 'no cart'],
      [login, 'no login'],
      [search, 'no search'],
    ])
    expect(new Set(executions.map(({ id }) => id)).size).toBe(3)
  })

  it('keep two errors of one file, under one test', async () => {
    const errors = ['late', 'later'].map((message) =>
      failure('src/cart.test.ts', message, OUTSIDE_THE_TESTS),
    )
    await processJob(prisma, batchOf('run-00000001', errors), ctx)

    const executions = await stored()
    expect(executions.map(({ errorMessage }) => errorMessage)).toEqual(['late', 'later'])
    expect(new Set(executions.map(({ id }) => id)).size).toBe(1)
  })
})
