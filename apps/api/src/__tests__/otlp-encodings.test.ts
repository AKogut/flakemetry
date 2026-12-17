import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'

import { MAX_REQUEST_BYTES, OTLP_CONTENT_TYPES } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken, type PrismaClient } from '@flakemetry/db'
import { OTLPTraceExporter as JsonExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { OTLPTraceExporter as ProtobufExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { CompressionAlgorithm } from '@opentelemetry/otlp-exporter-base'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { type AppOptions, buildApp } from '../app'
import { asJson, asProtobuf, decodeStatus, decodeTraceResponse, runSpans } from './otlp-fixtures'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const JSON_TYPE = OTLP_CONTENT_TYPES.json
const PROTOBUF = OTLP_CONTENT_TYPES.protobuf

const GRPC_INVALID_ARGUMENT = 3
const GRPC_PERMISSION_DENIED = 7
const GRPC_RESOURCE_EXHAUSTED = 8
const GRPC_UNIMPLEMENTED = 12
const GRPC_UNAVAILABLE = 14
const GRPC_UNAUTHENTICATED = 16

const inert = (options: Partial<AppOptions> = {}) =>
  buildApp({ prisma: {} as unknown as PrismaClient, ...options })

const send = (
  app: FastifyInstance,
  body: Buffer | string,
  headers: Record<string, string>,
): Promise<LightMyRequestResponse> =>
  app.inject({ method: 'POST', url: '/v1/traces', headers, payload: body })

const statusOf = (response: LightMyRequestResponse) => {
  expect(response.headers['content-type']).toBe(PROTOBUF)
  return decodeStatus(response.rawPayload)
}

const zeros = (bytes: number) => gzipSync(Buffer.alloc(bytes))

const SLOW_RUNNER_MS = 60_000

describe('what /v1/traces takes before it reads a token', () => {
  const app = inert()

  afterAll(async () => {
    await app.close()
  })

  it('answers a content type it does not take with 415 naming the two it does', async () => {
    const unsupported: Record<string, string>[] = [
      { 'content-type': 'text/plain' },
      { 'content-type': 'application/protobuf' },
      { 'content-type': 'application/x-www-form-urlencoded' },
      {},
    ]
    for (const headers of unsupported) {
      const response = await send(app, 'resourceSpans', headers)
      expect(response.statusCode, JSON.stringify(headers)).toBe(415)
      expect(response.headers['accept-post']).toBe(`${JSON_TYPE}, ${PROTOBUF}`)
      expect(response.json()).toMatchObject({ error: 'unsupported_media_type' })
      expect(response.json().message).toContain(`${JSON_TYPE} or ${PROTOBUF}`)
    }
  })

  it('reads the content type without regard to case or parameters', async () => {
    for (const type of ['Application/X-Protobuf', 'application/x-protobuf; proto=otlp']) {
      const response = await send(app, asProtobuf(runSpans()), { 'content-type': type })
      expect(response.statusCode, type).toBe(401)
    }
    const json = await send(app, asJson(runSpans()), { 'content-type': 'APPLICATION/JSON' })
    expect(json.statusCode).toBe(401)
  })

  it('refuses an encoding other than gzip with 415 in the encoding of the request', async () => {
    const json = await send(app, '{}', { 'content-type': JSON_TYPE, 'content-encoding': 'br' })
    expect(json.statusCode).toBe(415)
    expect(json.headers['accept-encoding']).toBe('gzip')
    expect(json.json().message).toContain('"br"')

    const protobuf = await send(app, asProtobuf(runSpans()), {
      'content-type': PROTOBUF,
      'content-encoding': 'deflate',
    })
    expect(protobuf.statusCode).toBe(415)
    expect(protobuf.headers['accept-encoding']).toBe('gzip')
    expect(statusOf(protobuf)).toMatchObject({
      code: GRPC_UNIMPLEMENTED,
      message: expect.stringContaining('"deflate"'),
    })
  })

  it('takes gzip in any case, and identity, for both encodings', async () => {
    for (const encoding of ['gzip', 'GZIP', 'x-gzip']) {
      const json = await send(app, gzipSync(asJson(runSpans())), {
        'content-type': JSON_TYPE,
        'content-encoding': encoding,
      })
      const protobuf = await send(app, gzipSync(asProtobuf(runSpans())), {
        'content-type': PROTOBUF,
        'content-encoding': encoding,
      })
      expect([encoding, json.statusCode, protobuf.statusCode]).toEqual([encoding, 401, 401])
    }
    const identity = await send(app, asProtobuf(runSpans()), {
      'content-type': PROTOBUF,
      'content-encoding': 'identity',
    })
    expect(identity.statusCode).toBe(401)
  })

  it('answers malformed protobuf with 400 and a Status, never a 500', async () => {
    const truncated = asProtobuf(runSpans()).subarray(0, 40)
    for (const body of [
      Buffer.from([0x0a, 0x05, 0x01]),
      Buffer.from([0x0f]),
      Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]),
      truncated,
    ]) {
      const response = await send(app, body, { 'content-type': PROTOBUF })
      expect(response.statusCode, body.toString('hex')).toBe(400)
      expect(statusOf(response)).toMatchObject({
        code: GRPC_INVALID_ARGUMENT,
        message: expect.stringMatching(/^malformed OTLP protobuf payload: /),
      })
    }
  })

  it('says 401 to a protobuf request without a token in a Status', async () => {
    const response = await send(app, asProtobuf(runSpans()), { 'content-type': PROTOBUF })
    expect(response.statusCode).toBe(401)
    expect(statusOf(response)).toEqual({
      code: GRPC_UNAUTHENTICATED,
      message: 'missing or invalid token',
    })
  })

  it('leaves the JSON answers as they were', async () => {
    const response = await send(app, asJson(runSpans()), { 'content-type': JSON_TYPE })
    expect(response.statusCode).toBe(401)
    expect(response.headers['content-type']).toMatch(/^application\/json/)
    expect(response.json()).toEqual({ error: 'unauthorized', message: 'missing or invalid token' })
  })

  it('keeps protobuf off the routes that do not take it', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/ingest',
      headers: { 'content-type': PROTOBUF },
      payload: asProtobuf(runSpans()),
    })
    expect(response.statusCode).toBe(415)
  })
})

