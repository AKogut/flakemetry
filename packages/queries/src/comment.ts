import type { RunSummaryTest } from '@flakemetry/contracts'
import { errorHeadline, isSameError } from '@flakemetry/core'

import { codeCell } from './markdown'

const LONGEST_COMMENT_ON_GITHUB = 65_536
const LONGEST_ERROR = 200

export interface CommentRow {
  short: string
  full: string
}

interface CommentParts {
  head: string[]
  rows: CommentRow[]
  foot?: string[]
}

type FailedTest = Pick<RunSummaryTest, 'status' | 'errorMessage' | 'firstErrorMessage'>

const clip = (text: string): string => {
  const characters = [...text]
  return characters.length <= LONGEST_ERROR
    ? text
    : `${characters.slice(0, LONGEST_ERROR - 1).join('')}…`
}

const headlineOf = (message: string | null): string | null => errorHeadline(message ?? '')

const errorsOf = ({ status, errorMessage, firstErrorMessage }: FailedTest): string[] => {
  const first = headlineOf(firstErrorMessage)
  const last = headlineOf(errorMessage)
  if (first === null) return last === null ? [] : [codeCell(clip(last))]
  if (status === 'flaky' || last === null) return [codeCell(clip(first))]
  if (isSameError(first, last)) return [codeCell(clip(last))]
  return [codeCell(clip(last)), `first try: ${codeCell(clip(first))}`]
}

export const withErrors = (test: FailedTest, label: string, cells: string): CommentRow => ({
  short: `| ${label} ${cells}`,
  full: `| ${[label, ...errorsOf(test)].join('<br>')} ${cells}`,
})

const noteOf = (left: number): string =>
  `**${left} more ${left === 1 ? 'test is' : 'tests are'} not listed**, because a comment on GitHub can hold ${LONGEST_COMMENT_ON_GITHUB.toLocaleString('en')} characters.`

const withErrorsThatFit = (rows: readonly CommentRow[], spare: number): string[] => {
  let room = spare
  return rows.map(({ short, full }) => {
    const extra = full.length - short.length
    if (extra > room) return short
    room -= extra
    return full
  })
}

export const fitComment = ({ head, rows, foot = [] }: CommentParts): string => {
  const names = rows.map(({ short }) => short)
  const spare = LONGEST_COMMENT_ON_GITHUB - [...head, ...names, ...foot].join('\n').length
  if (spare >= 0) return [...head, ...withErrorsThatFit(rows, spare), ...foot].join('\n')

  const around = [...head, '', noteOf(rows.length), ...foot].join('\n').length
  let room = LONGEST_COMMENT_ON_GITHUB - around
  const listed = names.filter((row) => {
    const length = row.length + 1
    if (length > room) return false
    room -= length
    return true
  })
  return [...head, ...listed, '', noteOf(rows.length - listed.length), ...foot].join('\n')
}
