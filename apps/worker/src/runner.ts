import { type LlmProvider, resolveProvider } from '@flakemetry/ai'
import { acceptedRunBatchSchema, type FlakemetryPlugin } from '@flakemetry/contracts'
import {
  type ClaimedJob,
  type IngestionQueue,
  OtlpStaging,
  type PrismaClient,
} from '@flakemetry/db'

import { ASSEMBLY_DEFAULTS, type AssemblyOptions, settleStagedTraces } from './assembly'
import type { EventBus } from './events'
import { loadScoringPolicy, type ScoringPolicy } from './policy'
import { processJob } from './processor'
import { createProviderPause } from './provider-pause'
import { workerMetrics } from './telemetry'

export interface WorkerOptions {
  pollIntervalMs?: number
  batchSize?: number
  now?: () => Date
  events?: EventBus
  provider?: LlmProvider | null
  plugins?: readonly FlakemetryPlugin[]
  pluginTimeoutMs?: number
  staging?: OtlpStaging
  assembly?: Partial<AssemblyOptions>
}

export interface Worker {
  tick: () => Promise<number>
  start: () => Promise<void>
  stop: () => void
  drain: () => Promise<void>
}

export const RCA_SHARE_OF_LEASE = 0.8

const RENEWALS_PER_LEASE = 3
const LEASES_PER_JOB = 12

const keepLease = (queue: IngestionQueue, job: ClaimedJob): (() => void) => {
  let renewalsLeft = RENEWALS_PER_LEASE * LEASES_PER_JOB
  const timer = setInterval(() => {
    renewalsLeft -= 1
    if (renewalsLeft <= 0) clearInterval(timer)
    queue.renew(job).catch((error: unknown) => {
      process.stderr.write(`worker: renewing the lease of job ${job.id} failed: ${String(error)}\n`)
    })
  }, queue.visibilityTimeoutMs / RENEWALS_PER_LEASE)
  return () => clearInterval(timer)
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const countFailure = (jobId: string, outcome: 'retry' | 'dead', error: unknown): void => {
  workerMetrics.jobsFailed.add(1, { outcome })
  if (outcome === 'dead') workerMetrics.jobsDeadLettered.add(1)
  process.stderr.write(`worker: job ${jobId} failed (${outcome}): ${String(error)}\n`)
}

export const createWorker = (
  prisma: PrismaClient,
  queue: IngestionQueue,
  options: WorkerOptions = {},
): Worker => {
  const pollIntervalMs = options.pollIntervalMs ?? 1_000
  const batchSize = options.batchSize ?? 5
  const now = options.now ?? (() => new Date())
  const provider = options.provider !== undefined ? options.provider : resolveProvider(process.env)
  const providerPause = createProviderPause()
  const staging = options.staging ?? new OtlpStaging(prisma)
  const assembly: AssemblyOptions = { ...ASSEMBLY_DEFAULTS, ...options.assembly }
  let running = false
  let stopping = false

  const tick = async (): Promise<number> => {
    try {
      await settleStagedTraces(staging, assembly, (message) =>
        process.stderr.write(`worker: ${message}\n`),
      )
    } catch (error) {
      process.stderr.write(`worker: assembling staged OTLP traces failed: ${String(error)}\n`)
    }

    const policyCache = new Map<string, ScoringPolicy>()
    let taken = 0
    while (taken < batchSize && !stopping) {
      const [job] = await queue.dequeue(1, ({ id, error }) => countFailure(id, 'dead', error))
      if (!job) break
      taken += 1
      const pickedUpAt = Date.now()
      workerMetrics.processingLag.record(Math.max(0, pickedUpAt - job.createdAt.getTime()))
      const releaseLease = keepLease(queue, job)
      try {
        const batch = acceptedRunBatchSchema.parse(job.payload)
        let policy = policyCache.get(job.projectId)
        if (!policy) {
          policy = await loadScoringPolicy(prisma, job.projectId)
          policyCache.set(job.projectId, policy)
        }
        await processJob(prisma, batch, {
          orgId: job.orgId,
          projectId: job.projectId,
          now: now(),
          threshold: policy.threshold,
          minSamples: policy.minSamples,
          provider,
          providerPause,
          aiEnabled: policy.aiEnabled,
          aiDailyTokenBudget: policy.dailyTokenBudget,
          quarantineEnabled: policy.quarantineEnabled,
          quarantineCooldownRuns: policy.quarantineCooldownRuns,
          events: options.events,
          plugins: options.plugins,
          pluginTimeoutMs: options.pluginTimeoutMs,
          rcaDeadline: new Date(pickedUpAt + queue.visibilityTimeoutMs * RCA_SHARE_OF_LEASE),
          confirmLease: (client) => queue.confirm(job, client),
        })
        await queue.complete(job)
        workerMetrics.jobsProcessed.add(1)
        workerMetrics.timeToProcessed.record(Math.max(0, Date.now() - job.createdAt.getTime()))
      } catch (error) {
        const outcome = await queue.fail(
          job,
          error instanceof Error ? error.message : String(error),
        )
        if (outcome === 'taken') {
          process.stderr.write(
            `worker: job ${job.id} stopped here after another worker had taken it: ${String(error)}\n`,
          )
        } else {
          countFailure(job.id, outcome, error)
        }
      } finally {
        releaseLease()
        workerMetrics.processingDuration.record(Date.now() - pickedUpAt)
      }
    }
    return taken
  }

  let inFlight: Promise<number> | null = null

  return {
    tick,
    async start() {
      running = !stopping
      while (running) {
        try {
          inFlight = tick()
          const processed = await inFlight
          if (processed === 0) await sleep(pollIntervalMs)
        } catch (error) {
          process.stderr.write(`worker: tick failed, backing off: ${String(error)}\n`)
          await sleep(pollIntervalMs)
        } finally {
          inFlight = null
        }
      }
    },
    stop() {
      running = false
      stopping = true
    },
    async drain() {
      if (inFlight) {
        try {
          await inFlight
        } catch {
          // already logged by the loop
        }
      }
    },
  }
}
