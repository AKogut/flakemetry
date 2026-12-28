import type { Outcome, ReportTest } from '../data'

export const OUTCOMES: readonly Outcome[] = ['failed', 'flaky', 'passed', 'skipped']

export const OUTCOME_NAMES: Record<Outcome, string> = {
  failed: 'Failed',
  flaky: 'Flaky',
  passed: 'Passed',
  skipped: 'Skipped',
}

export const formatNumber = (value: number): string => value.toLocaleString('en-US')

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${formatNumber(count)} ${count === 1 ? one : many}`

export const formatDuration = (durationMs: number): string => {
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`
  const seconds = durationMs / 1000
  if (seconds < 9.95) return `${seconds.toFixed(1)} s`
  if (seconds < 59.5) return `${Math.round(seconds)} s`
  const whole = Math.round(seconds)
  const minutes = Math.floor(whole / 60)
  if (minutes < 60) return `${minutes} min ${whole % 60} s`
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

export const formatDate = (iso: string): string =>
  new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

export const placeOf = ({ file, suite }: ReportTest): string =>
  [file, suite].filter(Boolean).join(' › ')

export const formatTick = (ms: number): string =>
  ms === 0 ? '0' : formatDuration(ms).replace(/ 0 (?:s|min)$/, '')

export const tickStep = (durationMs: number, most: number): number => {
  const rough = durationMs / most
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 15e3, 3e4, 6e4, 12e4, 3e5]
  return steps.find((step) => step >= rough) ?? Math.ceil(rough / 6e5) * 6e5
}
