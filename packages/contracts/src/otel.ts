import { z } from 'zod'

import {
  type CiProvider,
  CONTRACT_VERSION,
  isNestedTooDeep,
  type JsonRecord,
  jsonRecordSchema,
  NESTED_TOO_DEEP,
  type RunStatus,
  type RunTrigger,
  type TestStatus,
} from './common'
import {
  type ArtifactRef,
  artifactRefSchema,
  assembledRunSchema,
  type IngestExecution,
  ingestExecutionSchema,
  ingestResourceSchema,
  type IngestRun,
  type IngestRunBatch,
  ingestRunBatchSchema,
  ingestRunSchema,
  type IngestSpan,
  MAX_EXECUTIONS_PER_BATCH,
  MAX_SPANS_PER_EXECUTION,
  MAX_STORED_INTEGER,
  NUMBER_LIMIT,
  type SpanKind,
  type SpanStatus,
} from './ingestion'

export const CONVENTIONS_VERSION = CONTRACT_VERSION

export const SPAN_NAMES = {
  run: 'test.run',
  case: 'test.case',
  step: 'test.step',
} as const

export const RESOURCE_ATTR = {
  serviceName: 'service.name',
  project: 'flakemetry.project',
  contractVersion: 'flakemetry.contract_version',
  idempotencyKey: 'flakemetry.idempotency_key',
  trigger: 'flakemetry.trigger',
  ciProvider: 'ci.provider',
  ciRunId: 'ci.run_id',
  commitSha: 'vcs.commit_sha',
  branch: 'vcs.branch',
  prNumber: 'vcs.pr_number',
  shardIndex: 'test.shard.index',
  shardTotal: 'test.shard.total',
  variant: 'test.variant',
} as const

export const SPAN_ATTR = {
  fingerprint: 'test.identity.fingerprint',
  suite: 'test.suite',
  title: 'test.title',
  params: 'test.params',
  paramsHash: 'test.params_hash',
  status: 'test.status',
  attempt: 'test.attempt',
  index: 'test.index',
  retryOf: 'test.retry_of',
  filePath: 'test.file_path',
  durationMs: 'test.duration_ms',
  artifacts: 'test.artifacts',
  spanKind: 'flakemetry.span_kind',
  traceSpanCount: 'flakemetry.trace.span_count',
} as const

export const HTTP_ATTR = {
  method: 'http.request.method',
  legacyMethod: 'http.method',
} as const

export const EXCEPTION_EVENT = {
  name: 'exception',
  type: 'exception.type',
  message: 'exception.message',
  stacktrace: 'exception.stacktrace',
} as const

export const OTLP_CONTENT_TYPES = {
  json: 'application/json',
  protobuf: 'application/x-protobuf',
} as const

export const OTLP_GRPC = {
  traceExportMethod: '/opentelemetry.proto.collector.trace.v1.TraceService/Export',
  conventionalPort: 4317,
} as const

export type ResourceAttributeKey = (typeof RESOURCE_ATTR)[keyof typeof RESOURCE_ATTR]
export type SpanAttributeKey = (typeof SPAN_ATTR)[keyof typeof SPAN_ATTR]

const nanoToDate = (nano: string | number): Date => new Date(Math.round(Number(nano) / 1_000_000))

const otlpAnyValueSchema = z
  .object({
    stringValue: z.string().optional(),
    boolValue: z.boolean().optional(),
    intValue: z
      .union([z.string(), z.number()])
      .refine((value) => Number.isFinite(Number(value)), 'not a number')
      .optional(),
    doubleValue: z.number().optional(),
  })
  .passthrough()
  .refine((value) => !isNestedTooDeep(value), NESTED_TOO_DEEP)

const otlpAttributeSchema = z.object({
  key: z.string(),
  value: otlpAnyValueSchema,
})

const nanoSchema = z.union([z.string(), z.number()])

const timeSchema = nanoSchema.refine(
  (nano) => !Number.isNaN(nanoToDate(nano).getTime()),
  'not a time in nanoseconds',
)

const otlpEventSchema = z.object({
  timeUnixNano: nanoSchema.optional(),
  name: z.string().optional(),
  attributes: z.array(otlpAttributeSchema).default([]),
})

export const MAX_TRACE_ID_LENGTH = 128

const traceIdSchema = z
  .string()
  .max(MAX_TRACE_ID_LENGTH, `an id can be at most ${MAX_TRACE_ID_LENGTH} characters`)

