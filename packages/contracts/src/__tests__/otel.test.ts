import { describe, expect, it } from 'vitest'

import {
  assembleOtlpRun,
  assembleOtlpTrace,
  declaredSpanCount,
  groupOtlpSpansByTrace,
  ingestRunBatchSchema,
  otlpToIngestBatch,
  otlpTraceProblem,
  otlpTraceRequestSchema,
  RESOURCE_ATTR,
  SPAN_ATTR,
  SPAN_NAMES,
} from '../index'

const s = (value: string) => ({ stringValue: value })
const i = (value: number) => ({ intValue: String(value) })

const RUN_START = Date.parse('2026-07-16T10:00:00Z') * 1_000_000
const nano = (ms: number) => String(RUN_START + ms * 1_000_000)

const request = () => ({
  resourceSpans: [
    {
      resource: {
        attributes: [
          { key: RESOURCE_ATTR.project, value: s('web') },
          { key: RESOURCE_ATTR.commitSha, value: s('abc1234') },
          { key: RESOURCE_ATTR.branch, value: s('main') },
          { key: RESOURCE_ATTR.ciProvider, value: s('github_actions') },
          { key: RESOURCE_ATTR.trigger, value: s('push') },
          { key: RESOURCE_ATTR.idempotencyKey, value: s('run-000042') },
          { key: RESOURCE_ATTR.prNumber, value: i(7) },
        ],
      },
      scopeSpans: [
        {
          spans: [
            {
              traceId: 'a'.repeat(32),
              spanId: 'b'.repeat(16),
              name: SPAN_NAMES.run,
              startTimeUnixNano: nano(0),
              endTimeUnixNano: nano(5000),
              status: { code: 2 },
              attributes: [],
              events: [],
            },
            {
              traceId: 'a'.repeat(32),
              spanId: 'c'.repeat(16),
              parentSpanId: 'b'.repeat(16),
              name: SPAN_NAMES.case,
              startTimeUnixNano: nano(10),
              endTimeUnixNano: nano(1810),
              attributes: [
                { key: SPAN_ATTR.fingerprint, value: s('fp-login') },
                { key: SPAN_ATTR.suite, value: s('auth') },
                { key: SPAN_ATTR.title, value: s('logs in') },
                { key: SPAN_ATTR.filePath, value: s('e2e/login.spec.ts') },
                { key: SPAN_ATTR.status, value: s('fail') },
                { key: SPAN_ATTR.attempt, value: i(1) },
                { key: SPAN_ATTR.durationMs, value: i(1800) },
              ],
              events: [
                {
                  name: 'exception',
                  attributes: [
                    { key: 'exception.type', value: s('TimeoutError') },
                    { key: 'exception.message', value: s('Timeout 30000ms exceeded') },
                    { key: 'exception.stacktrace', value: s('at login') },
                  ],
                },
              ],
            },
            {
              traceId: 'a'.repeat(32),
              spanId: 'd'.repeat(16),
              parentSpanId: 'b'.repeat(16),
              name: SPAN_NAMES.case,
              startTimeUnixNano: nano(1900),
              endTimeUnixNano: nano(3300),
              attributes: [
                { key: SPAN_ATTR.fingerprint, value: s('fp-login') },
                { key: SPAN_ATTR.suite, value: s('auth') },
                { key: SPAN_ATTR.title, value: s('logs in') },
                { key: SPAN_ATTR.filePath, value: s('e2e/login.spec.ts') },
                { key: SPAN_ATTR.status, value: s('flaky') },
                { key: SPAN_ATTR.attempt, value: i(2) },
                { key: SPAN_ATTR.durationMs, value: i(1400) },
              ],
              events: [],
            },
          ],
        },
      ],
    },
  ],
})

