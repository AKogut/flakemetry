import { deflateSync, gzipSync } from 'node:zlib'

import { OTLP_GRPC } from '@flakemetry/contracts'
import type { PrismaClient } from '@flakemetry/db'
import { Metadata, status } from '@grpc/grpc-js'
import Fastify from 'fastify'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { type AppOptions, buildApp } from '../app'
import {
  answerExport,
  clientAddressResolver,
  createOtlpGrpcServer,
  failureStatus,
  forwardedFor,
  httpEquivalent,
  type OtlpGrpcServer,
  parseGrpcPort,
  refusedAddress,
  tokenFrom,
} from '../otlp-grpc'
import { apiMetrics } from '../telemetry'
import type { TrustProxy } from '../trust-proxy'
import { asProtobuf, decodeTraceResponse, runSpans } from './otlp-fixtures'
import {
  exportOverGrpc,
  rawExport,
  retryInfoFrom,
  richStatusFrom,
  richStatusOf,
} from './otlp-grpc-client'

const RETRY_INFO = 'type.googleapis.com/google.rpc.RetryInfo'

const metadataOf = (entries: [string, string | Buffer][]): Metadata => {
  const metadata = new Metadata()
  for (const [key, value] of entries) metadata.add(key, value)
  return metadata
}

describe('what an export outcome is answered with over gRPC', () => {
  it('answers an accepted export with an ExportTraceServiceResponse, partial success included', () => {
    const whole = answerExport({ kind: 'accepted' })
    const partial = answerExport({
      kind: 'accepted',
      partialSuccess: { rejectedSpans: '2', errorMessage: '2 spans arrived late' },
    })

    expect(whole.ok && whole.response.length).toBe(0)
    expect(partial.ok).toBe(true)
    expect(decodeTraceResponse(partial.ok ? partial.response : new Uint8Array(0))).toEqual({
      partialSuccess: { rejectedSpans: '2', errorMessage: '2 spans arrived late' },
    })
  })

  it('gives each refusal the code the OTLP specification lists for it', () => {
    expect(answerExport({ kind: 'unauthenticated' })).toEqual({
      ok: false,
      code: status.UNAUTHENTICATED,
      details: 'missing or invalid token',
    })
    expect(answerExport({ kind: 'forbidden' })).toEqual({
      ok: false,
      code: status.PERMISSION_DENIED,
      details: 'this endpoint needs the "ingest" scope',
    })
    expect(answerExport({ kind: 'invalid', problem: 'malformed OTLP payload' })).toEqual({
      ok: false,
      code: status.INVALID_ARGUMENT,
      details: 'malformed OTLP payload',
    })
    expect(
      answerExport({ kind: 'refused', status: 429, reason: 'rate_limited', retryAfterMs: 4_200 }),
    ).toEqual({
      ok: false,
      code: status.RESOURCE_EXHAUSTED,
      details: 'rate_limited',
      retryAfterMs: 4_200,
    })
    expect(
      answerExport({ kind: 'refused', status: 503, reason: 'backpressure', retryAfterMs: 1_000 }),
    ).toEqual({ ok: false, code: status.UNAVAILABLE, details: 'backpressure', retryAfterMs: 1_000 })
    expect(
      refusedAddress({ message: 'too many requests from this address', retryAfterMs: 1 }),
    ).toEqual({
      code: status.RESOURCE_EXHAUSTED,
      details: 'too many requests from this address',
      retryAfterMs: 1,
    })
  })

  it('carries a google.rpc.Status in the trailers, with RetryInfo when the client may retry', () => {
    const throttled = failureStatus({
      code: status.RESOURCE_EXHAUSTED,
      details: 'rate_limited',
      retryAfterMs: 4_200,
    })
    const final = failureStatus({ code: status.INVALID_ARGUMENT, details: 'malformed' })

    expect(throttled).toMatchObject({ code: status.RESOURCE_EXHAUSTED, details: 'rate_limited' })
    expect(richStatusFrom(throttled.metadata)).toEqual({
      code: status.RESOURCE_EXHAUSTED,
      message: 'rate_limited',
      details: [{ typeUrl: RETRY_INFO, retryDelaySeconds: 5 }],
    })
    expect(richStatusFrom(final.metadata)).toEqual({
      code: status.INVALID_ARGUMENT,
      message: 'malformed',
      details: [],
    })
    expect(retryInfoFrom(throttled.metadata)).toBe(5)
    expect(retryInfoFrom(final.metadata)).toBeUndefined()
    expect(
      richStatusOf(
        failureStatus({ ...final, retryAfterMs: 1 }).metadata.get(
          'grpc-status-details-bin',
        )[0] as Buffer,
      ).details,
    ).toEqual([{ typeUrl: RETRY_INFO, retryDelaySeconds: 1 }])
  })
})

