import { RESOURCE_ATTR, SPAN_ATTR, SPAN_NAMES } from '@flakemetry/contracts'
import { context, type HrTime, SpanStatusCode, trace } from '@opentelemetry/api'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  type SpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'

export const LARGE_TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736'

const RUN_START_MS = Date.parse('2026-11-20T09:00:00.000Z')

const hr = (ms: number): HrTime => [Math.floor(ms / 1_000), (ms % 1_000) * 1_000_000]

export const largeRunResource = (idempotencyKey: string) =>
  resourceFromAttributes({
    [RESOURCE_ATTR.serviceName]: 'checkout-tests',
    [RESOURCE_ATTR.project]: 'acme/checkout',
    [RESOURCE_ATTR.commitSha]: 'c0ffee1',
    [RESOURCE_ATTR.branch]: 'main',
    [RESOURCE_ATTR.ciProvider]: 'github_actions',
    [RESOURCE_ATTR.trigger]: 'push',
    [RESOURCE_ATTR.ciRunId]: '9000559',
    [RESOURCE_ATTR.idempotencyKey]: idempotencyKey,
  })

export const largeRunProvider = (
  idempotencyKey: string,
  spanProcessors: SpanProcessor[],
): TracerProvider => {
  let next = 0
  return new TracerProvider({
    resource: largeRunResource(idempotencyKey),
    idGenerator: {
      generateTraceId: () => LARGE_TRACE_ID,
      generateSpanId: () => (next += 1).toString(16).padStart(16, '0'),
    },
    spanProcessors,
  })
}

export const emitLargeRun = (provider: TracerProvider, cases: number, steps: number): number => {
  const tracer = provider.getTracer('flakemetry-large-run')
  const run = tracer.startSpan(SPAN_NAMES.run, { startTime: hr(RUN_START_MS) })
  const runCtx = trace.setSpan(context.active(), run)
  let emitted = 1
  let end = RUN_START_MS

  for (let index = 0; index < cases; index += 1) {
    const start = RUN_START_MS + 10 + Math.floor(index / 2) * 40
    const failed = index % 97 === 13
    const retried = index % 97 === 14
    const caseSpan = tracer.startSpan(
      SPAN_NAMES.case,
      {
        startTime: hr(start),
        attributes: {
          [SPAN_ATTR.fingerprint]: `fp-${retried ? index - 1 : index}`,
          [SPAN_ATTR.suite]: `suite-${index % 12}`,
          [SPAN_ATTR.title]: `case ${retried ? index - 1 : index}`,
          [SPAN_ATTR.filePath]: `e2e/area-${index % 25}.spec.ts`,
          [SPAN_ATTR.status]: failed ? 'fail' : retried ? 'flaky' : 'pass',
          [SPAN_ATTR.attempt]: retried ? 2 : 1,
          [SPAN_ATTR.durationMs]: 30,
        },
      },
      runCtx,
    )
    const caseCtx = trace.setSpan(runCtx, caseSpan)
    for (let step = 0; step < steps; step += 1) {
      const stepSpan = tracer.startSpan(
        step === 1 ? 'GET /api/cart' : SPAN_NAMES.step,
        {
          startTime: hr(start + 1 + step * 9),
          attributes: step === 1 ? { 'http.request.method': 'GET' } : { 'test.step.index': step },
        },
        caseCtx,
      )
      stepSpan.setStatus({ code: SpanStatusCode.OK })
      stepSpan.end(hr(start + 1 + step * 9 + 8))
      emitted += 1
    }
    if (failed) {
      caseSpan.addEvent(
        'exception',
        {
          'exception.type': 'AssertionError',
          'exception.message': `case ${index} expected 200, received 503`,
          'exception.stacktrace': `at area-${index % 25}.spec.ts:${index}`,
        },
        hr(start + 29),
      )
    }
    caseSpan.setStatus({ code: failed ? SpanStatusCode.ERROR : SpanStatusCode.OK })
    caseSpan.end(hr(start + 30))
    emitted += 1
    end = start + 30
  }

  run.setStatus({ code: SpanStatusCode.ERROR })
  run.end(hr(end + 5))
  return emitted
}

export const largeRunSpans = (cases: number, steps: number, idempotencyKey: string) => {
  const exporter = new InMemorySpanExporter()
  const provider = largeRunProvider(idempotencyKey, [new SimpleSpanProcessor({ exporter })])
  emitLargeRun(provider, cases, steps)
  return exporter.getFinishedSpans() as ReadableSpan[]
}

export const chunk = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, index * size + size),
  )
