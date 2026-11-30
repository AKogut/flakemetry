import { Transform } from 'node:stream'
import { createGunzip } from 'node:zlib'

import type { FlakemetryPlugin } from '@flakemetry/contracts'
import { IngestionQueue, type PrismaClient } from '@flakemetry/db'
import type { ObjectStore } from '@flakemetry/storage'
import { fastifyTRPCPlugin } from '@trpc/server/adapters/fastify'
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyServerOptions,
} from 'fastify'

import { createRateLimiter } from './rate-limit'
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
import { apiMetrics } from './telemetry'
import { createContextFactory } from './trpc/context'
import { appRouter } from './trpc/router'

export interface AppOptions {
  prisma: PrismaClient
  queue?: IngestionQueue
  store?: ObjectStore | null
  bodyLimitBytes?: number
  maxDecompressedBytes?: number
  logger?: FastifyServerOptions['logger']
  maxQueueDepth?: number
  depthCacheMs?: number
  rateLimit?: { max: number; windowMs: number }
  rateLimitNow?: () => number
  now?: () => number
  plugins?: readonly FlakemetryPlugin[]
  pluginTimeoutMs?: number
}

export const buildApp = (options: AppOptions): FastifyInstance => {
  const { prisma } = options
  const queue = options.queue ?? new IngestionQueue(prisma)
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: options.bodyLimitBytes ?? 8 * 1024 * 1024,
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

  app.addHook('preParsing', async (request, _reply, payload) => {
    if (request.headers['content-encoding'] !== 'gzip') return payload
    delete request.headers['content-encoding']
    delete request.headers['content-length']
    const gunzip = createGunzip()
    let total = 0
    const cap = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        total += chunk.length
        if (total > maxDecompressedBytes) {
          callback(new Error('decompressed body exceeds limit'))
          return
        }
        callback(null, chunk)
      },
    })
    payload.on('error', (error) => gunzip.destroy(error))
    gunzip.on('error', (error) => cap.destroy(error))
    payload.pipe(gunzip).pipe(cap)
    return cap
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

  const setRetryAfter = (reply: FastifyReply, ms: number): void => {
    reply.header('retry-after', Math.max(1, Math.ceil(ms / 1_000)))
  }

  const rateLimited = (projectId: string, reply: FastifyReply): boolean => {
    const decision = limiter.check(projectId)
    if (decision.allowed) return false
    apiMetrics.rateLimited.add(1)
    setRetryAfter(reply, decision.retryAfterMs)
    return true
  }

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
  }

  registerHealthRoute(app)
  registerBadgeRoutes(app, deps)

  registerReadApi(app, { prisma, limiter, store: options.store ?? null })

  void app.register(fastifyTRPCPlugin, {
    prefix: '/trpc',
    trpcOptions: { router: appRouter, createContext: createContextFactory(prisma, limiter) },
  })

  registerIngestRoutes(app, deps)
  registerArtifactRoutes(app, deps)
  registerRunRoutes(app, deps)
  registerCodeownersRoute(app, deps)
  registerQuarantineRoute(app, deps)
  registerNotificationRoute(app, deps)

  return app
}

export type { AppRouter } from './trpc/router'