describe('the metadata of an export', () => {
  it('reads the token from authorization: Bearer, as the HTTP routes read the header', () => {
    expect(tokenFrom(metadataOf([['authorization', 'Bearer fm_abc']]))).toBe('fm_abc')
    expect(tokenFrom(metadataOf([['authorization', 'bearer fm_abc']]))).toBe('fm_abc')
    expect(tokenFrom(metadataOf([['Authorization', 'Bearer fm_abc']]))).toBe('fm_abc')
    expect(tokenFrom(metadataOf([['authorization', 'Basic Zm06YWJj']]))).toBeNull()
    expect(tokenFrom(metadataOf([['authorization', 'Bearer']]))).toBeNull()
    expect(tokenFrom(metadataOf([['authorization', 'fm_abc']]))).toBeNull()
    expect(tokenFrom(metadataOf([]))).toBeNull()
    expect(
      tokenFrom(
        metadataOf([
          ['authorization', 'Bearer fm_first'],
          ['authorization', 'Bearer fm_second'],
        ]),
      ),
    ).toBe('fm_first')
  })

  it('joins every x-forwarded-for value the way Node joins repeated headers', () => {
    expect(forwardedFor(metadataOf([]))).toBeUndefined()
    expect(forwardedFor(metadataOf([['x-forwarded-for', '203.0.113.7']]))).toBe('203.0.113.7')
    expect(
      forwardedFor(
        metadataOf([
          ['x-forwarded-for', '203.0.113.7'],
          ['x-forwarded-for', '10.0.0.2'],
        ]),
      ),
    ).toBe('203.0.113.7, 10.0.0.2')
  })

  it('takes the client address by the same trust rules Fastify applies to HTTP', async () => {
    const settings: TrustProxy[] = [false, true, ['loopback'], ['10.0.0.0/8', 'uniquelocal']]
    const cases: [string, string | undefined][] = [
      ['127.0.0.1', undefined],
      ['127.0.0.1', '203.0.113.7'],
      ['127.0.0.1', '203.0.113.7, 198.51.100.2'],
      ['10.1.2.3', '203.0.113.7'],
      ['10.1.2.3', '203.0.113.7, 10.9.9.9'],
      ['192.168.4.4', '6.6.6.6, 203.0.113.7'],
      ['203.0.113.9', '6.6.6.6'],
      ['::1', '2001:db8::1'],
    ]
    for (const trustProxy of settings) {
      const http = Fastify({ trustProxy })
      http.get('/ip', async (request) => request.ip)
      const resolve = clientAddressResolver(trustProxy)
      for (const [peer, forwarded] of cases) {
        const response = await http.inject({
          url: '/ip',
          remoteAddress: peer,
          headers: forwarded ? { 'x-forwarded-for': forwarded } : {},
        })
        expect(resolve(peer, forwarded), JSON.stringify({ trustProxy, peer, forwarded })).toBe(
          response.body,
        )
      }
      await http.close()
    }
  })
})

