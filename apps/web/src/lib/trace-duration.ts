import type { IngestSpan } from '@flakemetry/contracts'

import { traceSpanMs } from './waterfall'

export interface TraceDuration {
  testMs: number
  traceMs: number | null
}

const SAME_WITHIN_SHARE = 0.1

export const traceDuration = (testMs: number, spans: readonly IngestSpan[]): TraceDuration => {
  const traceMs = traceSpanMs(spans)
  const differs = traceMs !== null && Math.abs(traceMs - testMs) > testMs * SAME_WITHIN_SHARE
  return { testMs, traceMs: differs ? traceMs : null }
}
