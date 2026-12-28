import type { ReportError, ReportTest, ReportTry } from '../data'
import { plural } from './format'

export const isSameError = (a?: ReportError, b?: ReportError): boolean =>
  a !== undefined && b !== undefined && a.headline === b.headline && a.message === b.message

const failedTries = ({ tries }: ReportTest): ReportTry[] =>
  tries.filter(({ outcome }) => outcome === 'failed')

export const verdictOf = (test: ReportTest): string => {
  const { outcome, tries } = test
  const failures = failedTries(test)
  const total = tries.length
  if (outcome === 'skipped') return 'Skipped'
  if (outcome === 'passed') return test.otherTriesUnknown ? 'Passed' : 'Passed on the first try'
  const differ = failures.some(({ error }) => !isSameError(error, failures[0]!.error))
  const errors =
    failures.length < 2
      ? ''
      : differ
        ? ', with different errors'
        : ', each time with the same error'
  if (outcome === 'flaky') {
    return failures.length === 0
      ? 'Passed, and the runner marked it flaky'
      : tries.at(-1)?.outcome === 'failed'
        ? 'Failed, and a later try of its file did not repeat it'
        : `Passed on try ${total} after ${plural(failures.length, 'failure')}${errors}`
  }
  if (total === 1) return test.otherTriesUnknown ? 'Failed' : 'Failed on its only try'
  return failures.length === total
    ? `Failed on all ${total} tries${errors}`
    : `Failed on ${failures.length} of ${total} tries${errors}`
}
