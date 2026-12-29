import { existsSync, globSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, parse, relative, resolve } from 'node:path'

import {
  type IngestRunBatch,
  isAbsolutePath,
  type JunitExecution,
  type JunitRun,
  parseJunitXml,
  parseXcresultTests,
  recordedRunSchema,
  type XcresultTests,
} from '@flakemetry/contracts'

import { reportFolders } from './report-folder'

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
const WORKER_KEY = /-w(\d+-\d+)$/
const RETRY = /-retry(\d+)$/

interface Reading {
  folders: readonly string[]
  knownPaths: ReadonlySet<string>
}

const withoutClock = (junit: JunitRun): Results => ({
  fromReporter: false,
  attempts: junit.executions,
  didNotPass: false,
  clock: null,
  junit,
})

const clockOf = ({ run, executions }: IngestRunBatch): Results['clock'] => {
  let startedAt = run.startedAt.getTime()
  let finishedAt = (run.finishedAt ?? run.startedAt).getTime()
  for (const execution of executions) {
    const began = execution.startedAt.getTime()
    startedAt = Math.min(startedAt, began)
    finishedAt = Math.max(finishedAt, began + execution.durationMs)
  }
  return { startedAt, finishedAt }
}

const otherCheckout = (
  { executions }: JunitRun,
  knownPaths: ReadonlySet<string>,
): string | null => {
  const roots = new Map<string, number>()
  for (const path of new Set(executions.map(({ filePath }) => filePath))) {
    if (!isAbsolutePath(path)) continue
    const parts = path.split(/[\\/]/)
    const start = parts.findIndex(
      (_, index) => index > 0 && knownPaths.has(parts.slice(index).join('/')),
    )
    if (start === -1) continue
    const root = path.slice(0, parts.slice(0, start).join('/').length)
    roots.set(root, (roots.get(root) ?? 0) + 1)
  }
  return [...roots].sort(([, a], [, b]) => b - a)[0]?.[0] ?? null
}

const parseXml = (text: string, { folders, knownPaths }: Reading): Results | null => {
  const [, root, selfClosing] = ROOT_TAG.exec(text) ?? []
  if (root && root !== 'testsuites' && root !== 'testsuite') return null
  if (!root || (!selfClosing && !text.includes(`</${root}>`))) throw new Error('it is cut off')
  const junit = parseJunitXml(text, { folders })
  const checkout = otherCheckout(junit, knownPaths)
  if (checkout === null) return withoutClock(junit)
  return withoutClock(parseJunitXml(text, { folders: [...folders, checkout] }))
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

const readResults = (path: string, reading: Reading): Results | null => {
  const text = readFileSync(path, 'utf8').trim()
  if (text.length === 0) throw new Error('it is empty')
  return text.startsWith('<') ? parseXml(text, reading) : parseJson(text)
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

export interface LeftOut {
  input: string
  file: ResultFile
}

export interface SuiteFiles {
  read: Map<string, ResultFile>
  leftOut: LeftOut[]
  unreadable: Set<string>
  emptyInputs: number
}

export const leftOutNotices = (leftOut: readonly LeftOut[], cwd: string): string[] =>
  [...new Set(leftOut.map(({ input }) => input))].map((input) => {
    const names = leftOut
      .filter((each) => each.input === input)
      .map(({ file }) => relative(cwd, file.path))
      .join(', ')
    return `left out ${names}: ${input} also holds files a Flakemetry reporter wrote`
  })

export const readSuiteFiles = (
  paths: readonly string[],
  cwd: string,
  notices: string[],
  knownPaths: ReadonlySet<string> = new Set(),
): SuiteFiles => {
  const suite: SuiteFiles = { read: new Map(), leftOut: [], unreadable: new Set(), emptyInputs: 0 }
  const reading = { folders: reportFolders(cwd), knownPaths }
  for (const path of paths) {
    const { named, files } = findFiles(path, cwd)
    const found: ResultFile[] = []
    for (const file of files) {
      try {
        const results = readResults(file, reading)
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
    for (const file of leftOut) suite.leftOut.push({ input: path, file })
    if (found.length === 0 && !files.some((file) => suite.unreadable.has(file))) {
      suite.emptyInputs += 1
      notices.push(`no results in ${path}`)
    }
  }
  return suite
}

export interface Worker {
  results: string
  firstTry: string
  retry: number
}

export const workerOf = ({ batch, path }: ResultFile): Worker | null => {
  const [, id] = WORKER_KEY.exec(batch?.idempotencyKey ?? '') ?? []
  if (id === undefined) return null
  const { dir, name, ext } = parse(path)
  const firstTry = name.replace(RETRY, '')
  const results = firstTry.endsWith(`-${id}`) ? firstTry.slice(0, -id.length - 1) : firstTry
  return {
    results: join(dir, results),
    firstTry: join(dir, `${firstTry}${ext}`),
    retry: Number(RETRY.exec(name)?.[1] ?? 0),
  }
}

export const groupTries = (files: readonly ResultFile[]): ResultFile[][] => {
  const groups = new Map<string, { retry: number; file: ResultFile }[]>()
  for (const file of files) {
    const { firstTry, retry } = workerOf(file) ?? { firstTry: file.path, retry: 0 }
    const tries = groups.get(firstTry) ?? []
    tries.push({ retry, file })
    groups.set(firstTry, tries)
  }
  return [...groups.values()].map((tries) =>
    tries.sort((a, b) => a.retry - b.retry).map(({ file }) => file),
  )
}

export const countsRetriedFailures = (file: ResultFile): boolean =>
  workerOf(file) !== null && file.attempts.some(({ status }) => status === 'fail')
