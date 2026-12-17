import {
  type IngestRunBatch,
  type IngestSpan,
  MAX_REQUEST_BYTES,
  type RunStatus,
} from '@flakemetry/contracts'
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer'
import { type Resource } from '@opentelemetry/resources'
import { type ReadableSpan, type SpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

import { CONVENTIONS_VERSION } from './conventions'
import { computeFingerprint, hashParams } from './fingerprint'
import type { RecordedStep, RecordedTestWithIdentity } from './recorder'
import { emitRunSpans } from './spans'

const OPENING = '{"resourceSpans":['
const CLOSING = ']}'
const SPANS_PER_ENTRY = 256

const stepsOf = (spans: readonly IngestSpan[]): RecordedStep[] => {
  const steps = new Map(
    spans.map((span) => [span.spanId, { ...span, children: [] as RecordedStep[] }]),
  )
  const roots: RecordedStep[] = []
  for (const span of spans) {
    const parent = span.parentSpanId ? steps.get(span.parentSpanId) : undefined
    const siblings = parent?.children ?? roots
    siblings.push(steps.get(span.spanId)!)
  }
  return roots
}

const recordedOf = (batch: IngestRunBatch): RecordedTestWithIdentity[] =>
  batch.executions.map(({ spans, ...test }) => {
    const paramsHash = hashParams(test.params)
    const { filePath, suite, title } = test
    return {
      ...test,
      paramsHash,
      fingerprint: computeFingerprint({ filePath, suite, title, paramsHash }),
      steps: spans ? stepsOf(spans) : null,
    }
  })

class BodyPacker implements SpanProcessor {
  private readonly bodies: Uint8Array[][] = [[]]
  private waiting: ReadableSpan[] = []
  private size = 0

  constructor(private readonly maxBytes: number) {}

  onStart(): void {}

  onEnd(span: ReadableSpan): void {
    this.waiting.push(span)
    if (this.waiting.length >= SPANS_PER_ENTRY) this.packWaiting()
  }

  async forceFlush(): Promise<void> {}

  async shutdown(): Promise<void> {}

  finish(): Buffer<ArrayBuffer>[] {
    this.packWaiting()
    return this.bodies.map((entries) =>
      Buffer.concat([
        Buffer.from(OPENING),
        ...entries.flatMap((entry, index) => (index > 0 ? [Buffer.from(','), entry] : [entry])),
        Buffer.from(CLOSING),
      ]),
    )
  }

  private packWaiting(): void {
    const spans = this.waiting
    this.waiting = []
    if (spans.length > 0) this.pack(spans)
  }

  private pack(spans: ReadableSpan[]): void {
    const entry = JsonTraceSerializer.serializeRequest(spans)!.subarray(
      OPENING.length,
      -CLOSING.length,
    )
    const room = this.maxBytes - OPENING.length - CLOSING.length
    if (entry.length > room && spans.length > 1) {
      const middle = spans.length >> 1
      this.pack(spans.slice(0, middle))
      this.pack(spans.slice(middle))
      return
    }
    if (this.size > 0 && this.size + 1 + entry.length > room) {
      this.bodies.push([])
      this.size = 0
    }
    this.size += entry.length + (this.size > 0 ? 1 : 0)
    this.bodies.at(-1)!.push(entry)
  }
}

const verdictOf = (status: RunStatus): boolean | undefined => {
  if (status === 'failed') return true
  if (status === 'passed') return false
  return undefined
}

export const toOtlpBodies = (
  batch: IngestRunBatch,
  project: string,
  resource: Resource,
  maxBytes: number = MAX_REQUEST_BYTES,
): Buffer<ArrayBuffer>[] => {
  const packer = new BodyPacker(maxBytes)
  const provider = new TracerProvider({ resource, spanProcessors: [packer] })
  const run = { context: { project, ...batch.resource }, recorded: recordedOf(batch) }
  emitRunSpans(provider.getTracer('@flakemetry/sdk', CONVENTIONS_VERSION), run, {
    idempotencyKey: batch.idempotencyKey,
    failed: verdictOf(batch.run.status),
  })
  return packer.finish()
}
