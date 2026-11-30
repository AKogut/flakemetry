import type { RcaOccurrence } from '@flakemetry/queries'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { occurrenceHref, RcaOccurrenceNote } from '../rca-occurrence'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const TEST = '22222222-2222-4222-8222-222222222222'
const OTHER_TEST = '33333333-3333-4333-8333-333333333333'
const FIRST = '44444444-4444-4444-8444-444444444444'

const writtenFor = (over: Partial<RcaOccurrence> = {}): RcaOccurrence => ({
  executionId: FIRST,
  testIdentityId: TEST,
  testTitle: 'adds an item to the cart',
  startedAt: new Date('2026-11-03T14:30:00Z'),
  reachable: true,
  ...over,
})

const shown = { testIdentityId: TEST, startedAt: new Date('2026-11-20T09:00:00Z') }

const note = (occurrence: RcaOccurrence, shownFailure = shown): string =>
  renderToStaticMarkup(
    <RcaOccurrenceNote writtenFor={occurrence} shown={shownFailure} projectId={PROJECT} />,
  )

const text = (markup: string): string => markup.replace(/<[^>]+>/g, '')

describe('RcaOccurrenceNote', () => {
  it('says the analysis was written for an earlier failure, with its date and a link', () => {
    const markup = note(writtenFor())

    expect(text(markup)).toBe(
      'Written for an earlier failure with the same error, on Nov 3, 14:30.',
    )
    expect(markup).toContain(
      `<a href="/projects/${PROJECT}/tests/${TEST}?execution=${FIRST}">Nov 3, 14:30</a>`,
    )
  })

  it('gives the date without a link when that failure cannot be opened', () => {
    const markup = note(writtenFor({ reachable: false }))

    expect(text(markup)).toBe(
      'Written for an earlier failure with the same error, on Nov 3, 14:30.',
    )
    expect(markup).not.toContain('<a ')
    expect(occurrenceHref(PROJECT, writtenFor({ reachable: false }))).toBeNull()
  })

  it('names the test when the analysis was written for another one', () => {
    const markup = note(writtenFor({ testIdentityId: OTHER_TEST, testTitle: 'logs in' }))

    expect(text(markup)).toBe(
      'Written for an earlier failure with the same error, on Nov 3, 14:30, in another test: logs in.',
    )
    expect(markup).toContain(`href="/projects/${PROJECT}/tests/${OTHER_TEST}?execution=${FIRST}"`)
  })

  it('does not call a later failure an earlier one', () => {
    const markup = note(writtenFor(), { ...shown, startedAt: new Date('2026-11-01T08:00:00Z') })

    expect(text(markup)).toBe('Written for a later failure with the same error, on Nov 3, 14:30.')
  })
})
