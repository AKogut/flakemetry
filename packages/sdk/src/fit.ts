import {
  type IngestError,
  type IngestExecution,
  type IngestSpan,
  MAX_REQUEST_BYTES,
} from '@flakemetry/contracts'

import { notice } from './guard'

const MAX_ERROR_TEXT_LENGTH = 100_000

export interface Cut {
  tests: number
  steps: number
  errors: number
}

export interface FittedExecution {
  execution: IngestExecution
  bytesWithoutArtifacts: number
}

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '')

const shortError = (error: IngestError): IngestError => ({
  ...error,
  message: error.message.slice(0, MAX_ERROR_TEXT_LENGTH),
  stack: error.stack?.slice(0, MAX_ERROR_TEXT_LENGTH),
})

const stepsWithin = (spans: readonly IngestSpan[], room: number): IngestSpan[] => {
  const left = new Set<string>()
  const kept: IngestSpan[] = []
  let bytes = 0
  for (const span of spans) {
    const size = bytesOf(span) + 1
    if ((span.parentSpanId && left.has(span.parentSpanId)) || bytes + size > room) {
      left.add(span.spanId)
      continue
    }
    kept.push(span)
    bytes += size
  }
  return kept
}

const cutToFit = (execution: IngestExecution, maxBytes: number, cut: Cut): IngestExecution => {
  const { spans, ...whole } = execution
  const tooLong = whole.error && bytesOf(whole) > maxBytes
  const test = tooLong ? { ...whole, error: shortError(whole.error!) } : whole
  const kept = stepsWithin(spans ?? [], maxBytes - bytesOf(test))

  cut.tests += 1
  cut.steps += (spans?.length ?? 0) - kept.length
  cut.errors += tooLong ? 1 : 0
  return kept.length > 0 ? { ...test, spans: kept } : test
}

export const fitExecutions = (
  executions: readonly IngestExecution[],
  maxBytes: number,
): { fitted: FittedExecution[]; cut: Cut } => {
  const cut: Cut = { tests: 0, steps: 0, errors: 0 }
  const weigh = (execution: IngestExecution): FittedExecution => ({
    execution,
    bytesWithoutArtifacts: bytesOf({ ...execution, artifacts: undefined }),
  })
  const fitted = executions.map((execution) => {
    const weighed = weigh(execution)
    const bytes = weighed.bytesWithoutArtifacts + bytesOf(execution.artifacts)
    return bytes > maxBytes ? weigh(cutToFit(execution, maxBytes, cut)) : weighed
  })
  return { fitted, cut }
}

export const reportCut = ({ tests, steps, errors }: Cut): void => {
  if (tests === 0) return
  const left = [
    ...(steps > 0 ? [`${steps} step(s)`] : []),
    ...(errors > 0 ? [`the end of ${errors} error text(s)`] : []),
  ]
  const limit = `${MAX_REQUEST_BYTES / 1024 / 1024} MB`
  notice(`left out ${left.join(' and ')}, because ${tests} test(s) alone are over ${limit}`)
}
