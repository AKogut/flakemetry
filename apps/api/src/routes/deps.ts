import type { FlakemetryPlugin } from '@flakemetry/contracts'
import type { IngestionQueue, OtlpStaging, PrismaClient } from '@flakemetry/db'
import type { ObjectStore } from '@flakemetry/storage'
import type { FastifyReply } from 'fastify'

import type { RateLimiter } from '../rate-limit'

export type Admission =
  { ok: true } | { ok: false; status: number; reason: string; retryAfterMs: number }

export interface RouteDeps {
  prisma: PrismaClient
  queue: IngestionQueue
  staging: OtlpStaging
  maxSpansPerTrace: number
  limiter: RateLimiter
  store?: ObjectStore | null
  plugins?: readonly FlakemetryPlugin[]
  pluginTimeoutMs?: number
  admit: (projectId: string) => Promise<Admission>
  admitStaging: () => Promise<Admission>
  rateLimited: (projectId: string, reply: FastifyReply) => boolean
  setRetryAfter: (reply: FastifyReply, ms: number) => void
}
