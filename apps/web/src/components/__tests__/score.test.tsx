import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { FailurePanel } from '../failure-panel'
import { ScoreBadge } from '../score'

const bandOf = (score: number, threshold: number): string | undefined =>
  /data-band="([^"]+)"/.exec(
    renderToStaticMarkup(<ScoreBadge score={score} threshold={threshold} />),
  )?.[1]

const stylesheet = readFileSync(join(__dirname, '..', '..', 'app', 'globals.css'), 'utf8')

const toneOf = (band: string): string | undefined =>
  new RegExp(`\\.score-badge\\[data-band='${band}'\\]\\s*\\{\\s*color:\\s*([^;]+);`).exec(
    stylesheet,
  )?.[1]

describe('ScoreBadge', () => {
  it('does not paint a score that is eroding trust green', () => {
    const markup = renderToStaticMarkup(<ScoreBadge score={0.29} threshold={0.8} />)

    expect(markup).toContain('0.29')
    expect(markup).not.toContain('style=')
    expect(bandOf(0.29, 0.8)).toBe('below')
    expect(toneOf('below')).toBe('var(--text)')
  })

  it('turns amber from half the bar and red at the bar', () => {
    expect(bandOf(0.4, 0.8)).toBe('approaching')
    expect(bandOf(0.8, 0.8)).toBe('reached')
    expect(toneOf('approaching')).toBe('var(--flaky)')
    expect(toneOf('reached')).toBe('var(--fail)')
  })

  it('takes its band from the project bar', () => {
    expect(bandOf(0.29, 0.3)).toBe('approaching')
    expect(bandOf(0.29, 0.25)).toBe('reached')
  })

  it('never uses the colour of a passing test for any band', () => {
    for (const band of ['below', 'approaching', 'reached']) {
      expect(toneOf(band), band).toBeDefined()
      expect(toneOf(band), band).not.toBe('var(--pass)')
    }
  })

  it('names the bar for a reader who cannot tell the colours apart', () => {
    expect(renderToStaticMarkup(<ScoreBadge score={0.5} threshold={0.8} />)).toContain(
      'title="Approaching the quarantine bar, 0.80"',
    )
  })

  it('shows a dash when there is no score', () => {
    expect(renderToStaticMarkup(<ScoreBadge score={null} threshold={0.8} />)).toContain('—')
  })
})

describe('FailurePanel', () => {
  const failure = {
    attempt: 2,
    commitSha: 'abcdef1234567890',
    startedAt: new Date('2026-11-03T14:30:00Z'),
    errorMessage: 'Failed to synthesize event',
  }

  it('labels a failure as a failure, not as an analysis', () => {
    const markup = renderToStaticMarkup(<FailurePanel failure={failure} />)

    expect(markup).toContain('<strong>Failure</strong>')
    expect(markup).not.toMatch(/root cause|analysis/i)
    expect(markup).toContain('Failed to synthesize event')
    expect(markup).toContain('abcdef1')
  })

  it('says so when the execution recorded no error', () => {
    expect(
      renderToStaticMarkup(<FailurePanel failure={{ ...failure, errorMessage: null }} />),
    ).toContain('This execution recorded no error message.')
  })
})
