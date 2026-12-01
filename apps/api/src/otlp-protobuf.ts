import protobuf from 'protobufjs/light.js'

import descriptor from './otlp-descriptor.json' with { type: 'json' }

const root = protobuf.Root.fromJSON(descriptor as protobuf.INamespace)
const traceRequestType = root.lookupType(
  'opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest',
)
const traceResponseType = root.lookupType(
  'opentelemetry.proto.collector.trace.v1.ExportTraceServiceResponse',
)
const statusType = root.lookupType('google.rpc.Status')
const retryInfoType = root.lookupType('google.rpc.RetryInfo')

export const RETRY_INFO_TYPE_URL = 'type.googleapis.com/google.rpc.RetryInfo'

export interface AnyValue<B> {
  stringValue?: string
  boolValue?: boolean
  intValue?: string
  doubleValue?: number
  arrayValue?: { values: AnyValue<B>[] }
  kvlistValue?: { values: KeyValue<B>[] }
  bytesValue?: B
}

export interface KeyValue<B> {
  key?: string
  value?: AnyValue<B>
}

export interface EntityRef {
  schemaUrl?: string
  type?: string
  idKeys: string[]
  descriptionKeys: string[]
}

export interface Resource<B> {
  attributes: KeyValue<B>[]
  droppedAttributesCount?: number
  entityRefs: EntityRef[]
}

export interface InstrumentationScope<B> {
  name?: string
  version?: string
  attributes: KeyValue<B>[]
  droppedAttributesCount?: number
}

export interface SpanEvent<B> {
  timeUnixNano?: string
  name?: string
  attributes: KeyValue<B>[]
  droppedAttributesCount?: number
}

export interface SpanLink<B> {
  traceId?: B
  spanId?: B
  traceState?: string
  attributes: KeyValue<B>[]
  droppedAttributesCount?: number
  flags?: number
}

export interface SpanStatus {
  message?: string
  code?: number
}

export interface Span<B> {
  traceId?: B
  spanId?: B
  traceState?: string
  parentSpanId?: B
  flags?: number
  name?: string
  kind?: number
  startTimeUnixNano?: string
  endTimeUnixNano?: string
  attributes: KeyValue<B>[]
  droppedAttributesCount?: number
  events: SpanEvent<B>[]
  droppedEventsCount?: number
  links: SpanLink<B>[]
  droppedLinksCount?: number
  status?: SpanStatus
}

export interface ScopeSpans<B> {
  scope?: InstrumentationScope<B>
  spans: Span<B>[]
  schemaUrl?: string
}

export interface ResourceSpans<B> {
  resource?: Resource<B>
  scopeSpans: ScopeSpans<B>[]
  schemaUrl?: string
}

export interface TraceRequest<B> {
  resourceSpans: ResourceSpans<B>[]
}

export type DecodedTraceRequest = TraceRequest<Uint8Array>
export type OtlpJsonTraceRequest = TraceRequest<string>

const hexId = (bytes: Uint8Array | undefined): string | undefined =>
  bytes ? Buffer.from(bytes).toString('hex') : undefined

const withId = <K extends string>(key: K, bytes: Uint8Array | undefined) => {
  const id = hexId(bytes)
  return id === undefined ? {} : ({ [key]: id } as Record<K, string>)
}

const anyValue = (value: AnyValue<Uint8Array>): AnyValue<string> => {
  if (value.stringValue !== undefined) return { stringValue: value.stringValue }
  if (value.boolValue !== undefined) return { boolValue: value.boolValue }
  if (value.intValue !== undefined) return { intValue: value.intValue }
  if (value.doubleValue !== undefined) return { doubleValue: value.doubleValue }
  if (value.arrayValue !== undefined) {
    return { arrayValue: { values: value.arrayValue.values.map(anyValue) } }
  }
  if (value.kvlistValue !== undefined) {
    return { kvlistValue: { values: value.kvlistValue.values.map(keyValue) } }
  }
  if (value.bytesValue !== undefined) {
    return { bytesValue: Buffer.from(value.bytesValue).toString('base64') }
  }
  return {}
}

const keyValue = (attribute: KeyValue<Uint8Array>): KeyValue<string> => ({
  key: attribute.key ?? '',
  value: attribute.value ? anyValue(attribute.value) : {},
})

const resource = (decoded: Resource<Uint8Array>): Resource<string> => ({
  attributes: decoded.attributes.map(keyValue),
  droppedAttributesCount: decoded.droppedAttributesCount ?? 0,
  entityRefs: decoded.entityRefs.map((ref) => ({
    schemaUrl: ref.schemaUrl ?? '',
    type: ref.type ?? '',
    idKeys: ref.idKeys,
    descriptionKeys: ref.descriptionKeys,
  })),
})

const scope = (decoded: InstrumentationScope<Uint8Array>): InstrumentationScope<string> => ({
  name: decoded.name ?? '',
  version: decoded.version ?? '',
  attributes: decoded.attributes.map(keyValue),
  droppedAttributesCount: decoded.droppedAttributesCount ?? 0,
})