describe('otlpToIngestBatch', () => {
  it('carries params, so identity is the same over OTLP as over the JSON transport', () => {
    const payload = request()
    const caseSpan = payload.resourceSpans[0]!.scopeSpans[0]!.spans[1]!
    ;(caseSpan.attributes as { key: string; value: { stringValue: string } }[]).push({
      key: SPAN_ATTR.params,
      value: s('{"variant":"webkit"}'),
    })

    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(payload))

    expect(batch.executions[0]?.params).toEqual({ variant: 'webkit' })
    expect(batch.executions[1]?.params).toBeUndefined()
  })

  it('reads the variant of the run from the resource', () => {
    const payload = request()
    ;(
      payload.resourceSpans[0]!.resource.attributes as {
        key: string
        value: { stringValue?: string; intValue?: string }
      }[]
    ).push({ key: RESOURCE_ATTR.variant, value: s('ios') })

    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(payload))

    expect(batch.resource.variant).toBe('ios')
  })

  it('ignores params it cannot read rather than failing the whole run', () => {
    const payload = request()
    const caseSpan = payload.resourceSpans[0]!.scopeSpans[0]!.spans[1]!
    ;(caseSpan.attributes as { key: string; value: { stringValue: string } }[]).push({
      key: SPAN_ATTR.params,
      value: s('{not json'),
    })

    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(payload))

    expect(batch.executions[0]?.params).toBeUndefined()
  })

  it('parses a spec-conformant OTLP request', () => {
    expect(() => otlpTraceRequestSchema.parse(request())).not.toThrow()
  })

  it('maps run + case spans into a contract-valid ingest batch', () => {
    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(request()))
    const parsed = ingestRunBatchSchema.parse(batch)

    expect(parsed.idempotencyKey).toBe('run-000042')
    expect(parsed.resource.commitSha).toBe('abc1234')
    expect(parsed.resource.prNumber).toBe(7)
    expect(parsed.run.status).toBe('failed')
    expect(parsed.executions).toHaveLength(2)
  })

  it.each([
    ['OK', 1, 'passed'],
    ['ERROR', 2, 'failed'],
    ['no status', undefined, 'failed'],
    ['UNSET', 0, 'failed'],
  ] as const)('reads a run span with %s and a failed attempt as %s', (_name, code, status) => {
    const payload = request()
    const runSpan = payload.resourceSpans[0]!.scopeSpans[0]!.spans[0]! as { status?: unknown }
    runSpan.status = code === undefined ? undefined : { code }

    expect(otlpToIngestBatch(otlpTraceRequestSchema.parse(payload)).run.status).toBe(status)
  })

  it('reads an ERROR run whose cases all passed as failed', () => {
    const payload = request()
    const spans = payload.resourceSpans[0]!.scopeSpans[0]!.spans as {
      name: string
      status?: unknown
    }[]
    spans[0]!.status = { code: 2 }
    payload.resourceSpans[0]!.scopeSpans[0]!.spans = [spans[0]!] as never

    expect(otlpToIngestBatch(otlpTraceRequestSchema.parse(payload)).run.status).toBe('failed')
  })

  it('reconstructs retry linkage from attempt ordering', () => {
    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(request()))
    expect(batch.executions[0]?.attempt).toBe(1)
    expect(batch.executions[0]?.retryOfIndex).toBeUndefined()
    expect(batch.executions[1]?.attempt).toBe(2)
    expect(batch.executions[1]?.retryOfIndex).toBe(0)
  })

  it('lifts the exception event into a structured error', () => {
    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(request()))
    expect(batch.executions[0]?.error).toEqual({
      type: 'TimeoutError',
      message: 'Timeout 30000ms exceeded',
      stack: 'at login',
    })
    expect(batch.executions[1]?.error).toBeUndefined()
  })

  it('falls back to the run trace id when no idempotency key is present', () => {
    const req = request()
    req.resourceSpans[0]!.resource!.attributes = req.resourceSpans[0]!.resource!.attributes.filter(
      (attribute) => attribute.key !== RESOURCE_ATTR.idempotencyKey,
    )
    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(req))
    expect(batch.idempotencyKey).toBe('a'.repeat(32))
  })

  it('parses artifact references from the case span attribute', () => {
    const req = request()
    const artifacts = [
      { name: 'screenshot', contentType: 'image/png', path: 'test-results/login/shot.png' },
      { name: 'trace', contentType: 'application/zip', path: 'test-results/login/trace.zip' },
    ]
    ;(
      req.resourceSpans[0]!.scopeSpans[0]!.spans[1]!.attributes as { key: string; value: unknown }[]
    ).push({
      key: SPAN_ATTR.artifacts,
      value: s(JSON.stringify(artifacts)),
    })
    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(req))
    expect(batch.executions[0]?.artifacts).toEqual(artifacts)
    expect(batch.executions[1]?.artifacts).toBeUndefined()
  })

  it('throws when no run span is present', () => {
    const req = request()
    req.resourceSpans[0]!.scopeSpans[0]!.spans = req.resourceSpans[0]!.scopeSpans[0]!.spans.filter(
      (span) => span.name !== SPAN_NAMES.run,
    )
    expect(() => otlpToIngestBatch(otlpTraceRequestSchema.parse(req))).toThrow(/test.run/)
  })
})

