import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { describeOutcomes, OutcomeStrip } from '../outcome-strip'

describe('OutcomeStrip', () => {
  it('says in words what it draws', () => {
    expect(describeOutcomes(['pass', 'fail', 'flaky', 'pass', 'skip'])).toBe(
      'Last 5 tries, oldest first: 2 passed, 1 failed, 1 passed on a retry, 1 skipped',
    )
    expect(describeOutcomes(['fail'])).toBe('Last try, oldest first: 1 failed')
  })

  it('gives each outcome a shape of its own, so the color is not needed', () => {
    const shapes = (['pass', 'fail', 'flaky', 'skip'] as const).map((outcome) => {
      const markup = renderToStaticMarkup(<OutcomeStrip outcomes={[outcome]} slots={1} />)
      return / d="([^"]+)"/.exec(markup)?.[1]
    })
    expect(new Set(shapes).size).toBe(4)
  })

  it('puts a short history at the right, where the newest try belongs', () => {
    const markup = renderToStaticMarkup(<OutcomeStrip outcomes={['fail']} slots={20} />)
    expect(markup).toContain('d="M133 0')
    expect(markup).toContain('width="138"')
  })
})