describe('the size of a /v1/traces body, in either encoding', () => {
  let socketBomb: Buffer<ArrayBuffer>

  beforeAll(() => {
    socketBomb = zeros(256 * 1024 * 1024)
  }, SLOW_RUNNER_MS)

  it('refuses a gzip bomb with 413 once it inflates past the body limit', async () => {
    const app = inert()
    const bomb = zeros(64 * 1024 * 1024)
    expect(bomb.length).toBeLessThan(128 * 1024)

    const json = await send(app, bomb, { 'content-type': JSON_TYPE, 'content-encoding': 'gzip' })
    const protobuf = await send(app, bomb, { 'content-type': PROTOBUF, 'content-encoding': 'gzip' })

    expect(json.statusCode).toBe(413)
    expect(protobuf.statusCode).toBe(413)
    expect(statusOf(protobuf).code).toBe(GRPC_RESOURCE_EXHAUSTED)
    await app.close()
  })

  it('counts a gzip body unpacked, by the limit the SDK cuts a run by', async () => {
    const app = inert()
    const padded = (bytes: number) => Buffer.from('{"resourceSpans":[]}'.padEnd(bytes))
    const status = async (body: Buffer, headers: Record<string, string> = {}) =>
      (await send(app, body, { 'content-type': JSON_TYPE, ...headers })).statusCode
    const gzip = { 'content-encoding': 'gzip' }

    const largest = padded(MAX_REQUEST_BYTES)
    const tooLarge = padded(MAX_REQUEST_BYTES + 1)

    expect(await status(largest)).toBe(401)
    expect(await status(gzipSync(largest), gzip)).toBe(401)
    expect(await status(tooLarge)).toBe(413)
    expect(await status(gzipSync(tooLarge), gzip)).toBe(413)
    await app.close()
  })

  it('refuses with 413 at the decompression ceiling when it is the lower bound', async () => {
    const app = inert({ maxDecompressedBytes: 1024 })
    const bomb = zeros(64 * 1024)

    const json = await send(app, bomb, { 'content-type': JSON_TYPE, 'content-encoding': 'gzip' })
    const protobuf = await send(app, bomb, { 'content-type': PROTOBUF, 'content-encoding': 'gzip' })

    expect(json.statusCode).toBe(413)
    expect(protobuf.statusCode).toBe(413)
    expect(statusOf(protobuf).message).toBe('decompressed body exceeds limit')
    await app.close()
  })

  it('refuses a body over the limit before decoding it, in either encoding', async () => {
    const app = inert({ bodyLimitBytes: 1024 })
    const json = await send(app, asJson(runSpans()), { 'content-type': JSON_TYPE })
    const protobuf = await send(app, asProtobuf(runSpans()), { 'content-type': PROTOBUF })

    expect(asProtobuf(runSpans()).length).toBeGreaterThan(1024)
    expect(json.statusCode).toBe(413)
    expect(protobuf.statusCode).toBe(413)
    expect(statusOf(protobuf).code).toBe(GRPC_RESOURCE_EXHAUSTED)
    await app.close()
  })

  it(
    'answers a gzip bomb over a socket with 413 and keeps serving',
    async () => {
      const app = inert()
      await app.listen({ host: '127.0.0.1', port: 0 })
      const { port } = app.server.address() as AddressInfo
      const base = `http://127.0.0.1:${port}`

      try {
        for (const type of [JSON_TYPE, PROTOBUF]) {
          const response = await fetch(`${base}/v1/traces`, {
            method: 'POST',
            headers: { 'content-type': type, 'content-encoding': 'gzip' },
            body: socketBomb,
          })
          expect([type, response.status]).toEqual([type, 413])
          expect(response.headers.get('content-type')).toContain(type)
          await response.arrayBuffer()
        }
        expect((await fetch(`${base}/health`)).status).toBe(200)
      } finally {
        await app.close()
      }
    },
    SLOW_RUNNER_MS,
  )
})

