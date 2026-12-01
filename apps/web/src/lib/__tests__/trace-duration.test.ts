import type { IngestSpan } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import { traceDuration } from '../trace-duration'

const base = Date.parse('2026-12-01T01:37:22Z')
const span = (spanId: string, startOffset: number, durationMs: number): IngestSpan => ({
  spanId,
  parentSpanId: 'case',
  name: spanId,
  kind: 'step',
  status: 'ok',
  durationMs,
  attributes: null,
  error: null,
  startedAt: new Date(base + startOffset),
})

const browserLaunch = [
  span('Before Hooks', 0, 2426),
  span('Navigate', 2430, 469),
  span('Evaluate', 2905, 860),
  span('After Hooks', 3772, 56),
]

describe('traceDuration', () => {
  it('names the time the trace covers when it is far longer than the test', () => {
    expect(traceDuration(1481, browserLaunch)).toEqual({ testMs: 1481, traceMs: 3828 })
  })

  it('names the time the trace covers when it is far shorter than the test', () => {
    expect(traceDuration(5000, [span('POST /v1/orders', 1200, 300)])).toEqual({
      testMs: 5000,
      traceMs: 300,
    })
  })

  it('shows only the test time when the two agree', () => {
    expect(traceDuration(810, [span('a', 0, 500), span('b', 500, 310)])).toEqual({
      testMs: 810,
      traceMs: null,
    })
  })

  it('treats the few milliseconds a runner spends between steps as agreeing', () => {
    expect(traceDuration(263, [span('Before Hooks', 0, 40), span('After Hooks', 258, 10)])).toEqual(
      { testMs: 263, traceMs: null },
    )
    expect(traceDuration(826, [span('a', 0, 810)])).toEqual({ testMs: 826, traceMs: null })
  })

  it('names both once they are a tenth of the test time apart', () => {
    expect(traceDuration(1000, [span('a', 0, 1100)]).traceMs).toBeNull()
    expect(traceDuration(1000, [span('a', 0, 1101)]).traceMs).toBe(1101)
    expect(traceDuration(1000, [span('a', 0, 899)]).traceMs).toBe(899)
  })

  it('shows only the test time when there are no spans', () => {
    expect(traceDuration(1481, [])).toEqual({ testMs: 1481, traceMs: null })
  })
})
