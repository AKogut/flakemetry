import { Transform } from 'node:stream'
import { createGunzip } from 'node:zlib'

import rateLimit from '@fastify/rate-limit'
import {
  type FlakemetryPlugin,
  MAX_REQUEST_BYTES,
  MAX_SPANS_PER_TRACE,
} from '@flakemetry/contracts'
import { IngestionQueue, OtlpStaging, type PrismaClient } from '@flakemetry/db'
import type { ObjectStore } from '@flakemetry/storage'
import { fastifyTRPCPlugin, type FastifyTRPCPluginOptions } from '@trpc/server/adapters/fastify'
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify'

import { seeTheLog } from './issues'
import { type AddressRefusal, createAcceptTraces } from './otlp-ingest'
import { createRateLimiter, retryAfterSeconds } from './rate-limit'
import { registerReadApi } from './rest'
import { registerArtifactRoutes } from './routes/artifacts'
import { registerBadgeRoutes } from './routes/badges'
import { registerCodeownersRoute } from './routes/codeowners'
import type { Admission, RouteDeps } from './routes/deps'
import { registerHealthRoute } from './routes/health'
import { registerIngestRoutes } from './routes/ingest'
import { registerNotificationRoute } from './routes/notifications'
import { registerQuarantineRoute } from './routes/quarantine'
import { registerRunRoutes } from './routes/runs'
import { registerTokenRoute } from './routes/token'
import { apiMetrics } from './telemetry'
import { createContextFactory } from './trpc/context'
import { type AppRouter, appRouter } from './trpc/router'
import type { TrustProxy } from './trust-proxy'

export interface AppOptions {
  prisma: PrismaClient
  queue?: IngestionQueue
  staging?: OtlpStaging
  store?: ObjectStore | null
  bodyLimitBytes?: number
  maxDecompressedBytes?: number
  logger?: FastifyServerOptions['logger']
  maxQueueDepth?: number
  maxStagedSpans?: number
  maxSpansPerTrace?: number
  depthCacheMs?: number
  rateLimit?: { max: number; windowMs: number }
  rateLimitNow?: () => number
  failedAuthLimit?: { max: number; windowMs: number }
  addressLimit?: { max: number; windowMs: number }
  trustProxy?: TrustProxy
  now?: () => number
  plugins?: readonly FlakemetryPlugin[]
  pluginTimeoutMs?: number
}

export const FAILED_AUTH_LIMIT = { max: 100, windowMs: 60_000 }
export const ADDRESS_LIMIT = { max: 10_000, windowMs: 60_000 }
export const RECEIVE_TIMEOUT_MS = 120_000

const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  '/health',
  '/badge/:token/:variant',
  '/openapi.json',
])

type AddressCheck = ReturnType<FastifyInstance['createRateLimit']>

const fromAddress = (ip: string): FastifyRequest =>
  ({ ip, routeOptions: { config: {} } }) as unknown as FastifyRequest

const GZIP_ENCODINGS: ReadonlySet<string> = new Set(['gzip', 'x-gzip'])

const contentEncodingOf = (request: FastifyRequest): string => {
  const header = request.headers['content-encoding']
  const encoding = (Array.isArray(header) ? header.join(',') : (header ?? '')).trim().toLowerCase()
  return encoding === '' ? 'identity' : encoding
}

const logFailure = (request: FastifyRequest, error: unknown): void =>
  request.log.error({ err: error }, 'the request failed')

