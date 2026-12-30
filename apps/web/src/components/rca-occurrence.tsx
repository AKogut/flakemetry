import type { PrunedOccurrence, RcaOccurrence } from '@flakemetry/queries'

import { formatWhen } from '@/lib/format'

import { AppLink } from './app-link'

export interface ShownFailure {
  testIdentityId: string
  startedAt: Date
}

export interface RcaOccurrenceContext {
  writtenFor: RcaOccurrence
  testParams?: string
  shown: ShownFailure
  projectId: string
}

const orderOf = (writtenAt: Date, shownAt: Date): string => {
  if (writtenAt.getTime() < shownAt.getTime()) return 'an earlier'
  if (writtenAt.getTime() > shownAt.getTime()) return 'a later'
  return 'another'
}

export const occurrenceHref = (projectId: string, writtenFor: RcaOccurrence): string | null =>
  writtenFor.retained && writtenFor.reachable
    ? `/projects/${projectId}/tests/${writtenFor.testIdentityId}?execution=${writtenFor.executionId}`
    : null

const prunedNote = (writtenFor: PrunedOccurrence, shown: ShownFailure): string =>
  writtenFor.startedAt
    ? `Written for ${orderOf(writtenFor.startedAt, shown.startedAt)} failure with the same error, on ${formatWhen(writtenFor.startedAt)}. That failure is no longer retained.`
    : 'Written for a failure with the same error that is no longer retained.'

const NOTE_STYLE = { fontSize: '0.85rem', marginBottom: '0.75rem' }

export const RcaOccurrenceNote = ({
  writtenFor,
  testParams,
  shown,
  projectId,
}: RcaOccurrenceContext) => {
  if (!writtenFor.retained) {
    return (
      <p className="muted rca-occurrence" style={NOTE_STYLE}>
        {prunedNote(writtenFor, shown)}
      </p>
    )
  }

  const lead = `Written for ${orderOf(writtenFor.startedAt, shown.startedAt)} failure with the same error, on `
  const when = formatWhen(writtenFor.startedAt)
  const rest =
    writtenFor.testIdentityId === shown.testIdentityId
      ? '.'
      : `, in another test: ${[writtenFor.testTitle, testParams].filter(Boolean).join(' · ')}.`
  const href = occurrenceHref(projectId, writtenFor)
  return (
    <p className="muted rca-occurrence" style={NOTE_STYLE}>
      {href ? (
        <>
          {lead}
          <AppLink href={href}>{when}</AppLink>
          {rest}
        </>
      ) : (
        `${lead}${when}${rest}`
      )}
    </p>
  )
}
