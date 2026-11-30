import type { RcaOccurrence } from '@flakemetry/queries'

import { formatWhen } from '@/lib/format'

export interface ShownFailure {
  testIdentityId: string
  startedAt: Date
}

export interface RcaOccurrenceContext {
  writtenFor: RcaOccurrence
  shown: ShownFailure
  projectId: string
}

const orderOf = (writtenAt: Date, shownAt: Date): string => {
  if (writtenAt.getTime() < shownAt.getTime()) return 'an earlier'
  if (writtenAt.getTime() > shownAt.getTime()) return 'a later'
  return 'another'
}

export const occurrenceHref = (projectId: string, writtenFor: RcaOccurrence): string | null =>
  writtenFor.reachable
    ? `/projects/${projectId}/tests/${writtenFor.testIdentityId}?execution=${writtenFor.executionId}`
    : null

export const RcaOccurrenceNote = ({ writtenFor, shown, projectId }: RcaOccurrenceContext) => {
  const when = formatWhen(writtenFor.startedAt)
  const href = occurrenceHref(projectId, writtenFor)
  return (
    <p className="muted rca-occurrence" style={{ fontSize: '0.85rem', marginBottom: '0.75rem' }}>
      Written for {orderOf(writtenFor.startedAt, shown.startedAt)} failure with the same error, on{' '}
      {href ? <a href={href}>{when}</a> : when}
      {writtenFor.testIdentityId === shown.testIdentityId
        ? '.'
        : `, in another test: ${writtenFor.testTitle}.`}
    </p>
  )
}
