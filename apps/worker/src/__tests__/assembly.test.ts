import { randomUUID } from 'node:crypto'

import {
  acceptedRunBatchSchema,
  type IngestRunBatch,
  MAX_EXECUTIONS_PER_BATCH,
  type OtlpAttribute,
  RESOURCE_ATTR,
  SPAN_ATTR,
  SPAN_NAMES,
} from '@flakemetry/contracts'
import { createPrismaClient, OtlpStaging, type StagedSpanInput } from '@flakemetry/db'
import { afterAll, describe, expect, it } from 'vitest'

import { ASSEMBLY_DEFAULTS, settleStagedTraces } from '../assembly'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const staging = new OtlpStaging(prisma)

const STARTED_AT = Date.parse('2026-11-20T09:00:00Z')
const nanos = (ms: number): string => `${STARTED_AT + ms}000000`

const attributes = (values: Record<string, string>): OtlpAttribute[] =>
  Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }))

const RESOURCE = attributes({
  [RESOURCE_ATTR.serviceName]: 'shop',
  [RESOURCE_ATTR.project]: 'acme/shop',
  [RESOURCE_ATTR.commitSha]: 'c0ffee1',
  [RESOURCE_ATTR.branch]: 'main',
  [RESOURCE_ATTR.ciProvider]: 'github_actions',
  [RESOURCE_ATTR.trigger]: 'push',
  [RESOURCE_ATTR.ciRunId]: '9000931',
  [RESOURCE_ATTR.idempotencyKey]: 'otel-large-0931',
})

const testSpan = (traceId: string, index: number, title = `case ${index}`): StagedSpanInput => {
  const spanId = (index + 2).toString(16).padStart(16, '0')
  return {
    spanId,
    resource: 'r',
    run: false,
    span: {
      traceId,
      spanId,
      name: SPAN_NAMES.case,
      startTimeUnixNano: nanos(index),
      endTimeUnixNano: nanos(index + 1),
      attributes: attributes({
        [SPAN_ATTR.fingerprint]: title,
        [SPAN_ATTR.title]: title,
        [SPAN_ATTR.suite]: 'orders',
        [SPAN_ATTR.filePath]: 'e2e/orders.spec.ts',
        [SPAN_ATTR.status]: 'pass',
      }),
      events: [],
    } as unknown as StagedSpanInput['span'],
  }
}

const runSpan = (traceId: string): StagedSpanInput => ({
  spanId: '0000000000000001',
  resource: 'r',
  run: true,
  span: {
    traceId,
    spanId: '0000000000000001',
    name: SPAN_NAMES.run,
    startTimeUnixNano: nanos(0),
    endTimeUnixNano: nanos(60_000),
    attributes: [],
    events: [],
  } as unknown as StagedSpanInput['span'],
})

const stage = async (spansOf: (traceId: string) => StagedSpanInput[]) => {
  const slug = `assembly-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const traceId = randomUUID().replaceAll('-', '')
  const spans = [...spansOf(traceId), runSpan(traceId)]
  const middle = Math.floor(spans.length / 2)
  for (const some of [spans.slice(0, middle), spans.slice(middle)]) {
    await staging.receive({
      orgId: org.id,
      projectId: project.id,
      traceId,
      resources: { r: RESOURCE as never },
      spans: some,
      declaredSpans: null,
      idempotencyKey: null,
      whole: null,
    })
  }
  return project.id
}

const storedBatches = async (projectId: string): Promise<IngestRunBatch[]> => {
  const jobs = await prisma.ingestionJob.findMany({
    where: { projectId },
    orderBy: { idempotencyKey: 'asc' },
  })
  return jobs.map(({ payload }) => acceptedRunBatchSchema.parse(payload))
}

const settle = (notices: string[] = []) =>
  settleStagedTraces(staging, { ...ASSEMBLY_DEFAULTS, graceMs: 0 }, (notice) =>
    notices.push(notice),
  )

describe.skipIf(!hasDb)('a held OpenTelemetry run', { timeout: 120_000 }, () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('is stored in parts of one CI run when it is over the limit of one batch', async () => {
    const count = MAX_EXECUTIONS_PER_BATCH + 1
    const projectId = await stage((traceId) =>
      Array.from({ length: count }, (_, index) => testSpan(traceId, index)),
    )

    expect(await settle()).toMatchObject({ assembled: 1, failed: 0 })
    const batches = await storedBatches(projectId)
    expect(batches.map(({ executions }) => executions.length)).toEqual([
      MAX_EXECUTIONS_PER_BATCH,
      1,
    ])
    expect(batches.map(({ idempotencyKey }) => idempotencyKey)).toEqual([
      'otel-large-0931-part1',
      'otel-large-0931-part2',
    ])
    expect(batches.map(({ resource }) => resource.ciRunId)).toEqual(['9000931', '9000931'])
    const titles = batches.flatMap(({ executions }) => executions.map(({ title }) => title))
    expect(new Set(titles).size).toBe(count)
  })

  it('says why one test with too many attempts cannot be stored', async () => {
    const notices: string[] = []
    const projectId = await stage((traceId) =>
      Array.from({ length: MAX_EXECUTIONS_PER_BATCH + 1 }, (_, index) => {
        const span = testSpan(traceId, index, 'the same test')
        const attempt = { key: SPAN_ATTR.attempt, value: { intValue: index + 1 } }
        const { attributes: own } = span.span as unknown as { attributes: OtlpAttribute[] }
        own.push(attempt)
        return span
      }),
    )

    expect(await settle(notices)).toMatchObject({ assembled: 0, failed: 1 })
    expect(await storedBatches(projectId)).toEqual([])
    expect(notices.join()).toContain('one test has more than 5000 attempts')
  })
})
