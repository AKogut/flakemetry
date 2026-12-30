import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { searchProject } from '../search'

const prisma = createPrismaClient()
const START = new Date('2026-12-01T10:00:00Z')
const minutesLater = (minutes: number): Date => new Date(START.getTime() + minutes * 60_000)

describe.skipIf(!process.env.DATABASE_URL)('searchProject', () => {
  let projectId = ''
  const titles = async (text: string): Promise<string[]> =>
    (await searchProject(prisma, projectId, text)).tests.map(({ title }) => title)
  const branches = async (text: string): Promise<string[]> =>
    (await searchProject(prisma, projectId, text)).runs.map(({ branch }) => branch)

  beforeAll(async () => {
    const slug = `search-${randomUUID().slice(0, 8)}`
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
    projectId = project.id
    const tenant = { orgId: org.id, projectId }

    const tests: [string, string, string, string?][] = [
      ['adds an item', 'cart', 'e2e/cart.spec.ts', 'webkit'],
      ['removes an item', 'cart', 'e2e/cart.spec.ts'],
      ['gives 100% off', 'discounts', 'e2e/discount_codes.spec.ts'],
      ['gives 1000 points', 'discounts', 'e2e/discountXcodes.spec.ts'],
      ...Array.from({ length: 12 }, (_, index): [string, string, string] => [
        `step ${index}`,
        'many',
        'e2e/many.spec.ts',
      ]),
    ]
    await prisma.testIdentity.createMany({
      data: tests.map(([title, suite, filePath, variant], index) => ({
        ...tenant,
        fingerprint: `${slug}-${index}`,
        title,
        suite,
        filePath,
        params: variant ? { variant } : undefined,
        firstSeenAt: START,
        lastSeenAt: minutesLater(index),
      })),
    })
    const runs: [string, string][] = [
      ['abc1234', 'main'],
      ['abc9999', 'feat/cart'],
      ['def1234', 'fix/cart-total'],
    ]
    await prisma.run.createMany({
      data: runs.map(([commit, branch], index) => ({
        ...tenant,
        commitSha: commit.padEnd(40, '0'),
        branch,
        ciProvider: 'github_actions' as const,
        status: 'passed' as const,
        trigger: 'push' as const,
        startedAt: minutesLater(index),
        idempotencyKey: `${slug}-${index}`,
      })),
    })
  })
  afterAll(() => prisma.$disconnect())

  it('finds a test by words of its title, suite and file, in any order and case', async () => {
    expect(await titles('ITEM adds')).toEqual(['adds an item'])
    expect(await titles('cart.spec item')).toEqual(['removes an item', 'adds an item'])
    expect(await titles('item discounts')).toEqual([])
  })

  it('takes the wildcards of the database as they are written', async () => {
    expect(await titles('100%')).toEqual(['gives 100% off'])
    expect(await titles('discount_codes')).toEqual(['gives 100% off'])
    expect(await titles('%')).toEqual(['gives 100% off'])
    expect(await titles('\\')).toEqual([])
  })

  it('finds a run by the start of its commit or by its branch, the newest first', async () => {
    expect(await branches('ABC')).toEqual(['feat/cart', 'main'])
    expect(await branches('cart')).toEqual(['fix/cart-total', 'feat/cart'])
    expect(await branches('1234')).toEqual([])
    expect(await branches('cart abc')).toEqual(['feat/cart'])
  })

  it('answers with a few, the most recently seen, and names the variant', async () => {
    const many = await titles('step')
    expect(many).toHaveLength(8)
    expect(many[0]).toBe('step 11')
    expect((await searchProject(prisma, projectId, 'adds')).tests[0]?.variant).toBe('webkit')
  })

  it('finds nothing for no words and survives odd input', async () => {
    expect(await searchProject(prisma, projectId, '  ')).toEqual({ tests: [], runs: [] })
    expect(await titles('adds\0')).toEqual(['adds an item'])
    expect(await titles('x'.repeat(5000))).toEqual([])
  })
})
