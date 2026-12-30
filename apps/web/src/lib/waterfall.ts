import type { IngestSpan } from '@flakemetry/contracts'

export interface WaterfallRow {
  span: IngestSpan
  depth: number
  offsetPct: number
  widthPct: number
  offsetMs: number
  parents: string[]
  inside: string[]
}

export interface Waterfall {
  rows: WaterfallRow[]
  totalMs: number
}

export interface TimeWindow {
  fromMs: number
  toMs: number
}

export interface TraceView {
  folded: ReadonlySet<string>
  errorsOnly: boolean
  zoom: TimeWindow | null
}

const SMALLEST_BAR_PCT = 0.75

const startMs = (span: IngestSpan): number => new Date(span.startedAt).getTime()

const spanBounds = (spans: readonly IngestSpan[]): { start: number; end: number } => ({
  start: Math.min(...spans.map(startMs)),
  end: Math.max(...spans.map((span) => startMs(span) + span.durationMs)),
})

export const traceSpanMs = (spans: readonly IngestSpan[]): number | null => {
  if (spans.length === 0) return null
  const { start, end } = spanBounds(spans)
  return end - start
}

export const buildWaterfall = (
  spans: readonly IngestSpan[],
  rootSpanId: string | null,
): Waterfall => {
  if (spans.length === 0) return { rows: [], totalMs: 0 }

  const byId = new Map(spans.map((span) => [span.spanId, span]))
  const childrenByParent = new Map<string | null, IngestSpan[]>()
  for (const span of spans) {
    const hasRealParent =
      Boolean(span.parentSpanId) &&
      span.parentSpanId !== rootSpanId &&
      byId.has(span.parentSpanId as string)
    const parent = hasRealParent ? (span.parentSpanId as string) : null
    const siblings = childrenByParent.get(parent)
    if (siblings) siblings.push(span)
    else childrenByParent.set(parent, [span])
  }

  const { start: traceStart, end: traceEnd } = spanBounds(spans)
  const totalMs = Math.max(1, traceEnd - traceStart)

  const rows: WaterfallRow[] = []
  const visited = new Set<string>()
  const walk = (parent: string | null, parents: string[]): string[] => {
    const walked: string[] = []
    const children = [...(childrenByParent.get(parent) ?? [])].sort(
      (a, b) => startMs(a) - startMs(b),
    )
    for (const span of children) {
      if (visited.has(span.spanId)) continue
      visited.add(span.spanId)
      const offsetMs = startMs(span) - traceStart
      const row: WaterfallRow = {
        span,
        depth: parents.length,
        offsetPct: (offsetMs / totalMs) * 100,
        widthPct: Math.max((span.durationMs / totalMs) * 100, SMALLEST_BAR_PCT),
        offsetMs,
        parents,
        inside: [],
      }
      rows.push(row)
      row.inside = walk(span.spanId, [...parents, span.spanId])
      walked.push(span.spanId, ...row.inside)
    }
    return walked
  }
  walk(null, [])

  return { rows, totalMs }
}

export const windowOf = ({ span, offsetMs }: WaterfallRow): TimeWindow => ({
  fromMs: offsetMs,
  toMs: offsetMs + Math.max(1, span.durationMs),
})

const isError = ({ span }: WaterfallRow): boolean => span.status === 'error'

export const shownRows = (
  rows: readonly WaterfallRow[],
  { folded, errorsOnly, zoom }: TraceView,
): WaterfallRow[] => {
  const leadsToError = new Set(
    rows.filter(isError).flatMap(({ span, parents }) => [span.spanId, ...parents]),
  )
  return rows.filter((row) => {
    if (row.parents.some((parent) => folded.has(parent))) return false
    if (errorsOnly && !leadsToError.has(row.span.spanId)) return false
    return !zoom || (row.offsetMs < zoom.toMs && windowOf(row).toMs > zoom.fromMs)
  })
}

export const barIn = (
  row: WaterfallRow,
  { fromMs, toMs }: TimeWindow,
): { offsetPct: number; widthPct: number } => {
  const length = toMs - fromMs
  const place = (ms: number): number => Math.min(100, Math.max(0, ((ms - fromMs) / length) * 100))
  const widthPct = Math.max(
    place(row.offsetMs + row.span.durationMs) - place(row.offsetMs),
    SMALLEST_BAR_PCT,
  )
  return { offsetPct: Math.min(place(row.offsetMs), 100 - widthPct), widthPct }
}

export const deepestError = (rows: readonly WaterfallRow[]): WaterfallRow | null =>
  rows
    .filter(isError)
    .reduce<WaterfallRow | null>(
      (deepest, row) => (deepest && deepest.depth >= row.depth ? deepest : row),
      null,
    )

const MOST_STEPS = 5

export const axisTicks = ({ fromMs, toMs }: TimeWindow): { ms: number; pct: number }[] => {
  const length = toMs - fromMs
  const magnitude = 10 ** Math.floor(Math.log10(length / MOST_STEPS))
  const step = Math.max(
    1,
    [1, 2, 5, 10].map((times) => times * magnitude).find((size) => length / size <= MOST_STEPS) ??
      length,
  )
  const ticks = []
  for (let ms = Math.ceil(fromMs / step) * step; ms < toMs; ms += step) {
    ticks.push({ ms, pct: ((ms - fromMs) / length) * 100 })
  }
  return ticks
}

export const formatTick = (ms: number): string =>
  ms < 1000 ? `${ms}ms` : `${Number((ms / 1000).toFixed(3))}s`
