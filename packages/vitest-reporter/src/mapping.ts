import type { TestStatus } from '@flakemetry/contracts'
import {
  FAILED_TO_LOAD,
  type FailureOutsideTests,
  failuresOutsideTests,
  OUTSIDE_THE_TESTS,
  type RecordedError,
  type RecordedTest,
} from '@flakemetry/sdk'

export interface VitestTaskError {
  name?: string
  message?: string
  stack?: string
}

export interface VitestUnhandledError extends VitestTaskError {
  VITEST_TEST_PATH?: string
}

export interface VitestTaskResult {
  state?: string
  duration?: number
  startTime?: number
  retryCount?: number
  errors?: VitestTaskError[]
}

export interface VitestTask {
  type?: string
  name: string
  mode?: string
  result?: VitestTaskResult
  tasks?: VitestTask[]
}

export interface VitestFile extends VitestTask {
  filepath?: string
  projectName?: string
}

const statusFromState = (state: string | undefined, retryCount: number): TestStatus => {
  if (state === 'skip' || state === 'todo') return 'skip'
  if (state === 'fail') return 'fail'
  if (state === 'pass') return retryCount > 0 ? 'flaky' : 'pass'
  return 'skip'
}

const recordedError = ({ name, message, stack }: VitestTaskError): RecordedError => ({
  type: name ?? null,
  message: message ?? 'test failed',
  stack: stack ?? null,
})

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
      const result = task.result ?? {}
      const retryCount = result.retryCount ?? 0
      const status = statusFromState(result.state, retryCount)
      const firstError = result.errors?.[0]
      out.push({
        filePath,
        suite: suite.join(' > '),
        title: task.name,
        variant,
        status,
        attempt: 1,
        retryOfIndex: null,
        startedAt: result.startTime != null ? new Date(result.startTime) : fallbackStart,
        durationMs: Math.max(0, Math.round(result.duration ?? 0)),
        error: status === 'fail' && firstError ? recordedError(firstError) : null,
      })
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