const span = (decoded: Span<Uint8Array>): Span<string> => ({
  ...withId('traceId', decoded.traceId),
  ...withId('spanId', decoded.spanId),
  traceState: decoded.traceState ?? '',
  ...withId('parentSpanId', decoded.parentSpanId),
  flags: decoded.flags ?? 0,
  name: decoded.name ?? '',
  kind: decoded.kind ?? 0,
  startTimeUnixNano: decoded.startTimeUnixNano ?? '0',
  endTimeUnixNano: decoded.endTimeUnixNano ?? '0',
  attributes: decoded.attributes.map(keyValue),
  droppedAttributesCount: decoded.droppedAttributesCount ?? 0,
  events: decoded.events.map((event) => ({
    timeUnixNano: event.timeUnixNano ?? '0',
    name: event.name ?? '',
    attributes: event.attributes.map(keyValue),
    droppedAttributesCount: event.droppedAttributesCount ?? 0,
  })),
  droppedEventsCount: decoded.droppedEventsCount ?? 0,
  links: decoded.links.map((link) => ({
    ...withId('traceId', link.traceId),
    ...withId('spanId', link.spanId),
    traceState: link.traceState ?? '',
    attributes: link.attributes.map(keyValue),
    droppedAttributesCount: link.droppedAttributesCount ?? 0,
    flags: link.flags ?? 0,
  })),
  droppedLinksCount: decoded.droppedLinksCount ?? 0,
  ...(decoded.status
    ? { status: { message: decoded.status.message ?? '', code: decoded.status.code ?? 0 } }
    : {}),
})

const toOtlpJson = (decoded: DecodedTraceRequest): OtlpJsonTraceRequest => ({
  resourceSpans: decoded.resourceSpans.map((resourceSpans) => ({
    ...(resourceSpans.resource ? { resource: resource(resourceSpans.resource) } : {}),
    scopeSpans: resourceSpans.scopeSpans.map((scopeSpans) => ({
      ...(scopeSpans.scope ? { scope: scope(scopeSpans.scope) } : {}),
      spans: scopeSpans.spans.map(span),
      schemaUrl: scopeSpans.schemaUrl ?? '',
    })),
    schemaUrl: resourceSpans.schemaUrl ?? '',
  })),
})

const decodeTraceRequest = (body: Uint8Array): DecodedTraceRequest =>
  traceRequestType.toObject(traceRequestType.decode(body), {
    longs: String,
    arrays: true,
  }) as DecodedTraceRequest

export const decodeOtlpProtobuf = (body: Uint8Array): OtlpJsonTraceRequest =>
  toOtlpJson(decodeTraceRequest(body))

export interface ExportPartialSuccess {
  rejectedSpans?: string | number
  errorMessage?: string
}

export const encodeTraceResponse = (partialSuccess?: ExportPartialSuccess): Uint8Array =>
  traceResponseType
    .encode(traceResponseType.fromObject(partialSuccess ? { partialSuccess } : {}))
    .finish()

export const encodeStatus = (code: number, message: string): Uint8Array =>
  statusType.encode(statusType.fromObject({ code, message })).finish()

export const encodeRetryInfo = (retryDelaySeconds: number): Uint8Array =>
  retryInfoType.encode({ retryDelay: { seconds: retryDelaySeconds, nanos: 0 } }).finish()

export const encodeStatusWithRetry = (
  code: number,
  message: string,
  retryDelaySeconds: number,
): Uint8Array =>
  statusType
    .encode({
      code,
      message,
      details: [{ type_url: RETRY_INFO_TYPE_URL, value: encodeRetryInfo(retryDelaySeconds) }],
    })
    .finish()

const GRPC_CODE_FOR_STATUS: Readonly<Record<number, number>> = {
  400: 3,
  401: 16,
  403: 7,
  404: 5,
  413: 8,
  415: 12,
  429: 8,
  500: 13,
  503: 14,
}

const UNKNOWN_GRPC_CODE = 2

interface JsonReplyBody {
  partialSuccess?: ExportPartialSuccess
  message?: string
  error?: string
}

const parseReplyBody = (payload: unknown): JsonReplyBody => {
  if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return {}
  try {
    const parsed: unknown = JSON.parse(payload.toString())
    return typeof parsed === 'object' && parsed !== null ? (parsed as JsonReplyBody) : {}
  } catch {
    return {}
  }
}

export const protobufReplyBody = (statusCode: number, jsonPayload: unknown): Uint8Array => {
  const body = parseReplyBody(jsonPayload)
  if (statusCode < 400) return encodeTraceResponse(body.partialSuccess)
  return encodeStatus(
    GRPC_CODE_FOR_STATUS[statusCode] ?? UNKNOWN_GRPC_CODE,
    body.partialSuccess?.errorMessage ?? body.message ?? body.error ?? '',
  )
}
