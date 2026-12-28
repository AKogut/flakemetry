import { basename, dirname } from 'node:path'

import { type ResultFile, workerOf } from './read-results'

export interface PastFile {
  suite: string | undefined
  file: ResultFile
}

export interface PastRuns {
  runs: PastFile[][]
  undated: ResultFile[]
}

const SAME_RUN_MS = 12 * 60 * 60 * 1000

const startOf = ({ batch, junit }: ResultFile): number =>
  batch ? batch.run.startedAt.getTime() : Date.parse(junit?.startedAt ?? '')

const testsOf = ({ attempts }: ResultFile): Set<string> =>
  new Set(
    attempts.map(({ filePath, suite, title, params }) =>
      JSON.stringify([filePath, suite, title, params ?? null]),
    ),
  )

const reporterRunOf = (file: ResultFile): string => {
  const { ciProvider, ciRunId } = file.batch?.resource ?? {}
  if (ciRunId) return `${ciProvider} ${ciRunId}`
  const worker = workerOf(file)
  if (!worker) return file.path
  return `${dirname(file.path)} ${basename(worker[1]!).replace(/-\d+-\d+$/, '')}`
}

const foldersAbove = (path: string): string[] => {
  const folder = dirname(path)
  return folder === path ? [] : [folder, ...foldersAbove(folder)]
}

const runsByFolder = (files: readonly ResultFile[]): Map<string, Set<string>> => {
  const runs = new Map<string, Set<string>>()
  for (const file of files) {
    const key = reporterRunOf(file)
    for (const folder of foldersAbove(file.path)) {
      runs.set(folder, (runs.get(folder) ?? new Set()).add(key))
    }
  }
  return runs
}

const runsBesideReporters = (files: readonly PastFile[]): Map<ResultFile, string> => {
  const reporterFiles = files.filter(({ file }) => file.batch).map(({ file }) => file)
  const runsIn = runsByFolder(reporterFiles)
  const starts = new Map<string, number>()
  for (const file of reporterFiles) {
    const key = reporterRunOf(file)
    starts.set(key, Math.min(starts.get(key) ?? Infinity, startOf(file)))
  }

  const found = new Map<ResultFile, string>()
  const suites = new Map<string, { files: ResultFile[]; tests: Set<string>; repeats: boolean }>()
  for (const { suite, file } of files) {
    if (file.batch) continue
    const folder = foldersAbove(file.path).find((each) => runsIn.has(each))
    const [key, ...others] = folder === undefined ? [] : runsIn.get(folder)!
    if (key === undefined || others.length > 0) continue
    if (Math.abs(startOf(file) - starts.get(key)!) >= SAME_RUN_MS) continue

    const id = JSON.stringify([key, suite ?? null])
    const known = suites.get(id) ?? { files: [], tests: new Set<string>(), repeats: false }
    for (const test of testsOf(file)) {
      if (known.tests.has(test)) known.repeats = true
      known.tests.add(test)
    }
    known.files.push(file)
    suites.set(id, known)
    found.set(file, key)
  }
  for (const { files: repeated, repeats } of suites.values()) {
    if (repeats) for (const file of repeated) found.delete(file)
  }
  return found
}

const runsByTime = (files: readonly ResultFile[]): Map<ResultFile, string> => {
  const keys = new Map<ResultFile, string>()
  const open = new Map<string, { key: string; startedAt: number; tests: Set<string> }>()
  const timed = files
    .map((file) => ({ file, startedAt: startOf(file) }))
    .filter(({ startedAt }) => !Number.isNaN(startedAt))
    .sort((a, b) => a.startedAt - b.startedAt)
  for (const { file, startedAt } of timed) {
    const folder = dirname(file.path)
    const tests = testsOf(file)
    let run = open.get(folder)
    const isSameRun =
      run &&
      startedAt - run.startedAt < SAME_RUN_MS &&
      ![...tests].some((test) => run?.tests.has(test))
    if (!run || !isSameRun) run = { key: file.path, startedAt, tests: new Set() }
    for (const test of tests) run.tests.add(test)
    open.set(folder, run)
    keys.set(file, run.key)
  }
  return keys
}

export const groupPastRuns = (files: readonly PastFile[]): PastRuns => {
  const beside = runsBesideReporters(files)
  const suites = new Map<string | undefined, ResultFile[]>()
  for (const { suite, file } of files) {
    if (file.batch || beside.has(file)) continue
    suites.set(suite, [...(suites.get(suite) ?? []), file])
  }
  const alone = new Map([...suites.values()].flatMap((each) => [...runsByTime(each)]))

  const runs = new Map<string, PastFile[]>()
  const undated: ResultFile[] = []
  for (const past of files) {
    const { file } = past
    const key = file.batch ? reporterRunOf(file) : (beside.get(file) ?? alone.get(file))
    if (key === undefined) undated.push(file)
    else runs.set(key, [...(runs.get(key) ?? []), past])
  }
  return { runs: [...runs.values()], undated }
}