describe('FLAKEMETRY_OTLP_GRPC_PORT', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it.each(['0', '4317x', '70000'])('stops the api at startup when it is %j', async (value) => {
    vi.stubEnv('FLAKEMETRY_OTLP_GRPC_PORT', value)
    vi.stubEnv('FLAKEMETRY_TRUST_PROXY', '')
    vi.stubEnv('FLAKEMETRY_SELF_OTEL_ENDPOINT', '')
    vi.stubEnv('PORT', '0')
    vi.stubEnv('HOST', '127.0.0.1')
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`)
    })
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    await expect(import('../index')).rejects.toThrow('process.exit(1)')
    expect(exit).toHaveBeenCalledWith(1)
    expect(stderr).toHaveBeenCalledWith(
      expect.stringMatching(/^api failed to start: FLAKEMETRY_OTLP_GRPC_PORT is "/),
    )
  })

  it('leaves gRPC off when it is unset or empty', () => {
    expect(parseGrpcPort(undefined)).toBeUndefined()
    expect(parseGrpcPort('')).toBeUndefined()
    expect(parseGrpcPort('  ')).toBeUndefined()
  })

  it('takes a port', () => {
    expect(parseGrpcPort('4317')).toBe(4317)
    expect(parseGrpcPort(' 1 ')).toBe(1)
    expect(parseGrpcPort('65535')).toBe(65_535)
  })

  it('refuses anything else, naming the variable', () => {
    for (const value of ['0', '65536', '-1', '4317.5', '43 17', 'grpc', 'true', '0x10dd']) {
      expect(() => parseGrpcPort(value), value).toThrow(/^FLAKEMETRY_OTLP_GRPC_PORT is "/)
    }
  })
})

interface Served {
  grpc: OtlpGrpcServer
  port: number
  close: () => Promise<void>
}

const served: Served[] = []

const serve = async (options: Partial<AppOptions> = {}): Promise<Served & { http: string }> => {
  const app = buildApp({ prisma: {} as unknown as PrismaClient, ...options })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const address = app.server.address()
  const httpPort = typeof address === 'object' && address ? address.port : 0
  const grpc = createOtlpGrpcServer(app)
  const port = await grpc.listen('127.0.0.1', 0)
  const entry = {
    grpc,
    port,
    close: async () => {
      await grpc.close(1_000)
      await app.close()
    },
  }
  served.push(entry)
  return { ...entry, http: `http://127.0.0.1:${httpPort}` }
}

afterEach(async () => {
  await Promise.all(served.splice(0).map((entry) => entry.close()))
})

const zeros = (bytes: number) => Buffer.alloc(bytes)

const SLOW_RUNNER_MS = 60_000

const UNKNOWN_FIELD_15 = 0x7a

const paddedRequest = (total: number): Buffer => {
  const length = total - 3
  expect(length).toBeGreaterThan(127)
  expect(length).toBeLessThan(16_384)
  return Buffer.concat([
    Buffer.from([UNKNOWN_FIELD_15, (length & 0x7f) | 0x80, length >> 7]),
    zeros(length),
  ])
}

describe('the gRPC listener before it reads a token', () => {
  let gzipBomb: Buffer<ArrayBuffer>

  beforeAll(() => {
    gzipBomb = gzipSync(zeros(256 * 1024 * 1024))
  }, SLOW_RUNNER_MS)

  it('answers an export without a token with UNAUTHENTICATED', async () => {
    const { port } = await serve()
    const answer = await exportOverGrpc(port, asProtobuf(runSpans()))

    expect(answer).toMatchObject({
      code: status.UNAUTHENTICATED,
      details: 'missing or invalid token',
    })
    expect(richStatusFrom(answer.trailers)).toEqual({
      code: status.UNAUTHENTICATED,
      message: 'missing or invalid token',
      details: [],
    })
  })

  it('answers malformed protobuf with INVALID_ARGUMENT, never INTERNAL', async () => {
    const { port } = await serve()
    const truncated = asProtobuf(runSpans()).subarray(0, 40)
    for (const body of [
      Buffer.from([0x0a, 0x05, 0x01]),
      Buffer.from([0x0f]),
      Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]),
      truncated,
    ]) {
      const answer = await exportOverGrpc(port, body)
      expect(answer.code, body.toString('hex')).toBe(status.INVALID_ARGUMENT)
      expect(answer.details).toMatch(/^malformed OTLP protobuf payload: /)
    }
  })

  it('takes gzip and identity messages the same way', async () => {
    const { port } = await serve()
    const plain = await exportOverGrpc(port, asProtobuf(runSpans()))
    const gzip = await exportOverGrpc(port, asProtobuf(runSpans()), {}, { gzip: true })
    const raw = await rawExport(port, {
      message: gzipSync(asProtobuf(runSpans())),
      compressed: true,
      encoding: 'gzip',
    })

    expect([plain.code, gzip.code, raw.code]).toEqual([
      status.UNAUTHENTICATED,
      status.UNAUTHENTICATED,
      status.UNAUTHENTICATED,
    ])
  })

  it('receives a message up to the HTTP body limit and refuses one byte more as non-retryable', async () => {
    const limit = 4_096
    const { port } = await serve({ bodyLimitBytes: limit })
    const atLimit = await rawExport(port, { message: paddedRequest(limit) })
    const over = await rawExport(port, { message: paddedRequest(limit + 1) })

    expect(atLimit.code).toBe(status.UNAUTHENTICATED)
    expect(over.code).toBe(status.RESOURCE_EXHAUSTED)
    expect(over.statusDetails).toBeNull()
  })

  it('uses the HTTP body limit as the message limit by default', async () => {
    const app = buildApp({ prisma: {} as unknown as PrismaClient })
    expect(app.otlpIngest.maxMessageBytes).toBe(8 * 1024 * 1024)
    await app.close()
  })

  it(
    'refuses a gzip bomb with RESOURCE_EXHAUSTED once it inflates past the limit, and keeps serving',
    async () => {
      const { port, http } = await serve()
      expect(gzipBomb.length).toBeLessThan(512 * 1024)

      const before = process.memoryUsage().rss
      const answer = await rawExport(port, {
        message: gzipBomb,
        compressed: true,
        encoding: 'gzip',
      })
      const grown = process.memoryUsage().rss - before

      expect(answer.code).toBe(status.RESOURCE_EXHAUSTED)
      expect(answer.details).toMatch(/decompresses to a size larger than 8388608/)
      expect(grown).toBeLessThan(128 * 1024 * 1024)
      expect((await exportOverGrpc(port, asProtobuf(runSpans()))).code).toBe(status.UNAUTHENTICATED)
      expect((await fetch(`${http}/health`)).status).toBe(200)
    },
    SLOW_RUNNER_MS,
  )

  it('bounds a deflate message the same way', async () => {
    const { port } = await serve()
    const bomb = deflateSync(zeros(64 * 1024 * 1024))
    const answer = await rawExport(port, { message: bomb, compressed: true, encoding: 'deflate' })
    expect(answer.code).toBe(status.RESOURCE_EXHAUSTED)
  })

  it('applies the decompression ceiling when it is below the body limit', async () => {
    const { port } = await serve({ maxDecompressedBytes: 1_024 })
    const answer = await rawExport(port, {
      message: gzipSync(zeros(64 * 1024)),
      compressed: true,
      encoding: 'gzip',
    })
    expect(answer.code).toBe(status.RESOURCE_EXHAUSTED)
    expect(answer.details).toMatch(/larger than 1024/)
  })

  it('refuses a gzip message that does not inflate before the API sees it', async () => {
    const { port } = await serve()
    const corrupt = gzipSync(asProtobuf(runSpans()))
    corrupt.fill(0xff, 10, 40)
    const answer = await rawExport(port, { message: corrupt, compressed: true, encoding: 'gzip' })
    expect(answer).toMatchObject({ code: status.INTERNAL, details: 'Failed to decompress message' })
    expect(answer.statusDetails).toBeNull()
  })

  it('answers an encoding it cannot inflate with UNIMPLEMENTED', async () => {
    const { port } = await serve()
    const answer = await rawExport(port, {
      message: asProtobuf(runSpans()),
      compressed: true,
      encoding: 'snappy',
    })
    expect(answer.code).toBe(status.UNIMPLEMENTED)
  })
})

