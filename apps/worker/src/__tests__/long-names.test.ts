import { createHash, randomUUID } from 'node:crypto'

import type { IngestRunBatch } from '@flakemetry/contracts'
import { MAX_STORED_NAME_BYTES } from '@flakemetry/core'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { processJob } from '../processor'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const noise = (seed: string): string =>
  Array.from({ length: 80 }, (_, part) =>
    createHash('sha256').update(`${seed} ${part}`).digest('hex'),
  ).join('')

const FILE = `${noise('file')}.test.ts`
const SUITE = noise('suite')
const TITLE = noise('title')

const runOf = (titles: string[], minute: number): IngestRunBatch => {
  const startedAt = new Date(Date.UTC(2026, 11, 18, 9, minute))
  return {
    contractVersion: '0.1.0',
    idempotencyKey: randomUUID(),
    resource: { ciProvider: 'local', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
    run: { status: 'passed', startedAt },
    executions: titles.map((title) => ({
      filePath: FILE,
      suite: SUITE,
      title,
      status: 'pass',
      attempt: 1,
      startedAt,
      durationMs: 5,
    })),
  }
}

describe.skipIf(!hasDb)('names of several thousand characters', () => {
  let tenant: { orgId: string; projectId: string }

  beforeAll(async () => {
    const org = await prisma.org.create({ data: { name: 'Long', slug: `long-${randomUUID()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Long', slug: 'long' },
    })
    tenant = { orgId: org.id, projectId: project.id }
  })

  afterAll(async () => {
    await prisma.org.delete({ where: { id: tenant.orgId } })
    await prisma.$disconnect()
  })

  const process = (batch: IngestRunBatch) =>
    processJob(prisma, batch, { ...tenant, now: batch.run.startedAt })

  it('are stored cut, and belong to the same test in every run', async () => {
    const titles = [`${TITLE}1`, `${TITLE}2`]

    const first = await process(runOf(titles, 0))
    const second = await process(runOf(titles, 1))

    expect([first.newIdentities, second.newIdentities, second.movedIdentities]).toEqual([2, 0, 0])

    const tests = await prisma.testIdentity.findMany({
      where: { projectId: tenant.projectId },
      include: { _count: { select: { executions: true } } },
    })
    expect(tests.map((test) => test._count.executions)).toEqual([2, 2])
    expect(new Set(tests.map((test) => test.title)).size).toBe(2)
    for (const { title, suite, filePath } of tests) {
      for (const [stored, whole] of [
        [title, TITLE],
        [suite, SUITE],
        [filePath, FILE],
      ] as const) {
        expect(Buffer.byteLength(stored)).toBe(MAX_STORED_NAME_BYTES)
        expect(whole.startsWith(stored.slice(0, stored.indexOf('…')))).toBe(true)
      }
    }
  })
})
