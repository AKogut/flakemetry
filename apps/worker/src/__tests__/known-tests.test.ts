import { randomUUID } from 'node:crypto'

import type { IngestRunBatch } from '@flakemetry/contracts'
import { computeFingerprint, RENAME_CANDIDATE_LIMIT } from '@flakemetry/core'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, describe, expect, it } from 'vitest'

import { loadKnownTests } from '../known-tests'
import { processJob } from '../processor'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const NOW = new Date('2026-08-04T12:00:00Z')
const FILE = 'e2e/orders.spec.ts'
const SUITE = 'orders'

const seedProject = async () => {
  const slug = `known-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  return { orgId: org.id, projectId: project.id }
}

const seedTests = async (
  tenant: { orgId: string; projectId: string },
  titles: readonly string[],
  lastSeenAt: (index: number) => Date,
) =>
  prisma.testIdentity.createMany({
    data: titles.map((title, index) => ({
      ...tenant,
      fingerprint: computeFingerprint({ filePath: FILE, suite: SUITE, title, paramsHash: null }),
      filePath: FILE,
      suite: SUITE,
      title,
      firstSeenAt: lastSeenAt(index),
      lastSeenAt: lastSeenAt(index),
    })),
  })

const run = (titles: readonly string[], commitSha = 'abc1234'): IngestRunBatch => ({
  contractVersion: '0.1.0',
  idempotencyKey: randomUUID(),
  resource: { ciProvider: 'github_actions', commitSha, branch: 'main', trigger: 'push' },
  run: { status: 'passed', startedAt: NOW },
  executions: titles.map((title) => ({
    filePath: FILE,
    suite: SUITE,
    title,
    status: 'pass' as const,
    attempt: 1,
    startedAt: NOW,
    durationMs: 12,
  })),
})

const candidate = (title: string) => ({
  fingerprint: computeFingerprint({ filePath: FILE, suite: SUITE, title, paramsHash: null }),
  filePath: FILE,
  suite: SUITE,
  title,
  paramsHash: null,
})

const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 86_400_000)

describe.skipIf(!hasDb)('tests a run is compared with', { timeout: 120_000 }, () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('reads only the tests seen last from a file with very many old titles', async () => {
    const tenant = await seedProject()
    const extra = 700
    const old = Array.from(
      { length: RENAME_CANDIDATE_LIMIT + extra },
      (_, index) => `order ${index} at stamp ${index} is stored`,
    )
    await seedTests(tenant, old, (index) => new Date(daysAgo(30).getTime() + index * 1000))
    await seedTests(tenant, ['shows the empty cart'], () => daysAgo(1))

    const known = await loadKnownTests(prisma, tenant.projectId, [
      candidate('shows the empty cart page'),
    ])
    const titles = new Set(known.map(({ title }) => title))
    expect(known).toHaveLength(RENAME_CANDIDATE_LIMIT + 1)
    expect(titles).toContain('shows the empty cart')
    expect(titles).toContain(old.at(-1))
    expect(titles).not.toContain(old[0])

    const result = await processJob(prisma, run(['shows the empty cart page']), {
      ...tenant,
      now: NOW,
      aiEnabled: false,
    })
    expect(result).toMatchObject({ movedIdentities: 1, newIdentities: 0 })
  })

  it('reads nothing but the test itself when the run brings no new title', async () => {
    const tenant = await seedProject()
    await seedTests(tenant, ['pays by card', 'pays by phone', 'shows the empty cart'], () =>
      daysAgo(1),
    )
    const known = await loadKnownTests(prisma, tenant.projectId, [candidate('pays by card')])
    expect(known.map(({ title }) => title)).toEqual(['pays by card'])
  })

  it.each([
    ['Ukrainian', 'Оплата карткою 1', 'Видалення кошика 1'],
    ['Greek', 'Πληρωμή με κάρτα 1', 'Διαγραφή χρήστη 1'],
    ['Japanese', '支払い 1', '注文の削除 1'],
  ])('starts a new test for another %s title in the same file', async (_language, gone, added) => {
    const tenant = await seedProject()
    const ctx = { ...tenant, now: NOW, aiEnabled: false }
    await processJob(prisma, run([gone]), ctx)
    const result = await processJob(prisma, run([added], 'def5678'), ctx)

    expect(result).toMatchObject({ movedIdentities: 0, newIdentities: 1 })
    const stored = await prisma.testIdentity.findMany({
      where: { projectId: tenant.projectId },
      select: { title: true },
    })
    expect(stored.map(({ title }) => title).sort()).toEqual([gone, added].sort())
  })

  it('keeps the history of a renamed Ukrainian test', async () => {
    const tenant = await seedProject()
    const ctx = { ...tenant, now: NOW, aiEnabled: false }
    await processJob(prisma, run(['користувач входить у систему']), ctx)
    const renamed = run(['користувач входить у нову систему'], 'def5678')

    expect(await processJob(prisma, renamed, ctx)).toMatchObject({
      movedIdentities: 1,
      newIdentities: 0,
    })
  })
})
