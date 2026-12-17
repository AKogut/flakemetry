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
} from '@flakemetry/contracts'

import { trimTrailingSlashes } from './endpoint'
import { reasonOf } from './guard'
import { splitBatch } from './parts'

export interface IngestClientOptions {
  endpoint: string
  token: string
  fetchImpl?: typeof fetch
  bufferDir?: string | null
  now?: () => number
}

export interface IngestResult {
  ok: boolean
  status?: number
  ack?: IngestAck
  buffered?: boolean
  bufferError?: string
  error?: string
}

export interface FlushResult {
  flushed: number
  remaining: number
}

export const INGEST_PATH = '/v1/ingest'

export const combineResults = (results: readonly IngestResult[]): IngestResult => {
  const [first] = results
  if (first && results.length === 1) return first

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
    }
  }

  const acks = results.flatMap((result) => result.ack ?? [])
  const [ack] = acks
  return {
    ok: true,
    status: first?.status,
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

export class IngestClient {
  private readonly endpoint: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch
  private readonly bufferDir: string | null
  private readonly now: () => number

  constructor(options: IngestClientOptions) {
    this.endpoint = trimTrailingSlashes(options.endpoint)
    this.token = options.token
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.bufferDir = options.bufferDir ?? null
    this.now = options.now ?? (() => Date.now())
  }

  private buffer(batch: IngestRunBatch): Pick<IngestResult, 'buffered' | 'bufferError'> {
    if (!this.bufferDir) return { buffered: false }
    try {
      mkdirSync(this.bufferDir, { recursive: true })
      const file = join(this.bufferDir, `${batch.idempotencyKey}-${this.now()}.json`)
      writeFileSync(file, JSON.stringify(batch))
      return { buffered: true }
    } catch (error) {
      return { buffered: false, bufferError: reasonOf(error) }
    }
  }

  private async post(batch: IngestRunBatch): Promise<IngestResult> {
    try {
      const response = await this.fetchImpl(`${this.endpoint}${INGEST_PATH}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.token}`,
          'idempotency-key': batch.idempotencyKey,
        },
        body: JSON.stringify(batch),
      })

      if (!response.ok) return { ok: false, status: response.status }

      const ack = ingestAckSchema.parse(await response.json())
      return { ok: true, status: response.status, ack }
    } catch (error) {
      return { ok: false, error: reasonOf(error) }
    }
  }

  async send(batch: IngestRunBatch): Promise<IngestResult> {
    const results: IngestResult[] = []
    for (const part of splitBatch(batch)) {
      const result = await this.post(part)
      results.push(result.ok ? result : { ...result, ...this.buffer(part) })
    }
    return combineResults(results)
  }

  async flushBuffered(): Promise<FlushResult> {
    if (!this.bufferDir || !existsSync(this.bufferDir)) return { flushed: 0, remaining: 0 }

    const files = readdirSync(this.bufferDir).filter((name) => name.endsWith('.json'))
    let flushed = 0
    let remaining = 0

    for (const name of files) {
      const path = join(this.bufferDir, name)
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
      const result = await this.post(batch)
      if (result.ok) {
        unlinkSync(path)
        flushed += 1
      } else {
        remaining += 1
      }
    }

    return { flushed, remaining }
  }
}
