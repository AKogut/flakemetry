import { getPrismaClient, IngestionQueue } from '@flakemetry/db'
import { loadPluginsFromEnv, resolvePluginTimeout } from '@flakemetry/plugin-host'
import { resolveObjectStore } from '@flakemetry/storage'

import { parseAssemblyOptions } from './assembly'
import { startChannelTests } from './channel-tests'
import {
  createAttemptRecorder,
  createProjectChannelLoader,
  createProjectNameLoader,
} from './channels'
import { backfillSignatureClusters } from './clustering'
import { startErasureSweeps } from './erasure'
import { createEventBus } from './events'
import { startNotifications } from './notify'
import { startRetention } from './retention'
import { createWorker } from './runner'
import { initSelfTelemetry, observeQueueDepth } from './telemetry'
import { startTrackerSync } from './tracker'

const prisma = getPrismaClient()
const visibilityTimeoutMs = Number(process.env.FLAKEMETRY_QUEUE_VISIBILITY_MS)
const queue = new IngestionQueue(
  prisma,
  Number.isFinite(visibilityTimeoutMs) && visibilityTimeoutMs > 0 ? { visibilityTimeoutMs } : {},
)

const SHUTDOWN_DEADLINE_MS = 15_000

const selfOtelEndpoint = process.env.FLAKEMETRY_SELF_OTEL_ENDPOINT
const shutdownTelemetry = selfOtelEndpoint
  ? initSelfTelemetry({ endpoint: selfOtelEndpoint })
  : undefined

observeQueueDepth(() => queue.depth())

const events = createEventBus((error) => {
  process.stderr.write(`worker: event handler failed ${String(error)}\n`)
})

const notificationsSent = startNotifications(
  events,
  process.env,
  createProjectChannelLoader(prisma),
  createProjectNameLoader(prisma),
  createAttemptRecorder(prisma),
)
if (notificationsSent) process.stdout.write('worker: notifications enabled\n')
const stopChannelTests = startChannelTests(prisma)

const plugins = await loadPluginsFromEnv(process.env)
for (const plugin of plugins) {
  process.stdout.write(`worker: plugin ${plugin.name} loaded\n`)
}

const worker = createWorker(prisma, queue, {
  pollIntervalMs: Number(process.env.POLL_INTERVAL_MS ?? 1_000),
  events,
  plugins,
  pluginTimeoutMs: resolvePluginTimeout(process.env),
  assembly: parseAssemblyOptions(process.env),
})

let shuttingDown = false
const shutdown = async (): Promise<void> => {
  if (shuttingDown) return
  shuttingDown = true
  process.stdout.write('worker: shutting down\n')
  worker.stop()
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_DEADLINE_MS).unref())
  await Promise.race([
    Promise.all([worker.drain().then(notificationsSent), stopChannelTests()]),
    deadline,
  ])
  await shutdownTelemetry?.()
  await prisma.$disconnect().catch(() => {})
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())

const objectStore = resolveObjectStore(process.env)
startRetention(prisma, objectStore)
startErasureSweeps(prisma, objectStore)
startTrackerSync(prisma)

void backfillSignatureClusters(prisma)
  .then((assigned) => {
    if (assigned > 0) process.stdout.write(`worker: clustered ${assigned} error signature(s)\n`)
  })
  .catch((error: unknown) => {
    process.stderr.write(`worker: cluster backfill failed ${String(error)}\n`)
  })

process.stdout.write('worker: started\n')
worker.start().catch((error: unknown) => {
  process.stderr.write(`worker: fatal ${String(error)}\n`)
  process.exitCode = 1
})
