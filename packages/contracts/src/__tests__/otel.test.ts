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

  describe('linking a retry to the attempt it repeats', () => {
    interface Case {
      test: string
      from: number
      to: number
      status?: string
      attempt?: number
      index?: number
      retryOf?: number | string
    }

    const linksOf = (cases: readonly Case[]) => {
      const { resource, scopeSpans } = request().resourceSpans[0]!
      const [run, template] = scopeSpans[0]!.spans
      const attribute = (key: string, value: number | string | undefined) =>
        value === undefined ? [] : [{ key, value: typeof value === 'number' ? i(value) : s(value) }]
      const spans = [
        run!,
        ...cases.map((testCase, position) => ({
          ...template!,
          spanId: String(position).padStart(16, '0'),
          startTimeUnixNano: nano(testCase.from),
          endTimeUnixNano: nano(testCase.to),
          attributes: [
            ...attribute(SPAN_ATTR.fingerprint, testCase.test),
            ...attribute(SPAN_ATTR.title, testCase.test),
            ...attribute(SPAN_ATTR.filePath, 'a.spec.ts'),
            ...attribute(SPAN_ATTR.status, testCase.status ?? 'pass'),
            ...attribute(SPAN_ATTR.attempt, testCase.attempt),
            ...attribute(SPAN_ATTR.index, testCase.index),
            ...attribute(SPAN_ATTR.retryOf, testCase.retryOf),
          ],
        })),
      ]
      const { executions } = otlpToIngestBatch(
        otlpTraceRequestSchema.parse({ resourceSpans: [{ resource, scopeSpans: [{ spans }] }] }),
      )
      return cases.map((_, position) => {
        const retry = executions.find(({ spanId }) => Number(spanId) === position)
        const target = executions[retry?.retryOfIndex ?? -1]
        return target ? Number(target.spanId) : null
      })
    }

    const quickAndSlow: Case[] = [
      { test: 'quick', from: 50, to: 55, status: 'fail', attempt: 1 },
      { test: 'slow', from: 10, to: 58, attempt: 1 },
      { test: 'quick', from: 60, to: 64, attempt: 2, retryOf: 0 },
    ]

    it('never links it to another test, with or without the index of each case', () => {
      const numbered = quickAndSlow.map((testCase, index) => ({ ...testCase, index }))

      expect(linksOf(quickAndSlow)).toEqual([null, null, 0])
      expect(linksOf(numbered)).toEqual([null, null, 0])
    })

    it('does not take another failed test for the attempt, even when the index names it', () => {
      const cases: Case[] = [
        { test: 'other', from: 5, to: 20, status: 'fail', attempt: 1 },
        { test: 'quick', from: 50, to: 55, status: 'fail', attempt: 1 },
        { test: 'quick', from: 60, to: 64, attempt: 2, retryOf: 0 },
      ]

      expect(linksOf(cases)).toEqual([null, null, 1])
      expect(linksOf(cases.map((testCase, index) => ({ ...testCase, index })))).toEqual([
        null,
        null,
        null,
      ])
    })

    it('tells apart retries that all name the first attempt and retries that name the last', () => {
      const attempts: Case[] = [
        { test: 'a', from: 10, to: 20, status: 'fail', attempt: 1 },
        { test: 'a', from: 30, to: 40, status: 'fail', attempt: 2 },
        { test: 'a', from: 50, to: 60, attempt: 3 },
      ]
      const naming = (...retryOf: (number | undefined)[]) =>
        linksOf(attempts.map((attempt, index) => ({ ...attempt, retryOf: retryOf[index] })))

      expect(naming(undefined, 7, 7)).toEqual([null, 0, 0])
      expect(naming(undefined, 7, 9)).toEqual([null, 0, 1])
      expect(naming(undefined, undefined, undefined)).toEqual([null, 0, 1])
    })

    it('keeps the retries of one test that ran several times side by side apart', () => {
      expect(
        linksOf([
          { test: 'a', from: 10, to: 70, status: 'fail', attempt: 1 },
          { test: 'a', from: 11, to: 60, status: 'fail', attempt: 1 },
          { test: 'a', from: 12, to: 50, status: 'pass', attempt: 1 },
          { test: 'a', from: 80, to: 90, attempt: 2, retryOf: 2 },
          { test: 'a', from: 81, to: 91, attempt: 2, retryOf: 1 },
        ]),
      ).toEqual([null, null, null, 0, 1])
    })

    it('leaves a numbered retry without a link when its first attempt never arrived', () => {
      expect(
        linksOf([
          { test: 'a', from: 10, to: 20, status: 'fail', attempt: 1, index: 4 },
          { test: 'a', from: 30, to: 40, attempt: 2, index: 5, retryOf: 3 },
        ]),
      ).toEqual([null, null])
    })

    it('reads an index without attempts, and one it cannot read as no index', () => {
      const [first, second] = [
        { test: 'a', from: 10, to: 20, status: 'fail' },
        { test: 'a', from: 30, to: 40 },
      ]

      expect(linksOf([first!, { ...second!, retryOf: 0 }])).toEqual([null, 0])
      expect(linksOf([first!, { ...second!, retryOf: 'first' }])).toEqual([null, null])
      expect(linksOf([first!, { ...second!, attempt: 2, retryOf: 'first' }])).toEqual([null, 0])
    })

    it('puts the attempts of one test that share a start time in their order', () => {
      const req = request()
      const { spans } = req.resourceSpans[0]!.scopeSpans[0]!
      const [, first, second] = spans
      second!.startTimeUnixNano = first!.startTimeUnixNano
      second!.endTimeUnixNano = nano(500)
      spans.splice(1, 2, second!, first!)

      const { executions } = otlpToIngestBatch(otlpTraceRequestSchema.parse(req))

      expect(executions.map(({ attempt, retryOfIndex }) => [attempt, retryOfIndex])).toEqual([
        [1, undefined],
        [2, 0],
      ])
    })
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

  it(
    'maps a run over the limit of one batch as a whole, retries included',
    { timeout: 20_000 },
    () => {
      const { resources, parts } = partsOf(withChildSpans())
      const sample = parts.find(({ span }) => span.name === SPAN_NAMES.case)!
      const others = parts.filter(({ span }) => span.name !== SPAN_NAMES.case)
      const count = 6000
      const cases = Array.from({ length: count }, (_, index) => ({
        ...sample,
        span: {
          ...sample.span,
          spanId: `c${index}`,
          parentSpanId: undefined,
          attributes: [
            { key: SPAN_ATTR.fingerprint, value: s(`fp-${index >> 1}`) },
            { key: SPAN_ATTR.title, value: s(`case ${index >> 1}`) },
            { key: SPAN_ATTR.filePath, value: s('e2e/large.spec.ts') },
            { key: SPAN_ATTR.status, value: s(index % 2 === 0 ? 'fail' : 'flaky') },
            { key: SPAN_ATTR.attempt, value: { intValue: (index % 2) + 1 } },
          ],
        },
      }))

      const { executions } = assembleOtlpRun(resources, [...others, ...cases])

      expect(executions).toHaveLength(count)
      expect(executions.filter(({ retryOfIndex }) => retryOfIndex != null)).toHaveLength(count / 2)
    },
  )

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

describe('a trace that cannot be stored', () => {
  type Spans = ReturnType<typeof request>['resourceSpans'][number]['scopeSpans'][number]['spans']

  const edited = (change: (spans: Spans) => void) => {
    const payload = request()
    change(payload.resourceSpans[0]!.scopeSpans[0]!.spans)
    return payload
  }
  const at = (ms: number) => (BigInt(ms) * 1_000_000n).toString()
  const moved = (span: Spans[number], ms: number) => {
    span.startTimeUnixNano = at(ms)
    span.endTimeUnixNano = at(ms + 1000)
  }
  const problemOf = (payload: unknown) =>
    otlpTraceProblem(groupOtlpSpansByTrace(otlpTraceRequestSchema.parse(payload)).traces[0]!)

  it.each([
    ['year 1', Date.parse('0001-01-01T00:00:00Z')],
    ['1970', 0],
    ['2090', Date.parse('2090-01-01T00:00:00Z')],
  ])('is one of the year %s, and the span is named', (_, ms) => {
    const reason = 'startedAt: a date has to be in 2000 or later'

    expect(problemOf(edited((spans) => moved(spans[0]!, ms)))).toContain(
      `test.run span ${'b'.repeat(16)}: ${reason}`,
    )
    expect(problemOf(edited((spans) => moved(spans[1]!, ms)))).toContain(
      `test.case span ${'c'.repeat(16)}: ${reason}`,
    )
  })

  it('is one whose run has no end', () => {
    const endless = edited((spans) => {
      spans[0]!.endTimeUnixNano = '0'
    })
    expect(problemOf(endless)).toContain('finishedAt: a date has to be in 2000 or later')
  })

  it('is not one that was held before the clock of the reader was set back', () => {
    const [group] = groupOtlpSpansByTrace(
      otlpTraceRequestSchema.parse(edited((spans) => moved(spans[0]!, 0))),
    ).traces
    const parts = group!.spans.map(({ span }) => ({ resource: 'r', span }))

    expect(assembleOtlpRun({ r: group!.resources[0]! }, parts).run.startedAt).toEqual(new Date(0))
  })

  const issuesOf = (payload: unknown) =>
    otlpTraceRequestSchema
      .safeParse(payload)
      .error?.issues.map(({ path, message }) => `${path.slice(5).join('.')}: ${message}`)

  it('is one with an id too long for an index', () => {
    const ids = (length: number) =>
      edited((spans) => {
        spans[1]!.traceId = 'a'.repeat(length)
        spans[1]!.spanId = 'c'.repeat(length)
      })

    expect(issuesOf(ids(128))).toBeUndefined()
    expect(issuesOf(ids(129))).toEqual([
      '1.traceId: an id can be at most 128 characters',
      '1.spanId: an id can be at most 128 characters',
    ])
  })

  it('is one with a value nested too deep', () => {
    let value: object = { stringValue: 'x' }
    for (let level = 0; level < 5000; level += 1) value = { arrayValue: { values: [value] } }
    const nested = edited((spans) => {
      spans[0]!.attributes = [{ key: 'list', value }] as never
    })

    expect(issuesOf(nested)).toEqual([
      '0.attributes.0.value: a value can hold at most 200 levels of objects and arrays',
    ])
  })
})
