import type { TestStatus } from '@flakemetry/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { tryOf } from '@/lib/__tests__/history-of-tries'
import type { Try } from '@/lib/test-history'

import { HistoryStrip } from '../history-strip'

const strip = (history: Try[], chosen?: string) =>
  renderToStaticMarkup(
    <HistoryStrip
      history={history}
      slots={60}
      chosen={chosen}
      tryHref={(id) => `?execution=${id}`}
    />,
  )

const triesIn = (markup: string) => markup.match(/<a [^>]*class="column"[^>]*>|<a [^>]*>/g) ?? []

describe('HistoryStrip', () => {
  it('makes every try a link that says how it went, when and with which error', () => {
    const markup = strip([
      tryOf(0, 'pass'),
      tryOf(1, 'fail', { attempt: 2, errorMessage: '\nServer is down\n    at a.ts' }),
    ])

    expect(triesIn(markup)).toHaveLength(2)
    expect(markup).toContain('href="?execution=execution-1"')
    expect(markup).toContain('aria-label="passed, 1.0s, attempt #1, aaaaaaa on main, Nov 1, 00:00"')
    expect(markup).toContain(
      'aria-label="failed, 1.0s, attempt #2, aaaaaaa on main, Nov 1, 01:00: Server is down"',
    )
  })

  it('draws the tries oldest first in the shape of their outcome', () => {
    const outcomes: TestStatus[] = ['fail', 'flaky', 'skip', 'pass']
    const markup = strip(outcomes.map((status, index) => tryOf(index, status)))

    expect([...markup.matchAll(/data-outcome="(\w+)"/g)].map(([, outcome]) => outcome)).toEqual(
      outcomes,
    )
  })

  it('measures the durations against the longest and draws none where none is known', () => {
    const markup = strip([
      tryOf(0, 'pass', { durationMs: 500 }),
      tryOf(1, 'pass', { durationMs: 2000 }),
      tryOf(2, 'pass', { durationKnown: false }),
      tryOf(3, 'skip'),
    ])

    expect([...markup.matchAll(/height:([\d.]+)%/g)].map(([, height]) => height)).toEqual([
      '25',
      '100',
    ])
    expect(markup).toContain('up to 2.0s')
  })

  it('marks the chosen try and starts the keyboard there', () => {
    const markup = strip([tryOf(0, 'fail'), tryOf(1, 'pass')], 'execution-0')
    const [first, second] = triesIn(markup)

    expect(first).toContain('aria-current="true"')
    expect(first).toContain('tabindex="0"')
    expect(second).not.toContain('aria-current')
    expect(second).toContain('tabindex="-1"')
  })

  it('names a single execution without a count', () => {
    expect(strip([tryOf(0, 'pass')])).toContain('aria-label="Last execution"')
    expect(strip([tryOf(0, 'pass'), tryOf(1, 'pass')])).toContain(
      'aria-label="Last 2 executions, oldest first"',
    )
  })

  it('says so when there is no history', () => {
    expect(strip([])).toContain('No history yet.')
  })
})
