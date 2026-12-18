import { describe, expect, it } from 'vitest'

import { trimTrailingSlashes } from '../endpoint'

describe('trimTrailingSlashes', () => {
  it('drops every trailing slash and nothing else', () => {
    expect(trimTrailingSlashes('https://ingest.example.com///')).toBe('https://ingest.example.com')
    expect(trimTrailingSlashes('https://ingest.example.com/base/')).toBe(
      'https://ingest.example.com/base',
    )
    expect(trimTrailingSlashes('https://ingest.example.com')).toBe('https://ingest.example.com')
    expect(trimTrailingSlashes('///')).toBe('')
    expect(trimTrailingSlashes('')).toBe('')
  })

  it('answers in linear time on a long run of inner slashes', () => {
    const started = performance.now()
    expect(trimTrailingSlashes(`${'/'.repeat(200_000)}x`)).toHaveLength(200_001)
    expect(performance.now() - started).toBeLessThan(1_000)
  }, 5_000)
})
