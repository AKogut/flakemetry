import { relative, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { runEndOf } from '@flakemetry/contracts'
import {
  DEFAULT_REPORT_FOLDER,
  linksFromEnv,
  pathFrom,
  type ReportData,
  type RunSource,
  type SourceTry,
  sourceTryOf,
  summaryText,
  writeReport,
} from '@flakemetry/html-reporter'
import { reasonOf, resultsRootDir } from '@flakemetry/sdk'

import { createArtifactFinder, OUTSIDE_WORKSPACE } from '../artifact-reader'
import { groupPastRuns, type PastFile } from '../past-runs'
import { printable } from '../printable'
import {
  countsRetriedFailures,
  groupTries,
  leftOutNotices,
  readSuiteFiles,
  type ResultFile,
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

const isCopyOf = (own: ResultFile, file: ResultFile): boolean => {
  if (own.path === file.path) return true
  if (own.batch && file.batch) {
    return (
      own.batch.idempotencyKey === file.batch.idempotencyKey &&
      own.batch.run.startedAt.getTime() === file.batch.run.startedAt.getTime()
    )
  }
  if (!own.junit?.startedAt || own.junit.startedAt !== file.junit?.startedAt) return false
  return isDeepStrictEqual(own.junit, file.junit)
}

const readPastRuns = (
  inputs: ReadonlyMap<string | undefined, readonly string[]>,
  currentFiles: readonly ResultFile[],
  cwd: string,
  notices: string[],
): RunSource[][] => {
  const knownPaths = new Set(
    currentFiles.flatMap(({ attempts }) =>
      attempts.map(({ filePath }) => filePath.replaceAll('\\', '/')),
    ),
  )
  const files = [...inputs].flatMap(([suite, paths]): PastFile[] => {
    const { read, leftOut } = readSuiteFiles(paths, cwd, notices, knownPaths)
    return [
      ...[...read.values()].map((file) => ({ suite, file })),
      ...leftOut
        .filter(({ file }) => !read.has(file.path))
        .map(({ input, file }) => ({ suite, file, besideReporterIn: input })),
    ]
  })
  const { runs, undated, leftOut } = groupPastRuns(
    files.filter(({ file }) => !currentFiles.some((own) => isCopyOf(own, file))),
  )
  notices.push(...leftOutNotices(leftOut, cwd))
  if (undated.length > 0) {
    const names = undated.map((file) => relative(cwd, file.path)).join(', ')
    notices.push(`left out of the history, because it does not say when it ran: ${names}`)
  }
  return runs.map((run) =>
    [...new Set(run.map(({ suite }) => suite))].flatMap((suite) =>
      sourcesOf(
        run.filter((past) => past.suite === suite).map(({ file }) => file),
        suite,
      ),
    ),
  )
}

const outsideWorkspace = ({ tests }: ReportData): string[] => {
  const count = tests
    .flatMap(({ tries }) => tries)
    .flatMap(({ artifacts = [] }) => artifacts)
    .filter(({ missing }) => missing === OUTSIDE_WORKSPACE).length
  if (count === 0) return []
  const [files, are] = count === 1 ? ['file', 'it is'] : ['files', 'they are']
  return [`${count} attached ${files} not copied, because ${are} outside the workspace`]
}

const refused = (message: string, notices: readonly string[] = []): ReportResult => ({
  exitCode: 1,
  stdout: '',
  stderr: [...notices, message].map((line) => `flakemetry: ${printable(line)}\n`).join(''),
})

export const runReport = (params: ReportParams): ReportResult => {
  const { files = [], suites = [], history = [], cwd, env } = params
  const inputs = suiteInputs(files, suites)
  if (typeof inputs === 'string') return refused(inputs)

  const notices: string[] = []
  const currentFiles: ResultFile[] = []
  let missingInputs = 0
  const sources = inputs.flatMap(({ name, paths }) => {
    const { read, leftOut, unreadable, emptyInputs } = readSuiteFiles(paths, cwd, notices)
    notices.push(...leftOutNotices(leftOut, cwd))
    currentFiles.push(...read.values(), ...leftOut.map(({ file }) => file))
    missingInputs += unreadable.size + emptyInputs
    return sourcesOf([...read.values()], suites.length > 0 ? name : undefined)
  })
  if (sources.length === 0) return refused('no report was written, there are no results', notices)

  const historyNotices: string[] = []
  const pastRuns = readPastRuns(
    historyInputs(history, new Set(sources.map(({ name }) => name))),
    currentFiles,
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
      stderr: [...every, ...outsideWorkspace(data)]
        .map((notice) => `flakemetry: ${printable(notice)}\n`)
        .join(''),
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
