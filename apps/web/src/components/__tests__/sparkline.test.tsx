import type { TestStatus } from '@flakemetry/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Sparkline } from '../sparkline'

const SLOTS = 60

const history = (statuses: TestStatus[]) =>
  statuses.map((status, index) => ({
    status,
    commitSha: `${index}`.padStart(40, 'a'),
    startedAt: new Date(Date.UTC(2026, 10, 1, index)),
  }))

const strip = (statuses: TestStatus[]) => {
  const markup = renderToStaticMarkup(<Sparkline points={history(statuses)} slots={SLOTS} />)
  const viewWidth = Number(/viewBox="0 0 (\d+) \d+"/.exec(markup)?.[1])
  const cells = (markup.match(/<rect [^>]*>/g) ?? []).map((cell) => ({
    x: Number(/ x="([\d.]+)"/.exec(cell)?.[1]),
    width: Number(/ width="([\d.]+)"/.exec(cell)?.[1]),
    fill: /fill="([^"]+)"/.exec(cell)?.[1],
  }))
  return { markup, viewWidth, cells }
}

describe('Sparkline', () => {
  it('gives one execution the share of the strip a cell has when the strip is full', () => {
    const once = strip(['pass'])
    const full = strip(Array<TestStatus>(SLOTS).fill('pass'))

    expect(once.cells).toHaveLength(1)
    expect(full.cells).toHaveLength(SLOTS)
    expect(once.cells[0]!.width / once.viewWidth).toBe(full.cells[0]!.width / full.viewWidth)
    expect(once.cells[0]!.width / once.viewWidth).toBeLessThan(0.02)
  })

  it('keeps a cell the same width however many executions there are', () => {
    const shares = [1, 2, 7, 24, 59, 60].map((count) => {
      const { cells, viewWidth } = strip(Array<TestStatus>(count).fill('pass'))
      return new Set(cells.map((cell) => cell.width / viewWidth))
    })

    expect(new Set(shares.flatMap((share) => [...share])).size).toBe(1)
  })

  it('starts the oldest execution at the left edge, however many there are', () => {
    for (const count of [1, 3, 60]) {
      const { cells } = strip(Array<TestStatus>(count).fill('pass'))
      expect(cells.map((cell) => cell.x)).toEqual(
        Array.from({ length: count }, (_, index) => index * 12),
      )
    }
  })

  it('reaches the right edge only when the strip is full', () => {
    const full = strip(Array<TestStatus>(SLOTS).fill('pass'))
    const last = full.cells.at(-1)!
    expect(last.x + last.width).toBe(full.viewWidth)

    const few = strip(['fail', 'pass'])
    const newest = few.cells.at(-1)!
    expect(newest.x + newest.width).toBeLessThan(few.viewWidth / 2)
  })

  it('draws the executions oldest first in the colour of their status', () => {
    const { cells } = strip(['fail', 'flaky', 'skip', 'pass'])

    expect(cells.map((cell) => cell.fill)).toEqual([
      'var(--fail)',
      'var(--flaky)',
      'var(--skip)',
      'var(--pass)',
    ])
  })

  it('names a single execution without a count', () => {
    expect(strip(['pass']).markup).toContain('aria-label="Last execution"')
    expect(strip(['pass', 'fail']).markup).toContain('aria-label="Last 2 executions, oldest first"')
  })

  it('says so when there is no history', () => {
    expect(renderToStaticMarkup(<Sparkline points={[]} slots={SLOTS} />)).toContain(
      'No history yet.',
    )
  })
})
