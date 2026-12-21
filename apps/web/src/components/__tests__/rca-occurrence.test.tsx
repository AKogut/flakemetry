import type { RcaOccurrence, RetainedOccurrence } from '@flakemetry/queries'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { occurrenceHref, RcaOccurrenceNote } from '../rca-occurrence'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const TEST = '22222222-2222-4222-8222-222222222222'
const OTHER_TEST = '33333333-3333-4333-8333-333333333333'
const FIRST = '44444444-4444-4444-8444-444444444444'

const writtenFor = (over: Partial<RetainedOccurrence> = {}): RetainedOccurrence => ({
  retained: true,
  executionId: FIRST,
  testIdentityId: TEST,
  testTitle: 'adds an item to the cart',
  startedAt: new Date('2026-11-03T14:30:00Z'),
  reachable: true,
  ...over,
})

const shown = { testIdentityId: TEST, startedAt: new Date('2026-11-20T09:00:00Z') }

const note = (occurrence: RcaOccurrence, shownFailure = shown, testParams?: string): string =>
  renderToStaticMarkup(
    <RcaOccurrenceNote
      writtenFor={occurrence}
      testParams={testParams}
      shown={shownFailure}
      projectId={PROJECT}
    />,
  )

const link = (testIdentityId: string): string =>
  `<a href="/projects/${PROJECT}/tests/${testIdentityId}?execution=${FIRST}">Nov 3, 14:30</a>`

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-21T00:00:00Z') })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('RcaOccurrenceNote', () => {
  it('says the analysis was written for an earlier failure, with its date and a link', () => {
    expect(note(writtenFor())).toContain(
      `>Written for an earlier failure with the same error, on ${link(TEST)}.</p>`,
    )
  })

  it('gives the date without a link when that failure cannot be opened', () => {
    const markup = note(writtenFor({ reachable: false }))

    expect(markup).toContain(
      '>Written for an earlier failure with the same error, on Nov 3, 14:30.</p>',
    )
    expect(markup).not.toContain('<a ')
    expect(occurrenceHref(PROJECT, writtenFor({ reachable: false }))).toBeNull()
  })

  it('names the test when the analysis was written for another one', () => {
    const markup = note(writtenFor({ testIdentityId: OTHER_TEST, testTitle: 'logs in' }))

    expect(markup).toContain(
      `>Written for an earlier failure with the same error, on ${link(OTHER_TEST)}, in another test: logs in.</p>`,
    )
  })

  it('gives the parameters of that other test, which may share its title', () => {
    const markup = note(
      writtenFor({ testIdentityId: OTHER_TEST, testTitle: 'logs in' }),
      shown,
      'firefox',
    )

    expect(markup).toContain('in another test: logs in · firefox.</p>')
  })

  it('says the failure it was written for is no longer retained, with its date and no link', () => {
    const pruned: RcaOccurrence = { retained: false, startedAt: new Date('2026-11-03T14:30:00Z') }
    const markup = note(pruned)

    expect(markup).toContain(
      '>Written for an earlier failure with the same error, on Nov 3, 14:30. That failure is no longer retained.</p>',
    )
    expect(markup).not.toContain('<a ')
    expect(occurrenceHref(PROJECT, pruned)).toBeNull()
  })

  it('says only that the failure is gone when the report never recorded its date', () => {
    const markup = note({ retained: false, startedAt: null })

    expect(markup).toContain(
      '>Written for a failure with the same error that is no longer retained.</p>',
    )
    expect(markup).not.toContain('earlier')
  })

  it('does not call a later failure an earlier one', () => {
    const markup = note(writtenFor(), { ...shown, startedAt: new Date('2026-11-01T08:00:00Z') })

    expect(markup).toContain(
      `>Written for a later failure with the same error, on ${link(TEST)}.</p>`,
    )
  })
})
