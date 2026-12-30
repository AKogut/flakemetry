import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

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
