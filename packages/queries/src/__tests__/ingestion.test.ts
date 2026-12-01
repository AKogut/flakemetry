import { randomUUID } from 'node:crypto'

import { createPrismaClient, type Prisma } from '@flakemetry/db'
import { afterAll, describe, expect, it } from 'vitest'

import { getIngestionHealth } from '../ingestion'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const seedProject = async () => {
  const slug = `ingest-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  return { orgId: org.id, projectId: project.id }
}

const job = async (
  tenant: { orgId: string; projectId: string },
  status: 'pending' | 'processing' | 'done' | 'dead',
  lastError?: string,
) =>
  prisma.ingestionJob.create({
    data: {
      ...tenant,
      idempotencyKey: randomUUID(),
      payload: {},
      status,
      attempts: status === 'dead' ? 5 : 1,
      lastError: lastError ?? null,
    },
  })

const NOTHING = { failed: 0, recent: [], traces: 0, recentTraces: [] }

const trace = async (
  tenant: { orgId: string; projectId: string },
  data: Partial<Prisma.OtlpTraceUncheckedCreateInput>,
) =>
  prisma.otlpTrace.create({
    data: {
      ...tenant,
      traceId: randomUUID().replaceAll('-', ''),
      spanCount: 1500,
      settledAt: new Date(),
      ...data,
    },
  })

describe.skipIf(!hasDb)('getIngestionHealth', () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('reports nothing when every batch was processed', async () => {
    const tenant = await seedProject()
    await job(tenant, 'done')
    await job(tenant, 'pending')

    expect(await getIngestionHealth(prisma, tenant.projectId)).toEqual(NOTHING)
  })

  it('reports batches that exhausted their retries, with the reason', async () => {
    const tenant = await seedProject()
    await job(tenant, 'done')
    await job(tenant, 'dead', 'Transaction already closed')

    const health = await getIngestionHealth(prisma, tenant.projectId)

    expect(health.failed).toBe(1)
    expect(health.recent[0]?.lastError).toBe('Transaction already closed')
    expect(health.recent[0]?.attempts).toBe(5)
  })

  it('does not leak another project failures', async () => {
    const mine = await seedProject()
    const theirs = await seedProject()
    await job(theirs, 'dead', 'not mine')

    // Instances hold several projects, so a failure banner sourced from the wrong tenant
    // would both mislead and disclose.
    expect(await getIngestionHealth(prisma, mine.projectId)).toEqual(NOTHING)
    expect((await getIngestionHealth(prisma, theirs.projectId)).failed).toBe(1)
  })

  it('caps how many it returns while still counting them all', async () => {
    const tenant = await seedProject()
    for (let index = 0; index < 7; index += 1) await job(tenant, 'dead', `boom ${index}`)

    const health = await getIngestionHealth(prisma, tenant.projectId, 3)

    expect(health.failed).toBe(7)
    expect(health.recent).toHaveLength(3)
  })

  it('reports OpenTelemetry runs that did not arrive whole, and only those', async () => {
    const tenant = await seedProject()
    await trace(tenant, { state: 'staging', settledAt: null })
    await trace(tenant, { state: 'assembled' })
    await trace(tenant, { state: 'assembled', declaredSpans: 1500 })
    const expired = await trace(tenant, { state: 'expired', idempotencyKey: 'otel-1' })
    const failed = await trace(tenant, { state: 'failed', lastError: 'too many executions' })
    const late = await trace(tenant, { state: 'assembled', lateSpans: 12 })
    const excess = await trace(tenant, { state: 'assembled', excessSpans: 3 })
    const short = await trace(tenant, { state: 'assembled', declaredSpans: 1512 })

    const health = await getIngestionHealth(prisma, tenant.projectId, 10)

    expect(health.failed).toBe(0)
    expect(health.traces).toBe(5)
    expect(health.recentTraces.map((row) => row.id).sort()).toEqual(
      [expired.id, failed.id, late.id, excess.id, short.id].sort(),
    )
    expect(health.recentTraces.find((row) => row.id === expired.id)).toEqual({
      id: expired.id,
      traceId: expired.traceId,
      idempotencyKey: 'otel-1',
      state: 'expired',
      spans: 1500,
      declaredSpans: null,
      lateSpans: 0,
      excessSpans: 0,
      lastError: null,
      settledAt: expired.settledAt,
    })
  })

  it('keeps the trace problems of one project out of another', async () => {
    const mine = await seedProject()
    const theirs = await seedProject()
    await trace(theirs, { state: 'expired' })

    expect(await getIngestionHealth(prisma, mine.projectId)).toEqual(NOTHING)
    expect((await getIngestionHealth(prisma, theirs.projectId)).traces).toBe(1)
  })
})
