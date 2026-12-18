import { describe, expect, it } from 'vitest'

import { shownTarget } from '../channel-target'

const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefghij'

describe('shownTarget', () => {
  it('shows an owner or admin enough to tell channels apart', () => {
    expect(shownTarget(SLACK, true)).toBe('https://hooks.slack.…ghij')
    expect(shownTarget('qa@acme.com', true)).toBe('qa@acme.com')
  })

  it.each([
    [SLACK, 'hooks.slack.com/…'],
    ['https://a.io/h/k3y', 'a.io/…'],
    ['https://user:k3y@a.io/h?sig=k3y', 'a.io/…'],
    ['qa@acme.com', '…@acme.com'],
    ['k3y', '…'],
  ])('shows everybody else only where %s goes', (target, shown) => {
    expect(shownTarget(target, false)).toBe(shown)
  })
})
