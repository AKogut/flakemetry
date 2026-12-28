import type { IngestSpan } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import {
  axisTicks,
  barIn,
  buildWaterfall,
  deepestError,
  formatTick,
  shownRows,
  traceSpanMs,
  type TraceView,
  windowOf,
} from '../waterfall'

const base = Date.parse('2026-07-16T10:00:00Z')
const span = (over: Partial<IngestSpan> & { spanId: string; startOffset: number }): IngestSpan => ({
  parentSpanId: null,
  name: over.spanId,
  kind: 'step',
  status: 'ok',
  durationMs: 100,
  attributes: null,
  error: null,
  ...over,
  startedAt: new Date(base + over.startOffset),
})

describe('buildWaterfall', () => {
  it('orders spans depth-first with nesting under the case root', () => {
    const spans: IngestSpan[] = [
      span({ spanId: 's2', parentSpanId: 's1', startOffset: 40, durationMs: 50, kind: 'http' }),
      span({ spanId: 's1', parentSpanId: 'root', startOffset: 20, durationMs: 200 }),
      span({ spanId: 's3', parentSpanId: 'root', startOffset: 300, durationMs: 50 }),
    ]

    const { rows, totalMs } = buildWaterfall(spans, 'root')

    expect(rows.map((row) => row.span.spanId)).toEqual(['s1', 's2', 's3'])
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 0])
    expect(totalMs).toBe(330)
    expect(rows[0]?.offsetPct).toBeCloseTo(0)
    expect(rows[1]?.offsetPct).toBeCloseTo((20 / 330) * 100)
    expect(rows[1]?.widthPct).toBeCloseTo((50 / 330) * 100)
  })

  it('treats spans whose parent is absent as top level', () => {
    const spans: IngestSpan[] = [
      span({ spanId: 'a', parentSpanId: 'missing', startOffset: 0 }),
      span({ spanId: 'b', parentSpanId: null, startOffset: 10 }),
    ]
    const { rows } = buildWaterfall(spans, 'root')
    expect(rows.map((row) => row.depth)).toEqual([0, 0])
  })

  it('returns an empty waterfall for no spans', () => {
    expect(buildWaterfall([], null)).toEqual({ rows: [], totalMs: 0 })
  })
})

describe('traceSpanMs', () => {
  it('measures from the first span to start to the last one to end, the scale of the waterfall', () => {
    const spans: IngestSpan[] = [
      span({ spanId: 'before', parentSpanId: 'root', startOffset: 0, durationMs: 2426 }),
      span({ spanId: 'browser', parentSpanId: 'before', startOffset: 10, durationMs: 2332 }),
      span({ spanId: 'after', parentSpanId: 'root', startOffset: 3772, durationMs: 56 }),
    ]

    expect(traceSpanMs(spans)).toBe(3828)
    expect(buildWaterfall(spans, 'root').totalMs).toBe(3828)
  })

  it('has nothing to measure without spans', () => {
    expect(traceSpanMs([])).toBeNull()
  })
})

describe('exploring a trace', () => {
  const { rows } = buildWaterfall(
    [
      span({ spanId: 'setup', startOffset: 0, durationMs: 100 }),
      span({ spanId: 'page', parentSpanId: 'setup', startOffset: 20, durationMs: 60 }),
      span({ spanId: 'order', startOffset: 100, durationMs: 300, status: 'error' }),
      span({ spanId: 'post', parentSpanId: 'order', startOffset: 150, durationMs: 200 }),
      span({
        spanId: 'dns',
        parentSpanId: 'post',
        startOffset: 150,
        durationMs: 5,
        status: 'error',
      }),
      span({ spanId: 'after', startOffset: 400, durationMs: 0 }),
    ],
    null,
  )
  const ALL: TraceView = { folded: new Set(), errorsOnly: false, zoom: null }
  const shown = (view: Partial<TraceView>) =>
    shownRows(rows, { ...ALL, ...view }).map((row) => row.span.spanId)
  const rowOf = (spanId: string) => rows.find((row) => row.span.spanId === spanId)!

  it('knows what is inside and around each span', () => {
    expect(rowOf('order').inside).toEqual(['post', 'dns'])
    expect(rowOf('dns').parents).toEqual(['order', 'post'])
  })

  it('hides everything inside a folded span, however deep', () => {
    expect(shown({})).toEqual(['setup', 'page', 'order', 'post', 'dns', 'after'])
    expect(shown({ folded: new Set(['order']) })).toEqual(['setup', 'page', 'order', 'after'])
  })

  it('keeps the spans that lead to an error', () => {
    expect(shown({ errorsOnly: true })).toEqual(['order', 'post', 'dns'])
    expect(deepestError(rows)?.span.spanId).toBe('dns')
    expect(deepestError([])).toBeNull()
  })

  it('zooms to the time of a span and leaves out the spans that end before or start after', () => {
    const zoom = windowOf(rowOf('order'))
    expect(zoom).toEqual({ fromMs: 100, toMs: 400 })
    expect(shown({ zoom })).toEqual(['order', 'post', 'dns'])
    expect(barIn(rowOf('order'), zoom)).toEqual({ offsetPct: 0, widthPct: 100 })
    expect(barIn(rowOf('post'), { fromMs: 200, toMs: 300 })).toEqual({
      offsetPct: 0,
      widthPct: 100,
    })
  })

  it('keeps the smallest bar visible and inside the track', () => {
    const { offsetPct, widthPct } = barIn(rowOf('after'), { fromMs: 0, toMs: 400 })
    expect(widthPct).toBeGreaterThan(0)
    expect(offsetPct + widthPct).toBeCloseTo(100)
  })
})

describe('axisTicks', () => {
  const ticks = (fromMs: number, toMs: number) => axisTicks({ fromMs, toMs }).map(({ ms }) => ms)

  it('puts a few round times on any length', () => {
    expect(ticks(0, 330)).toEqual([0, 100, 200, 300])
    expect(ticks(0, 60_000)).toEqual([0, 20_000, 40_000])
    expect(ticks(120, 180)).toEqual([120, 140, 160])
    expect(ticks(0, 1)).toEqual([0])
    for (const length of [1, 3, 7, 49, 512, 9999, 123_456, 3_600_000]) {
      const count = ticks(0, length).length
      expect(count, String(length)).toBeGreaterThan(0)
      expect(count, String(length)).toBeLessThanOrEqual(6)
    }
  })

  it('names a time in seconds once it has one', () => {
    expect([0, 250, 1000, 1500, 20_000].map(formatTick)).toEqual([
      '0ms',
      '250ms',
      '1s',
      '1.5s',
      '20s',
    ])
  })
})
