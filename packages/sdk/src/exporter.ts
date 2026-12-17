import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

import { type IngestRunBatch, OTLP_CONTENT_TYPES } from '@flakemetry/contracts'
import { resourceFromAttributes } from '@opentelemetry/resources'

import { CONVENTIONS_VERSION, RESOURCE_ATTR } from './conventions'
import { trimTrailingSlashes } from './endpoint'
import { reportCut } from './fit'
import { toOtlpBodies } from './otlp'
import { splitBatch } from './parts'
import type { TestRunRecorder } from './recorder'
import { Requests } from './requests'

export interface OtlpExporterOptions {
  endpoint: string
  token: string
  timeoutMillis?: number
  compression?: boolean
}

export interface OtlpDelivery {
  endpoint: string
  token: string
  project: string
  compression?: boolean
  requests: Requests
}

export const OTLP_TRACES_PATH = '/v1/traces'

const MAX_RETRIES = 4
const FIRST_BACKOFF_MS = 1_000
const BACKOFF_FACTOR = 1.5
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504])
const RETRYABLE_CODES: ReadonlySet<string> = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_SOCKET',
])

const compress = promisify(gzip)

const resourceOf = (batch: IngestRunBatch, project: string) => {
  const { resource } = batch
  return resourceFromAttributes({
    [RESOURCE_ATTR.serviceName]: 'flakemetry-sdk',
    [RESOURCE_ATTR.project]: project,
    [RESOURCE_ATTR.commitSha]: resource.commitSha,
    [RESOURCE_ATTR.branch]: resource.branch,
    [RESOURCE_ATTR.ciProvider]: resource.ciProvider,
    [RESOURCE_ATTR.trigger]: resource.trigger,
    [RESOURCE_ATTR.contractVersion]: CONVENTIONS_VERSION,
    [RESOURCE_ATTR.idempotencyKey]: batch.idempotencyKey,
    ...(resource.ciRunId ? { [RESOURCE_ATTR.ciRunId]: resource.ciRunId } : {}),
    ...(resource.prNumber ? { [RESOURCE_ATTR.prNumber]: resource.prNumber } : {}),
    ...(resource.shardIndex ? { [RESOURCE_ATTR.shardIndex]: resource.shardIndex } : {}),
    ...(resource.shardTotal ? { [RESOURCE_ATTR.shardTotal]: resource.shardTotal } : {}),
    ...(resource.variant ? { [RESOURCE_ATTR.variant]: resource.variant } : {}),
  })
}

interface Refusal {
  error: Error
  retryAfterMs?: number
}

const retryAfterMs = (response: Response): number | undefined => {
  const seconds = Number(response.headers?.get('retry-after') ?? Number.NaN)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined
}

const refusalOf = async (response: Response): Promise<Refusal | null> => {
  if (response.ok) return null
  const error = new Error(`status ${response.status}`)
  if (!RETRYABLE_STATUSES.has(response.status)) throw error
  return { error, retryAfterMs: retryAfterMs(response) }
}

const brokenConnection = (error: unknown): Refusal => {
  const { cause } = error as { cause?: { code?: string } }
  if (error instanceof Error && cause?.code && RETRYABLE_CODES.has(cause.code)) return { error }
  throw error
}

const sendExport = async (
  requests: Requests,
  url: string,
  headers: Record<string, string>,
  body: Buffer<ArrayBuffer>,
): Promise<void> => {
  const retriesEndAt = performance.now() + Math.min(requests.timeoutMs, requests.leftMs)
  for (let attempt = 0; ; attempt += 1) {
    const refusal = await requests
      .send(url, { method: 'POST', headers, body }, refusalOf)
      .catch(brokenConnection)
    if (!refusal) return
    const waitMs = refusal.retryAfterMs ?? FIRST_BACKOFF_MS * BACKOFF_FACTOR ** attempt
    if (attempt === MAX_RETRIES || performance.now() + waitMs > retriesEndAt) throw refusal.error
    await sleep(waitMs)
  }
}

export const exportBatchOverOtlp = async (
  batch: IngestRunBatch,
  delivery: OtlpDelivery,
): Promise<void> => {
  const { project, requests, compression } = delivery
  const url = `${trimTrailingSlashes(delivery.endpoint)}${OTLP_TRACES_PATH}`
  const headers = {
    'content-type': OTLP_CONTENT_TYPES.json,
    authorization: `Bearer ${delivery.token}`,
    ...(compression ? { 'content-encoding': 'gzip' } : {}),
  }
  requests.assertTimeFor(url)
  for (const body of toOtlpBodies(batch, project, resourceOf(batch, project))) {
    await sendExport(requests, url, headers, compression ? await compress(body) : body)
  }
}

export const exportRunOverOtlp = async (
  recorder: TestRunRecorder,
  idempotencyKey: string,
  options: OtlpExporterOptions,
): Promise<void> => {
  const { timeoutMillis, ...target } = options
  const { project } = recorder.context
  const requests = new Requests({ timeoutMs: timeoutMillis })
  const { parts, cut } = splitBatch(recorder.toIngestBatch(idempotencyKey))
  reportCut(cut)
  for (const part of parts) {
    await exportBatchOverOtlp(part, { ...target, project, requests })
  }
}
