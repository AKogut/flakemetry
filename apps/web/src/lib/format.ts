export const formatPercent = (value: number | null): string => {
  if (value === null) return '—'
  const percent = value * 100
  if (percent <= 0) return '0%'
  if (percent >= 100) return '100%'
  if (percent < 0.1) return '<0.1%'
  if (percent > 99.9) return '>99.9%'
  if (percent < 1 || percent > 99) return `${percent.toFixed(1)}%`
  return `${Math.round(percent)}%`
}

export const formatTestDuration = (ms: number | null): string => {
  if (ms === null) return '—'
  if (ms < 1) return '<1ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export const formatExecutionDuration = (execution: {
  status: string
  durationMs: number
  durationKnown: boolean
}): string =>
  execution.status === 'skip' || !execution.durationKnown
    ? '—'
    : formatTestDuration(execution.durationMs)

export const formatRunDuration = (ms: number | null): string => {
  if (ms == null) return '—'
  if (ms < 1000) return `${ms}ms`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const RUN_STATUS_DOT: Record<string, string> = {
  passed: 'dot-passed',
  failed: 'dot-failed',
  running: 'dot-running',
  canceled: 'dot-canceled',
}

export const runStatusDot = (status: string): string => RUN_STATUS_DOT[status] ?? 'dot-canceled'

export const ESTIMATED_DURATION_HINT =
  'Sum of the test durations. The report does not say how long the run took.'

const DAY = { month: 'short', day: 'numeric' } as const
const TIME = { hour: '2-digit', minute: '2-digit', hour12: false } as const

const utcFormatter = (options: Intl.DateTimeFormatOptions) => {
  const thisYear = new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' })
  const anotherYear = new Intl.DateTimeFormat('en', {
    ...options,
    year: 'numeric',
    timeZone: 'UTC',
  })
  return (date: Date, now: Date = new Date()): string =>
    (date.getUTCFullYear() === now.getUTCFullYear() ? thisYear : anotherYear).format(date)
}

export const formatDay = utcFormatter(DAY)

export const formatWhen = utcFormatter({ ...DAY, ...TIME })

export const formatWhenExactly = utcFormatter({ ...DAY, ...TIME, second: '2-digit' })

export const NO_SUITE_LABEL = 'No suite'

export const suiteName = (suite: string): string => suite || NO_SUITE_LABEL

export const testLocation = (suite: string, filePath: string): string =>
  [...new Set([suite, filePath].filter(Boolean))].join(' · ')

const DOLLARS = { style: 'currency', currency: 'USD' } as const
const MOST_DECIMALS = 20

const TOTAL = new Intl.NumberFormat('en', DOLLARS)
const RATE = new Intl.NumberFormat('en', { ...DOLLARS, maximumFractionDigits: MOST_DECIMALS })

export const formatMoney = (value: number): string => TOTAL.format(value)

export const formatRate = (value: number): string => RATE.format(value)
