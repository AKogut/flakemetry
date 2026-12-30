import { assembleOtlpRun } from '@flakemetry/contracts'
import type { AssembledRun, OtlpStaging, Prisma, StagedTrace } from '@flakemetry/db'
import { splitForStorage } from '@flakemetry/sdk'

import { workerMetrics } from './telemetry'

export interface AssemblyOptions {
  graceMs: number
  expiryMs: number
  retainMs: number
  perTick: number
}

export const ASSEMBLY_DEFAULTS: AssemblyOptions = {
  graceMs: 15_000,
  expiryMs: 6 * 60 * 60 * 1_000,
  retainMs: 15 * 60 * 1_000,
  perTick: 20,
}

const duration = (raw: string | undefined, fallback: number): number => {
  if (raw == null || raw.trim() === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

export const parseAssemblyOptions = (
  env: Record<string, string | undefined>,
): Partial<AssemblyOptions> => ({
  graceMs: duration(env.FLAKEMETRY_OTLP_GRACE_MS, ASSEMBLY_DEFAULTS.graceMs),
  expiryMs: duration(env.FLAKEMETRY_OTLP_EXPIRY_MS, ASSEMBLY_DEFAULTS.expiryMs),
})

export const buildStagedRun = (trace: StagedTrace): AssembledRun => {
  const run = assembleOtlpRun(trace.resources, trace.spans)
  return {
    idempotencyKey: run.idempotencyKey,
    parts: splitForStorage(run).map((batch) => ({
      idempotencyKey: batch.idempotencyKey,
      payload: JSON.parse(JSON.stringify(batch)) as Prisma.InputJsonValue,
    })),
  }
}

export interface SettledTraces {
  assembled: number
  failed: number
  expired: number
  pruned: number
}

export const settleStagedTraces = async (
  staging: OtlpStaging,
  options: AssemblyOptions,
  onNotice: (message: string) => void = () => undefined,
): Promise<SettledTraces> => {
  const settled: SettledTraces = { assembled: 0, failed: 0, expired: 0, pruned: 0 }

  for (let index = 0; index < options.perTick; index += 1) {
    const result = await staging.assembleNext(buildStagedRun, options)
    if (!result) break
    workerMetrics.otlpTraces.add(1, { outcome: result.outcome })
    if (result.outcome === 'assembled') {
      settled.assembled += 1
    } else {
      settled.failed += 1
      onNotice(
        `trace ${result.traceId} of project ${result.projectId} could not be assembled from ${result.spans} span(s): ${result.error}`,
      )
    }
  }

  const expired = await staging.expire(options)
  for (const trace of expired) {
    workerMetrics.otlpTraces.add(1, { outcome: 'expired' })
    onNotice(
      `trace ${trace.traceId} of project ${trace.projectId} expired with ${trace.spans} span(s) and no test.run span`,
    )
  }
  settled.expired = expired.length
  settled.pruned = await staging.prune(options)
  return settled
}
