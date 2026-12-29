import { randomUUID } from 'node:crypto'

import type { IngestRunBatch } from '@flakemetry/contracts'
import { computeErrorSignature, errorTokens, nearestCluster } from '@flakemetry/core'
import { createPrismaAdapter, PrismaClient } from '@flakemetry/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { COMPARED_ONE_BY_ONE, storeNewSignatures } from '../new-signatures'
import { processJob } from '../processor'
import { type FailureRecord, processFailures } from '../rca'

const hasDb = Boolean(process.env.DATABASE_URL)
const NOW = new Date('2026-12-29T12:00:00Z')
const EARLIER = new Date('2026-12-01T12:00:00Z')

const prisma = new PrismaClient({
  adapter: createPrismaAdapter(),
  log: [{ emit: 'event', level: 'query' }],
})
let queries: string[] = []
prisma.$on('query', ({ query }) => {
  queries.push(query)
})

const name = (index: number): string =>
  [...String(index)].map((digit) => 'abcdefghij'[Number(digit)]).join('')

const FAMILIES = [
  (id: string) => `Element ${id} is not visible in the viewport after scrolling`,
  (id: string) => `Request to service ${id} failed with an internal server error`,
  (id: string) => `Snapshot ${id} does not match the stored picture of the page`,
]

const UNRELATED = (id: string) => `Problem ${id}one ${id}two ${id}three`

const messagesOf = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => {
    const family = [...FAMILIES, UNRELATED][index % (FAMILIES.length + 1)]!
    return family(`x${name(index)}`)
  })

const failureOf = (errorMessage: string): FailureRecord => ({
  executionId: randomUUID(),
  filePath: 'e2e/shop.spec.ts',
  suite: 'shop',
  title: 'buys a book',
  errorType: null,
  errorMessage,
  errorStack: null,
})

const failingRun = (messages: readonly string[]): IngestRunBatch => ({
  contractVersion: '0.1.0',
  idempotencyKey: randomUUID(),
  resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
  run: { status: 'failed', startedAt: EARLIER },
  executions: messages.map((message, index) => ({
    filePath: 'e2e/shop.spec.ts',
    suite: 'shop',
    title: `buys book ${index}`,
    status: 'fail',
    attempt: 1,
    startedAt: EARLIER,
    durationMs: 10,
    error: { message },
  })),
})

