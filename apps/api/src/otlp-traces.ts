import { createHash } from 'node:crypto'

import {
  assembleOtlpRun,
  declaredSpanCount,
  groupOtlpSpansByTrace,
  type OtlpAttribute,
  type OtlpTraceGroup,
  otlpTraceProblem,
  type OtlpTraceRequest,
  RESOURCE_ATTR,
  SPAN_NAMES,
} from '@flakemetry/contracts'
import type { OtlpTraceSettledState, Prisma, ReceiveInput } from '@flakemetry/db'
import { splitForStorage } from '@flakemetry/sdk'

export interface TracePlan {
  input: Omit<ReceiveInput, 'orgId' | 'projectId'>
  executions: number
}

export type TracesPlan =
  { ok: true; traces: TracePlan[]; unaddressed: number } | { ok: false; problem: string }

const resourceKey = (attributes: OtlpAttribute[]): string =>
  createHash('sha256').update(JSON.stringify(attributes)).digest('hex').slice(0, 16)

const idempotencyKeyOf = (trace: OtlpTraceGroup): string | null => {
  const find = (attributes: OtlpAttribute[]) =>
    attributes.find((attribute) => attribute.key === RESOURCE_ATTR.idempotencyKey)?.value
      .stringValue
  for (const attributes of [...trace.resources].reverse()) {
    const key = find(attributes)
    if (key) return key
  }
  return (trace.runSpan && find(trace.runSpan.attributes)) || null
}

const planTrace = (trace: OtlpTraceGroup): TracePlan => {
  const keys = trace.resources.map(resourceKey)
  const resources = Object.fromEntries(
    keys.map((key, index) => [key, trace.resources[index] ?? []]),
  ) as Record<string, OtlpAttribute[]>
  const parts = trace.spans.map(({ resource, span }) => ({ resource: keys[resource]!, span }))
  const declaredSpans = trace.runSpan ? declaredSpanCount(trace.runSpan) : null

  let whole: ReceiveInput['whole'] = null
  let executions = 0
  if (trace.runSpan && declaredSpans !== null && parts.length >= declaredSpans) {
    const run = assembleOtlpRun(resources, parts)
    whole = {
      idempotencyKey: run.idempotencyKey,
      parts: splitForStorage(run).map((batch) => ({
        idempotencyKey: batch.idempotencyKey,
        payload: JSON.parse(JSON.stringify(batch)) as Prisma.InputJsonValue,
      })),
    }
    executions = run.executions.length
  }

  return {
    executions,
    input: {
      traceId: trace.traceId,
      resources: resources as unknown as Record<string, Prisma.InputJsonValue>,
      spans: parts.map((part) => ({
        spanId: part.span.spanId!,
        resource: part.resource,
        span: part.span as unknown as Prisma.InputJsonValue,
        run: part.span.name === SPAN_NAMES.run,
      })),
      declaredSpans,
      idempotencyKey: idempotencyKeyOf(trace),
      whole,
    },
  }
}

export const planTraces = (request: OtlpTraceRequest): TracesPlan => {
  const { traces, unaddressed } = groupOtlpSpansByTrace(request)
  for (const trace of traces) {
    const problem = otlpTraceProblem(trace)
    if (problem) return { ok: false, problem }
  }
  try {
    return { ok: true, traces: traces.map(planTrace), unaddressed }
  } catch (error) {
    return {
      ok: false,
      problem: error instanceof Error ? error.message : 'unmappable OTLP payload',
    }
  }
}

export interface Refusals {
  unaddressed: number
  excess: number
  late: Record<OtlpTraceSettledState, number>
}

export const emptyRefusals = (unaddressed = 0): Refusals => ({
  unaddressed,
  excess: 0,
  late: { assembled: 0, expired: 0, failed: 0 },
})

const LATE_REASON: Record<OtlpTraceSettledState, string> = {
  assembled: 'arrived after their run was assembled',
  expired: 'belong to a trace that expired before its test.run span arrived',
  failed: 'belong to a trace that could not be assembled',
}

export const refusedSpans = (refusals: Refusals): number =>
  refusals.unaddressed +
  refusals.excess +
  Object.values(refusals.late).reduce((total, count) => total + count, 0)

export const refusalMessage = (refusals: Refusals, maxSpansPerTrace: number): string => {
  const reasons: string[] = []
  if (refusals.unaddressed > 0) {
    reasons.push(`${refusals.unaddressed} spans have no trace id or span id`)
  }
  for (const [state, count] of Object.entries(refusals.late) as [OtlpTraceSettledState, number][]) {
    if (count > 0) reasons.push(`${count} spans ${LATE_REASON[state]}`)
  }
  if (refusals.excess > 0) {
    reasons.push(`${refusals.excess} spans are over the limit of ${maxSpansPerTrace} for one trace`)
  }
  return reasons.join('; ')
}
