import { describe, expect, it } from 'vitest'

import { themeCookie, themeOf } from '../theme'

describe('the stored theme', () => {
  it('follows the system until one is chosen', () => {
    expect(themeOf(undefined)).toBe('system')
    expect(themeOf('sepia')).toBe('system')
    expect(themeOf('dark')).toBe('dark')
  })

  it('is kept for a year and forgotten when the system decides again', () => {
    expect(themeCookie('light')).toBe(
      'flakemetry-theme=light; path=/; max-age=31536000; samesite=lax',
    )
    expect(themeCookie('system')).toContain('max-age=0')
  })
})
