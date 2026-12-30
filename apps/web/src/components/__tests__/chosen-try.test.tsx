import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { tryOf } from '@/lib/__tests__/history-of-tries'
import { neighboursOf, type Try } from '@/lib/test-history'

import { ChosenTry } from '../chosen-try'

const panel = (history: Try[], chosen: Try) =>
  renderToStaticMarkup(
    <ChosenTry
      chosen={chosen}
      neighbours={neighboursOf(history, chosen)}
      tryHref={(id) => `?execution=${id}`}
      runHref="/run"
      traceHref="/trace"
    />,
  )

describe('ChosenTry', () => {
  it('labels a failure as a failure, not as an analysis', () => {
    const failure = tryOf(0, 'fail', { errorMessage: 'Failed to synthesize event', attempt: 2 })
    const markup = panel([failure], failure)

    expect(markup).toMatch(/<h2[^>]*>Failure<\/h2>/)
    expect(markup).not.toMatch(/root cause|analysis/i)
    expect(markup).toContain('Failed to synthesize event')
    expect(markup).toContain('attempt #2')
    expect(markup).not.toContain('Earlier')
  })

  it('says so when the execution recorded no error', () => {
    const failure = tryOf(0, 'fail', { errorMessage: null })
    expect(panel([failure], failure)).toContain('This execution recorded no error message.')
  })

  it('steps between the failures', () => {
    const history = [tryOf(0, 'fail'), tryOf(1, 'pass'), tryOf(2, 'fail')]
    const last = panel(history, history[2]!)

    expect(last).toContain('2 of 2')
    expect(last).toMatch(/href="\?execution=execution-0"[^>]*>Earlier/)
    expect(last).not.toMatch(/<a [^>]*>Later/)
  })

  it('does not show the error of another try under one that passed', () => {
    const history = [tryOf(0, 'fail'), tryOf(1, 'pass')]
    const markup = panel(history, history[1]!)

    expect(markup).toContain('This try passed')
    expect(markup).not.toContain('Server is down')
    expect(markup).toMatch(/href="\?execution=execution-0"[^>]*>Earlier/)
  })
})
