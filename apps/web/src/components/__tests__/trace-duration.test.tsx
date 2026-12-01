import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SharedSetupNote, TraceDurations } from '../trace-duration'

const textOf = (markup: string): string[] =>
  [...markup.matchAll(/>([^<]+)</g)].map(([, text]) => text!.replaceAll('&#x27;', "'"))

describe('TraceDurations', () => {
  it('shows the test time alone when the trace agrees with it', () => {
    expect(textOf(renderToStaticMarkup(<TraceDurations testMs={826} traceMs={null} />))).toEqual([
      '826ms',
    ])
  })

  it('names which time is the test and which is the trace when they differ', () => {
    expect(textOf(renderToStaticMarkup(<TraceDurations testMs={1481} traceMs={3828} />))).toEqual([
      'Test took 1481ms',
      'Trace covers 3828ms',
    ])
  })
})

describe('SharedSetupNote', () => {
  it('explains a trace that covers more than the test', () => {
    const markup = renderToStaticMarkup(<SharedSetupNote testMs={1481} traceMs={3828} />)

    expect(textOf(markup).join('')).toContain(
      'The trace also covers setup shared with other tests, such as starting a browser',
    )
  })

  it('says nothing when the trace agrees with the test or covers less of it', () => {
    expect(renderToStaticMarkup(<SharedSetupNote testMs={826} traceMs={null} />)).toBe('')
    expect(renderToStaticMarkup(<SharedSetupNote testMs={5000} traceMs={300} />)).toBe('')
  })
})
