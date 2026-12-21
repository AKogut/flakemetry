import type { ChannelWithState } from '@flakemetry/queries'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ChannelState } from '../channel-state'

const YEAR = new Date().getUTCFullYear()
const REASON = 'the server answered 404'

const textOf = (state: Partial<ChannelWithState>, canEdit = true): string => {
  const channel: ChannelWithState = {
    id: 'c1',
    kind: 'slack',
    target: 'https://hooks.example.test/x',
    secret: null,
    events: [],
    source: 'dashboard',
    lastDeliveredAt: null,
    lastAttemptAt: null,
    lastFailure: null,
    testRequestedAt: null,
    test: null,
    ...state,
  }
  return renderToStaticMarkup(<ChannelState channel={channel} canEdit={canEdit} />)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const at = (day: number) => new Date(Date.UTC(YEAR, 11, day, 10, 31, 5))

describe('ChannelState', () => {
  it('tells a channel that was never used from one that works', () => {
    expect(textOf({})).toBe('Nothing sent yet')
    expect(textOf({ lastAttemptAt: at(20), lastDeliveredAt: at(20) })).toBe(
      'Delivered Dec 20, 10:31:05',
    )
  })

  it('says when a failing channel last worked, and why it fails to those who can fix it', () => {
    const failing = { lastAttemptAt: at(20), lastDeliveredAt: at(3), lastFailure: REASON }

    expect(textOf(failing)).toBe(`Failed Dec 20, 10:31:05 ${REASON} Last delivered Dec 3, 10:31:05`)
    expect(textOf(failing, false)).toBe('Failed Dec 20, 10:31:05 Last delivered Dec 3, 10:31:05')
    expect(textOf({ ...failing, lastDeliveredAt: null }, false)).toBe(
      'Failed Dec 20, 10:31:05 Never delivered',
    )
  })

  it('shows a test that is on its way, and one that was lost', () => {
    const asked = { lastAttemptAt: at(3), lastDeliveredAt: at(3), testRequestedAt: at(20) }

    expect(textOf({ ...asked, test: 'waiting' })).toBe('Sending a test…')
    expect(textOf({ ...asked, test: 'not picked up' })).toMatch(
      /^Delivered Dec 3, .* No worker took the test of Dec 20, 10:31:05\./,
    )
    expect(textOf({ ...asked, test: 'no result' })).toMatch(
      /^Delivered Dec 3, .* The worker took the test of Dec 20, 10:31:05 and did not say/,
    )
  })

  it('leaves the tests to those who can send one', () => {
    for (const test of ['waiting', 'not picked up', 'no result'] as const) {
      expect(textOf({ testRequestedAt: at(20), test }, false)).toBe('Nothing sent yet')
    }
  })
})
