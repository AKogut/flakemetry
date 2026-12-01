import { readFileSync } from 'node:fs'

import {
  context,
  diag,
  DiagConsoleLogger,
  DiagLogLevel,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

const EXPORTERS = {
  json: '@opentelemetry/exporter-trace-otlp-http',
  protobuf: '@opentelemetry/exporter-trace-otlp-proto',
}

const STATUS = { ok: SpanStatusCode.OK, error: SpanStatusCode.ERROR, unset: SpanStatusCode.UNSET }

const encoding = process.argv[2]
if (!(encoding in EXPORTERS)) {
  process.stderr.write(`usage: node otel/send.mjs ${Object.keys(EXPORTERS).join('|')}\n`)
  process.exit(2)
}

diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.WARN)

const run = JSON.parse(readFileSync(new URL('./run.json', import.meta.url), 'utf8'))
const hrTime = (nanos) => {
  const value = BigInt(nanos)
  return [Number(value / 1_000_000_000n), Number(value % 1_000_000_000n)]
}

const spanIds = run.spans.map((span) => span.spanId)
const { OTLPTraceExporter } = await import(EXPORTERS[encoding])
const exporter = new OTLPTraceExporter()

const provider = new TracerProvider({
  resource: resourceFromAttributes(run.resource),
  idGenerator: {
    generateTraceId: () => run.traceId,
    generateSpanId: () => spanIds.shift(),
  },
  spanProcessors: [
    new BatchSpanProcessor({
      exporter,
      scheduledDelayMillis: 3_600_000,
      maxExportBatchSize: 10_000,
      maxQueueSize: 10_000,
    }),
  ],
})
const tracer = provider.getTracer('flakemetry-otel-smoke')

const open = new Map()
for (const definition of run.spans) {
  const parent = definition.parent ? open.get(definition.parent) : undefined
  const span = tracer.startSpan(
    definition.name,
    { startTime: hrTime(definition.start), attributes: definition.attributes },
    parent ? trace.setSpan(context.active(), parent) : context.active(),
  )
  for (const event of definition.events ?? []) {
    span.addEvent(event.name, event.attributes, hrTime(event.time))
  }
  span.setStatus({ code: STATUS[definition.status] })
  open.set(definition.spanId, span)
}
for (const definition of [...run.spans].reverse()) {
  open.get(definition.spanId).end(hrTime(definition.end))
}

await provider.forceFlush()
await provider.shutdown()

process.stdout.write(`sent ${run.spans.length} spans as OTLP/HTTP ${encoding}\n`)