const withChildSpans = () => {
  const req = request()
  const spans = req.resourceSpans[0]!.scopeSpans[0]!.spans as unknown as Record<string, unknown>[]
  spans.push(
    {
      traceId: 'a'.repeat(32),
      spanId: 'e'.repeat(16),
      parentSpanId: 'c'.repeat(16),
      name: SPAN_NAMES.step,
      startTimeUnixNano: nano(20),
      endTimeUnixNano: nano(120),
      attributes: [{ key: 'test.step.title', value: s('open login page') }],
      events: [],
    },
    {
      traceId: 'a'.repeat(32),
      spanId: 'f'.repeat(16),
      parentSpanId: 'e'.repeat(16),
      name: 'GET /api/session',
      startTimeUnixNano: nano(40),
      endTimeUnixNano: nano(90),
      attributes: [{ key: 'http.request.method', value: s('GET') }],
      status: { code: 2 },
      events: [
        {
          name: 'exception',
          attributes: [{ key: 'exception.message', value: s('502 Bad Gateway') }],
        },
      ],
    },
  )
  return req
}

describe('otlpToIngestBatch child spans', () => {
  it('nests step + network spans under their case execution', () => {
    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(withChildSpans()))
    const parsed = ingestRunBatchSchema.parse(batch)

    const execution = parsed.executions[0]!
    expect(execution.traceId).toBe('a'.repeat(32))
    expect(execution.spanId).toBe('c'.repeat(16))
    expect(execution.spans).toHaveLength(2)

    const step = execution.spans!.find((span) => span.spanId === 'e'.repeat(16))!
    expect(step.kind).toBe('step')
    expect(step.parentSpanId).toBe('c'.repeat(16))
    expect(step.durationMs).toBe(100)

    const http = execution.spans!.find((span) => span.spanId === 'f'.repeat(16))!
    expect(http.kind).toBe('http')
    expect(http.parentSpanId).toBe('e'.repeat(16))
    expect(http.status).toBe('error')
    expect(http.error?.message).toBe('502 Bad Gateway')
  })

  it('leaves executions without child spans undefined', () => {
    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(withChildSpans()))
    expect(batch.executions[1]?.spans).toBeUndefined()
  })

  it('propagates the run trace id', () => {
    const batch = otlpToIngestBatch(otlpTraceRequestSchema.parse(withChildSpans()))
    expect(batch.run.traceId).toBe('a'.repeat(32))
  })
})

const partsOf = (payload: ReturnType<typeof request>) => {
  const parsed = otlpTraceRequestSchema.parse(payload)
  const resources = { r1: parsed.resourceSpans[0]!.resource!.attributes }
  const parts = parsed.resourceSpans[0]!.scopeSpans[0]!.spans.map((span) => ({
    resource: 'r1',
    span,
  }))
  return { resources, parts }
}

const permutations = <T>(items: T[]): T[][] =>
  items.length <= 1
    ? [items]
    : items.flatMap((item, index) =>
        permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
          item,
          ...rest,
        ]),
      )