export const buildApp = (options: AppOptions): FastifyInstance => {
  const { prisma } = options
  const queue = options.queue ?? new IngestionQueue(prisma)
  const maxSpansPerTrace = options.maxSpansPerTrace ?? MAX_SPANS_PER_TRACE
  const staging = options.staging ?? new OtlpStaging(prisma, { maxSpansPerTrace })
  const bodyLimitBytes = options.bodyLimitBytes ?? MAX_REQUEST_BYTES
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: bodyLimitBytes,
    requestTimeout: RECEIVE_TIMEOUT_MS,
    trustProxy: options.trustProxy ?? false,
  })

  const failedAuthLimit = options.failedAuthLimit ?? FAILED_AUTH_LIMIT
  const addressLimit = options.addressLimit ?? ADDRESS_LIMIT

  void app.register(rateLimit, {
    global: false,
    max: addressLimit.max,
    timeWindow: addressLimit.windowMs,
  })

  let addressCeiling: AddressCheck
  let failedAuth: AddressCheck
  app.after(() => {
    addressCeiling = app.createRateLimit()
    failedAuth = app.createRateLimit({
      max: failedAuthLimit.max,
      timeWindow: failedAuthLimit.windowMs,
    })
  })

  const limiter = createRateLimiter({
    max: options.rateLimit?.max ?? 600,
    windowMs: options.rateLimit?.windowMs ?? 60_000,
    now: options.rateLimitNow,
  })

  const now = options.now ?? (() => Date.now())
  const depthCacheMs = options.depthCacheMs ?? 1_000
  let cachedDepth = 0
  let depthReadAt = -Infinity

  const queueDepth = async (): Promise<number> => {
    const at = now()
    if (at - depthReadAt < depthCacheMs) return cachedDepth
    cachedDepth = await queue.depth()
    depthReadAt = at
    return cachedDepth
  }

  let cachedStaged = 0
  let stagedReadAt = -Infinity

  const stagedSpans = async (): Promise<number> => {
    const at = now()
    if (at - stagedReadAt < depthCacheMs) return cachedStaged
    cachedStaged = await staging.stagedSpans()
    stagedReadAt = at
    return cachedStaged
  }

  const maxDecompressedBytes = options.maxDecompressedBytes ?? 16 * 1024 * 1024

  app.addHook('onRequest', async (_request, reply) => {
    reply.header('x-content-type-options', 'nosniff')
    reply.header('x-frame-options', 'DENY')
    reply.header('referrer-policy', 'no-referrer')
    reply.header('cross-origin-resource-policy', 'same-origin')
    reply.header('cache-control', 'no-store')
    if (process.env.NODE_ENV === 'production') {
      reply.header('strict-transport-security', 'max-age=63072000; includeSubDomains')
    }
  })

  app.addHook('preParsing', async (request, reply, payload) => {
    const encoding = contentEncodingOf(request)
    if (encoding === 'identity') return payload
    if (!GZIP_ENCODINGS.has(encoding)) {
      reply.header('accept-encoding', 'gzip')
      throw Object.assign(
        new Error(`content encoding "${encoding}" is not supported, send gzip or no encoding`),
        { statusCode: 415 },
      )
    }
    delete request.headers['content-encoding']
    delete request.headers['content-length']
    const gunzip = createGunzip()
    let total = 0
    const cap = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        total += chunk.length
        if (total > maxDecompressedBytes) {
          callback(Object.assign(new Error('decompressed body exceeds limit'), { statusCode: 413 }))
          return
        }
        callback(null, chunk)
      },
    })
    payload.on('error', (error) => gunzip.destroy(error))
    gunzip.on('error', (error) => cap.destroy(error))
    cap.on('error', () => {
      payload.unpipe(gunzip)
      gunzip.destroy()
    })
    payload.pipe(gunzip).pipe(cap)
    return cap
  })

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if ((error.statusCode ?? 500) < 500) return reply.send(error)
    logFailure(request, error)
    return reply.code(500).send({ error: 'internal_error', message: seeTheLog(request.id) })
  })

  app.addHook('onResponse', async (request, reply) => {
    apiMetrics.requestDuration.record(reply.elapsedTime, {
      route: request.routeOptions.url ?? request.url,
      status: reply.statusCode,
    })
  })

  const admit = async (projectId: string): Promise<Admission> => {
    const decision = limiter.check(projectId)
    if (!decision.allowed) {
      apiMetrics.rateLimited.add(1)
      return { ok: false, status: 429, reason: 'rate_limited', retryAfterMs: decision.retryAfterMs }
    }
    if (options.maxQueueDepth != null && (await queueDepth()) >= options.maxQueueDepth) {
      apiMetrics.backpressured.add(1)
      return { ok: false, status: 503, reason: 'backpressure', retryAfterMs: 1_000 }
    }
    return { ok: true }
  }

  const admitStaging = async (): Promise<Admission> => {
    if (options.maxStagedSpans != null && (await stagedSpans()) >= options.maxStagedSpans) {
      apiMetrics.backpressured.add(1, { limit: 'staging' })
      return { ok: false, status: 503, reason: 'backpressure', retryAfterMs: 1_000 }
    }
    return { ok: true }
  }

  const setRetryAfter = (reply: FastifyReply, ms: number): void => {
    reply.header('retry-after', retryAfterSeconds(ms))
  }

  const authenticated = (request: FastifyRequest): boolean => {
    const route = request.routeOptions.url
    return route !== undefined && !PUBLIC_ROUTES.has(route)
  }

  const refuseAddress = async (address: string): Promise<AddressRefusal | null> => {
    const subject = fromAddress(address)
    const failures = await failedAuth(subject, { increment: false })
    if (!failures.isAllowed && failures.isExceeded) {
      apiMetrics.rateLimited.add(1, { limit: 'failed_auth' })
      return {
        message: 'too many failed authentications from this address',
        retryAfterMs: failures.ttl,
      }
    }

    const requests = await addressCeiling(subject)
    if (!requests.isAllowed && requests.isExceeded) {
      apiMetrics.rateLimited.add(1, { limit: 'address' })
      return { message: 'too many requests from this address', retryAfterMs: requests.ttl }
    }
    return null
  }

  const countFailedAuth = async (address: string): Promise<void> => {
    await failedAuth(fromAddress(address))
  }

  app.addHook('onRequest', async (request, reply) => {
    if (!authenticated(request)) return

    const refusal = await refuseAddress(request.ip)
    if (!refusal) return
    setRetryAfter(reply, refusal.retryAfterMs)
    return reply.code(429).send({ error: 'rate_limited', message: refusal.message })
  })

  app.addHook('onSend', async (request, reply, payload) => {
    const status = payload instanceof Response ? payload.status : reply.statusCode
    if (status === 401 && authenticated(request)) await countFailedAuth(request.ip)
    return payload
  })

  const rateLimited = (projectId: string, reply: FastifyReply): boolean => {
    const decision = limiter.check(projectId)
    if (decision.allowed) return false
    apiMetrics.rateLimited.add(1)
    setRetryAfter(reply, decision.retryAfterMs)
    return true
  }

  const acceptTraces = createAcceptTraces({
    prisma,
    staging,
    maxSpansPerTrace,
    admit,
    admitStaging,
  })

  app.decorate('otlpIngest', {
    acceptTraces,
    refuseAddress,
    countFailedAuth,
    trustProxy: options.trustProxy ?? false,
    maxMessageBytes: Math.min(bodyLimitBytes, maxDecompressedBytes),
  })

  const deps: RouteDeps = {
    prisma,
    queue,
    limiter,
    store: options.store,
    plugins: options.plugins,
    pluginTimeoutMs: options.pluginTimeoutMs,
    admit,
    rateLimited,
    setRetryAfter,
    acceptTraces,
  }

  registerHealthRoute(app)
  registerBadgeRoutes(app, deps)

  registerReadApi(app, { prisma, rateLimited, store: options.store ?? null })

  void app.register(fastifyTRPCPlugin, {
    prefix: '/trpc',
    trpcOptions: {
      router: appRouter,
      createContext: createContextFactory(prisma, rateLimited),
      onError: ({ error, req }) => {
        if (error.code === 'INTERNAL_SERVER_ERROR') logFailure(req, error.cause ?? error)
      },
    } satisfies FastifyTRPCPluginOptions<AppRouter>['trpcOptions'],
  })

  registerIngestRoutes(app, deps)
  registerArtifactRoutes(app, deps)
  registerRunRoutes(app, deps)
  registerCodeownersRoute(app, deps)
  registerQuarantineRoute(app, deps)
  registerNotificationRoute(app, deps)
  registerTokenRoute(app, deps)

  return app
}

export type { AppRouter } from './trpc/router'
