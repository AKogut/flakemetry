import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'

import {
  acceptedRunBatchSchema,
  assembleOtlpRun,
  MAX_EXECUTIONS_PER_BATCH,
  OTLP_CONTENT_TYPES,
  SPAN_ATTR,
  SPAN_NAMES,
} from '@flakemetry/contracts'
import {
  createPrismaClient,
  generateToken,
  hashToken,
  OtlpStaging,
  type Prisma,
  type StagedTrace,
} from '@flakemetry/db'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { JsonTraceSerializer, ProtobufTraceSerializer } from '@opentelemetry/otlp-transformer'
import { BatchSpanProcessor, type ReadableSpan } from '@opentelemetry/sdk-trace'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { type AppOptions, buildApp } from '../app'
import { decodeStatus, decodeTraceResponse, runSpans } from './otlp-fixtures'
import {
  chunk,
  emitLargeRun,
  LARGE_TRACE_ID,
  largeRunProvider,
  largeRunSpans,
} from './otlp-large-run'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const staging = new OtlpStaging(prisma)

const PROTOBUF = OTLP_CONTENT_TYPES.protobuf
const CASES = 400
const STEPS = 3
const SPANS = 1 + CASES * (STEPS + 1)
const KEY = 'otel-split-9000559-1'

const build = (trace: StagedTrace) => {
  const batch = assembleOtlpRun(trace.resources, trace.spans)
  const { idempotencyKey } = batch
  const payload = JSON.parse(JSON.stringify(batch)) as Prisma.InputJsonValue
  return { idempotencyKey, parts: [{ idempotencyKey, payload }] }
}

const assembleAll = async (graceMs = 0) => {
  const results = []
  for (;;) {
    const result = await staging.assembleNext(build, { graceMs })
    if (!result) return results
    results.push(result)
  }
}

const seedProject = async () => {
  const slug = `split-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(raw) },
  })
  return { raw, projectId: project.id }
}

interface Api {
  app: FastifyInstance
  url: string
  requests: Map<string, number>
}

const startApi = async (options: Partial<AppOptions> = {}): Promise<Api> => {
  const app = buildApp({ prisma, ...options })
  const requests = new Map<string, number>()
  app.addHook('onRequest', async (request) => {
    if (request.url !== '/v1/traces') return
    const token = String(request.headers.authorization ?? '')
    requests.set(token, (requests.get(token) ?? 0) + 1)
  })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const { port } = app.server.address() as AddressInfo
  return { app, url: `http://127.0.0.1:${port}/v1/traces`, requests }
}

const post = (api: Api, token: string, spans: ReadableSpan[]) =>
  fetch(api.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': PROTOBUF },
    body: Buffer.from(ProtobufTraceSerializer.serializeRequest(spans)!),
  })

const answerOf = async (response: Response) => {
  const body = new Uint8Array(await response.arrayBuffer())
  return response.status === 200 ? decodeTraceResponse(body) : decodeStatus(body)
}

const payloadOf = async (projectId: string): Promise<string> => {
  const job = await prisma.ingestionJob.findFirstOrThrow({ where: { projectId } })
  return JSON.stringify(job.payload)
}

const exportRun = async (api: Api, token: string, processor: 'default' | 'one export') => {
  const exporter = new OTLPTraceExporter({
    url: api.url,
    headers: { authorization: `Bearer ${token}` },
  })
  const provider = largeRunProvider(KEY, [
    processor === 'default'
      ? new BatchSpanProcessor({ exporter })
      : new BatchSpanProcessor({
          exporter,
          maxExportBatchSize: 10_000,
          maxQueueSize: 10_000,
          scheduledDelayMillis: 3_600_000,
        }),
  ])
  const emitted = emitLargeRun(provider, CASES, STEPS)
  await provider.forceFlush()
  await provider.shutdown()
  return { emitted, requests: api.requests.get(`Bearer ${token}`) ?? 0 }
}

