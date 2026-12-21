import type { TestStatus } from '@flakemetry/contracts'
import {
  errorOfEachTry,
  FAILED_TO_LOAD,
  type FailedTry,
  type FailureOutsideTests,
  failuresOutsideTests,
  OUTSIDE_THE_TESTS,
  type RecordedError,
  type RecordedTest,
  withFailedTries,
} from '@flakemetry/sdk'

export interface VitestTaskError {
  name?: string
  message?: string
  stack?: string
}

export interface VitestUnhandledError extends VitestTaskError {
  VITEST_TEST_PATH?: string
}

export interface VitestTry {
  state?: string
  duration?: number
  startTime?: number
  errors?: VitestTaskError[]
}

export interface VitestTaskResult extends VitestTry {
  retryCount?: number
  repeatCount?: number
  attempts?: VitestTry[]
}

export interface VitestTask {
  type?: string
  name: string
  mode?: string
  fails?: boolean
  result?: VitestTaskResult
  tasks?: VitestTask[]
}

export interface VitestFile extends VitestTask {
  filepath?: string
  projectName?: string
}

const recordedError = ({ name, message, stack }: VitestTaskError): RecordedError => ({
  type: name ?? null,
  message: message ?? 'test failed',
  stack: stack ?? null,
})

const estimatedTries = ({
  state,
  duration = 0,
  startTime,
  retryCount = 0,
  repeatCount = 0,
  errors = [],
}: VitestTaskResult): VitestTry[] => {
  const share = duration / (retryCount + repeatCount + 1)
  const failed = errorOfEachTry(errors, state === 'pass' ? retryCount : retryCount + 1)
  const tryAt = (position: number, length: number, rest: VitestTry): VitestTry => ({
    ...rest,
    duration: length,
    startTime: startTime == null ? undefined : startTime + position * share,
  })
  const failures = failed.map((error, position) =>
    tryAt(position, share, { state: 'fail', errors: error ? [error] : [] }),
  )
  const rest = duration - failures.length * share
  if (state === 'pass') return [...failures, tryAt(failures.length, rest, { state })]
  return failures
}

const triesOf = (result: VitestTaskResult): VitestTry[] =>
  result.attempts && result.attempts.length > 1 ? result.attempts : estimatedTries(result)

const timeOf = (
  tries: readonly VitestTry[],
  fallbackStart: Date,
): Pick<RecordedTest, 'startedAt' | 'durationMs'> => {
  const start = tries[0]?.startTime
  const durationMs = tries.reduce((total, { duration }) => total + (duration ?? 0), 0)
  return {
    startedAt: start != null ? new Date(start) : fallbackStart,
    durationMs: Math.max(0, Math.round(durationMs)),
  }
}

const errorOf = ({ errors }: VitestTry): RecordedError | null =>
  errors?.[0] ? recordedError(errors[0]) : null

interface Outcome extends FailedTry {
  status: TestStatus
}

const outcomesOf = ({ result = {}, fails }: VitestTask, fallbackStart: Date): Outcome[] => {
  const { state, retryCount = 0 } = result
  if (state !== 'pass' && state !== 'fail') {
    return [{ status: 'skip', ...timeOf([result], fallbackStart), error: null }]
  }
  const failureOf = (each: VitestTry): Outcome => {
    return { status: 'fail', ...timeOf([each], fallbackStart), error: errorOf(each) }
  }
  const tries = triesOf(result)
  const failures = tries.filter((each) => each.state === 'fail').map(failureOf)
  if (state === 'fail') return failures.length > 0 ? failures : [failureOf(result)]
  const isRescued = failures.length > 0 || (retryCount > 0 && !fails)
  const passes = tries.filter((each) => each.state === 'pass')
  const status: TestStatus = isRescued ? 'flaky' : 'pass'
  return [...failures, { status, ...timeOf(passes, fallbackStart), error: null }]
}

const relativize = (rootDir: string, filePath: string): string => {
  if (rootDir && filePath.startsWith(rootDir)) {
    return filePath.slice(rootDir.length).replace(/^[/\\]+/, '')
  }
  return filePath
}

export const mapVitestFiles = (
  files: readonly VitestFile[],
  rootDir: string,
  fallbackStart: Date,
  severalProjects = false,
): RecordedTest[] => {
  const out: RecordedTest[] = []
  const outside: FailureOutsideTests[] = []

  const noteErrorOf = (
    { result, tasks }: VitestTask,
    suite: string[],
    filePath: string,
    variant: string | undefined,
  ): void => {
    const [error] = result?.errors ?? []
    if (result?.state !== 'fail' || !error) return
    outside.push({
      filePath,
      suite: suite.join(' > '),
      title: tasks?.length ? OUTSIDE_THE_TESTS : FAILED_TO_LOAD,
      variant,
      startedAt: result.startTime != null ? new Date(result.startTime) : fallbackStart,
      error: recordedError(error),
    })
  }

  const walk = (
    tasks: readonly VitestTask[],
    suite: string[],
    filePath: string,
    variant: string | undefined,
  ): void => {
    for (const task of tasks) {
      if (task.type === 'suite') {
        const path = task.name ? [...suite, task.name] : suite
        walk(task.tasks ?? [], path, filePath, variant)
        noteErrorOf(task, path, filePath, variant)
        continue
      }
      const outcomes = outcomesOf(task, fallbackStart)
      const last = outcomes.pop()!
      const test = { filePath, suite: suite.join(' > '), title: task.name, variant, ...last }
      out.push(...withFailedTries(test, outcomes, out.length))
    }
  }

  for (const file of files) {
    const variant = severalProjects && file.projectName ? file.projectName : undefined
    const filePath = relativize(rootDir, file.filepath ?? '')
    walk(file.tasks ?? [], [], filePath, variant)
    noteErrorOf(file, [], filePath, variant)
  }
  return [...out, ...failuresOutsideTests(outside)]
}

export const mapUnhandledErrors = (
  errors: readonly VitestUnhandledError[],
  rootDir: string,
  startedAt: Date,
): RecordedTest[] =>
  failuresOutsideTests(
    errors.map((error) => ({
      filePath: relativize(rootDir, error.VITEST_TEST_PATH ?? '') || 'unknown',
      title: OUTSIDE_THE_TESTS,
      startedAt,
      error: recordedError(error),
    })),
  )
