import { otlpToIngestBatch, otlpTraceRequestSchema } from '@flakemetry/contracts'
import {
  CONVENTIONS_VERSION,
  emitRunSpans,
  RESOURCE_ATTR,
  type RunContext,
  TestRunRecorder,
} from '@flakemetry/sdk'
import { JsonTraceSerializer, ProtobufTraceSerializer } from '@opentelemetry/otlp-transformer'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import protobuf from 'protobufjs'

import descriptor from '../otlp-descriptor.json' with { type: 'json' }

const root = protobuf.Root.fromJSON(descriptor as protobuf.INamespace)
const traceResponseType = root.lookupType(
  'opentelemetry.proto.collector.trace.v1.ExportTraceServiceResponse',
)
const statusType = root.lookupType('google.rpc.Status')

export const decodeTraceResponse = (body: Uint8Array): Record<string, unknown> =>
  traceResponseType.toObject(traceResponseType.decode(body), { longs: String })

export const decodeStatus = (body: Uint8Array): { code?: number; message?: string } =>
  statusType.toObject(statusType.decode(body))

const context: RunContext = {
  project: 'acme/web',
  commitSha: 'a1b2c3d',
  branch: 'main',
  ciProvider: 'github_actions',
  trigger: 'pull_request',
  ciRunId: '9000001',
  prNumber: 42,
  shardIndex: 2,
  shardTotal: 3,
  variant: 'chromium',
}

const at = (seconds: number) => new Date(Date.parse('2026-07-16T10:00:00.000Z') + seconds * 1000)

const recordRun = (): TestRunRecorder => {
  const recorder = new TestRunRecorder(context)
  recorder.startRun(at(0))
  recorder.record({
    filePath: 'e2e/auth/login.spec.ts',
    suite: 'auth',
    title: 'logs in',
    params: { locale: 'uk' },
    status: 'fail',
    attempt: 1,
    startedAt: at(1),
    durationMs: 1800,
    error: { type: 'TimeoutError', message: 'Timeout 30000ms exceeded', stack: 'at login:12' },
    artifacts: [{ name: 'trace', contentType: 'application/zip', path: 'test-results/trace.zip' }],
    steps: [
      {
        name: 'GET /api/session',
        kind: 'http',
        startedAt: at(1.1),
        durationMs: 120,
        attributes: { 'http.request.method': 'GET', 'http.response.status_code': 503 },
        status: 'error',
      },
      {
        name: 'fill the form',
        kind: 'step',
        startedAt: at(1.3),
        durationMs: 900,
        children: [
          {
            name: 'browser.click',
            kind: 'browser',
            startedAt: at(1.4),
            durationMs: 40,
            attributes: { selector: '#submit', retries: 0, ratio: 0.25, visible: true },
          },
        ],
        error: { type: 'Error', message: 'element detached', stack: 'at click:3' },
      },
    ],
  })
  recorder.record({
    filePath: 'e2e/auth/login.spec.ts',
    suite: 'auth',
    title: 'logs in',
    params: { locale: 'uk' },
    status: 'flaky',
    attempt: 2,
    retryOfIndex: 0,
    startedAt: at(3),
    durationMs: 1400,
  })
  recorder.record({
    filePath: 'e2e/cart.spec.ts',
    suite: 'cart',
    title: 'adds an item',
    status: 'pass',
    startedAt: at(5),
    durationMs: 650,
    attributes: { tags: ['smoke', 'cart'] },
  })
  recorder.record({
    filePath: 'e2e/cart.spec.ts',
    suite: 'cart',
    title: 'applies a coupon',
    status: 'skip',
    startedAt: at(6),
    durationMs: 0,
  })
  recorder.finishRun('failed', at(7))
  return recorder
}

export const runSpans = (idempotencyKey = 'gh-9000001-2'): ReadableSpan[] => {
  const exporter = new InMemorySpanExporter()
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      [RESOURCE_ATTR.serviceName]: 'flakemetry-sdk',
      [RESOURCE_ATTR.project]: context.project,
      [RESOURCE_ATTR.commitSha]: context.commitSha,
      [RESOURCE_ATTR.branch]: context.branch,
      [RESOURCE_ATTR.ciProvider]: context.ciProvider,
      [RESOURCE_ATTR.trigger]: context.trigger,
      [RESOURCE_ATTR.ciRunId]: context.ciRunId!,
      [RESOURCE_ATTR.prNumber]: context.prNumber!,
      [RESOURCE_ATTR.shardIndex]: context.shardIndex!,
      [RESOURCE_ATTR.shardTotal]: context.shardTotal!,
      [RESOURCE_ATTR.variant]: context.variant!,
      [RESOURCE_ATTR.contractVersion]: CONVENTIONS_VERSION,
      [RESOURCE_ATTR.idempotencyKey]: idempotencyKey,
    }),
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  })
  emitRunSpans(provider.getTracer('@flakemetry/sdk', CONVENTIONS_VERSION), recordRun(), {
    idempotencyKey,
  })
  return exporter.getFinishedSpans()
}

export const asJson = (spans: ReadableSpan[]): Buffer =>
  Buffer.from(JsonTraceSerializer.serializeRequest(spans)!)

export const asProtobuf = (spans: ReadableSpan[]): Buffer =>
  Buffer.from(ProtobufTraceSerializer.serializeRequest(spans)!)

export const batchOf = (request: unknown): string =>
  JSON.stringify(otlpToIngestBatch(otlpTraceRequestSchema.parse(request)))
