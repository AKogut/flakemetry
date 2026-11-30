import { describe, expect, it } from 'vitest'

import { POLICY_DEFAULTS, scoreBand } from '../policy'

describe('scoreBand', () => {
  it('never calls a score healthy just because it is below the bar', () => {
    expect(scoreBand(0.29, POLICY_DEFAULTS.flakyThreshold)).toBe('below')
    expect(scoreBand(0, POLICY_DEFAULTS.flakyThreshold)).toBe('below')
  })

  it('reads a score as approaching from half the bar', () => {
    expect(scoreBand(0.39, 0.8)).toBe('below')
    expect(scoreBand(0.4, 0.8)).toBe('approaching')
    expect(scoreBand(0.79, 0.8)).toBe('approaching')
  })

  it('reads a score at or above the bar as reached', () => {
    expect(scoreBand(0.8, 0.8)).toBe('reached')
    expect(scoreBand(1, 0.8)).toBe('reached')
  })

  it('moves with the project bar rather than with fixed numbers', () => {
    expect(scoreBand(0.29, 0.3)).toBe('approaching')
    expect(scoreBand(0.3, 0.3)).toBe('reached')
    expect(scoreBand(0.14, 0.3)).toBe('below')
    expect(scoreBand(0.85, 0.95)).toBe('approaching')
  })

  it('treats a bar of zero as reached by every score', () => {
    expect(scoreBand(0, 0)).toBe('reached')
  })
})
