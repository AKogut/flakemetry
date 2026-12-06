import { getPrismaClient, IngestionQueue } from '@flakemetry/db'
import { loadPluginsFromEnv, resolvePluginTimeout } from '@flakemetry/plugin-host'
import { resolveObjectStore } from '@flakemetry/storage'

import { buildApp } from './app'
import { createOtlpGrpcServer, parseGrpcPort } from './otlp-grpc'
import { initSelfTelemetry, observeQueueDepth } from './telemetry'
import { parseTrustProxy, type TrustProxy } from './trust-proxy'

export type { AppRouter } from './app'

let trustProxy: TrustProxy
let grpcPort: number | undefined
try {
  trustProxy = parseTrustProxy(process.env.FLAKEMETRY_TRUST_PROXY)
  grpcPort = parseGrpcPort(process.env.FLAKEMETRY_OTLP_GRPC_PORT)
} catch (error) {
  process.stderr.write(
    `api failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
  )
  process.exit(1)
}

const port = Number(process.env.PORT ?? 4000)
const host = process.env.HOST ?? '0.0.0.0'

const selfOtelEndpoint = process.env.FLAKEMETRY_SELF_OTEL_ENDPOINT
const shutdownTelemetry = selfOtelEndpoint
  ? initSelfTelemetry({ endpoint: selfOtelEndpoint })
  : undefined

const DEFAULT_MAX_QUEUE_DEPTH = 10_000
const configuredMaxQueueDepth = process.env.FLAKEMETRY_MAX_QUEUE_DEPTH
const parsedMaxQueueDepth =
  configuredMaxQueueDepth == null || configuredMaxQueueDepth === ''
    ? DEFAULT_MAX_QUEUE_DEPTH
    : Number(configuredMaxQueueDepth)
const maxQueueDepth =
  Number.isFinite(parsedMaxQueueDepth) && parsedMaxQueueDepth > 0 ? parsedMaxQueueDepth : undefined

const DEFAULT_MAX_STAGED_SPANS = 2_000_000
const configuredMaxStagedSpans = process.env.FLAKEMETRY_MAX_STAGED_SPANS
const parsedMaxStagedSpans =
  configuredMaxStagedSpans == null || configuredMaxStagedSpans === ''
    ? DEFAULT_MAX_STAGED_SPANS
    : Number(configuredMaxStagedSpans)
const maxStagedSpans =
  Number.isFinite(parsedMaxStagedSpans) && parsedMaxStagedSpans > 0
    ? parsedMaxStagedSpans
    : undefined

const prisma = getPrismaClient()
const queue = new IngestionQueue(prisma)

observeQueueDepth(() => queue.depth())

const plugins = await loadPluginsFromEnv(process.env)

const app = buildApp({
  prisma,
  queue,
  plugins,
  pluginTimeoutMs: resolvePluginTimeout(process.env),
  store: resolveObjectStore(process.env),
  logger: {
    level: process.env.LOG_LEVEL ?? 'info',
    redact: ['req.headers.authorization'],
  },
  maxQueueDepth,
  maxStagedSpans,
  trustProxy,
})

const otlpGrpc = grpcPort === undefined ? undefined : createOtlpGrpcServer(app)

let shuttingDown = false
const shutdown = async (code = 0): Promise<void> => {
  if (shuttingDown) return
  shuttingDown = true
  process.stdout.write('api: shutting down\n')
  await Promise.all([otlpGrpc?.close().catch(() => {}), app.close().catch(() => {})])
  await shutdownTelemetry?.()
  await prisma.$disconnect().catch(() => {})
  process.exit(code)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())

const start = async (): Promise<void> => {
  const address = await app.listen({ port, host })
  process.stdout.write(`api listening on ${address}\n`)
  if (otlpGrpc && grpcPort !== undefined) {
    const bound = await otlpGrpc.listen(host, grpcPort)
    process.stdout.write(`api taking OTLP over gRPC on ${host}:${bound}\n`)
  }
}

start().catch((error: unknown) => {
  process.stderr.write(`api failed to start: ${String(error)}\n`)
  void shutdown(1)
})
