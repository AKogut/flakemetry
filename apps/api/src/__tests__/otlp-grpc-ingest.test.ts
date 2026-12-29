import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'

import {
  acceptedRunBatchSchema,
  assembleOtlpRun,
  MAX_EXECUTIONS_PER_BATCH,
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
import { Metadata, status } from '@grpc/grpc-js'
import { OTLPTraceExporter as GrpcExporter } from '@opentelemetry/exporter-trace-otlp-grpc'
import { OTLPTraceExporter as JsonExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { OTLPTraceExporter as ProtobufExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { CompressionAlgorithm } from '@opentelemetry/otlp-exporter-base'
import { BatchSpanProcessor, type ReadableSpan, type SpanExporter } from '@opentelemetry/sdk-trace'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import { type AppOptions, buildApp } from '../app'
import { createOtlpGrpcServer, type OtlpGrpcServer } from '../otlp-grpc'
import { asJson, asProtobuf, decodeTraceResponse, runSpans } from './otlp-fixtures'
import { exportOverGrpc, retryInfoFrom, richStatusFrom } from './otlp-grpc-client'
import { chunk, emitLargeRun, largeRunProvider, largeRunSpans } from './otlp-large-run'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const staging = new OtlpStaging(prisma)

const RETRY_INFO = 'type.googleapis.com/google.rpc.RetryInfo'
const CASES = 400
const STEPS = 3
const SPANS = 1 + CASES * (STEPS + 1)
const KEY = 'otel-grpc-9000568-1'

interface Stack {
  app: FastifyInstance
  grpc: OtlpGrpcServer
  grpcPort: number
  tracesUrl: string
}

const stacks: Stack[] = []

const startStack = async (options: Partial<AppOptions> = {}): Promise<Stack> => {
  const app = buildApp({ prisma, ...options })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const { port } = app.server.address() as AddressInfo
  const grpc = createOtlpGrpcServer(app)
  const grpcPort = await grpc.listen('127.0.0.1', 0)
  const stack = { app, grpc, grpcPort, tracesUrl: `http://127.0.0.1:${port}/v1/traces` }
  stacks.push(stack)
  return stack
}

const seedProject = async (scopes: string[] = ['ingest']) => {
  const slug = `grpc-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(raw), scopes },
  })
  return { raw, projectId: project.id }
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

const grpcMetadata = (token: string): Metadata => {
  const metadata = new Metadata()
  metadata.set('authorization', `Bearer ${token}`)
  return metadata
}

const exportWith = (exporter: SpanExporter, spans: ReadableSpan[]) =>
  new Promise<{ code: number; error?: Error }>((resolve) => {
    exporter.export(spans, (result) => resolve(result))
  })

const payloadOf = async (projectId: string): Promise<string> => {
  const job = await prisma.ingestionJob.findFirstOrThrow({ where: { projectId } })
  return JSON.stringify(job.payload)
}

const build = (trace: StagedTrace) => {
  const batch = assembleOtlpRun(trace.resources, trace.spans)
  const { idempotencyKey } = batch
  const payload = JSON.parse(JSON.stringify(batch)) as Prisma.InputJsonValue
  return { idempotencyKey, parts: [{ idempotencyKey, payload }] }
}

const assembleAll = async () => {
  const results = []
  for (;;) {
    const result = await staging.assembleNext(build, { graceMs: 0 })
    if (!result) return results
    results.push(result)
  }
}

describe.skipIf(!hasDb)('OTLP over gRPC with a token', () => {
  beforeEach(async () => {
    await prisma.ingestionJob.deleteMany()
    await prisma.ingestToken.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterEach(async () => {
    await Promise.all(
      stacks.splice(0).map(async (stack) => {
        await stack.grpc.close(1_000)
        await stack.app.close()
      }),
    )
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('enqueues the same batch from the gRPC exporter as from both HTTP exporters', async () => {
    const stack = await startStack()
    const grpcUrl = `http://127.0.0.1:${stack.grpcPort}`
    const spans = runSpans()
    const deliveries: [string, (token: string) => SpanExporter][] = [
      ['http json', (token) => new JsonExporter({ url: stack.tracesUrl, headers: bearer(token) })],
      [
        'http protobuf',
        (token) => new ProtobufExporter({ url: stack.tracesUrl, headers: bearer(token) }),
      ],
      ['grpc', (token) => new GrpcExporter({ url: grpcUrl, metadata: grpcMetadata(token) })],
      [
        'grpc, gzip',
        (token) =>
          new GrpcExporter({
            url: grpcUrl,
            metadata: grpcMetadata(token),
            compression: CompressionAlgorithm.GZIP,
          }),
      ],
    ]

    const payloads: string[] = []
    for (const [name, make] of deliveries) {
      const { raw, projectId } = await seedProject()
      const exporter = make(raw)
      const result = await exportWith(exporter, spans)
      await exporter.shutdown()
      expect(result, name).toEqual({ code: 0 })
      payloads.push(await payloadOf(projectId))
    }

    expect(new Set(payloads).size).toBe(1)
    expect(JSON.parse(payloads[0]!)).toMatchObject({ idempotencyKey: 'gh-9000001-2' })
  })

  it('answers an export with an empty ExportTraceServiceResponse and enqueues it once', async () => {
    const stack = await startStack()
    const { raw, projectId } = await seedProject()

    const first = await exportOverGrpc(stack.grpcPort, asProtobuf(runSpans()), bearer(raw))
    const again = await exportOverGrpc(stack.grpcPort, asProtobuf(runSpans()), bearer(raw))
    const overHttp = await fetch(stack.tracesUrl, {
      method: 'POST',
      headers: { ...bearer(raw), 'content-type': 'application/json' },
      body: asJson(runSpans()),
    })

    expect(first).toMatchObject({ code: status.OK })
    expect(first.response).toHaveLength(0)
    expect(again.code).toBe(status.OK)
    expect(overHttp.status).toBe(200)
    expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(1)
  })

  it('treats an export that carries no spans as a success and stores nothing', async () => {
    const stack = await startStack()
    const { raw, projectId } = await seedProject()
    const answer = await exportOverGrpc(stack.grpcPort, Buffer.alloc(0), bearer(raw))

    expect(answer.code).toBe(status.OK)
    expect(answer.response).toHaveLength(0)
    expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(0)
    expect(await prisma.otlpStagedSpan.count({ where: { projectId } })).toBe(0)
  })

  it('answers a token without the ingest scope with PERMISSION_DENIED and a wrong one with UNAUTHENTICATED', async () => {
    const stack = await startStack()
    const { raw } = await seedProject(['read'])

    const denied = await exportOverGrpc(stack.grpcPort, asProtobuf(runSpans()), bearer(raw))
    const wrong = await exportOverGrpc(
      stack.grpcPort,
      asProtobuf(runSpans()),
      bearer(`fm_${'0'.repeat(48)}`),
    )

    expect(denied).toMatchObject({
      code: status.PERMISSION_DENIED,
      details: 'this endpoint needs the "ingest" scope',
    })
    expect(wrong.code).toBe(status.UNAUTHENTICATED)
    expect(await prisma.ingestionJob.count()).toBe(0)
  })

  it('reports spans it cannot map with INVALID_ARGUMENT and the reason', async () => {
    const stack = await startStack()
    const { raw } = await seedProject()
    const untitled = runSpans()
      .filter((span) => span.name !== SPAN_NAMES.run)
      .map((span) => {
        if (span.name !== SPAN_NAMES.case) return span
        const attributes = Object.fromEntries(
          Object.entries(span.attributes).filter(([key]) => key !== 'test.title'),
        )
        return Object.assign(Object.create(Object.getPrototypeOf(span) as object) as ReadableSpan, {
          ...span,
          attributes,
        })
      })
    const answer = await exportOverGrpc(stack.grpcPort, asProtobuf(untitled), bearer(raw))

    expect(answer).toMatchObject({
      code: status.INVALID_ARGUMENT,
      details: 'test.case span missing required attributes',
    })
    expect(richStatusFrom(answer.trailers)?.details).toEqual([])
  })

  it('refuses a test whose date cannot be real, and names the span and the reason', async () => {
    const stack = await startStack()
    const { raw } = await seedProject()
    const early = runSpans().map((span) =>
      span.name === SPAN_NAMES.case
        ? Object.assign(Object.create(Object.getPrototypeOf(span) as object) as ReadableSpan, {
            ...span,
            startTime: [7, 0],
            endTime: [8, 0],
          })
        : span,
    )
    const answer = await exportOverGrpc(stack.grpcPort, asProtobuf(early), bearer(raw))

    expect(answer).toMatchObject({
      code: status.INVALID_ARGUMENT,
      details: expect.stringMatching(/^test\.case span \w+: startedAt: .*2000 or later/),
    })
    expect(await prisma.ingestionJob.count()).toBe(0)
  })

  it('refuses a number of spans that cannot be stored, over HTTP as well', async () => {
    const stack = await startStack()
    const { raw, projectId } = await seedProject()
    const spans = runSpans()
    const run = spans.find((span) => span.name === SPAN_NAMES.run)!
    run.attributes['flakemetry.trace.span_count'] = 2_147_483_648
    const problem = `test.run span ${run.spanContext().spanId}: flakemetry.trace.span_count: a number can be at most 2147483647`

    const overGrpc = await exportOverGrpc(stack.grpcPort, asProtobuf(spans), bearer(raw))
    const overHttp = await fetch(stack.tracesUrl, {
      method: 'POST',
      headers: { ...bearer(raw), 'content-type': 'application/json' },
      body: asJson(spans),
    })

    expect(overGrpc).toMatchObject({ code: status.INVALID_ARGUMENT, details: problem })
    expect(overHttp.status).toBe(400)
    expect(await overHttp.json()).toMatchObject({ partialSuccess: { errorMessage: problem } })
    expect(await prisma.otlpTrace.count({ where: { projectId } })).toBe(0)
  })

  it('counts gRPC and HTTP against one per-project limit and says when to retry', async () => {
    const stack = await startStack({ rateLimit: { max: 1, windowMs: 60_000 } })
    const { raw } = await seedProject()

    const http = await fetch(stack.tracesUrl, {
      method: 'POST',
      headers: { ...bearer(raw), 'content-type': 'application/json' },
      body: asJson(runSpans('run-000001')),
    })
    const grpc = await exportOverGrpc(
      stack.grpcPort,
      asProtobuf(runSpans('run-000002')),
      bearer(raw),
    )

    expect(http.status).toBe(200)
    expect(grpc).toMatchObject({ code: status.RESOURCE_EXHAUSTED, details: 'rate_limited' })
    const retry = richStatusFrom(grpc.trailers)
    expect(retry?.code).toBe(status.RESOURCE_EXHAUSTED)
    expect(retry?.details[0]?.typeUrl).toBe(RETRY_INFO)
    expect(retry?.details[0]?.retryDelaySeconds).toBeGreaterThan(0)
    expect(retry?.details[0]?.retryDelaySeconds).toBeLessThanOrEqual(60)
    expect(retryInfoFrom(grpc.trailers)).toBe(retry?.details[0]?.retryDelaySeconds)
  })

  it('sheds an export with UNAVAILABLE and RetryInfo under queue backpressure', async () => {
    const stack = await startStack({ maxQueueDepth: 1, depthCacheMs: 0 })
    const { raw } = await seedProject()

    const first = await exportOverGrpc(
      stack.grpcPort,
      asProtobuf(runSpans('run-000001')),
      bearer(raw),
    )
    const shed = await exportOverGrpc(
      stack.grpcPort,
      asProtobuf(runSpans('run-000002')),
      bearer(raw),
    )

    expect(first.code).toBe(status.OK)
    expect(shed).toMatchObject({ code: status.UNAVAILABLE, details: 'backpressure' })
    expect(richStatusFrom(shed.trailers)?.details).toEqual([
      { typeUrl: RETRY_INFO, retryDelaySeconds: 1 },
    ])
    expect(retryInfoFrom(shed.trailers)).toBe(1)
  })

  it('stores a run over the limit of one batch in parts of one CI run', async () => {
    const stack = await startStack()
    const { raw, projectId } = await seedProject()
    const spans = largeRunSpans(MAX_EXECUTIONS_PER_BATCH + 1, 0, KEY)
    spans.find(({ name }) => name === SPAN_NAMES.run)!.attributes[SPAN_ATTR.traceSpanCount] =
      spans.length

    const answer = await exportOverGrpc(stack.grpcPort, asProtobuf(spans), bearer(raw))

    expect(answer.code).toBe(status.OK)
    const jobs = await prisma.ingestionJob.findMany({
      where: { projectId },
      orderBy: { idempotencyKey: 'asc' },
    })
    expect(jobs.map(({ idempotencyKey }) => idempotencyKey)).toEqual([
      `${KEY}-part1`,
      `${KEY}-part2`,
    ])
    const sizes = jobs.map(({ payload }) => acceptedRunBatchSchema.parse(payload).executions.length)
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(MAX_EXECUTIONS_PER_BATCH + 1)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_EXECUTIONS_PER_BATCH)
  })

  it('sheds staging with UNAVAILABLE when it is full, but still takes a run that arrives whole', async () => {
    const stack = await startStack({ maxStagedSpans: 512, depthCacheMs: 0 })
    const { raw, projectId } = await seedProject()
    const chunks = chunk(largeRunSpans(CASES, STEPS, KEY), 512)

    const held = await exportOverGrpc(stack.grpcPort, asProtobuf(chunks[0]!), bearer(raw))
    const shed = await exportOverGrpc(stack.grpcPort, asProtobuf(chunks[1]!), bearer(raw))
    const whole = await exportOverGrpc(stack.grpcPort, asProtobuf(runSpans()), bearer(raw))

    expect(held.code).toBe(status.OK)
    expect(shed).toMatchObject({ code: status.UNAVAILABLE, details: 'backpressure' })
    expect(richStatusFrom(shed.trailers)?.details[0]?.typeUrl).toBe(RETRY_INFO)
    expect(whole.code).toBe(status.OK)
    expect(await prisma.otlpStagedSpan.count({ where: { projectId } })).toBe(512)
    expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(1)
  })

  it('assembles a run the gRPC exporter splits into the batch HTTP gets in one export', async () => {
    const stack = await startStack()
    const split = await seedProject()
    const whole = await seedProject()

    let exports = 0
    const exporter = new GrpcExporter({
      url: `http://127.0.0.1:${stack.grpcPort}`,
      metadata: grpcMetadata(split.raw),
      compression: CompressionAlgorithm.GZIP,
    })
    const send = exporter.export.bind(exporter)
    exporter.export = (spans, done) => {
      exports += 1
      send(spans, done)
    }
    const provider = largeRunProvider(KEY, [new BatchSpanProcessor({ exporter })])
    expect(emitLargeRun(provider, CASES, STEPS)).toBe(SPANS)
    await provider.forceFlush()
    await provider.shutdown()

    const oneExport = await fetch(stack.tracesUrl, {
      method: 'POST',
      headers: { ...bearer(whole.raw), 'content-type': 'application/json' },
      body: asJson(largeRunSpans(CASES, STEPS, KEY)),
    })

    expect(exports).toBe(4)
    expect(oneExport.status).toBe(200)
    expect(await prisma.otlpStagedSpan.count({ where: { projectId: split.projectId } })).toBe(SPANS)
    expect((await assembleAll()).map((result) => result.spans)).toEqual([SPANS, SPANS])
    const payload = await payloadOf(split.projectId)
    expect(payload).toBe(await payloadOf(whole.projectId))
    expect(JSON.parse(payload).executions).toHaveLength(CASES)
  }, 60_000)

  it('answers spans that arrive after their run was assembled with a partial success', async () => {
    const stack = await startStack()
    const { raw, projectId } = await seedProject()
    const chunks = chunk(largeRunSpans(CASES, STEPS, KEY), 512)
    for (const part of chunks) {
      expect((await exportOverGrpc(stack.grpcPort, asProtobuf(part), bearer(raw))).code).toBe(
        status.OK,
      )
    }
    await assembleAll()

    const retried = await exportOverGrpc(stack.grpcPort, asProtobuf(chunks[1]!), bearer(raw))
    const straggler = largeRunSpans(CASES + 1, STEPS, KEY).filter(
      (span) => span.spanContext().spanId === (SPANS + 1).toString(16).padStart(16, '0'),
    )
    const late = await exportOverGrpc(stack.grpcPort, asProtobuf(straggler), bearer(raw))

    expect(retried.code).toBe(status.OK)
    expect(retried.response).toHaveLength(0)
    expect(late.code).toBe(status.OK)
    expect(decodeTraceResponse(late.response!)).toEqual({
      partialSuccess: {
        rejectedSpans: '1',
        errorMessage: '1 spans arrived after their run was assembled',
      },
    })
    expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(1)
  })

  it('holds one trace sent over both transports as one run', async () => {
    const stack = await startStack()
    const { raw, projectId } = await seedProject()
    const reference = await seedProject()
    const chunks = chunk(largeRunSpans(CASES, STEPS, KEY), 512)

    for (const [index, part] of chunks.entries()) {
      if (index % 2 === 0) {
        expect((await exportOverGrpc(stack.grpcPort, asProtobuf(part), bearer(raw))).code).toBe(
          status.OK,
        )
      } else {
        const response = await fetch(stack.tracesUrl, {
          method: 'POST',
          headers: { ...bearer(raw), 'content-type': 'application/json' },
          body: asJson(part),
        })
        expect(response.status).toBe(200)
      }
      expect(
        (await exportOverGrpc(stack.grpcPort, asProtobuf(part), bearer(reference.raw))).code,
      ).toBe(status.OK)
    }

    expect((await assembleAll()).map((result) => result.spans)).toEqual([SPANS, SPANS])
    expect(await payloadOf(projectId)).toBe(await payloadOf(reference.projectId))
  }, 60_000)
})
