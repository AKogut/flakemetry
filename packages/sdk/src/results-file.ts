import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

import type { IngestRunBatch } from '@flakemetry/contracts'

export const writeResultsFile = (file: string, batch: IngestRunBatch, rootDir: string): void => {
  const directory = dirname(resolve(file))
  mkdirSync(directory, { recursive: true })
  const contents = { ...batch, rootDir: relative(directory, resolve(rootDir)) || '.' }
  writeFileSync(file, JSON.stringify(contents, null, 2))
}

export const resultsRootDir = (file: string, contents: unknown): string => {
  const rootDir = (contents as { rootDir?: unknown } | null)?.rootDir
  return resolve(dirname(file), typeof rootDir === 'string' ? rootDir : '.')
}