describe('the limits keyed by the client address, over gRPC', () => {
  const ATTACKER = '203.0.113.7'
  const NEIGHBOUR = '198.51.100.2'
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

  it('refuses an address with RESOURCE_EXHAUSTED and RetryInfo after its failed authentications, before any lookup', async () => {
    const { port } = await serve({ failedAuthLimit: { max: 2, windowMs: 60_000 } })
    const body = asProtobuf(runSpans())

    expect((await exportOverGrpc(port, body)).code).toBe(status.UNAUTHENTICATED)
    expect((await exportOverGrpc(port, body, { authorization: 'Basic x' })).code).toBe(
      status.UNAUTHENTICATED,
    )
    const refused = await exportOverGrpc(port, body, bearer('fm_valid_looking'))

    expect(refused).toMatchObject({
      code: status.RESOURCE_EXHAUSTED,
      details: 'too many failed authentications from this address',
    })
    const retry = richStatusFrom(refused.trailers)?.details[0]
    expect(retry?.typeUrl).toBe(RETRY_INFO)
    expect(retry?.retryDelaySeconds).toBeGreaterThan(0)
    expect(retry?.retryDelaySeconds).toBeLessThanOrEqual(60)
  })

  it('shares the failed-authentication count with HTTP in both directions', async () => {
    const one = await serve({ failedAuthLimit: { max: 2, windowMs: 60_000 } })
    const body = asProtobuf(runSpans())

    expect((await exportOverGrpc(one.port, body)).code).toBe(status.UNAUTHENTICATED)
    expect((await fetch(`${one.http}/v1/runs/summary?commitSha=abc1234`)).status).toBe(401)
    expect((await exportOverGrpc(one.port, body)).code).toBe(status.RESOURCE_EXHAUSTED)
    expect((await fetch(`${one.http}/v1/runs/summary?commitSha=abc1234`)).status).toBe(429)

    const two = await serve({ failedAuthLimit: { max: 2, windowMs: 60_000 } })
    expect((await fetch(`${two.http}/v1/runs/summary?commitSha=abc1234`)).status).toBe(401)
    expect((await fetch(`${two.http}/v1/runs/summary?commitSha=abc1234`)).status).toBe(401)
    expect((await exportOverGrpc(two.port, body)).code).toBe(status.RESOURCE_EXHAUSTED)
  })

  it('counts every export against the per-address ceiling shared with HTTP', async () => {
    const { port, http } = await serve({
      addressLimit: { max: 3, windowMs: 60_000 },
      failedAuthLimit: { max: 100, windowMs: 60_000 },
    })
    const body = asProtobuf(runSpans())

    expect((await exportOverGrpc(port, body)).code).toBe(status.UNAUTHENTICATED)
    expect((await exportOverGrpc(port, body)).code).toBe(status.UNAUTHENTICATED)
    expect((await fetch(`${http}/v1/runs/summary?commitSha=abc1234`)).status).toBe(401)
    const refused = await exportOverGrpc(port, body)

    expect(refused).toMatchObject({
      code: status.RESOURCE_EXHAUSTED,
      details: 'too many requests from this address',
    })
    expect(richStatusFrom(refused.trailers)?.details[0]?.typeUrl).toBe(RETRY_INFO)
    expect((await fetch(`${http}/health`)).status).toBe(200)
  })

  it('believes x-forwarded-for only from a trusted proxy, as FLAKEMETRY_TRUST_PROXY says', async () => {
    const body = asProtobuf(runSpans())
    const from = (address: string) => ({ 'x-forwarded-for': address })

    const behindProxy = await serve({
      trustProxy: ['loopback'],
      failedAuthLimit: { max: 1, windowMs: 60_000 },
    })
    expect((await exportOverGrpc(behindProxy.port, body, from(ATTACKER))).code).toBe(
      status.UNAUTHENTICATED,
    )
    expect((await exportOverGrpc(behindProxy.port, body, from(ATTACKER))).code).toBe(
      status.RESOURCE_EXHAUSTED,
    )
    expect((await exportOverGrpc(behindProxy.port, body, from(NEIGHBOUR))).code).toBe(
      status.UNAUTHENTICATED,
    )

    const direct = await serve({ failedAuthLimit: { max: 1, windowMs: 60_000 } })
    expect((await exportOverGrpc(direct.port, body, from(ATTACKER))).code).toBe(
      status.UNAUTHENTICATED,
    )
    expect((await exportOverGrpc(direct.port, body, from(NEIGHBOUR))).code).toBe(
      status.RESOURCE_EXHAUSTED,
    )

    const otherProxy = await serve({
      trustProxy: ['10.0.0.0/8'],
      failedAuthLimit: { max: 1, windowMs: 60_000 },
    })
    expect((await exportOverGrpc(otherProxy.port, body, from(ATTACKER))).code).toBe(
      status.UNAUTHENTICATED,
    )
    expect((await exportOverGrpc(otherProxy.port, body, from(NEIGHBOUR))).code).toBe(
      status.RESOURCE_EXHAUSTED,
    )
  })
})

