import { SPAN_NAMES } from '@flakemetry/contracts'
import {
  type Attributes,
  context as otelContext,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import protobuf from 'protobufjs'
import { describe, expect, it } from 'vitest'

import descriptor from '../otlp-descriptor.json' with { type: 'json' }
import { decodeOtlpProtobuf, type OtlpJsonTraceRequest } from '../otlp-protobuf'
import { asJson, asProtobuf, batchOf, runSpans } from './otlp-fixtures'

const OTLP_SPAN_KIND_CLIENT = 3
const OTLP_STATUS_CODE_ERROR = 2
const SAMPLED_AND_LOCAL = 0x101
const LINKED = {
  traceId: '0af7651916cd43dd8448eb211c80319c',
  spanId: 'b7ad6b7169203331',
  traceFlags: 1,
}

const requestType = protobuf.Root.fromJSON(descriptor as protobuf.INamespace).lookupType(
  'opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest',
)

const spanWith = (
  start: [number, number],
  end: [number, number],
  attributes: Attributes = {},
): ReadableSpan[] => {
  const exporter = new InMemorySpanExporter()
  const tracer = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  }).getTracer('codec')
  const root = tracer.startSpan(SPAN_NAMES.run, {
    startTime: start,
    kind: SpanKind.CLIENT,
    attributes,
    links: [{ context: LINKED, attributes: { reason: 'rerun' } }],
  })
  root.setStatus({ code: SpanStatusCode.ERROR, message: 'boom' })
  tracer
    .startSpan(SPAN_NAMES.case, { startTime: start }, trace.setSpan(otelContext.active(), root))
    .end(end)
  root.end(end)
  return exporter.getFinishedSpans()
}

const spansOf = (request: OtlpJsonTraceRequest) => request.resourceSpans[0]!.scopeSpans[0]!.spans

const runSpanOf = (request: OtlpJsonTraceRequest) =>
  spansOf(request).find((span) => span.name === SPAN_NAMES.run)!

const tag = (field: number, wireType: number) => (field << 3) | wireType

const nestedAnyValue = (depth: number): Uint8Array => {
  let value: Uint8Array = new Uint8Array(0)
  for (let level = 0; level < depth; level += 1) {
    const arrayValue = protobuf.Writer.create().uint32(tag(1, 2)).bytes(value).finish()
    value = protobuf.Writer.create().uint32(tag(5, 2)).bytes(arrayValue).finish()
  }
  const keyValue = protobuf.Writer.create()
    .uint32(tag(1, 2))
    .string('deep')
    .uint32(tag(2, 2))
    .bytes(value)
    .finish()
  const resource = protobuf.Writer.create().uint32(tag(1, 2)).bytes(keyValue).finish()
  const resourceSpans = protobuf.Writer.create().uint32(tag(1, 2)).bytes(resource).finish()
  return protobuf.Writer.create().uint32(tag(1, 2)).bytes(resourceSpans).finish()
}

describe('the vendored opentelemetry-proto files', () => {
  it('are what the bundled descriptor was generated from', async () => {
    const script = new URL('../../scripts/otlp-descriptor.mjs', import.meta.url).href
    const { loadVendoredProtos } = (await import(script)) as { loadVendoredProtos: () => unknown }
    expect(
      descriptor,
      'regenerate with `node apps/api/scripts/otlp-descriptor.mjs` after changing apps/api/proto',
    ).toEqual(loadVendoredProtos())
  })
})

