import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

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

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    run: { type: 'string', default: new URL('./run.json', import.meta.url).pathname },
    batch: { type: 'string', default: 'one' },
  },
})
const [encoding] = positionals
if (!(encoding in EXPORTERS) || !['one', 'default'].includes(values.batch)) {
  process.stderr.write(
    `usage: node otel/send.mjs ${Object.keys(EXPORTERS).join('|')} [--run <file>] [--batch one|default]\n`,
  )
  process.exit(2)
}

diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.WARN)

const run = JSON.parse(readFileSync(values.run, 'utf8'))
const hrTime = (nanos) => {
  const value = BigInt(nanos)
  return [Number(value / 1_000_000_000n), Number(value % 1_000_000_000n)]
}

const spanIds = run.spans.map((span) => span.spanId)
const { OTLPTraceExporter } = await import(EXPORTERS[encoding])
const exporter = new OTLPTraceExporter()
let exports = 0
const exportBatch = exporter.export.bind(exporter)
exporter.export = (spans, done) => {
  exports += 1
  exportBatch(spans, done)
}

const provider = new TracerProvider({
  resource: resourceFromAttributes(run.resource),
  idGenerator: {
    generateTraceId: () => run.traceId,
    generateSpanId: () => spanIds.shift(),
  },
  spanProcessors: [
    values.batch === 'default'
      ? new BatchSpanProcessor({ exporter })
      : new BatchSpanProcessor({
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

process.stdout.write(
  `sent ${run.spans.length} spans in ${exports} export(s) as OTLP/HTTP ${encoding}, ${values.batch === 'default' ? 'with the default batch processor' : 'in one batch'}\n`,
)
if (values.batch === 'default' && exports < 2) {
  process.stderr.write('the run went out in one export, so it says nothing about assembly\n')
  process.exit(1)
}
