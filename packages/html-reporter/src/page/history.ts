import type { Outcome, PastResult, ReportData, ReportTest } from '../data'
import { plural } from './format'

const count = (past: readonly PastResult[], outcome: Outcome): number =>
  past.filter((result) => result.outcome === outcome).length

export const changedOnCommit = ({ pastRuns, run }: ReportData, test: ReportTest): string | null => {
  const seen = new Map<string, Set<boolean>>()
  const note = (commit: string | undefined, outcome: Outcome): void => {
    if (!commit || outcome === 'skipped') return
    const results = seen.get(commit) ?? new Set()
    results.add(outcome === 'failed')
    if (outcome === 'flaky') results.add(true)
    seen.set(commit, results)
  }
  for (const result of test.past ?? []) note(pastRuns[result.run]?.commit, result.outcome)
  note(run.commit, test.outcome)
  return [...seen].find(([, results]) => results.size > 1)?.[0] ?? null
}

export const historyText = (data: ReportData, test: ReportTest): string[] => {
  const past = (test.past ?? []).filter(({ outcome }) => outcome !== 'skipped')
  const skipped = count(test.past ?? [], 'skipped')
  const notCounted = [
    { runs: test.unclearRuns, reason: 'this test is in more than one file' },
    {
      runs: test.sameNameRuns,
      reason: 'another test has the same name when private data is hidden',
    },
  ].flatMap(({ runs = [], reason }) =>
    runs.length > 0
      ? `${plural(runs.length, 'earlier run')} not counted: ${reason}, and nothing says which result is its own.`
      : [],
  )
  if (past.length === 0) {
    if (skipped > 0) {
      const runs = plural(skipped, 'earlier run')
      return [`Skipped in ${skipped === 1 ? 'the' : 'all'} ${runs}.`, ...notCounted]
    }
    if (notCounted.length > 0) return notCounted
    return data.pastRuns.length > 0
      ? [`Not in the ${plural(data.pastRuns.length, 'earlier run')} given to this report.`]
      : []
  }
  const failed = count(past, 'failed')
  const flaky = count(past, 'flaky')
  const runs = plural(past.length, 'earlier run')
  const lines: string[] = []
  if (failed + flaky === 0) {
    const isProblem = test.outcome === 'failed' || test.outcome === 'flaky'
    lines.push(
      isProblem
        ? `New: it passed in ${past.length === 1 ? 'the' : 'all'} ${runs}.`
        : `Passed in ${past.length === 1 ? 'the' : 'all'} ${runs}.`,
    )
  } else {
    const parts = [failed > 0 && `failed in ${failed}`, flaky > 0 && `was flaky in ${flaky}`]
    const text = parts.filter(Boolean).join(' and ')
    lines.push(`${text[0]!.toUpperCase()}${text.slice(1)} of ${runs}.`)
  }
  const { sameErrorBefore = 0, similarErrorBefore = 0 } = test
  const errorBefore = sameErrorBefore + similarErrorBefore
  if (errorBefore > 0) {
    const error = similarErrorBefore > 0 ? 'An error like this one' : 'The same error'
    lines.push(`${error} was there in ${plural(errorBefore, 'earlier run')}.`)
  } else if (test.outcome === 'failed' && failed + flaky > 0) {
    lines.push('This error is new for it.')
  }
  const commit = changedOnCommit(data, test)
  if (commit) lines.push(`It both passed and failed on commit ${commit.slice(0, 7)}.`)
  return [...lines, ...notCounted]
}

export const whyNoResult = ({ unclearRuns, sameNameRuns }: ReportTest, run: number): string => {
  if (unclearRuns?.includes(run)) return 'in more than one file'
  return sameNameRuns?.includes(run) ? 'two tests with this name' : 'not in this run'
}

export const isNewProblem = (test: ReportTest): boolean =>
  (test.outcome === 'failed' || test.outcome === 'flaky') &&
  (test.past ?? []).some(({ outcome }) => outcome === 'passed') &&
  (test.past ?? []).every(({ outcome }) => outcome === 'passed' || outcome === 'skipped')
