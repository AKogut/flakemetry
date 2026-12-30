import { dirname } from 'node:path'

import { type LeftOut, type ResultFile, workerOf } from './read-results'

export interface PastFile {
  suite: string | undefined
  file: ResultFile
  besideReporterIn?: string
}

export interface PastRuns {
  runs: PastFile[][]
  undated: ResultFile[]
  leftOut: LeftOut[]
}

const SAME_RUN_MS = 12 * 60 * 60 * 1000

const startOf = ({ batch, junit }: ResultFile): number =>
  batch ? batch.run.startedAt.getTime() : Date.parse(junit?.startedAt ?? '')

const testsOf = ({ suite, file }: PastFile): Set<string> =>
  new Set(
    file.attempts.map((attempt) =>
      JSON.stringify([
        suite ?? null,
        attempt.filePath,
        attempt.suite,
        attempt.title,
        attempt.params ?? null,
      ]),
    ),
  )

const byStart = (files: readonly PastFile[]): { past: PastFile; startedAt: number }[] =>
  files
    .map((past) => ({ past, startedAt: startOf(past.file) }))
    .filter(({ startedAt }) => !Number.isNaN(startedAt))
    .sort((a, b) => a.startedAt - b.startedAt)

const runsOfReporters = (files: readonly PastFile[]): Map<PastFile, string> => {
  const keys = new Map<PastFile, string>()
  const open = new Map<string, { key: string; startedAt: number; shards: Set<number> }>()
  for (const { past, startedAt } of byStart(files)) {
    const { ciProvider, ciRunId, commitSha, shardIndex, shardTotal, variant } =
      past.file.batch!.resource
    const worker = workerOf(past.file)
    if (ciRunId || worker || !shardIndex) {
      keys.set(past, ciRunId ? `${ciProvider} ${ciRunId}` : (worker?.results ?? past.file.path))
      continue
    }
    const place = JSON.stringify([
      dirname(past.file.path),
      past.suite,
      commitSha,
      shardTotal,
      variant,
    ])
    let run = open.get(place)
    if (!run || startedAt - run.startedAt >= SAME_RUN_MS || run.shards.has(shardIndex)) {
      run = { key: past.file.path, startedAt, shards: new Set() }
    }
    run.shards.add(shardIndex)
    open.set(place, run)
    keys.set(past, run.key)
  }
  return keys
}

const foldersAbove = (path: string): string[] => {
  const folder = dirname(path)
  return folder === path ? [] : [folder, ...foldersAbove(folder)]
}

const runsByFolder = (runOf: ReadonlyMap<PastFile, string>): Map<string, Set<string>> => {
  const runs = new Map<string, Set<string>>()
  for (const [{ file }, key] of runOf) {
    for (const folder of foldersAbove(file.path)) {
      runs.set(folder, (runs.get(folder) ?? new Set()).add(key))
    }
  }
  return runs
}

const runsBesideReporters = (
  files: readonly PastFile[],
  runOf: ReadonlyMap<PastFile, string>,
): Map<PastFile, string> => {
  if (files.length === 0) return new Map()
  const runsIn = runsByFolder(runOf)
  const starts = new Map<string, number>()
  const reported = new Map<string, Set<string>>()
  for (const [past, key] of runOf) {
    starts.set(key, Math.min(starts.get(key) ?? Infinity, startOf(past.file)))
    const tests = reported.get(key) ?? new Set()
    for (const test of testsOf(past)) tests.add(test)
    reported.set(key, tests)
  }

  const found = new Map<PastFile, string>()
  const suites = new Map<string, { files: PastFile[]; tests: Set<string>; repeats: boolean }>()
  for (const past of files) {
    const { suite, file, besideReporterIn } = past
    const folder = foldersAbove(file.path).find((each) => runsIn.has(each))
    const [key, ...others] = folder === undefined ? [] : runsIn.get(folder)!
    if (key === undefined || others.length > 0) continue
    if (Math.abs(startOf(file) - starts.get(key)!) >= SAME_RUN_MS) continue
    const tests = [...testsOf(past)]
    if (besideReporterIn !== undefined && tests.some((test) => reported.get(key)!.has(test))) {
      continue
    }

    const id = JSON.stringify([key, suite ?? null])
    const known = suites.get(id) ?? { files: [], tests: new Set<string>(), repeats: false }
    for (const test of tests) {
      if (known.tests.has(test)) known.repeats = true
      known.tests.add(test)
    }
    known.files.push(past)
    suites.set(id, known)
    found.set(past, key)
  }
  for (const { files: repeated, repeats } of suites.values()) {
    if (repeats) for (const past of repeated) found.delete(past)
  }
  return found
}

interface TimedRun {
  key: string
  startedAt: number
  tests: Set<string>
}

const isSameRun = (run: TimedRun, startedAt: number, tests: ReadonlySet<string>): boolean =>
  startedAt - run.startedAt < SAME_RUN_MS && ![...tests].some((test) => run.tests.has(test))

const runsByTime = (files: readonly PastFile[]): Map<PastFile, string> => {
  const timed = byStart(files).map((each) => ({ ...each, tests: testsOf(each.past) }))
  const wholeFolders = new Map<string, TimedRun | null>()
  for (const { past, startedAt, tests } of timed) {
    for (const folder of foldersAbove(past.file.path)) {
      const run = wholeFolders.get(folder)
      if (run === null) continue
      if (run && !isSameRun(run, startedAt, tests)) {
        wholeFolders.set(folder, null)
        continue
      }
      const whole = run ?? { key: `folder ${folder}`, startedAt, tests: new Set() }
      for (const test of tests) whole.tests.add(test)
      wholeFolders.set(folder, whole)
    }
  }

  const keys = new Map<PastFile, string>()
  const open = new Map<string, TimedRun>()
  for (const { past, startedAt, tests } of timed) {
    const whole = foldersAbove(past.file.path)
      .filter((folder) => wholeFolders.get(folder))
      .at(-1)
    if (whole !== undefined) {
      keys.set(past, wholeFolders.get(whole)!.key)
      continue
    }
    const folder = dirname(past.file.path)
    let run = open.get(folder)
    if (!run || !isSameRun(run, startedAt, tests)) {
      run = { key: past.file.path, startedAt, tests: new Set() }
    }
    for (const test of tests) run.tests.add(test)
    open.set(folder, run)
    keys.set(past, run.key)
  }
  return keys
}

export const groupPastRuns = (files: readonly PastFile[]): PastRuns => {
  const runOf = runsOfReporters(files.filter(({ file }) => file.batch))
  const others = files.filter(({ file }) => !file.batch)
  for (const [past, key] of runsBesideReporters(others, runOf)) runOf.set(past, key)
  const alone = others.filter((past) => !runOf.has(past) && past.besideReporterIn === undefined)
  for (const [past, key] of runsByTime(alone)) runOf.set(past, key)

  const grouped: PastRuns = { runs: [], undated: [], leftOut: [] }
  const runs = new Map<string, PastFile[]>()
  for (const past of files) {
    const { file, besideReporterIn: input } = past
    const key = runOf.get(past)
    if (key !== undefined) runs.set(key, [...(runs.get(key) ?? []), past])
    else if (input !== undefined) grouped.leftOut.push({ input, file })
    else grouped.undated.push(file)
  }
  return { ...grouped, runs: [...runs.values()] }
}
