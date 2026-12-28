import { basename, dirname, relative, resolve } from 'node:path'

import { runEndOf } from '@flakemetry/contracts'
import {
  DEFAULT_REPORT_FOLDER,
  linksFromEnv,
  pathFrom,
  type RunSource,
  type SourceTry,
  sourceTryOf,
  summaryText,
  writeReport,
} from '@flakemetry/html-reporter'
import { reasonOf, resultsRootDir } from '@flakemetry/sdk'

import { createArtifactFinder } from '../artifact-reader'
import {
  countsRetriedFailures,
  groupTries,
  readSuiteFiles,
  type ResultFile,
  workerOf,
} from '../read-results'
import type { CommandModule } from '../registry'
import { collect, parseSuite, suiteInputs } from '../suite-inputs'

export interface ReportOptions {
  output?: string
  title?: string
  artifacts?: boolean
}

export interface ReportParams extends ReportOptions {
  files?: readonly string[]
  suites?: readonly string[]
  history?: readonly string[]
  cwd: string
  env: Record<string, string | undefined>
}

export interface ReportResult {
  exitCode: number
  stdout: string
  stderr: string
}

const SAME_RUN_MS = 12 * 60 * 60 * 1000

const sourceOf = (file: ResultFile): SourceTry => {
  const { batch, contents, junit, attempts, path } = file
  if (batch) {
    return {
      ...sourceTryOf(batch, resultsRootDir(path, contents)),
      didNotPass: file.didNotPass && !countsRetriedFailures(file),
    }
  }
  const started = Date.parse(junit?.startedAt ?? '')
  const startedAt = Number.isNaN(started) ? null : new Date(started)
  return {
    executions: attempts.map((attempt) => ({ ...attempt, startedAt: null })),
    startedAt,
    finishedAt: junit && startedAt ? runEndOf(junit, startedAt) : null,
  }
}

const sourcesOf = (files: readonly ResultFile[], name?: string): RunSource[] =>
  groupTries(files).map((tries) => ({
    ...(name === undefined ? {} : { name }),
    tries: tries.map(sourceOf),
  }))

const identitiesOf = ({ attempts }: ResultFile): string[] =>
  attempts.map(({ filePath, suite, title, params }) =>
    JSON.stringify([filePath, suite, title, params ?? null]),
  )

const junitRunKeys = (files: readonly ResultFile[]): Map<ResultFile, string> => {
  const keys = new Map<ResultFile, string>()
  const open = new Map<string, { key: string; startedAt: number; tests: Set<string> }>()
  const timed = files
    .map((file) => ({ file, startedAt: Date.parse(file.junit?.startedAt ?? '') }))
    .filter(({ startedAt }) => !Number.isNaN(startedAt))
    .sort((a, b) => a.startedAt - b.startedAt)
  for (const { file, startedAt } of timed) {
    const folder = dirname(file.path)
    const tests = identitiesOf(file)
    let run = open.get(folder)
    const isSameRun =
      run && startedAt - run.startedAt < SAME_RUN_MS && !tests.some((test) => run?.tests.has(test))
    if (!run || !isSameRun) run = { key: file.path, startedAt, tests: new Set() }
    for (const test of tests) run.tests.add(test)
    open.set(folder, run)
    keys.set(file, run.key)
  }
  return keys
}

const pastRunOf = (file: ResultFile): string => {
  const { ciProvider, ciRunId } = file.batch?.resource ?? {}
  if (ciRunId) return `${ciProvider} ${ciRunId}`
  const worker = workerOf(file)
  if (!worker) return file.path
  return `${dirname(file.path)} ${basename(worker[1]!).replace(/-\d+-\d+$/, '')}`
}

const historyInputs = (
  values: readonly string[],
  suites: ReadonlySet<string | undefined>,
): Map<string | undefined, string[]> => {
  const inputs = new Map<string | undefined, string[]>()
  for (const value of values) {
    const named = parseSuite(value)
    const isNamed = named !== null && suites.has(named.name)
    const name = isNamed ? named.name : undefined
    inputs.set(name, [...(inputs.get(name) ?? []), isNamed ? named.path : value])
  }
  return inputs
}

