import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Capabilities } from './mapping'

const DEFAULT_CONFIG_FILES = [
  'wdio.conf.ts',
  'wdio.conf.js',
  'wdio.conf.mts',
  'wdio.conf.mjs',
  'wdio.conf.cts',
  'wdio.conf.cjs',
]
const IMPLIED_EXTENSIONS = ['', '.ts', '.js']

export type ImportModule = (specifier: string) => Promise<unknown>

interface ConfigModule {
  config?: { capabilities?: unknown }
  default?: { config?: { capabilities?: unknown } }
}

const isRecord = (value: unknown): value is Capabilities =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

export const findConfigFile = (
  config: Record<string, unknown> | undefined,
  cwd: string,
  exists: (path: string) => boolean = existsSync,
): string | undefined => {
  const given = [config?.['config-path'], config?.configPath].find(
    (value): value is string => typeof value === 'string' && value.length > 0,
  )
  const candidates = given
    ? IMPLIED_EXTENSIONS.map((extension) => resolve(cwd, `${given}${extension}`))
    : DEFAULT_CONFIG_FILES.map((name) => resolve(cwd, name))
  return candidates.find((candidate) => exists(candidate))
}

export const loadConfiguredCapabilities = async (
  config: Record<string, unknown> | undefined,
  cwd: string,
  importModule: ImportModule = (specifier) => import(specifier),
  exists: (path: string) => boolean = existsSync,
): Promise<Capabilities[] | null> => {
  try {
    const file = findConfigFile(config, cwd, exists)
    if (!file) return null
    const loaded = (await importModule(pathToFileURL(file).href)) as ConfigModule | undefined
    const capabilities = (loaded?.config ?? loaded?.default?.config)?.capabilities
    return Array.isArray(capabilities)
      ? capabilities.map((entry: unknown) => (isRecord(entry) ? entry : {}))
      : null
  } catch {
    return null
  }
}