describe('an export in the request duration the ingestion SLOs are built on', () => {
  interface Recorded {
    milliseconds: number
    route: unknown
    status: unknown
    transport: unknown
  }

  const body = asProtobuf(runSpans())
  const token = { authorization: 'Bearer fm_in_memory' }

  const found = async () => ({
    id: 'token',
    orgId: 'org',
    projectId: 'project',
    scopes: ['ingest'],
  })

  const memory = (
    overrides: { findFirst?: () => Promise<unknown>; depth?: number } = {},
  ): Partial<AppOptions> => ({
    prisma: {
      ingestToken: { findFirst: overrides.findFirst ?? found, update: async () => ({}) },
    } as unknown as PrismaClient,
    staging: {
      receive: async () => ({ kind: 'enqueued', jobId: 'job', deduplicated: false }),
      stagedSpans: async () => 0,
    } as unknown as AppOptions['staging'],
    queue: { depth: async () => overrides.depth ?? 0 } as unknown as AppOptions['queue'],
    maxQueueDepth: 1,
  })

  const noDatabase = async () => {
    throw new Error('the database is gone')
  }

  const record = () => {
    const spy = vi.spyOn(apiMetrics.requestDuration, 'record')
    return (): Recorded[] =>
      spy.mock.calls.map(([milliseconds, attributes]) => ({
        milliseconds,
        route: attributes?.route,
        status: attributes?.status,
        transport: attributes?.transport,
      }))
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each<[string, number, status, Partial<AppOptions>, Record<string, string>, Buffer]>([
    ['is accepted', 200, status.OK, memory(), token, body],
    ['does not decode', 400, status.INVALID_ARGUMENT, memory(), token, body.subarray(0, 40)],
    ['has no token', 401, status.UNAUTHENTICATED, memory(), {}, body],
    [
      'comes from an address over its limit',
      429,
      status.RESOURCE_EXHAUSTED,
      { ...memory(), addressLimit: { max: 0, windowMs: 60_000 } },
      token,
      body,
    ],
    ['meets a full queue', 503, status.UNAVAILABLE, memory({ depth: 1 }), token, body],
    ['fails in the api', 500, status.INTERNAL, memory({ findFirst: noDatabase }), token, body],
  ])(
    'counts one that %s as %i, as over HTTP',
    async (_case, expected, code, options, headers, bytes) => {
      const { port, http } = await serve(options)
      const recorded = record()

      expect((await exportOverGrpc(port, bytes, headers)).code).toBe(code)
      const [overGrpc] = recorded()
      const answer = await fetch(`${http}/v1/traces`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/x-protobuf' },
        body: new Uint8Array(bytes),
      })
      await answer.arrayBuffer()
      await vi.waitFor(() => expect(recorded()).toHaveLength(2))
      const overHttp = recorded()[1]

      expect(answer.status).toBe(expected)
      expect(overHttp).toMatchObject({ route: '/v1/traces', status: expected })
      expect(overGrpc).toMatchObject({
        route: '/v1/traces',
        status: expected,
        transport: 'grpc',
      })
    },
  )

  it('measures the export from its arrival to its answer', async () => {
    const slow = async () => {
      await new Promise((resolve) => setTimeout(resolve, 120))
      return found()
    }
    const { port } = await serve(memory({ findFirst: slow }))
    const recorded = record()

    expect((await exportOverGrpc(port, body, token)).code).toBe(status.OK)

    expect(recorded()).toHaveLength(1)
    expect(recorded()[0]?.milliseconds).toBeGreaterThanOrEqual(110)
  })

  it('takes a code it does not know for a server error', () => {
    expect(httpEquivalent(status.INTERNAL)).toBe(500)
    expect(httpEquivalent(status.UNKNOWN)).toBe(500)
    expect(httpEquivalent(status.UNIMPLEMENTED)).toBe(415)
  })
})