const runChunks = () => chunk(largeRunSpans(CASES, STEPS, KEY), 512)

const traceOf = (projectId: string) =>
  prisma.otlpTrace.findUniqueOrThrow({
    where: { projectId_traceId: { projectId, traceId: LARGE_TRACE_ID } },
  })

describe.skipIf(!hasDb)('a run exported in several OTLP requests', () => {
  beforeEach(async () => {
    await prisma.ingestionJob.deleteMany()
    await prisma.ingestToken.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('is stored as the same batch the same spans make in one export, from the real exporter', async () => {
    const api = await startApi()
    try {
      const split = await seedProject()
      const whole = await seedProject()

      const splitExport = await exportRun(api, split.raw, 'default')
      const wholeExport = await exportRun(api, whole.raw, 'one export')

      expect(splitExport).toEqual({ emitted: SPANS, requests: 4 })
      expect(wholeExport).toEqual({ emitted: SPANS, requests: 1 })
      expect(await prisma.ingestionJob.count()).toBe(0)
      expect(await prisma.otlpStagedSpan.count({ where: { projectId: split.projectId } })).toBe(
        SPANS,
      )

      const assembled = await assembleAll()

      expect(assembled.map((result) => result.spans)).toEqual([SPANS, SPANS])
      const payload = await payloadOf(split.projectId)
      expect(payload).toBe(await payloadOf(whole.projectId))
      const batch = JSON.parse(payload) as {
        idempotencyKey: string
        executions: { attempt: number; retryOfIndex?: number; spans?: unknown[] }[]
      }
      expect(batch.idempotencyKey).toBe(KEY)
      expect(batch.executions).toHaveLength(CASES)
      expect(batch.executions.every((execution) => execution.spans?.length === STEPS)).toBe(true)
      expect(batch.executions.filter((execution) => execution.attempt === 2)).toHaveLength(4)
      expect(await prisma.otlpTrace.count({ where: { traceId: LARGE_TRACE_ID } })).toBe(2)
    } finally {
      await api.app.close()
    }
  }, 60_000)

  it('makes the same batch whichever order the exports arrive in, and a retry adds nothing', async () => {
    const api = await startApi()
    try {
      const chunks = runChunks()
      expect(chunks).toHaveLength(4)
      expect(chunks[3]!.some((span) => span.name === SPAN_NAMES.run)).toBe(true)

      const orders: [string, number[]][] = [
        ['run span last', [0, 1, 2, 3]],
        ['run span first', [3, 2, 1, 0]],
        ['shuffled, one export retried', [1, 3, 0, 1, 2, 3]],
      ]
      const payloads: string[] = []
      for (const [name, order] of orders) {
        const project = await seedProject()
        for (const index of order) {
          const response = await post(api, project.raw, chunks[index]!)
          expect(response.status, name).toBe(200)
          expect(await answerOf(response), name).toEqual({})
        }
        expect(await traceOf(project.projectId), name).toMatchObject({ spanCount: SPANS })
        await assembleAll()
        payloads.push(await payloadOf(project.projectId))
      }

      expect(new Set(payloads).size).toBe(1)
      expect(JSON.parse(payloads[0]!).executions).toHaveLength(CASES)
    } finally {
      await api.app.close()
    }
  }, 60_000)

  it('waits out the grace period after the run span before it takes the rest', async () => {
    const api = await startApi()
    try {
      const chunks = runChunks()
      const project = await seedProject()
      await post(api, project.raw, chunks[3]!)

      expect(await staging.assembleNext(build, { graceMs: 60_000 })).toBeNull()
      for (const part of chunks.slice(0, 3)) await post(api, project.raw, part)
      await prisma.$executeRaw`
        UPDATE otlp_trace SET run_span_at = run_span_at - interval '61 seconds'
        WHERE project_id = ${project.projectId}::uuid
      `

      expect(await staging.assembleNext(build, { graceMs: 60_000 })).toMatchObject({
        outcome: 'assembled',
        spans: SPANS,
      })
      expect(JSON.parse(await payloadOf(project.projectId)).executions).toHaveLength(CASES)
    } finally {
      await api.app.close()
    }
  })

  it('tells the exporter about spans that arrive after their run was assembled', async () => {
    const api = await startApi()
    try {
      const chunks = runChunks()
      const project = await seedProject()
      for (const part of chunks) await post(api, project.raw, part)
      await assembleAll()

      const retried = await post(api, project.raw, chunks[1]!)
      const straggler = largeRunSpans(CASES + 1, STEPS, KEY).filter(
        (span) => span.spanContext().spanId === (SPANS + 1).toString(16).padStart(16, '0'),
      )
      expect(straggler).toHaveLength(1)
      const late = await post(api, project.raw, straggler)

      expect(await answerOf(retried)).toEqual({})
      expect(late.status).toBe(200)
      expect(await answerOf(late)).toEqual({
        partialSuccess: {
          rejectedSpans: '1',
          errorMessage: '1 spans arrived after their run was assembled',
        },
      })
      expect(await traceOf(project.projectId)).toMatchObject({ state: 'assembled', lateSpans: 1 })
      expect(await prisma.ingestionJob.count({ where: { projectId: project.projectId } })).toBe(1)
    } finally {
      await api.app.close()
    }
  })

  it('expires a trace whose run span never comes, and says so when it does', async () => {
    const api = await startApi()
    try {
      const chunks = runChunks()
      const project = await seedProject()
      for (const part of chunks.slice(0, 3)) await post(api, project.raw, part)

      expect(await staging.expire({ expiryMs: 0 })).toEqual([
        { projectId: project.projectId, traceId: LARGE_TRACE_ID, spans: 1536 },
      ])
      const run = await post(api, project.raw, chunks[3]!)

      expect(await answerOf(run)).toEqual({
        partialSuccess: {
          rejectedSpans: String(chunks[3]!.length),
          errorMessage: `${chunks[3]!.length} spans belong to a trace that expired before its test.run span arrived`,
        },
      })
      expect(await traceOf(project.projectId)).toMatchObject({
        state: 'expired',
        lateSpans: chunks[3]!.length,
      })
      expect(await prisma.otlpStagedSpan.count({ where: { projectId: project.projectId } })).toBe(0)
      expect(await assembleAll()).toEqual([])
    } finally {
      await api.app.close()
    }
  })

  it('keeps one trace id sent to two projects as a run in each, of its own spans', async () => {
    const api = await startApi()
    try {
      const chunks = runChunks()
      const mine = await seedProject()
      const theirs = await seedProject()
      await post(api, mine.raw, chunks[0]!)
      await post(api, theirs.raw, chunks[1]!)
      await post(api, theirs.raw, chunks[3]!)

      expect(await assembleAll()).toMatchObject([
        { projectId: theirs.projectId, spans: chunks[1]!.length + chunks[3]!.length },
      ])
      expect(await traceOf(mine.projectId)).toMatchObject({ state: 'staging', spanCount: 512 })
      expect(await prisma.ingestionJob.count({ where: { projectId: mine.projectId } })).toBe(0)
    } finally {
      await api.app.close()
    }
  })

  it('sheds staging with 503 when it is full, but still takes a run that arrives whole', async () => {
    const api = await startApi({ maxStagedSpans: 512, depthCacheMs: 0 })
    try {
      const chunks = runChunks()
      const project = await seedProject()

      expect((await post(api, project.raw, chunks[0]!)).status).toBe(200)
      const shed = await post(api, project.raw, chunks[1]!)
      const whole = await post(api, project.raw, runSpans())

      expect(shed.status).toBe(503)
      expect(Number(shed.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(await answerOf(shed)).toEqual({ code: 14, message: 'backpressure' })
      expect(whole.status).toBe(200)
      expect(await prisma.otlpStagedSpan.count({ where: { projectId: project.projectId } })).toBe(
        512,
      )
      expect(await prisma.ingestionJob.count({ where: { projectId: project.projectId } })).toBe(1)
    } finally {
      await api.app.close()
    }
  })

  it('enqueues a run the SDK exports whole without staging a span of it', async () => {
    const api = await startApi()
    try {
      const project = await seedProject()
      const response = await post(api, project.raw, runSpans())

      expect(await answerOf(response)).toEqual({})
      expect(await prisma.ingestionJob.count({ where: { projectId: project.projectId } })).toBe(1)
      expect(await prisma.otlpStagedSpan.count()).toBe(0)
      expect(
        await prisma.otlpTrace.findFirstOrThrow({ where: { projectId: project.projectId } }),
      ).toMatchObject({ state: 'assembled', spanCount: runSpans().length })
    } finally {
      await api.app.close()
    }
  })

  it.each(['protobuf', 'json'] as const)(
    'stores a %s run over the limit of one batch in parts of one CI run',
    async (encoding) => {
      const api = await startApi()
      try {
        const project = await seedProject()
        const count = MAX_EXECUTIONS_PER_BATCH + 200
        const spans = largeRunSpans(count, 0, KEY)
        const run = spans.find(({ name }) => name === SPAN_NAMES.run)!
        run.attributes[SPAN_ATTR.traceSpanCount] = spans.length
        const send = () =>
          encoding === 'protobuf'
            ? post(api, project.raw, spans)
            : fetch(api.url, {
                method: 'POST',
                headers: {
                  authorization: `Bearer ${project.raw}`,
                  'content-type': 'application/json',
                },
                body: Buffer.from(JsonTraceSerializer.serializeRequest(spans)!),
              })

        expect((await send()).status).toBe(200)
        expect((await send()).status).toBe(200)
        expect(await prisma.otlpStagedSpan.count()).toBe(0)

        const jobs = await prisma.ingestionJob.findMany({
          where: { projectId: project.projectId },
          orderBy: { idempotencyKey: 'asc' },
        })
        const parts = jobs.map(({ payload }) => acceptedRunBatchSchema.parse(payload))
        expect(parts.map(({ idempotencyKey }) => idempotencyKey)).toEqual([
          `${KEY}-part1`,
          `${KEY}-part2`,
        ])
        expect(parts.map(({ resource }) => resource.ciRunId)).toEqual(['9000559', '9000559'])
        const executions = parts.flatMap((part) => part.executions)
        expect(executions).toHaveLength(count)
        expect(executions.filter(({ retryOfIndex }) => retryOfIndex != null)).toHaveLength(
          Math.floor((count - 15) / 97) + 1,
        )
      } finally {
        await api.app.close()
      }
    },
  )

  it('refuses a span without a trace id in a partial success and keeps the rest', async () => {
    const project = await seedProject()
    const app = buildApp({ prisma })
    const response = await app.inject({
      method: 'POST',
      url: '/v1/traces',
      headers: { authorization: `Bearer ${project.raw}`, 'content-type': 'application/json' },
      payload: {
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    spanId: '00000000000000aa',
                    name: 'GET /api/cart',
                    startTimeUnixNano: '1',
                    endTimeUnixNano: '2',
                  },
                  {
                    traceId: LARGE_TRACE_ID,
                    spanId: '00000000000000ab',
                    name: 'GET /api/cart',
                    startTimeUnixNano: '1',
                    endTimeUnixNano: '2',
                  },
                ],
              },
            ],
          },
        ],
      },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      partialSuccess: { rejectedSpans: '1', errorMessage: '1 spans have no trace id or span id' },
    })
    expect(await prisma.otlpStagedSpan.count({ where: { projectId: project.projectId } })).toBe(1)
    await app.close()
  })
})
