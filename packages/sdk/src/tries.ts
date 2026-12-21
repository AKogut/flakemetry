import type { RecordedError, RecordedTest } from './recorder'

export interface FailedTry {
  error: RecordedError | null
  startedAt: Date
  durationMs: number
}

export const errorOfEachTry = <T>(errors: readonly T[], failedTries: number): (T | null)[] => {
  const known = Math.max(0, Math.min(errors.length, failedTries))
  const isOnePerTry = errors.length === known
  return Array.from({ length: known }, (_, index) => {
    if (isOnePerTry || index === 0) return errors[index]!
    return index === known - 1 ? errors.at(-1)! : null
  })
}

export const withFailedTries = (
  last: RecordedTest,
  failedTries: readonly FailedTry[],
  firstIndex: number,
): RecordedTest[] =>
  [...failedTries.map((each) => ({ ...last, ...each, status: 'fail' as const })), last].map(
    (test, position) => ({
      ...test,
      attempt: position + 1,
      retryOfIndex: position === 0 ? null : firstIndex,
    }),
  )
