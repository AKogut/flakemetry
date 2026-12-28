import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

import { artifactContentType, MAX_ARTIFACT_BYTES } from '@flakemetry/contracts'
import { plainErrorText } from '@flakemetry/core'

import { buildReport, type BuildReportOptions, type PlaceArtifact } from './build-report'
import type { ReportData } from './data'
import { renderReport } from './render'
import type { RunSource } from './run-source'

export const DEFAULT_REPORT_FOLDER = 'flakemetry-report'

const ARTIFACTS = 'artifacts'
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
    if (entry.isFile() && OWN_ARTIFACT.test(entry.name)) rmSync(join(folder, entry.name))
  }
}

const whyMissing = (error: unknown): string => {
  const { code } = error as { code?: string }
  return code === 'ENOENT' ? 'the file is not there' : 'the file could not be copied'
}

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
      const stats = statSync(file)
      if (!stats.isFile()) return { ...about, missing: 'it is not a file' }
      if (stats.size > MAX_ARTIFACT_BYTES) {
        return { ...about, missing: `it is over ${MAX_ARTIFACT_BYTES / 1024 / 1024} MB` }
      }
      if (!isReady) {
        mkdirSync(folder, { recursive: true })
        isReady = true
      }
      const target = `artifact-${copied.size + 1}.${extension}`
      copyFileSync(file, join(folder, target))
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
  if (statSync(join(folder, ARTIFACTS), { throwIfNoEntry: false })?.isDirectory()) {
    clearOwnArtifacts(join(folder, ARTIFACTS))
  }
  const data = buildReport(sources, {
    ...options,
    ...(artifacts ? { placeArtifact: artifactCopier(folder, checkArtifact) } : {}),
  })
  const file = join(folder, 'index.html')
  writeFileSync(file, renderReport(data))
  return { file, data }
}
