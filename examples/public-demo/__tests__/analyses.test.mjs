import { describe, expect, it } from 'vitest'

import { shortCause } from '../lib/analyses.mjs'

describe('shortCause', () => {
  it('keeps the first sentence and leaves the rest to the test page', () => {
    expect(
      shortCause(
        "Another window held input focus when the app launched, so the activity window never received focus. Likely candidates are a system dialog (ANR, 'System UI isn't responding', permission prompt), the keyguard or notification shade, or a slow or overloaded emulator.",
      ),
    ).toBe(
      'Another window held input focus when the app launched, so the activity window never received focus.',
    )
  })

  it('adds the next sentences while they fit', () => {
    const cause = 'The service was down. The client gave up after a second. '
    expect(shortCause(`${cause}${'It took a long time to find out. '.repeat(6)}`)).toBe(
      'The service was down. The client gave up after a second. It took a long time to find out. ' +
        'It took a long time to find out. It took a long time to find out.',
    )
  })

  it('does not end a sentence at a file name, a number or an abbreviation', () => {
    const cause =
      'Line 1.19 of UITestCase.swift waits for an element, e.g. Save, and gives up after 2.5 s.'
    expect(shortCause(`${cause} ${'The rest is long. '.repeat(12)}`)).toMatch(
      /^Line 1\.19 of UITestCase\.swift waits for an element, e\.g\. Save, and gives up after 2\.5 s\./,
    )
  })

  it('cuts one endless sentence at a word', () => {
    const short = shortCause(`It failed because ${'the server, '.repeat(60)}`)
    expect(short.length).toBeLessThanOrEqual(241)
    expect(short).toMatch(/the server…$|, the…$/)
  })

  it('returns a short cause as it is, on one line', () => {
    expect(shortCause('The server\nwas down.')).toBe('The server was down.')
  })
})
