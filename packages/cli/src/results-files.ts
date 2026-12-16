import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse, resolve } from 'node:path'

export const DEFAULT_RESULTS_FILE = 'flakemetry-results.json'

type Versions = ReadonlyMap<string, string>

const versionsOf = (file: string): Versions => {
  const { dir, name, ext, base } = parse(resolve(file))
  const versions = new Map<string, string>()
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return versions
  }
  for (const entry of entries.sort()) {
    if (entry !== base && !(entry.startsWith(`${name}-`) && entry.endsWith(ext))) continue
    const path = join(dir, entry)
    const stats = statSync(path, { throwIfNoEntry: false })
    if (stats?.isFile()) versions.set(path, `${stats.mtimeMs}:${stats.size}`)
  }
  return versions
}

export const watchResults = (file: string): (() => string[]) => {
  const before = versionsOf(file)
  return () =>
    [...versionsOf(file)]
      .filter(([path, version]) => before.get(path) !== version)
      .map(([path]) => path)
}

export interface TemporaryResults {
  file: string
  remove: () => void
}

export const createTemporaryResults = (): TemporaryResults | null => {
  try {
    const directory = mkdtempSync(join(tmpdir(), 'flakemetry-'))
    return {
      file: join(directory, DEFAULT_RESULTS_FILE),
      remove: () => {
        try {
          rmSync(directory, { recursive: true, force: true })
        } catch {
          return
        }
      },
    }
  } catch {
    return null
  }
}