describe('decoding an OTLP protobuf trace request', () => {
  it('writes trace and span ids as lowercase hex and leaves a root span without a parent', () => {
    const spans = spanWith([1784196000, 0], [1784196001, 0])
    const decoded = decodeOtlpProtobuf(asProtobuf(spans))
    const root = runSpanOf(decoded)
    const child = spansOf(decoded).find((span) => span.name === SPAN_NAMES.case)!
    const sent = spans.find((span) => span.name === SPAN_NAMES.run)!.spanContext()

    expect(root.traceId).toBe(sent.traceId)
    expect(root.traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(root.spanId).toBe(sent.spanId)
    expect(root.spanId).toMatch(/^[0-9a-f]{16}$/)
    expect('parentSpanId' in root).toBe(false)
    expect(child.parentSpanId).toBe(root.spanId)
    expect(root.links).toEqual([
      {
        traceId: LINKED.traceId,
        spanId: LINKED.spanId,
        traceState: '',
        attributes: [{ key: 'reason', value: { stringValue: 'rerun' } }],
        droppedAttributesCount: 0,
        flags: SAMPLED_AND_LOCAL,
      },
    ])
  })

  it('reads an empty parent id written on the wire as no parent', () => {
    const span = protobuf.Writer.create()
      .uint32(tag(1, 2))
      .bytes(Buffer.from('5b8efff798038103d269b633813fc60c', 'hex'))
      .uint32(tag(2, 2))
      .bytes(Buffer.from('00f067aa0ba902b1', 'hex'))
      .uint32(tag(4, 2))
      .bytes(new Uint8Array(0))
      .uint32(tag(5, 2))
      .string(SPAN_NAMES.run)
      .finish()
    const scopeSpans = protobuf.Writer.create().uint32(tag(2, 2)).bytes(span).finish()
    const resourceSpans = protobuf.Writer.create().uint32(tag(2, 2)).bytes(scopeSpans).finish()
    const body = protobuf.Writer.create().uint32(tag(1, 2)).bytes(resourceSpans).finish()
    const root = runSpanOf(decodeOtlpProtobuf(body))

    expect(root.spanId).toBe('00f067aa0ba902b1')
    expect('parentSpanId' in root).toBe(false)
  })

  it('keeps 64-bit times exact as decimal strings, beyond what a double can hold', () => {
    const root = runSpanOf(
      decodeOtlpProtobuf(asProtobuf(spanWith([1784196000, 123456789], [1784196005, 987654321]))),
    )

    expect(root.startTimeUnixNano).toBe('1784196000123456789')
    expect(root.endTimeUnixNano).toBe('1784196005987654321')
    expect(Number.isSafeInteger(Number(root.startTimeUnixNano))).toBe(false)
  })

  it('writes enums as their numbers and attribute values the way OTLP/JSON does', () => {
    const root = runSpanOf(
      decodeOtlpProtobuf(
        asProtobuf(
          spanWith([1784196000, 0], [1784196001, 0], {
            negative: -42,
            ratio: 0.5,
            flag: false,
            empty: '',
            list: [1, 2],
          }),
        ),
      ),
    )
    const attribute = (key: string) => root.attributes.find((entry) => entry.key === key)?.value

    expect(root.kind).toBe(OTLP_SPAN_KIND_CLIENT)
    expect(root.status).toEqual({ message: 'boom', code: OTLP_STATUS_CODE_ERROR })
    expect(attribute('negative')).toEqual({ intValue: '-42' })
    expect(attribute('ratio')).toEqual({ doubleValue: 0.5 })
    expect(attribute('flag')).toEqual({ boolValue: false })
    expect(attribute('empty')).toEqual({ stringValue: '' })
    expect(attribute('list')).toEqual({
      arrayValue: { values: [{ intValue: '1' }, { intValue: '2' }] },
    })
  })

  it('keeps an int64 attribute exact and writes bytes as base64, as OTLP/JSON carries them', () => {
    const body = requestType
      .encode(
        requestType.fromObject({
          resourceSpans: [
            {
              resource: {
                attributes: [
                  { key: 'raw', value: { bytesValue: Buffer.from([0xde, 0xad]) } },
                  { key: 'big', value: { intValue: '9223372036854775807' } },
                  {
                    key: 'nested',
                    value: { kvlistValue: { values: [{ key: 'k', value: { stringValue: 'v' } }] } },
                  },
                ],
              },
            },
          ],
        }),
      )
      .finish()

    expect(decodeOtlpProtobuf(body).resourceSpans[0]!.resource!.attributes).toEqual([
      { key: 'raw', value: { bytesValue: '3q0=' } },
      { key: 'big', value: { intValue: '9223372036854775807' } },
      {
        key: 'nested',
        value: { kvlistValue: { values: [{ key: 'k', value: { stringValue: 'v' } }] } },
      },
    ])
  })

  it('maps the same spans sent as JSON and as protobuf to byte-identical ingest batches', () => {
    const spans = runSpans()
    const fromJson = batchOf(JSON.parse(asJson(spans).toString('utf8')))
    const fromProtobuf = batchOf(decodeOtlpProtobuf(asProtobuf(spans)))

    expect(fromProtobuf).toBe(fromJson)
    const batch = JSON.parse(fromJson) as {
      executions: { status: string; retryOfIndex?: number; spans?: unknown[]; error?: unknown }[]
    }
    expect(batch.executions.map((execution) => execution.status)).toEqual([
      'fail',
      'flaky',
      'pass',
      'skip',
    ])
    expect(batch.executions[1]!.retryOfIndex).toBe(0)
    expect(batch.executions[0]!.spans).toHaveLength(3)
    expect(batch.executions[0]!.error).toBeDefined()
  })

  it('throws on bytes that are not an ExportTraceServiceRequest rather than inventing one', () => {
    expect(() => decodeOtlpProtobuf(Buffer.from([0x0a, 0x05, 0x01]))).toThrow(/range/)
    expect(() => decodeOtlpProtobuf(Buffer.from([0x0f]))).toThrow(/wire type/)
    expect(() => decodeOtlpProtobuf(nestedAnyValue(150))).toThrow(/depth/)
    expect(decodeOtlpProtobuf(nestedAnyValue(20)).resourceSpans).toHaveLength(1)
  })
})