const seedProject = async (scopes: string[] = ['ingest']) => {
  const slug = `otlp-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(raw), scopes },
  })
  return { raw, projectId: project.id }
}

const exportOver = (exporter: SpanExporter, spans: ReadableSpan[]) =>
  new Promise<{ code: number; error?: Error }>((resolve) => {
    exporter.export(spans, (result) => resolve(result))
  })

const payloadOf = async (projectId: string): Promise<string> => {
  const job = await prisma.ingestionJob.findFirstOrThrow({ where: { projectId } })
  return JSON.stringify(job.payload)
}

describe.skipIf(!hasDb)('/v1/traces with a token, in either encoding', () => {
  beforeEach(async () => {
    await prisma.ingestionJob.deleteMany()
    await prisma.ingestToken.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('enqueues the same batch for the same spans from the JSON and the protobuf exporter', async () => {
    const app = buildApp({ prisma })
    await app.listen({ host: '127.0.0.1', port: 0 })
    const { port } = app.server.address() as AddressInfo
    const url = `http://127.0.0.1:${port}/v1/traces`
    const spans = runSpans()

    try {
      const deliveries = [
        {
          name: 'json',
          make: (h: Record<string, string>) => new JsonExporter({ url, headers: h }),
        },
        {
          name: 'json, gzip',
          make: (h: Record<string, string>) =>
            new JsonExporter({ url, headers: h, compression: CompressionAlgorithm.GZIP }),
        },
        {
          name: 'protobuf',
          make: (h: Record<string, string>) => new ProtobufExporter({ url, headers: h }),
        },
        {
          name: 'protobuf, gzip',
          make: (h: Record<string, string>) =>
            new ProtobufExporter({ url, headers: h, compression: CompressionAlgorithm.GZIP }),
        },
      ]

      const payloads: string[] = []
      for (const delivery of deliveries) {
        const { raw, projectId } = await seedProject()
        const exporter = delivery.make({ authorization: `Bearer ${raw}` })
        const result = await exportOver(exporter, spans)
        await exporter.shutdown()
        expect(result, delivery.name).toEqual({ code: 0 })
        payloads.push(await payloadOf(projectId))
      }

      expect(new Set(payloads).size).toBe(1)
      expect(JSON.parse(payloads[0]!)).toMatchObject({ idempotencyKey: 'gh-9000001-2' })
    } finally {
      await app.close()
    }
  })

  it('answers a protobuf export with an empty ExportTraceServiceResponse', async () => {
    const { raw, projectId } = await seedProject()
    const app = buildApp({ prisma })
    const response = await send(app, asProtobuf(runSpans()), {
      authorization: `Bearer ${raw}`,
      'content-type': PROTOBUF,
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toBe(PROTOBUF)
    expect(response.rawPayload).toHaveLength(0)
    expect(decodeTraceResponse(response.rawPayload)).toEqual({})
    expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(1)
    await app.close()
  })

  it('treats a request that carries no spans as a success and enqueues nothing', async () => {
    const { raw, projectId } = await seedProject()
    const app = buildApp({ prisma })
    const headers = { authorization: `Bearer ${raw}` }

    const protobuf = await send(app, Buffer.alloc(0), { ...headers, 'content-type': PROTOBUF })
    const json = await send(app, '{"resourceSpans":[]}', { ...headers, 'content-type': JSON_TYPE })

    expect([protobuf.statusCode, json.statusCode]).toEqual([200, 200])
    expect(json.json()).toEqual({})
    expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(0)
    await app.close()
  })

  it('answers a protobuf export without the run span with success and holds it', async () => {
    const { raw, projectId } = await seedProject()
    const app = buildApp({ prisma })
    const withoutRun = runSpans().filter((span) => span.name !== 'test.run')
    const response = await send(app, asProtobuf(withoutRun), {
      authorization: `Bearer ${raw}`,
      'content-type': PROTOBUF,
    })

    expect(response.statusCode).toBe(200)
    expect(response.rawPayload).toHaveLength(0)
    expect(await prisma.otlpStagedSpan.count({ where: { projectId } })).toBe(withoutRun.length)
    expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(0)
    await app.close()
  })

  it('reports a request it cannot map with 400 and the reason in a Status', async () => {
    const { raw } = await seedProject()
    const app = buildApp({ prisma })
    const untitled = runSpans()
      .filter((span) => span.name !== 'test.run')
      .map((span) => {
        if (span.name !== 'test.case') return span
        const attributes = Object.fromEntries(
          Object.entries(span.attributes).filter(([key]) => key !== 'test.title'),
        )
        return Object.assign(Object.create(Object.getPrototypeOf(span) as object) as ReadableSpan, {
          ...span,
          attributes,
        })
      })
    const response = await send(app, asProtobuf(untitled), {
      authorization: `Bearer ${raw}`,
      'content-type': PROTOBUF,
    })

    expect(response.statusCode).toBe(400)
    expect(statusOf(response)).toEqual({
      code: GRPC_INVALID_ARGUMENT,
      message: 'test.case span missing required attributes',
    })
    await app.close()
  })

  it('says 403 in a Status to a token without the ingest scope', async () => {
    const { raw } = await seedProject(['read'])
    const app = buildApp({ prisma })
    const response = await send(app, asProtobuf(runSpans()), {
      authorization: `Bearer ${raw}`,
      'content-type': PROTOBUF,
    })

    expect(response.statusCode).toBe(403)
    expect(statusOf(response).code).toBe(GRPC_PERMISSION_DENIED)
    await app.close()
  })

  it('counts both encodings against one per-project limit and says when to retry', async () => {
    const { raw } = await seedProject()
    const app = buildApp({ prisma, rateLimit: { max: 1, windowMs: 60_000 } })
    const headers = { authorization: `Bearer ${raw}` }

    const json = await send(app, asJson(runSpans('run-000001')), {
      ...headers,
      'content-type': JSON_TYPE,
    })
    const protobuf = await send(app, asProtobuf(runSpans('run-000002')), {
      ...headers,
      'content-type': PROTOBUF,
    })

    expect(json.statusCode).toBe(200)
    expect(protobuf.statusCode).toBe(429)
    expect(Number(protobuf.headers['retry-after'])).toBeGreaterThan(0)
    expect(statusOf(protobuf)).toEqual({ code: GRPC_RESOURCE_EXHAUSTED, message: 'rate_limited' })
    await app.close()
  })

  it('sheds a protobuf export with 503 and Retry-After under backpressure', async () => {
    const { raw } = await seedProject()
    const app = buildApp({ prisma, maxQueueDepth: 1, depthCacheMs: 0 })
    const headers = { authorization: `Bearer ${raw}`, 'content-type': PROTOBUF }

    expect((await send(app, asProtobuf(runSpans('run-000001')), headers)).statusCode).toBe(200)
    const shed = await send(app, asProtobuf(runSpans('run-000002')), headers)

    expect(shed.statusCode).toBe(503)
    expect(Number(shed.headers['retry-after'])).toBeGreaterThan(0)
    expect(statusOf(shed)).toEqual({ code: GRPC_UNAVAILABLE, message: 'backpressure' })
    await app.close()
  })

  it('counts failed protobuf authentication and refuses the address before the lookup', async () => {
    const { raw } = await seedProject()
    const app = buildApp({ prisma, failedAuthLimit: { max: 2, windowMs: 60_000 } })
    const body = asProtobuf(runSpans())
    const as = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': PROTOBUF })

    expect((await send(app, body, as('fm_wrong_1'))).statusCode).toBe(401)
    expect((await send(app, body, as('fm_wrong_2'))).statusCode).toBe(401)
    const refused = await send(app, body, as(raw))

    expect(refused.statusCode).toBe(429)
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0)
    expect(statusOf(refused)).toEqual({
      code: GRPC_RESOURCE_EXHAUSTED,
      message: 'too many failed authentications from this address',
    })
    await app.close()
  })

  it('applies the per-address ceiling to protobuf requests', async () => {
    const { raw } = await seedProject()
    const app = buildApp({ prisma, addressLimit: { max: 2, windowMs: 60_000 } })
    const headers = { authorization: `Bearer ${raw}`, 'content-type': PROTOBUF }

    expect((await send(app, asProtobuf(runSpans('run-000001')), headers)).statusCode).toBe(200)
    expect((await send(app, asProtobuf(runSpans('run-000002')), headers)).statusCode).toBe(200)
    const refused = await send(app, asProtobuf(runSpans('run-000003')), headers)

    expect(refused.statusCode).toBe(429)
    expect(statusOf(refused).message).toBe('too many requests from this address')
    await app.close()
  })
})
