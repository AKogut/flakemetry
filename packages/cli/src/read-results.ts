import { existsSync, globSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

import {
  type IngestRunBatch,
  type JunitExecution,
  type JunitRun,
  parseJunitXml,
  parseXcresultTests,
  recordedRunSchema,
  type XcresultTests,
} from '@flakemetry/contracts'

export type Attempt = Omit<JunitExecution, 'attempt' | 'startedAt'>

interface Results {
  fromReporter: boolean
  attempts: readonly Attempt[]
  didNotPass: boolean
  clock: { startedAt: number; finishedAt: number } | null
  batch?: IngestRunBatch
  contents?: unknown
  junit?: JunitRun
}

export type ResultFile = Results & { path: string }

interface JsonFile extends XcresultTests {
  executions?: unknown
}

const RESULT_FILE = /\.(?:json|xml)$/i
const GLOB = /[*?[{(]/
const ROOT_TAG = /<([A-Za-z_][\w.:-]*)(?:\s[^<>]*?)?(\/?)>/
const RESULT_KEYS = /"(?:idempotencyKey|executions|testNodes)"/
const WORKER_FILE = /^(.*-\d+-\d+)(?:-retry(\d+))?(\.[^./\\]*)?$/

const withoutClock = (junit: JunitRun): Results => ({
  fromReporter: false,
  attempts: junit.executions,
  didNotPass: false,
  clock: null,
  junit,
})

const clockOf = ({ run, executions }: IngestRunBatch): Results['clock'] => {
  const starts = executions.map((execution) => execution.startedAt.getTime())
  const ends = executions.map((execution) => execution.startedAt.getTime() + execution.durationMs)
  return {
    startedAt: Math.min(run.startedAt.getTime(), ...starts),
    finishedAt: Math.max((run.finishedAt ?? run.startedAt).getTime(), ...ends),
  }
}

const parseXml = (text: string): Results | null => {
  const [, root, selfClosing] = ROOT_TAG.exec(text) ?? []
  if (root && root !== 'testsuites' && root !== 'testsuite') return null
  if (!root || (!selfClosing && !text.includes(`</${root}>`))) throw new Error('it is cut off')
  return withoutClock(parseJunitXml(text))
}

const parseJson = (text: string): Results | null => {
  let value: JsonFile | null
  try {
    value = JSON.parse(text) as JsonFile | null
  } catch {
    if (RESULT_KEYS.test(text)) throw new Error('it is not valid JSON, so it may be cut off')
    return null
  }
  if (value === null || typeof value !== 'object') return null
  if (Array.isArray(value.testNodes)) return withoutClock(parseXcresultTests(value))
  if (!Array.isArray(value.executions)) return null

  const batch = recordedRunSchema.safeParse(value)
  if (!batch.success) throw new Error('it does not match the format the reporters write')
  return {
    fromReporter: true,
    attempts: batch.data.executions,
    didNotPass: batch.data.run.status !== 'passed',
    clock: clockOf(batch.data),
    batch: batch.data,
    contents: value,
  }
}

const readResults = (path: string): Results | null => {
  const text = readFileSync(path, 'utf8').trim()
  if (text.length === 0) throw new Error('it is empty')
  return text.startsWith('<') ? parseXml(text) : parseJson(text)
}

const isFolder = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false

const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))

const findFiles = (path: string, cwd: string): { named: boolean; files: string[] } => {
  const target = resolve(cwd, path)
  const exists = existsSync(target)
  if (exists && !isFolder(target)) return { named: true, files: [target] }

  const globbed = !exists && GLOB.test(path) ? globSync(path, { cwd }) : []
  const matches = exists ? [target] : globbed.map((match) => resolve(cwd, match))
  const files = matches
    .flatMap((match) => (isFolder(match) ? filesUnder(match) : [match]))
    .filter((file) => RESULT_FILE.test(file))
  return { named: false, files: [...new Set(files)].sort() }
}

export interface SuiteFiles {
  read: Map<string, ResultFile>
  unreadable: Set<string>
  emptyInputs: number
}

export const readSuiteFiles = (
  paths: readonly string[],
  cwd: string,
  notices: string[],
): SuiteFiles => {
  const suite: SuiteFiles = { read: new Map(), unreadable: new Set(), emptyInputs: 0 }
  for (const path of paths) {
    const { named, files } = findFiles(path, cwd)
    const found: ResultFile[] = []
    for (const file of files) {
      try {
        const results = readResults(file)
        if (results) found.push({ ...results, path: file })
        else if (named) throw new Error('it is not a format this command reads')
      } catch (error) {
        suite.unreadable.add(file)
        const reason = error instanceof Error ? error.message : String(error)
        notices.push(`could not read ${relative(cwd, file)}: ${reason}`)
      }
    }

    const reporterFiles = named ? [] : found.filter((file) => file.fromReporter)
    const kept = reporterFiles.length > 0 ? reporterFiles : found
    for (const file of kept) suite.read.set(file.path, file)

    const leftOut = found.filter((file) => !kept.includes(file))
    if (leftOut.length > 0) {
      const names = leftOut.map((file) => relative(cwd, file.path)).join(', ')
      notices.push(`left out ${names}: ${path} also holds files a Flakemetry reporter wrote`)
    }
    if (found.length === 0 && !files.some((file) => suite.unreadable.has(file))) {
      suite.emptyInputs += 1
      notices.push(`no results in ${path}`)
    }
  }
  return suite
}

export const workerOf = (file: ResultFile): RegExpExecArray | null =>
  file.fromReporter ? WORKER_FILE.exec(file.path) : null

export const groupTries = (files: readonly ResultFile[]): ResultFile[][] => {
  const groups = new Map<string, { retry: number; file: ResultFile }[]>()
  for (const file of files) {
    const worker = workerOf(file)
    const key = worker ? `${worker[1]}${worker[3] ?? ''}` : file.path
    const tries = groups.get(key) ?? []
    tries.push({ retry: Number(worker?.[2] ?? 0), file })
    groups.set(key, tries)
  }
  return [...groups.values()].map((tries) =>
    tries.sort((a, b) => a.retry - b.retry).map(({ file }) => file),
  )
}

export const countsRetriedFailures = (file: ResultFile): boolean =>
  workerOf(file) !== null && file.attempts.some(({ status }) => status === 'fail')
