import { randomUUID } from 'node:crypto'

import { createPrismaClient, type Prisma } from '@flakemetry/db'
import { afterAll, describe, expect, it } from 'vitest'

import { getBadgeMetrics, toBadge } from '../badge'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOW = new Date('2026-10-05T12:00:00Z')
const AMBER = '#d29922'
const RED = '#e5534b'
const GREY = '#8b949e'

const seedProject = async (worstScore: number | null, flakyThreshold: number | null) => {
  const slug = `badge-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const tenant = { orgId: org.id, projectId: project.id }
  if (flakyThreshold !== null) {
    await prisma.projectPolicy.create({ data: { ...tenant, flakyThreshold } })
  }
  if (worstScore !== null) {
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: `fp-${slug}`,
        filePath: 'e2e/cart.spec.ts',
        suite: 'cart',
        title: 'adds an item',
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      },
    })
    await prisma.flakyScore.create({
      data: {
        ...tenant,
        testIdentityId: identity.id,
        score: worstScore,
        flipRate: 0.2,
        passOnRerunRate: 0.3,
        sameShaVariance: 0.1,
        entropy: 0.4,
        failIsolation: 1,
        modelVersion: 'test',
        quarantineCandidate: false,
        reasonCodes: [] as Prisma.InputJsonValue,
      },
    })
  }
  return project.id
}

describe.skipIf(!hasDb)('worst test badge', () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it("colours the worst score by the project's quarantine bar", async () => {
    const strict = await seedProject(0.29, 0.3)
    const lenient = await seedProject(0.29, null)

    const strictMetrics = await getBadgeMetrics(prisma, strict, NOW, {})
    const lenientMetrics = await getBadgeMetrics(prisma, lenient, NOW, {})

    expect(strictMetrics.flakyThreshold).toBe(0.3)
    expect(toBadge('worst', strictMetrics)).toEqual({
      label: 'worst test',
      message: '0.29',
      color: AMBER,
    })
    expect(lenientMetrics.flakyThreshold).toBe(0.8)
    expect(toBadge('worst', lenientMetrics).color).toBe(GREY)
  })

  it('uses the effective bar, environment included', async () => {
    const project = await seedProject(0.29, 0.6)

    const metrics = await getBadgeMetrics(prisma, project, NOW, {
      FLAKEMETRY_FLAKY_THRESHOLD: '0.25',
    })

    expect(metrics.flakyThreshold).toBe(0.25)
    expect(toBadge('worst', metrics).color).toBe(RED)
  })

  it('still reads no data for a project with no tests', async () => {
    const project = await seedProject(null, 0.3)

    expect(toBadge('worst', await getBadgeMetrics(prisma, project, NOW, {}))).toEqual({
      label: 'worst test',
      message: 'no data',
      color: GREY,
    })
  })
})
