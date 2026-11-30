import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import type { ConfigKeyWithoutEffect, FlakemetryConfig } from '@flakemetry/contracts'
import { configFromEnv, configKeysWithoutEffect, mergeConfigLayers } from '@flakemetry/contracts'
import type { Document, YAMLError } from 'yaml'
import { LineCounter, parseDocument, visit } from 'yaml'

const CONFIG_FILENAMES = ['flakemetry.yml', 'flakemetry.yaml']

export const findConfigFile = (startDir: string): string | null => {
  let current = startDir
  for (;;) {
    for (const filename of CONFIG_FILENAMES) {
      const candidate = join(current, filename)
      if (existsSync(candidate)) return candidate
    }
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

export class ConfigFileError extends Error {
  readonly path: string

  constructor(path: string, message: string) {
    super(message)
    this.name = 'ConfigFileError'
    this.path = path
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const notYaml = (path: string, issues: string[]): ConfigFileError =>
  new ConfigFileError(
    path,
    [`${path} is not valid YAML:`, ...issues.map((issue) => `  - ${issue}`)].join('\n'),
  )

const openingQuote = (document: Document, end: number): number | undefined => {
  let opening: number | undefined
  visit(document, {
    Scalar: (_key, node) => {
      const quoted = node.type === 'QUOTE_DOUBLE' || node.type === 'QUOTE_SINGLE'
      if (!quoted || node.range?.[1] !== end) return undefined
      opening = node.range[0]
      return visit.BREAK
    },
  })
  return opening
}

const locate = (document: Document, lineCounter: LineCounter, error: YAMLError): string => {
  const [offset] = error.pos
  if (offset < 0) return error.message
  const at = (error.code === 'MISSING_CHAR' ? openingQuote(document, offset) : undefined) ?? offset
  const { line, col } = lineCounter.linePos(at)
  return `line ${line}, column ${col}: ${error.message}`
}

export const loadFileConfig = (path: string): unknown => {
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch (error) {
    throw new ConfigFileError(path, `could not read ${path}: ${messageOf(error)}`)
  }
  const lineCounter = new LineCounter()
  const document = parseDocument(source, { lineCounter, prettyErrors: false })
  if (document.errors.length > 0) {
    throw notYaml(
      path,
      document.errors.map((error) => locate(document, lineCounter, error)),
    )
  }
  try {
    return document.toJS()
  } catch (error) {
    throw notYaml(path, [messageOf(error)])
  }
}

export interface ResolvedConfig {
  config: FlakemetryConfig
  configPath: string | null
  withoutEffect: ConfigKeyWithoutEffect[]
}

export const resolveConfig = (
  cwd: string,
  env: Record<string, string | undefined>,
): ResolvedConfig => {
  const configPath = findConfigFile(cwd)
  const fileConfig = configPath ? loadFileConfig(configPath) : undefined
  const config = mergeConfigLayers(fileConfig, configFromEnv(env))
  return { config, configPath, withoutEffect: configKeysWithoutEffect(fileConfig) }
}

export interface KeysWithoutEffect {
  configPath: string | null
  keys: ConfigKeyWithoutEffect[]
}

export const findKeysWithoutEffect = (cwd: string): KeysWithoutEffect => {
  try {
    const configPath = findConfigFile(cwd)
    if (!configPath) return { configPath: null, keys: [] }
    return { configPath, keys: configKeysWithoutEffect(loadFileConfig(configPath)) }
  } catch {
    return { configPath: null, keys: [] }
  }
}

export const inForce = (config: FlakemetryConfig) => ({
  endpoint: config.endpoint ?? null,
  notifications: config.notifications,
})

export const describeKeysWithoutEffect = ({
  configPath,
  keys,
}: KeysWithoutEffect): string | null => {
  if (keys.length === 0) return null
  const file = configPath ? basename(configPath) : 'flakemetry.yml'
  const lines = keys.map((entry) => `  ${entry.key} — ${entry.instead}`)
  return [`these keys in ${file} take no effect:`, ...lines].join('\n')
}

export interface ConfigAttempt {
  resolved: ResolvedConfig | null
  error: string | null
}

/**
 * Config resolution that reports a problem instead of raising one. `flakemetry run` wraps a
 * test suite, and a typo in flakemetry.yml must not be the reason a suite never runs — the
 * whole point of the wrapper is that Flakemetry cannot fail a build. Commands that genuinely
 * need the config still check `error` and refuse; the wrapper carries on without it.
 */
export const tryResolveConfig = (
  cwd: string,
  env: Record<string, string | undefined>,
): ConfigAttempt => {
  try {
    return { resolved: resolveConfig(cwd, env), error: null }
  } catch (error) {
    return { resolved: null, error: messageOf(error) }
  }
}

export const resolveToken = (env: Record<string, string | undefined>): string | null =>
  env.FLAKEMETRY_TOKEN ?? null

export const redactToken = (token: string): string =>
  token.length <= 8 ? '********' : `${token.slice(0, 4)}…${token.slice(-4)}`
