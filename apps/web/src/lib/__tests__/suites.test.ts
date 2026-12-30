import type { SuiteHealthRow } from '@flakemetry/queries'
import { describe, expect, it } from 'vitest'

import { SUITES_SHOWN, suitesToShow } from '../suites'

const day = (failed: number, avgDurationMs = 100): SuiteHealthRow['days'][number] => ({
  day: '2026-08-01',
  total: 40,
  ran: 40,
  failed,
  flaky: 0,
  avgDurationMs,
  durationSamples: 40,
})

const suite = (name: string, days = [day(0), day(0)]): SuiteHealthRow => ({
  suite: name,
  total: 80,
  ran: 80,
  failed: 0,
  flaky: 0,
  failRate: 0,
  avgDurationMs: 100,
  days,
})

const healthy = (count: number): SuiteHealthRow[] =>
  Array.from({ length: count }, (_, index) => suite(`healthy ${index}`))

describe('suitesToShow', () => {
  it('shows every suite of a project that has few', () => {
    expect(suitesToShow(healthy(SUITES_SHOWN))).toHaveLength(SUITES_SHOWN)
  })

  it('cuts a long list and keeps the suites that rank first', () => {
    const shown = suitesToShow(healthy(SUITES_SHOWN + 50))

    expect(shown).toHaveLength(SUITES_SHOWN)
    expect(shown.at(-1)?.suite).toBe(`healthy ${SUITES_SHOWN - 1}`)
  })

  it('keeps a suite that regressed or got slower, however low it ranks', () => {
    const shown = suitesToShow([
      ...healthy(SUITES_SHOWN + 50),
      suite('regressed', [day(0), day(20)]),
      suite('slower', [day(0, 1_000), day(0, 5_000)]),
    ])

    expect(shown.slice(SUITES_SHOWN).map((row) => row.suite)).toEqual(['regressed', 'slower'])
  })
})