const otlpSpanSchema = z.object({
  traceId: traceIdSchema.optional(),
  spanId: traceIdSchema.optional(),
  parentSpanId: z.string().optional(),
  name: z.string(),
  startTimeUnixNano: timeSchema,
  endTimeUnixNano: timeSchema,
  attributes: z.array(otlpAttributeSchema).default([]),
  status: z.object({ code: z.number().optional() }).optional(),
  events: z.array(otlpEventSchema).default([]),
})

const otlpScopeSpansSchema = z.object({
  spans: z.array(otlpSpanSchema).default([]),
})

const otlpResourceSpansSchema = z.object({
  resource: z.object({ attributes: z.array(otlpAttributeSchema).default([]) }).optional(),
  scopeSpans: z.array(otlpScopeSpansSchema).default([]),
})

export const otlpTraceRequestSchema = z.object({
  resourceSpans: z.array(otlpResourceSpansSchema).default([]),
})

export type OtlpAnyValue = z.infer<typeof otlpAnyValueSchema>
export type OtlpAttribute = z.infer<typeof otlpAttributeSchema>
export type OtlpSpan = z.infer<typeof otlpSpanSchema>
export type OtlpTraceRequest = z.infer<typeof otlpTraceRequestSchema>

const anyValueToPrimitive = (value: OtlpAnyValue): string | number | boolean | null => {
  if (value.stringValue !== undefined) return value.stringValue
  if (value.boolValue !== undefined) return value.boolValue
  if (value.intValue !== undefined) return Number(value.intValue)
  if (value.doubleValue !== undefined) return value.doubleValue
  return null
}

const toAttrMap = (attributes: OtlpAttribute[]): Map<string, string | number | boolean> => {
  const map = new Map<string, string | number | boolean>()
  for (const attribute of attributes) {
    const value = anyValueToPrimitive(attribute.value)
    if (value !== null) map.set(attribute.key, value)
  }
  return map
}

const asString = (value: string | number | boolean | undefined): string | undefined =>
  value === undefined ? undefined : String(value)

const parseArtifacts = (raw: string | undefined): ArtifactRef[] | undefined => {
  if (!raw) return undefined
  try {
    const parsed = artifactRefSchema.array().safeParse(JSON.parse(raw))
    return parsed.success && parsed.data.length > 0 ? parsed.data : undefined
  } catch {
    return undefined
  }
}