describe.skipIf(!hasDb)('storeNewSignatures', () => {
  beforeAll(() => prisma.$executeRaw`TRUNCATE org CASCADE`)
  afterAll(async () => {
    await prisma.$executeRaw`TRUNCATE org CASCADE`
    await prisma.$disconnect()
  })

  const seed = async () => {
    const slug = randomUUID()
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
    return { orgId: org.id, projectId: project.id, now: NOW }
  }
  type Tenant = Awaited<ReturnType<typeof seed>>

  const storeOld = async (
    { orgId, projectId }: Tenant,
    message: string,
    clusterLabel: string | null,
    normalizedHash = computeErrorSignature(message, null, {}).normalizedHash,
  ) => {
    const tenant = { orgId, projectId }
    const seen = { firstSeenAt: EARLIER, lastSeenAt: EARLIER }
    const cluster =
      clusterLabel === null
        ? null
        : await prisma.errorCluster.create({ data: { ...tenant, label: clusterLabel, ...seen } })
    return prisma.errorSignature.create({
      data: {
        ...tenant,
        normalizedHash,
        sampleMessage: message,
        stackTemplate: '',
        tokens: [...errorTokens(message)],
        clusterId: cluster?.id ?? null,
        ...seen,
      },
    })
  }

  const clustersOf = async ({ projectId }: Tenant): Promise<string[][]> => {
    const rows = await prisma.errorCluster.findMany({
      where: { projectId },
      select: { label: true, signatures: { select: { sampleMessage: true } } },
    })
    return rows
      .map(({ label, signatures }) => [
        label,
        ...signatures.map(({ sampleMessage }) => sampleMessage).sort(),
      ])
      .sort((a, b) => a.join().localeCompare(b.join()))
  }

  it('makes the clusters that looking up each error on its own makes', async () => {
    const messages = messagesOf(COMPARED_ONE_BY_ONE * 4)
    const seedWithHistory = async () => {
      const tenant = await seed()
      await storeOld(tenant, FAMILIES[0]!('old'), 'known viewport problem')
      await storeOld(tenant, FAMILIES[1]!('old'), null)
      return tenant
    }
    const [together, oneByOne] = [await seedWithHistory(), await seedWithHistory()]

    await storeNewSignatures(prisma, together, messages.map(failureOf))
    for (const message of messages) await processFailures(prisma, oneByOne, [failureOf(message)])

    const clusters = await clustersOf(together)
    expect(clusters).toEqual(await clustersOf(oneByOne))
    expect(clusters).toHaveLength(FAMILIES.length + messages.length / (FAMILIES.length + 1))
    const { projectId } = together
    expect(await prisma.errorSignature.count({ where: { projectId, clusterId: null } })).toBe(0)
  })

  it('puts every error into the cluster of the nearest one before it', async () => {
    const tenant = await seed()
    const words = Array.from({ length: 14 }, (_, index) => `word${name(index)}`)
    const messages = Array.from({ length: 120 }, (_, index) =>
      words.filter((_word, position) => (index * 2_654_435_761) & (1 << (position + 8))).join(' '),
    ).filter((message) => message !== '')

    await storeNewSignatures(prisma, tenant, messages.map(failureOf))

    const stored = await prisma.errorSignature.findMany({
      where: { projectId: tenant.projectId },
      select: { sampleMessage: true, clusterId: true, cluster: { select: { label: true } } },
    })
    const byMessage = new Map(stored.map((row) => [row.sampleMessage, row]))
    const before: { clusterId: string | null; tokens: Set<string> }[] = []
    for (const message of new Set(messages)) {
      const { clusterId, cluster } = byMessage.get(message)!
      const tokens = errorTokens(message)
      const nearest = nearestCluster(tokens, before)
      if (!nearest) expect(cluster?.label).toBe(message)
      else {
        const asNear = before.filter(
          (row) => nearestCluster(tokens, [row])?.similarity === nearest.similarity,
        )
        expect(asNear.map((row) => row.clusterId)).toContain(clusterId)
      }
      before.push({ clusterId, tokens })
    }
    expect(before.length).toBeGreaterThan(COMPARED_ONE_BY_ONE)
  })

  it('asks the database as often for many new errors as for a few', async () => {
    const queriesFor = async (count: number): Promise<number> => {
      const tenant = await seed()
      queries = []
      await storeNewSignatures(prisma, tenant, messagesOf(count).map(failureOf))
      const asked = queries.length
      const { projectId } = tenant
      expect(await prisma.errorSignature.count({ where: { projectId } })).toBe(count)
      return asked
    }

    const few = await queriesFor(COMPARED_ONE_BY_ONE + 1)
    expect(await queriesFor(800)).toBe(few)
  })

  it('ranks the stored errors for each new one only when a run brings a few', async () => {
    const rankingsIn = async (count: number): Promise<number> => {
      const tenant = await seed()
      queries = []
      await processJob(prisma, failingRun(messagesOf(count)), tenant)
      const { projectId } = tenant
      const signatures = await prisma.errorSignature.findMany({ where: { projectId } })
      expect(signatures.map(({ occurrenceCount }) => occurrenceCount)).toEqual(
        Array.from({ length: count }, () => 1),
      )
      return queries.filter((query) => query.includes('INTERSECT')).length
    }

    expect(await rankingsIn(COMPARED_ONE_BY_ONE)).toBe(COMPARED_ONE_BY_ONE)
    expect(await rankingsIn(200)).toBe(0)
  })

  it('puts the new errors in front, so that they are analysed before the known ones', async () => {
    const tenant = await seed()
    await storeOld(tenant, FAMILIES[0]!('old'), 'known viewport problem')
    const known = failureOf(FAMILIES[0]!('old'))
    const added = messagesOf(COMPARED_ONE_BY_ONE + 1).map(failureOf)

    expect(await storeNewSignatures(prisma, tenant, [known, ...added])).toEqual([...added, known])
  })

  it('leaves an error stored under its former hash to be moved', async () => {
    const tenant = await seed()
    const message = 'Order 4f1c2d3e4a5b6c7d8e9f0a1b is not in the list of the shop'
    const { formerHashes } = computeErrorSignature(message, null, {})
    expect(formerHashes).not.toEqual([])
    const old = await storeOld(tenant, message, 'orders', formerHashes[0])
    const failures = [message, ...messagesOf(40)].map(failureOf)

    await storeNewSignatures(prisma, tenant, failures)
    await processFailures(prisma, tenant, failures)

    const rows = await prisma.errorSignature.findMany({
      where: { projectId: tenant.projectId, sampleMessage: message },
    })
    expect(rows.map(({ id }) => id)).toEqual([old.id])
  })
})
