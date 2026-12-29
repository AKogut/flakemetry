import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

import { artifactContentType, MAX_ARTIFACT_BYTES } from '@flakemetry/contracts'
import { plainErrorText } from '@flakemetry/core'

import { buildReport, type BuildReportOptions, type PlaceArtifact } from './build-report'
import type { ReportData } from './data'
import { renderReport } from './render'
import type { RunSource } from './run-source'

export const DEFAULT_REPORT_FOLDER = 'flakemetry-report'

const ARTIFACTS = 'artifacts'
const MAX_TEXT_BYTES = 5 * 1024 * 1024
const OWN_ARTIFACT = /^artifact-\d+\.[a-z]+$/

const EXTENSIONS = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['video/webm', 'webm'],
  ['video/mp4', 'mp4'],
  ['application/zip', 'zip'],
  ['application/json', 'json'],
  ['text/plain', 'txt'],
  ['text/markdown', 'txt'],
  ['text/html', 'txt'],
])

export interface WriteReportOptions extends Omit<BuildReportOptions, 'placeArtifact'> {
  outputDir: string
  artifacts?: boolean
  checkArtifact?: (path: string) => void
}

export interface WrittenReport {
  file: string
  data: ReportData
}

export const pathFrom = (folder: string, file: string): string => {
  const path = relative(folder, file)
  return path.startsWith('..') || isAbsolute(path) ? file : path
}

const clearOwnArtifacts = (folder: string): void => {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory() || !OWN_ARTIFACT.test(entry.name)) continue
    rmSync(join(folder, entry.name), { force: true })
  }
}

const isText = (type: string): boolean => type.startsWith('text/') || type === 'application/json'

const plainContents = (file: string): string | null => {
  try {
    return plainErrorText(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)))
  } catch (error) {
    if (error instanceof TypeError) return null
    throw error
  }
}

const whyMissing = (error: unknown): string => {
  const { code } = error as { code?: string }
  return code === 'ENOENT' ? 'the file is not there' : 'the file could not be copied'
}

const whyRefused = (error: unknown): string =>
  error instanceof Error && !('code' in error) ? plainErrorText(error.message) : whyMissing(error)

const artifactCopier = (
  outputDir: string,
  checkArtifact: WriteReportOptions['checkArtifact'],
): PlaceArtifact => {
  const folder = join(outputDir, ARTIFACTS)
  const copied = new Map<string, string>()
  let isReady = false

  return ({ name, contentType, path }, { rootDir }) => {
    const type = artifactContentType(contentType)
    const about = { name: plainErrorText(name), contentType: plainErrorText(type) }
    const extension = EXTENSIONS.get(type)
    if (!extension) return { ...about, missing: 'files of this type are not copied' }

    const file = resolve(rootDir ?? process.cwd(), path)
    const known = copied.get(file)
    if (known) return { ...about, href: known }
    try {
      checkArtifact?.(file)
    } catch (error) {
      return { ...about, missing: whyRefused(error) }
    }
    try {
      const stats = statSync(file)
      if (!stats.isFile()) return { ...about, missing: 'it is not a file' }
      const limit = isText(type) ? MAX_TEXT_BYTES : MAX_ARTIFACT_BYTES
      if (stats.size > limit) {
        return { ...about, missing: `it is over ${limit / 1024 / 1024} MB` }
      }
      const text = isText(type) ? plainContents(file) : undefined
      if (text === null) return { ...about, missing: 'it is not UTF-8 text' }
      if (!isReady) {
        mkdirSync(folder, { recursive: true })
        isReady = true
      }
      const target = `artifact-${copied.size + 1}.${extension}`
      const place = join(folder, target)
      if (text === undefined) copyFileSync(file, place, constants.COPYFILE_EXCL)
      else writeFileSync(place, text, { flag: 'wx' })
      const href = `${ARTIFACTS}/${target}`
      copied.set(file, href)
      return { ...about, href }
    } catch (error) {
      return { ...about, missing: whyMissing(error) }
    }
  }
}

export const writeReport = (
  sources: readonly RunSource[],
  { outputDir, artifacts = true, checkArtifact, ...options }: WriteReportOptions,
): WrittenReport => {
  const folder = resolve(outputDir)
  mkdirSync(folder, { recursive: true })
  const artifactsFolder = lstatSync(join(folder, ARTIFACTS), { throwIfNoEntry: false })
  if (artifactsFolder?.isSymbolicLink()) {
    throw new Error(`${join(folder, ARTIFACTS)} is a link to another place`)
  }
  if (artifactsFolder?.isDirectory()) clearOwnArtifacts(join(folder, ARTIFACTS))
  const data = buildReport(sources, {
    ...options,
    ...(artifacts ? { placeArtifact: artifactCopier(folder, checkArtifact) } : {}),
  })
  const file = join(folder, 'index.html')
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(file)
  writeFileSync(file, renderReport(data))
  return { file, data }
}
