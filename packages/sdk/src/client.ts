import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import {
  type IngestAck,
  ingestAckSchema,
  type IngestRunBatch,
  ingestRunBatchSchema,
  MAX_REQUEST_BYTES,
} from '@flakemetry/contracts'

import { trimTrailingSlashes } from './endpoint'
import { exportBatchOverOtlp } from './exporter'
import { reportCut } from './fit'
import { reasonOf } from './guard'
import { splitBatch } from './parts'
import { describeRefusal } from './refusal'
import { OutOfTime, Requests } from './requests'

export interface IngestClientOptions {
  endpoint: string
  token: string
  fetchImpl?: typeof fetch
  bufferDir?: string | null
  transport?: 'otlp' | 'json'
  project?: string
  compression?: boolean
  timeoutMs?: number
  requests?: Requests
  now?: () => number
}

export interface IngestResult {
  ok: boolean
  status?: number
  ack?: IngestAck
  buffered?: boolean
  bufferError?: string
  error?: string
  otlpError?: string
  outOfTime?: boolean
}

export interface FlushResult {
  flushed: number
  remaining: number
  outOfTime?: string
}

export const INGEST_PATH = '/v1/ingest'

const MAX_NAMED_KEY_LENGTH = 80
const NAME_DIGEST_LENGTH = 12

const bufferFileName = (idempotencyKey: string, now: number): string => {
  const named = idempotencyKey.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, MAX_NAMED_KEY_LENGTH)
  const digest = createHash('sha256').update(idempotencyKey).digest('hex')
  return `${named}-${digest.slice(0, NAME_DIGEST_LENGTH)}-${now}.json`
}

export const combineResults = (results: readonly IngestResult[]): IngestResult => {
  const [first] = results
  if (first && results.length === 1) return first

  const otlpError = results.find((result) => result.otlpError)?.otlpError
  const failed = results.filter((result) => !result.ok)
  const [failure] = failed
  if (failure) {
    const reason = failure.error ?? `status ${failure.status ?? 'unknown'}`
    return {
      ok: false,
      status: failure.status,
      error: `${failed.length} of ${results.length} parts not sent: ${reason}`,
      buffered: failed.every((result) => result.buffered),
      bufferError: failed.find((result) => result.bufferError)?.bufferError,
      ...(failed.some((result) => result.outOfTime) ? { outOfTime: true } : {}),
      ...(otlpError ? { otlpError } : {}),
    }
  }

  const acks = results.flatMap((result) => result.ack ?? [])
  const [ack] = acks
  return {
    ok: true,
    status: first?.status,
    ...(otlpError ? { otlpError } : {}),
    ...(ack && acks.length === results.length
      ? {
          ack: {
            receiptId: ack.receiptId,
            acceptedExecutions: acks.reduce((total, part) => total + part.acceptedExecutions, 0),
            deduplicated: acks.every((part) => part.deduplicated),
          },
        }
      : {}),
  }
}

const failureOf = (error: unknown): IngestResult => ({
  ok: false,
  error: reasonOf(error),
  ...(error instanceof OutOfTime ? { outOfTime: true } : {}),
})

export class IngestClient {
  private readonly endpoint: string
  private readonly bufferDir: string | null
  private readonly now: () => number

  constructor(private readonly options: IngestClientOptions) {
    this.endpoint = trimTrailingSlashes(options.endpoint)
    this.bufferDir = options.bufferDir ?? null
    this.now = options.now ?? (() => Date.now())
  }

  private requests(): Requests {
    const { requests, timeoutMs, fetchImpl } = this.options
    return requests ?? new Requests({ timeoutMs, fetchImpl })
  }

  private buffer(batch: IngestRunBatch): Pick<IngestResult, 'buffered' | 'bufferError'> {
    if (!this.bufferDir) return { buffered: false }
    try {
      mkdirSync(this.bufferDir, { recursive: true })
      const file = join(this.bufferDir, bufferFileName(batch.idempotencyKey, this.now()))
      writeFileSync(file, JSON.stringify(batch))
      return { buffered: true }
    } catch (error) {
      return { buffered: false, bufferError: reasonOf(error) }
    }
  }

  private async post(
    requests: Requests,
    batch: IngestRunBatch,
    body: string,
  ): Promise<IngestResult> {
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${this.options.token}`,
      'idempotency-key': batch.idempotencyKey,
    }
    try {
      return await requests.send(
        `${this.endpoint}${INGEST_PATH}`,
        { method: 'POST', headers, body },
        async (response) => {
          const { ok, status } = response
          return ok
            ? { ok, status, ack: ingestAckSchema.parse(await response.json()) }
            : { ok, status, error: await describeRefusal(response, this.options.token) }
        },
      )
    } catch (error) {
      return failureOf(error)
    }
  }

  private async export(requests: Requests, batch: IngestRunBatch): Promise<IngestResult> {
    const { token, project = 'local/project', compression } = this.options
    try {
      await exportBatchOverOtlp(batch, {
        endpoint: this.endpoint,
        token,
        project,
        compression,
        requests,
      })
      const ack = {
        receiptId: batch.idempotencyKey,
        acceptedExecutions: batch.executions.length,
      }
      return { ok: true, status: 200, ack }
    } catch (error) {
      return failureOf(error)
    }
  }

  private async sendPart(
    requests: Requests,
    batch: IngestRunBatch,
    earlierOtlpError?: string,
  ): Promise<IngestResult> {
    const startWithOtlp = this.options.transport === 'otlp' && !earlierOtlpError
    const exported = startWithOtlp ? await this.export(requests, batch) : null
    if (exported?.ok || exported?.outOfTime) return exported

    const body = JSON.stringify(batch)
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) {
      return exported ?? (await this.export(requests, batch))
    }
    const posted = await this.post(requests, batch, body)
    const otlpError = exported?.error ?? earlierOtlpError
    return otlpError ? { ...posted, otlpError } : posted
  }

  async send(batch: IngestRunBatch): Promise<IngestResult> {
    const requests = this.requests()
    const { parts, cut } = splitBatch(batch)
    reportCut(cut)
    const results: IngestResult[] = []
    for (const part of parts) {
      const otlpError = results.find((result) => result.otlpError)?.otlpError
      const result = await this.sendPart(requests, part, otlpError)
      results.push(result.ok ? result : { ...result, ...this.buffer(part) })
    }
    return combineResults(results)
  }

  async flushBuffered(): Promise<FlushResult> {
    if (!this.bufferDir || !existsSync(this.bufferDir)) return { flushed: 0, remaining: 0 }

    const requests = this.requests()
    const files = readdirSync(this.bufferDir).filter((name) => name.endsWith('.json'))
    let flushed = 0
    let remaining = 0
    let outOfTime: string | undefined

    for (const name of files) {
      const path = join(this.bufferDir, name)
      if (outOfTime) {
        remaining += 1
        continue
      }
      let batch: IngestRunBatch
      try {
        const parsed = ingestRunBatchSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
        if (!parsed.success) {
          unlinkSync(path)
          continue
        }
        batch = parsed.data
      } catch {
        unlinkSync(path)
        continue
      }
      const result = await this.sendPart(requests, batch)
      if (result.ok) {
        unlinkSync(path)
        flushed += 1
      } else {
        remaining += 1
        if (result.outOfTime) outOfTime = result.error
      }
    }

    return { flushed, remaining, ...(outOfTime ? { outOfTime } : {}) }
  }
}