describe('the gRPC listener in the life of the process', () => {
  const inMemory = () => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let received: () => void = () => undefined
    const arrived = new Promise<void>((resolve) => {
      received = resolve
    })
    const prisma = {
      ingestToken: {
        findFirst: async () => ({
          id: 'token',
          orgId: 'org',
          projectId: 'project',
          scopes: ['ingest'],
        }),
        update: async () => ({}),
      },
    } as unknown as PrismaClient
    const staging = {
      receive: async () => {
        received()
        await held
        return { kind: 'enqueued', jobId: 'job', deduplicated: false }
      },
      stagedSpans: async () => 0,
    }
    const queue = { depth: async () => 0 }
    return { prisma, staging, queue, release, arrived }
  }

  it('finishes the export in flight when it shuts down and takes no new one', async () => {
    const memory = inMemory()
    const app = buildApp({
      prisma: memory.prisma,
      staging: memory.staging as unknown as AppOptions['staging'],
      queue: memory.queue as unknown as AppOptions['queue'],
    })
    const grpc = createOtlpGrpcServer(app)
    const port = await grpc.listen('127.0.0.1', 0)
    const headers = { authorization: 'Bearer fm_in_memory' }

    const inFlight = exportOverGrpc(port, asProtobuf(runSpans()), headers)
    await memory.arrived
    const closed = grpc.close(10_000)
    const late = await exportOverGrpc(port, asProtobuf(runSpans()), headers)
    memory.release()

    expect((await inFlight).code).toBe(status.OK)
    await closed
    expect(late.code).toBe(status.UNAVAILABLE)
    await app.close()
  })

  it('serves the method the collector and the SDKs call', () => {
    expect(OTLP_GRPC.traceExportMethod).toBe(
      '/opentelemetry.proto.collector.trace.v1.TraceService/Export',
    )
  })
})
