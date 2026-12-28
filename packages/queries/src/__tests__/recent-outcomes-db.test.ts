import { randomUUID } from 'node:crypto'

import type { TestStatus } from '@flakemetry/contracts'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, describe, expect, it } from 'vitest'

import { recentOutcomes } from '../history'

const prisma = createPrismaClient()
const START = new Date('2026-12-01T10:00:00Z')

const seedProject = async () => {
  const slug = `outcomes-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const tenant = { orgId: org.id, projectId: project.id }
  const run = await prisma.run.create({
    data: {
      ...tenant,
      commitSha: 'a'.repeat(40),
      branch: 'main',
      ciProvider: 'github_actions',
      status: 'failed',
      trigger: 'push',
      startedAt: START,
      idempotencyKey: slug,
    },
  })
  const addTest = async (title: string, tries: [TestStatus, number, number][]) => {
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: `${title}-${slug}`,
        filePath: 'a.spec.ts',
        suite: 'a',
        title,
        firstSeenAt: START,
        lastSeenAt: START,
      },
    })
    await prisma.testExecution.createMany({
      data: tries.map(([status, minute, attempt]) => ({
        ...tenant,
        runId: run.id,
        testIdentityId: identity.id,
        status,
        attempt,
        startedAt: new Date(START.getTime() + minute * 60_000),
        durationMs: 10,
      })),
    })
    return identity.id
  }
  return { projectId: project.id, addTest }
}

describe.skipIf(!process.env.DATABASE_URL)('recentOutcomes', () => {
  afterAll(() => prisma.$disconnect())

  it('reads the last tries of each test, oldest first, retries in their order', async () => {
    const { projectId, addTest } = await seedProject()
    const flaky = await addTest('flaky', [
      ['flaky', 2, 2],
      ['fail', 2, 1],
      ['pass', 1, 1],
      ['skip', 0, 1],
    ])
    const steady = await addTest('steady', [['pass', 0, 1]])
    const neverRan = await addTest('never ran', [])

    const outcomes = await recentOutcomes(prisma, projectId, [flaky, steady, neverRan], 3)

    expect(outcomes.get(flaky)).toEqual(['pass', 'fail', 'flaky'])
    expect(outcomes.get(steady)).toEqual(['pass'])
    expect(outcomes.get(neverRan)).toEqual([])
  })

  it('does not read the tries of another project', async () => {
    const own = await seedProject()
    const other = await seedProject()
    const test = await other.addTest('theirs', [['fail', 0, 1]])

    expect((await recentOutcomes(prisma, own.projectId, [test])).get(test)).toEqual([])
    expect(await recentOutcomes(prisma, own.projectId, [])).toEqual(new Map())
  })
})
