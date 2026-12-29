import { randomUUID } from 'node:crypto'

import type { FlakyTrend } from '@flakemetry/contracts'
import { createPrismaClient, type Prisma } from '@flakemetry/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { flakyBoard } from '../flaky'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const RANKED = { minScore: 0, includeQuarantined: true, withSignalOnly: true }

const mean = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length

const trendOf = (badness: number[]): FlakyTrend => {
  if (badness.length < 2) return 'stable'
  const middle = Math.floor(badness.length / 2)
  const change = mean(badness.slice(middle)) - mean(badness.slice(0, middle))
  if (change > 0.15) return 'rising'
  return change < -0.15 ? 'falling' : 'stable'
}

interface SeededTest {
  title: string
  score: number
  filePath?: string
  candidate?: boolean
  failedOfTen?: (number | null)[]
}

const seedProject = async (tests: SeededTest[]): Promise<string> => {
  const slug = `board-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: slug, slug, codeowners: 'late/** @acme/late' },
  })
  const tenant = { orgId: org.id, projectId: project.id }
  const rows = tests.map((test) => ({ ...test, id: randomUUID() }))

  await prisma.testIdentity.createMany({
    data: rows.map(({ id, title, filePath }) => ({
      ...tenant,
      id,
      fingerprint: id,
      filePath: filePath ?? 'e2e/a.spec.ts',
      suite: 'checkout',
      title,
    })),
  })
  await prisma.flakyScore.createMany({
    data: rows.map(({ id, score, candidate }) => ({
      ...tenant,
      testIdentityId: id,
      score,
      flipRate: 0,
      passOnRerunRate: 0,
      sameShaVariance: 0,
      entropy: 0,
      failIsolation: 0,
      modelVersion: 'test',
      reasonCodes: [] as Prisma.InputJsonValue,
      quarantineCandidate: candidate ?? false,
      lastFlakedAt: new Date('2026-08-05T12:00:00Z'),
    })),
  })
  await prisma.dailyTestStats.createMany({
    data: rows.flatMap(({ id, failedOfTen }) =>
      (failedOfTen ?? []).map((failed, day) => ({
        ...tenant,
        testIdentityId: id,
        day: new Date(Date.UTC(2026, 7, 1 + day)),
        total: 10,
        skipped: failed === null ? 10 : 0,
        failed: failed ?? 0,
        passed: failed === null ? 0 : 10 - failed,
      })),
    ),
  })
  return project.id
}

describe.skipIf(!hasDb)('filters of the flaky board', () => {
  let projectId: string

  beforeAll(async () => {
    projectId = await seedProject([
      ...Array.from({ length: 120 }, (_, index) => ({ title: `louder ${index}`, score: 0.9 })),
      { title: 'candidate', score: 0.85, candidate: true, filePath: 'late/a.spec.ts' },
      { title: 'rising', score: 0.4, failedOfTen: [0, 0, 5, 5], filePath: 'late/b.spec.ts' },
    ])
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const titles = async (filter: 'candidates' | 'rising', owner?: string) =>
    (
      await flakyBoard(
        prisma,
        projectId,
        { ...RANKED, limit: 100, ...(owner ? { owner } : {}) },
        filter,
      )
    ).items.map((item) => item.title)

  it('find a test below the hundred with the highest score', async () => {
    expect(await titles('candidates')).toEqual(['candidate'])
    expect(await titles('rising')).toEqual(['rising'])
  })

  it('work together with an owner', async () => {
    expect(await titles('candidates', '@acme/late')).toEqual(['candidate'])
    expect(await titles('rising', '@acme/late')).toEqual(['rising'])
    expect(await titles('rising', '@acme/nobody')).toEqual([])
  })

  it('call a test rising exactly when its row does', async () => {
    const days = [
      [],
      [5],
      [0, 5],
      [5, 0],
      [0, 1],
      [0, 0, 5],
      [0, 5, 0],
      [null, 5],
      [5, null],
      [0, 0, null, 4],
      [1, 2, 3, 4, 5],
      [5, 4, 3, 2, 1],
      [3, 3, 3, 3],
      [0, 2, 0, 2, 0, 9],
    ]
    const mixed = await seedProject(
      days.map((failedOfTen, index) => ({
        title: String(index),
        score: 0.9 - index / 100,
        failedOfTen,
      })),
    )
    const expected = days.map((day) => trendOf(day.map((failed) => (failed ?? 0) / 10)))

    const all = await flakyBoard(prisma, mixed, { ...RANKED, limit: 100 })
    const rising = await flakyBoard(prisma, mixed, { ...RANKED, limit: 100 }, 'rising')

    expect(all.items.map((item) => item.trend)).toEqual(expected)
    expect(new Set(expected)).toEqual(new Set(['stable', 'rising', 'falling']))
    expect(rising.items.map((item) => item.title)).toEqual(
      all.items.filter((item) => item.trend === 'rising').map((item) => item.title),
    )
  })
})