const readPastRuns = (
  inputs: ReadonlyMap<string | undefined, readonly string[]>,
  cwd: string,
  notices: string[],
): RunSource[][] => {
  const runs = new Map<string, Map<string | undefined, ResultFile[]>>()
  const undated: string[] = []
  for (const [name, paths] of inputs) {
    const files = [...readSuiteFiles(paths, cwd, notices).read.values()]
    const junitRuns = junitRunKeys(files.filter(({ batch }) => !batch))
    for (const file of files) {
      const key = file.batch ? pastRunOf(file) : junitRuns.get(file)
      if (key === undefined) {
        undated.push(relative(cwd, file.path))
        continue
      }
      const run = runs.get(key) ?? new Map<string | undefined, ResultFile[]>()
      run.set(name, [...(run.get(name) ?? []), file])
      runs.set(key, run)
    }
  }
  if (undated.length > 0) {
    notices.push(
      `left out of the history, because it does not say when it ran: ${undated.join(', ')}`,
    )
  }
  return [...runs.values()].map((run) =>
    [...run].flatMap(([name, files]) => sourcesOf(files, name)),
  )
}

const refused = (message: string, notices: readonly string[] = []): ReportResult => ({
  exitCode: 1,
  stdout: '',
  stderr: [...notices, message].map((line) => `flakemetry: ${line}\n`).join(''),
})

export const runReport = (params: ReportParams): ReportResult => {
  const { files = [], suites = [], history = [], cwd, env } = params
  const inputs = suiteInputs(files, suites)
  if (typeof inputs === 'string') return refused(inputs)

  const notices: string[] = []
  let missingInputs = 0
  const sources = inputs.flatMap(({ name, paths }) => {
    const { read, unreadable, emptyInputs } = readSuiteFiles(paths, cwd, notices)
    missingInputs += unreadable.size + emptyInputs
    return sourcesOf([...read.values()], suites.length > 0 ? name : undefined)
  })
  if (sources.length === 0) return refused('no report was written, there are no results', notices)

  const historyNotices: string[] = []
  const pastRuns = readPastRuns(
    historyInputs(history, new Set(sources.map(({ name }) => name))),
    cwd,
    historyNotices,
  )
  const every = [...notices, ...historyNotices]
  try {
    const { file, data } = writeReport(sources, {
      outputDir: resolve(cwd, params.output ?? DEFAULT_REPORT_FOLDER),
      title: params.title,
      artifacts: params.artifacts,
      checkArtifact: createArtifactFinder(cwd),
      history: pastRuns,
      links: linksFromEnv(env),
      notices: every,
      missingInputs,
    })
    return {
      exitCode: 0,
      stdout: `flakemetry: ${summaryText(data)}. Report: ${pathFrom(cwd, file)}\n`,
      stderr: every.map((notice) => `flakemetry: ${notice}\n`).join(''),
    }
  } catch (error) {
    return refused(`the report was not written (${reasonOf(error)})`, every)
  }
}

export const reportCommand: CommandModule = {
  name: 'report',
  description: 'Write an interactive HTML report of one run, with no server',
  register: (program, context) => {
    program
      .command('report')
      .description('Read the result files of one run and write an HTML report that opens anywhere')
      .argument('[files...]', 'reporter output, JUnit XML or xcresulttool JSON')
      .option('--suite <name=path>', 'a suite and its file, folder or glob', collect, [])
      .option(
        '--history <path>',
        'results of earlier runs: [name=]file, folder or glob',
        collect,
        [],
      )
      .option('--output <folder>', 'where to write the report', DEFAULT_REPORT_FOLDER)
      .option('--title <text>', 'what ran, for example "Nightly regression"')
      .option('--no-artifacts', 'leave out screenshots, videos and traces')
      .action(
        (files: string[], options: ReportOptions & { suite: string[]; history: string[] }) => {
          const { suite: suites, ...rest } = options
          const { cwd, env } = context
          const result = runReport({ ...rest, files, suites, cwd, env })

          if (result.stdout) process.stdout.write(result.stdout)
          if (result.stderr) process.stderr.write(result.stderr)
          if (result.exitCode !== 0) process.exitCode = result.exitCode
        },
      )
  },
}