const parseParams = (raw: string | undefined): JsonRecord | undefined => {
  if (!raw) return undefined
  try {
    const parsed = jsonRecordSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

const spanStatusFromCode = (code: number | undefined): SpanStatus =>
  code === 2 ? 'error' : code === 1 ? 'ok' : 'unset'

const classifySpanKind = (
  span: OtlpSpan,
  attrs: Map<string, string | number | boolean>,
): SpanKind => {
  const explicit = asString(attrs.get(SPAN_ATTR.spanKind))
  if (
    explicit === 'step' ||
    explicit === 'http' ||
    explicit === 'browser' ||
    explicit === 'other'
  ) {
    return explicit
  }
  if (attrs.has(HTTP_ATTR.method) || attrs.has(HTTP_ATTR.legacyMethod)) return 'http'
  if (span.name === SPAN_NAMES.step) return 'step'
  if (span.name.startsWith('browser.') || span.name.startsWith('pw:api')) return 'browser'
  return 'other'
}

const RESERVED_SPAN_ATTRS = new Set<string>([SPAN_ATTR.spanKind, SPAN_ATTR.durationMs])

const spanAttributes = (
  attrs: Map<string, string | number | boolean>,
): Record<string, string | number | boolean> | undefined => {
  const out: Record<string, string | number | boolean> = {}
  for (const [key, value] of attrs) {
    if (!RESERVED_SPAN_ATTRS.has(key)) out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

const exceptionFromSpan = (span: OtlpSpan): IngestSpan['error'] => {
  const exception = span.events.find((event) => event.name === EXCEPTION_EVENT.name)
  if (!exception) return undefined
  const attrs = toAttrMap(exception.attributes)
  const message = asString(attrs.get(EXCEPTION_EVENT.message))
  if (!message) return undefined
  return {
    type: asString(attrs.get(EXCEPTION_EVENT.type)),
    message,
    stack: asString(attrs.get(EXCEPTION_EVENT.stacktrace)),
  }
}

const UNNAMED_SPAN = '(no name)'

const collectDescendantSpans = (
  caseSpan: OtlpSpan,
  childrenByParent: Map<string, OtlpSpan[]>,
): IngestSpan[] => {
  const collected: IngestSpan[] = []
  const rootId = caseSpan.spanId
  if (!rootId) return collected

  const stack: OtlpSpan[] = [...(childrenByParent.get(rootId) ?? [])]
  const seen = new Set<string>()
  while (stack.length > 0 && collected.length < MAX_SPANS_PER_EXECUTION) {
    const span = stack.shift()!
    const spanId = span.spanId
    if (!spanId || seen.has(spanId)) continue
    seen.add(spanId)
    if (span.name === SPAN_NAMES.case || span.name === SPAN_NAMES.run) continue

    const attrs = toAttrMap(span.attributes)
    collected.push({
      spanId,
      parentSpanId: span.parentSpanId ?? null,
      name: span.name || UNNAMED_SPAN,
      kind: classifySpanKind(span, attrs),
      status: spanStatusFromCode(span.status?.code),
      startedAt: nanoToDate(span.startTimeUnixNano),
      durationMs: Math.round(
        Math.max(0, Number(span.endTimeUnixNano) - Number(span.startTimeUnixNano)) / 1_000_000,
      ),
      attributes: spanAttributes(attrs),
      error: exceptionFromSpan(span),
    })
    stack.push(...(childrenByParent.get(spanId) ?? []))
  }

  return collected.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
}

class OtlpMappingError extends Error {}

type AttrMap = Map<string, string | number | boolean>

const mergedResourceAttributes = (attributeLists: readonly OtlpAttribute[][]): AttrMap => {
  const merged: AttrMap = new Map()
  for (const attributes of attributeLists) {
    for (const [key, value] of toAttrMap(attributes)) merged.set(key, value)
  }
  return merged
}

interface RunFields {
  contractVersion: string
  idempotencyKey: string
  resource: IngestRunBatch['resource']
}

const runFields = (resourceAttrs: AttrMap, runSpan: OtlpSpan): RunFields => {
  const runAttrs = toAttrMap(runSpan.attributes)

  const pick = (key: string): string | undefined =>
    asString(resourceAttrs.get(key)) ?? asString(runAttrs.get(key))

  const project = pick(RESOURCE_ATTR.project)
  const commitSha = pick(RESOURCE_ATTR.commitSha)
  const branch = pick(RESOURCE_ATTR.branch)
  const ciProvider = pick(RESOURCE_ATTR.ciProvider)
  const trigger = pick(RESOURCE_ATTR.trigger)
  if (!project || !commitSha || !branch || !ciProvider || !trigger) {
    throw new OtlpMappingError('missing required resource attributes')
  }

  const prNumberRaw =
    resourceAttrs.get(RESOURCE_ATTR.prNumber) ?? runAttrs.get(RESOURCE_ATTR.prNumber)
  const shardIndexRaw =
    resourceAttrs.get(RESOURCE_ATTR.shardIndex) ?? runAttrs.get(RESOURCE_ATTR.shardIndex)
  const shardTotalRaw =
    resourceAttrs.get(RESOURCE_ATTR.shardTotal) ?? runAttrs.get(RESOURCE_ATTR.shardTotal)
  const idempotencyKey = pick(RESOURCE_ATTR.idempotencyKey) ?? runSpan.traceId
  if (!idempotencyKey) throw new OtlpMappingError('missing idempotency key and trace id')

  return {
    contractVersion: pick(RESOURCE_ATTR.contractVersion) ?? CONVENTIONS_VERSION,
    idempotencyKey,
    resource: {
      ciProvider: ciProvider as CiProvider,
      commitSha,
      branch,
      trigger: trigger as RunTrigger,
      ...(pick(RESOURCE_ATTR.ciRunId) ? { ciRunId: pick(RESOURCE_ATTR.ciRunId) } : {}),
      ...(prNumberRaw !== undefined ? { prNumber: Number(prNumberRaw) } : {}),
      ...(shardIndexRaw !== undefined ? { shardIndex: Number(shardIndexRaw) } : {}),
      ...(shardTotalRaw !== undefined ? { shardTotal: Number(shardTotalRaw) } : {}),
      ...(pick(RESOURCE_ATTR.variant) ? { variant: pick(RESOURCE_ATTR.variant) } : {}),
    },
  }
}

interface CaseFields {
  span: OtlpSpan
  fingerprint: string
  attempt: number
  failed: boolean
  index: number | undefined
  retryOf: number | undefined
  build: (retryOfIndex: number | undefined, spans: IngestSpan[]) => IngestExecution
}

const position = (value: string | number | boolean | undefined): number | undefined => {
  const parsed = value === undefined ? Number.NaN : Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined
}

const caseFields = (span: OtlpSpan): CaseFields => {
  const attrs = toAttrMap(span.attributes)
  const fingerprint = asString(attrs.get(SPAN_ATTR.fingerprint))
  const title = asString(attrs.get(SPAN_ATTR.title))
  const filePath = asString(attrs.get(SPAN_ATTR.filePath))
  const status = asString(attrs.get(SPAN_ATTR.status)) as TestStatus | undefined
  if (!fingerprint || !title || !filePath || !status) {
    throw new OtlpMappingError('test.case span missing required attributes')
  }

  const attempt = Number(attrs.get(SPAN_ATTR.attempt) ?? 1)
  const durationMs = attrs.has(SPAN_ATTR.durationMs)
    ? Number(attrs.get(SPAN_ATTR.durationMs))
    : Math.max(0, Number(span.endTimeUnixNano) - Number(span.startTimeUnixNano)) / 1_000_000

  const exception = span.events.find((event) => event.name === EXCEPTION_EVENT.name)
  const exceptionAttrs = exception ? toAttrMap(exception.attributes) : undefined
  const message = exceptionAttrs && asString(exceptionAttrs.get(EXCEPTION_EVENT.message))
  const error = message
    ? {
        type: asString(exceptionAttrs?.get(EXCEPTION_EVENT.type)),
        message,
        stack: asString(exceptionAttrs?.get(EXCEPTION_EVENT.stacktrace)),
      }
    : undefined

  return {
    span,
    fingerprint,
    attempt,
    failed: status === 'fail',
    index: position(attrs.get(SPAN_ATTR.index)),
    retryOf: position(attrs.get(SPAN_ATTR.retryOf)),
    build: (retryOfIndex, spans) => ({
      filePath,
      suite: asString(attrs.get(SPAN_ATTR.suite)) ?? '',
      title,
      params: parseParams(asString(attrs.get(SPAN_ATTR.params))),
      status,
      attempt,
      retryOfIndex,
      startedAt: nanoToDate(span.startTimeUnixNano),
      durationMs: Math.round(durationMs),
      error,
      artifacts: parseArtifacts(asString(attrs.get(SPAN_ATTR.artifacts))),
      traceId: span.traceId ?? undefined,
      spanId: span.spanId ?? undefined,
      spans: spans.length > 0 ? spans : undefined,
    }),
  }
}

const groupBy = <K, T>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> => {
  const groups = new Map<K, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

const couldBeRepeatedBy = (retry: CaseFields, earlier: CaseFields): boolean =>
  retry.attempt === 1 || earlier.attempt < retry.attempt

const firstFailedOrFirst = (cases: readonly CaseFields[]): CaseFields | undefined =>
  cases.find(({ failed }) => failed) ?? cases[0]

const linkAttemptsOfOneTest = (
  startedInOrder: readonly CaseFields[],
  repeated: Map<CaseFields, CaseFields>,
): void => {
  const positionOf = new Map(startedInOrder.map((attempt, position) => [attempt, position]))
  const indexed = startedInOrder.filter(({ retryOf }) => retryOf !== undefined)
  const retriesByIndex = [...groupBy(indexed, ({ retryOf }) => retryOf!)].sort(([a], [b]) => a - b)
  const notRepeatedYet = new Set(
    indexed.length > 0
      ? [...startedInOrder].sort((a, b) => traceSpanOrder(a.span, b.span))
      : undefined,
  )

  for (const [index, retries] of retriesByIndex) {
    const firstRetry = retries[0]!
    const target = firstFailedOrFirst(
      firstRetry.index === undefined
        ? [...notRepeatedYet].filter(
            (earlier) =>
              positionOf.get(earlier)! < positionOf.get(firstRetry)! &&
              couldBeRepeatedBy(firstRetry, earlier),
          )
        : startedInOrder.filter((attempt) => attempt.index === index),
    )
    if (!target) continue
    notRepeatedYet.delete(target)
    for (const retry of retries) if (retry !== target) repeated.set(retry, target)
  }

  startedInOrder.forEach((retry, position) => {
    const previous = startedInOrder[position - 1]
    if (retry.retryOf === undefined && retry.attempt > 1 && previous) repeated.set(retry, previous)
  })
}

const repeatedAttempts = (startedInOrder: readonly CaseFields[]): Map<CaseFields, CaseFields> => {
  const repeated = new Map<CaseFields, CaseFields>()
  for (const attempts of groupBy(startedInOrder, ({ fingerprint }) => fingerprint).values()) {
    if (attempts.length <= MAX_EXECUTIONS_PER_BATCH) linkAttemptsOfOneTest(attempts, repeated)
    else for (const retry of attempts.slice(1)) repeated.set(retry, attempts[0]!)
  }
  return repeated
}

const runStatusOf = (runSpan: OtlpSpan, executions: readonly IngestExecution[]): RunStatus => {
  const verdict = spanStatusFromCode(runSpan.status?.code)
  if (verdict === 'ok') return 'passed'
  if (verdict === 'error') return 'failed'
  return executions.some(({ status }) => status === 'fail') ? 'failed' : 'passed'
}

const runOf = (runSpan: OtlpSpan, executions: readonly IngestExecution[]): IngestRun => ({
  status: runStatusOf(runSpan, executions),
  startedAt: nanoToDate(runSpan.startTimeUnixNano),
  finishedAt: nanoToDate(runSpan.endTimeUnixNano),
  traceId: runSpan.traceId ?? undefined,
})

export const otlpToIngestBatch = (request: OtlpTraceRequest): IngestRunBatch => {
  const resourceAttrs = mergedResourceAttributes(
    request.resourceSpans.map((resourceSpan) => resourceSpan.resource?.attributes ?? []),
  )
  const spans: OtlpSpan[] = []
  for (const resourceSpan of request.resourceSpans) {
    for (const scopeSpan of resourceSpan.scopeSpans) {
      spans.push(...scopeSpan.spans)
    }
  }

  const runSpan = spans.find((span) => span.name === SPAN_NAMES.run)
  if (!runSpan) throw new OtlpMappingError('no test.run span in payload')
  const run = runFields(resourceAttrs, runSpan)

  const cases = spans
    .filter((span) => span.name === SPAN_NAMES.case)
    .map(caseFields)
    .sort(
      (a, b) =>
        Number(a.span.startTimeUnixNano) - Number(b.span.startTimeUnixNano) ||
        a.attempt - b.attempt,
    )

  const childrenByParent = new Map<string, OtlpSpan[]>()
  for (const span of spans) {
    if (!span.parentSpanId) continue
    const siblings = childrenByParent.get(span.parentSpanId)
    if (siblings) siblings.push(span)
    else childrenByParent.set(span.parentSpanId, [span])
  }

  const repeated = repeatedAttempts(cases)
  const ordinalOf = new Map(cases.map((testCase, ordinal) => [testCase, ordinal]))
  const executions = cases.map((testCase) => {
    const target = repeated.get(testCase)
    return testCase.build(
      target && ordinalOf.get(target),
      collectDescendantSpans(testCase.span, childrenByParent),
    )
  })

  return {
    contractVersion: run.contractVersion,
    idempotencyKey: run.idempotencyKey,
    resource: run.resource,
    run: runOf(runSpan, executions),
    executions,
  }
}

const nanos = (value: string | number): bigint => {
  try {
    return BigInt(typeof value === 'number' ? Math.trunc(value) : value)
  } catch {
    const parsed = Math.trunc(Number(value))
    return Number.isFinite(parsed) ? BigInt(parsed) : 0n
  }
}

const compareBig = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0)

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

export const traceSpanOrder = (a: OtlpSpan, b: OtlpSpan): number =>
  compareBig(nanos(a.endTimeUnixNano), nanos(b.endTimeUnixNano)) ||
  compareBig(nanos(a.startTimeUnixNano), nanos(b.startTimeUnixNano)) ||
  compareText(a.spanId ?? '', b.spanId ?? '')

export interface OtlpTraceGroup {
  traceId: string
  resources: OtlpAttribute[][]
  spans: { resource: number; span: OtlpSpan }[]
  runSpan: OtlpSpan | undefined
}

export interface OtlpTraceGroups {
  traces: OtlpTraceGroup[]
  unaddressed: number
}

export const groupOtlpSpansByTrace = (request: OtlpTraceRequest): OtlpTraceGroups => {
  const groups = new Map<
    string,
    { group: OtlpTraceGroup; resourceIndex: Map<number, number>; seen: Set<string> }
  >()
  let unaddressed = 0

  request.resourceSpans.forEach((resourceSpan, position) => {
    const attributes = resourceSpan.resource?.attributes ?? []
    for (const scopeSpan of resourceSpan.scopeSpans) {
      for (const span of scopeSpan.spans) {
        if (!span.traceId || !span.spanId) {
          unaddressed += 1
          continue
        }
        let entry = groups.get(span.traceId)
        if (!entry) {
          entry = {
            group: { traceId: span.traceId, resources: [], spans: [], runSpan: undefined },
            resourceIndex: new Map(),
            seen: new Set(),
          }
          groups.set(span.traceId, entry)
        }
        if (entry.seen.has(span.spanId)) continue
        entry.seen.add(span.spanId)

        let resource = entry.resourceIndex.get(position)
        if (resource === undefined) {
          resource = entry.group.resources.length
          entry.group.resources.push(attributes)
          entry.resourceIndex.set(position, resource)
        }
        entry.group.spans.push({ resource, span })
        if (
          span.name === SPAN_NAMES.run &&
          (!entry.group.runSpan || traceSpanOrder(span, entry.group.runSpan) < 0)
        ) {
          entry.group.runSpan = span
        }
      }
    }
  })

  return { traces: [...groups.values()].map((entry) => entry.group), unaddressed }
}

export const declaredSpanCount = (runSpan: OtlpSpan): number | null => {
  const raw = toAttrMap(runSpan.attributes).get(SPAN_ATTR.traceSpanCount)
  if (raw === undefined) return null
  const count = Number(raw)
  return Number.isInteger(count) && count > 0 ? count : null
}

export const firstIssue = (error: z.ZodError, subject: string): string => {
  const issue = error.issues[0]
  const path = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
  return `${subject}: ${path}${issue?.message ?? 'invalid'}`
}

export const otlpTraceProblem = (group: OtlpTraceGroup): string | null => {
  try {
    for (const { span } of group.spans) {
      if (span.name !== SPAN_NAMES.case) continue
      const parsed = ingestExecutionSchema.safeParse(caseFields(span).build(undefined, []))
      if (!parsed.success) return firstIssue(parsed.error, `test.case span ${span.spanId}`)
    }
    if (group.runSpan) {
      const run = runFields(mergedResourceAttributes(group.resources), group.runSpan)
      const resource = ingestResourceSchema.safeParse(run.resource)
      if (!resource.success) return firstIssue(resource.error, 'run resource')
      const key = ingestRunBatchSchema.shape.idempotencyKey.safeParse(run.idempotencyKey)
      if (!key.success) return firstIssue(key.error, 'idempotency key')
      const version = ingestRunBatchSchema.shape.contractVersion.safeParse(run.contractVersion)
      if (!version.success) return firstIssue(version.error, 'contract version')
      const period = ingestRunSchema.safeParse(runOf(group.runSpan, []))
      if (!period.success) return firstIssue(period.error, `test.run span ${group.runSpan.spanId}`)
      if ((declaredSpanCount(group.runSpan) ?? 0) > MAX_STORED_INTEGER) {
        return `test.run span ${group.runSpan.spanId}: ${SPAN_ATTR.traceSpanCount}: ${NUMBER_LIMIT}`
      }
    }
    return null
  } catch (error) {
    if (error instanceof OtlpMappingError) return error.message
    throw error
  }
}

export interface OtlpTracePart {
  resource: string
  span: OtlpSpan
}

export const assembleOtlpTrace = (
  resources: Readonly<Record<string, OtlpAttribute[]>>,
  parts: readonly OtlpTracePart[],
): OtlpTraceRequest => {
  const byResource = new Map<string, OtlpSpan[]>()
  for (const part of [...parts].sort((a, b) => traceSpanOrder(a.span, b.span))) {
    const spans = byResource.get(part.resource)
    if (spans) spans.push(part.span)
    else byResource.set(part.resource, [part.span])
  }
  return {
    resourceSpans: [...byResource].map(([resource, spans]) => ({
      resource: { attributes: resources[resource] ?? [] },
      scopeSpans: [{ spans }],
    })),
  }
}

export const assembleOtlpRun = (
  resources: Readonly<Record<string, unknown>>,
  parts: readonly { resource: string; span: unknown }[],
): IngestRunBatch =>
  assembledRunSchema.parse(
    otlpToIngestBatch(
      otlpTraceRequestSchema.parse(
        assembleOtlpTrace(
          resources as Readonly<Record<string, OtlpAttribute[]>>,
          parts as readonly OtlpTracePart[],
        ),
      ),
    ),
  )
