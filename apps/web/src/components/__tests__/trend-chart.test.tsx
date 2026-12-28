import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { TrendChart, type TrendPoint } from '../trend-chart'

const percent = (value: number): string => `${value * 100}%`

const chart = (points: TrendPoint[], props: { max?: number; flatMessage?: string } = {}) =>
  renderToStaticMarkup(
    <TrendChart points={points} label="pass rate per day" format={percent} {...props} />,
  )

const namesOf = (markup: string): string[] =>
  [...markup.matchAll(/role="img"[^>]*aria-label="([^"]+)"/g)].map(([, name]) => name!)

describe('TrendChart', () => {
  it('names every value with its day', () => {
    const markup = chart([
      { label: 'Dec 1', value: 0.5 },
      { label: 'Dec 2', value: null },
      { label: 'Dec 3', value: 1 },
    ])

    expect(namesOf(markup)).toEqual(['50%, Dec 1', 'No data, Dec 2', '100%, Dec 3'])
    expect(markup).toContain('aria-label="pass rate per day"')
  })

  it('shows the latest value and the range until a column is chosen', () => {
    const markup = chart([
      { label: 'Dec 1', value: 0.5 },
      { label: 'Dec 2', value: 1 },
    ])

    expect(markup).toContain('<strong>100%</strong><span>Dec 2, 50% to 100%</span>')
    expect(chart([{ label: 'Dec 1', value: 1 }])).toContain('Dec 1, always 100%')
  })

  it('measures the bars against the ceiling of the chart and draws none for a missing day', () => {
    const heights = [
      ...chart(
        [
          { label: 'Dec 1', value: 0.25 },
          { label: 'Dec 2', value: null },
          { label: 'Dec 3', value: 0 },
        ],
        { max: 1 },
      ).matchAll(/data-zero="(true|false)" style="height:([\d.]+)%/g),
    ].map(([, zero, height]) => [zero, height])

    expect(heights).toEqual([
      ['false', '25'],
      ['true', '0'],
    ])
  })

  it('leaves one column in the tab order, the latest', () => {
    const markup = chart([
      { label: 'Dec 1', value: 0.5 },
      { label: 'Dec 2', value: 1 },
    ])

    expect([...markup.matchAll(/tabindex="(-?\d)"/g)].map(([, order]) => order)).toEqual([
      '-1',
      '0',
    ])
  })

  it('puts a short history at the right, where the latest day belongs', () => {
    expect(chart([{ label: 'Dec 1', value: 1 }])).toContain('grid-column-start:14')
  })

  it('says so when there is nothing to draw', () => {
    expect(chart([])).toContain('No data yet.')
    expect(chart([{ label: 'Dec 1', value: 0 }], { flatMessage: 'Nothing happened.' })).toContain(
      'Nothing happened.',
    )
  })
})