describe('a run put back together from several exports', () => {
  it('groups the spans of a request by trace and counts the ones it cannot place', () => {
    const payload = withChildSpans()
    const spans = payload.resourceSpans[0]!.scopeSpans[0]!.spans as unknown as Record<
      string,
      unknown
    >[]
    spans.push(
      { ...spans[2]!, spanId: '1'.repeat(16), traceId: 'b'.repeat(32) },
      { ...spans[2]!, spanId: undefined },
      { ...spans[2]! },
    )

    const { traces, unaddressed } = groupOtlpSpansByTrace(otlpTraceRequestSchema.parse(payload))

    expect(unaddressed).toBe(1)
    expect(traces.map((trace) => [trace.traceId, trace.spans.length])).toEqual([
      ['a'.repeat(32), 5],
      ['b'.repeat(32), 1],
    ])
    expect(traces[0]!.runSpan?.spanId).toBe('b'.repeat(16))
    expect(traces[1]!.runSpan).toBeUndefined()
    expect(traces[0]!.resources).toHaveLength(1)
  })

  it('makes the same batch from the same spans in any order they arrive', () => {
    const payload = withChildSpans()
    const spans = payload.resourceSpans[0]!.scopeSpans[0]!.spans as unknown as Record<
      string,
      unknown
    >[]
    spans.push({
      ...spans[1]!,
      spanId: '9'.repeat(16),
      attributes: [
        { key: SPAN_ATTR.fingerprint, value: s('fp-cart') },
        { key: SPAN_ATTR.title, value: s('adds an item') },
        { key: SPAN_ATTR.filePath, value: s('e2e/cart.spec.ts') },
        { key: SPAN_ATTR.status, value: s('pass') },
      ],
      events: [],
    })
    const { resources, parts } = partsOf(payload)
    const expected = JSON.stringify(assembleOtlpRun(resources, parts))

    const batches = permutations(parts).map((order) =>
      JSON.stringify(assembleOtlpRun(resources, order)),
    )

    expect(batches).toHaveLength(720)
    expect(new Set(batches)).toEqual(new Set([expected]))
    const executions = JSON.parse(expected).executions as { title: string; retryOfIndex?: number }[]
    expect(executions.map((execution) => execution.title)).toEqual([
      'adds an item',
      'logs in',
      'logs in',
    ])
    expect(executions[2]!.retryOfIndex).toBe(1)
  })

  it('orders spans as a batch processor exports them, by end time, start time and span id', () => {
    const { resources, parts } = partsOf(withChildSpans())
    const assembled = assembleOtlpTrace(resources, [...parts].reverse())
    const order = assembled.resourceSpans[0]!.scopeSpans[0]!.spans.map((span) => span.spanId)

    expect(order).toEqual([
      'f'.repeat(16),
      'e'.repeat(16),
      'c'.repeat(16),
      'd'.repeat(16),
      'b'.repeat(16),
    ])
  })

  it('reads the span count a run span declares, and nothing else as one', () => {
    const run = (value?: Record<string, unknown>) =>
      otlpTraceRequestSchema.parse({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    name: SPAN_NAMES.run,
                    startTimeUnixNano: '1',
                    endTimeUnixNano: '2',
                    attributes: value ? [{ key: SPAN_ATTR.traceSpanCount, value }] : [],
                  },
                ],
              },
            ],
          },
        ],
      }).resourceSpans[0]!.scopeSpans[0]!.spans[0]!

    expect(declaredSpanCount(run(i(1601)))).toBe(1601)
    expect(declaredSpanCount(run())).toBeNull()
    expect(declaredSpanCount(run(i(0)))).toBeNull()
    expect(declaredSpanCount(run(s('many')))).toBeNull()
  })

  it('names the first span of a trace that cannot map, before anything is held', () => {
    const problemOf = (payload: unknown) =>
      otlpTraceProblem(groupOtlpSpansByTrace(otlpTraceRequestSchema.parse(payload)).traces[0]!)
    const edit = (change: (spans: { attributes: { key: string; value: unknown }[] }[]) => void) => {
      const payload = request()
      change(
        payload.resourceSpans[0]!.scopeSpans[0]!.spans as unknown as {
          attributes: { key: string; value: unknown }[]
        }[],
      )
      return payload
    }

    const untitled = edit((spans) => {
      spans[1]!.attributes = spans[1]!.attributes.filter((attr) => attr.key !== SPAN_ATTR.title)
    })
    const badStatus = edit((spans) => {
      spans[2]!.attributes.find((attr) => attr.key === SPAN_ATTR.status)!.value = s('banana')
    })
    const unbranched = request()
    unbranched.resourceSpans[0]!.resource.attributes =
      unbranched.resourceSpans[0]!.resource.attributes.filter(
        (attr) => attr.key !== RESOURCE_ATTR.branch,
      )

    expect(problemOf(request())).toBeNull()
    expect(problemOf(untitled)).toBe('test.case span missing required attributes')
    expect(problemOf(badStatus)).toMatch(/^test\.case span d{16}: status: /)
    expect(problemOf(unbranched)).toBe('missing required resource attributes')
  })
})
