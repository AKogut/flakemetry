import { existsSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import type { SpanStatus } from '@flakemetry/contracts'
import { lastingFailures, type RecordedTest, type ShardInfo } from '@flakemetry/sdk'

export interface WdioError {
  name?: string
  type?: string
  message?: string
  stack?: string
}

export type Capabilities = Record<string, unknown>

const STACK_FRAME = /^\s+at\s/
const MAX_MESSAGE_LENGTH = 8000
const MAX_VARIANT_LENGTH = 100
const MAX_IDEMPOTENCY_KEY_LENGTH = 128

const NOT_RUN = [
  /^Test skipped due to failure in hook\b/,
  /^Not run because a beforeAll function failed\b/,
]

export const stripAnsi = (value: string): string => stripVTControlCharacters(value)

export const errorOf = (
  errors: readonly WdioError[] | undefined,
  error: WdioError | undefined,
): WdioError | undefined => errors?.find((candidate) => Boolean(candidate)) ?? error ?? undefined

export const neverRan = (error: WdioError | undefined): boolean => {
  const message = stripAnsi(error?.message ?? '').trim()
  return NOT_RUN.some((pattern) => pattern.test(message))
}

export const summarizeError = (
  error: WdioError | undefined,
  fallback: string,
): { type: string | null; message: string; stack: string | null } => {
  const lines = stripAnsi(error?.message ?? '').split('\n')
  const frame = lines.findIndex((line) => STACK_FRAME.test(line))
  const message = (frame === -1 ? lines : lines.slice(0, frame)).join('\n').trim()
  return {
    type: error?.name ?? error?.type ?? null,
    message: message.length > 0 ? message.slice(0, MAX_MESSAGE_LENGTH) : fallback,
    stack: error?.stack ? stripAnsi(error.stack) : null,
  }
}

export const commandStatus = (
  result: unknown,
): { status: SpanStatus; error: { type: string | null; message: string } | null } => {
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
  const thrown = record.error
  if (thrown) {
    const detail = thrown as WdioError
    return {
      status: 'error',
      error: {
        type: detail.name ?? null,
        message: stripAnsi(detail.message ?? String(thrown)).split('\n')[0] || 'command failed',
      },
    }
  }
  const value = record.value as { error?: unknown; message?: unknown } | null | undefined
  if (value && typeof value === 'object' && typeof value.error === 'string') {
    const detail = {
      error: value.error,
      message: typeof value.message === 'string' ? value.message : undefined,
    }
    return {
      status: 'error',
      error: {
        type: detail.error,
        message: stripAnsi(detail.message ?? detail.error).split('\n')[0] || detail.error,
      },
    }
  }
  return { status: 'ok', error: null }
}

export const toFilePath = (raw: string | undefined): string | undefined => {
  if (!raw || raw === 'unknown spec file') return undefined
  if (raw.startsWith('file://')) {
    try {
      return fileURLToPath(raw)
    } catch {
      return undefined
    }
  }
  return raw
}

export const relativize = (rootDir: string, filePath: string): string => {
  if (!isAbsolute(filePath)) return filePath.split(sep).join('/')
  const inside = relative(rootDir, filePath)
  const chosen = inside && !inside.startsWith('..') && !isAbsolute(inside) ? inside : filePath
  return chosen.split(sep).join('/')
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined

const unwrap = (capabilities: Capabilities): Capabilities => {
  const alwaysMatch = capabilities.alwaysMatch
  return alwaysMatch && typeof alwaysMatch === 'object'
    ? { ...(alwaysMatch as Capabilities), ...capabilities }
    : capabilities
}

export const explicitVariant = (capabilities: Capabilities | undefined): string | undefined =>
  capabilities ? text(unwrap(capabilities)['flakemetry:variant']) : undefined

export const capabilityLabel = (capabilities: Capabilities | undefined): string | undefined => {
  if (!capabilities) return undefined
  const caps = unwrap(capabilities)
  const explicit = text(caps['flakemetry:variant'])
  if (explicit) return explicit
  const platform = text(caps.platformName)
  const target = text(caps.browserName) ?? text(caps['appium:deviceName']) ?? text(caps.deviceName)
  const label = [platform, target].filter(Boolean).join(' ')
  return label.length > 0 ? label : undefined
}

export const capabilityIndex = (cid: string | undefined): number | undefined => {
  const index = Number.parseInt(cid ?? '', 10)
  return Number.isInteger(index) && index >= 0 ? index : undefined
}

export interface VariantInput {
  cid?: string
  requested?: Capabilities
  configured?: readonly Capabilities[] | null
  multiremote?: boolean
}

export const resolveVariant = ({
  cid,
  requested,
  configured,
  multiremote,
}: VariantInput): string | undefined => {
  if (multiremote) return undefined
  const index = capabilityIndex(cid)
  const own = index !== undefined ? configured?.[index] : undefined
  const explicit = explicitVariant(requested) ?? explicitVariant(own)
  if (explicit) return explicit.slice(0, MAX_VARIANT_LENGTH)
  if (!configured || configured.length < 2 || index === undefined) return undefined

  const labels = configured.map(
    (capabilities, position) => capabilityLabel(capabilities) ?? `capability ${position + 1}`,
  )
  const label = labels[index] ?? capabilityLabel(requested) ?? `capability ${index + 1}`
  const shared = labels.filter((candidate) => candidate === label).length > 1
  return (shared ? `${label} (${index + 1})` : label).slice(0, MAX_VARIANT_LENGTH)
}

export const shardOf = (shard: unknown): ShardInfo | null => {
  if (!shard || typeof shard !== 'object') return null
  const { current, total } = shard as { current?: unknown; total?: unknown }
  return typeof current === 'number' && typeof total === 'number' && total > 1
    ? { current, total }
    : null
}

export const workerOutputFile = (
  file: string,
  cid: string,
  exists: (path: string) => boolean = existsSync,
): string => {
  const extension = extname(file)
  const name = basename(file, extension)
  const worker = cid.replace(/[^\w.-]+/g, '-')
  const fileOf = (retry: number): string =>
    join(dirname(file), `${name}-${worker}${retry > 0 ? `-retry${retry}` : ''}${extension}`)
  let retry = 0
  while (exists(fileOf(retry))) retry += 1
  return fileOf(retry)
}

export const workerIdempotencyKey = (key: string, cid: string): string => {
  const suffix = `-w${cid.replace(/[^\w.-]+/g, '-')}`
  return `${key.slice(0, MAX_IDEMPOTENCY_KEY_LENGTH - suffix.length)}${suffix}`
}

export interface Verdict {
  failed: boolean
  unexplained: boolean
}

export const verdictOf = (
  tests: readonly RecordedTest[],
  failures: number | undefined,
): Verdict => {
  const explained = lastingFailures(tests).length > 0
  const failed = failures == null ? explained : failures > 0
  return { failed, unexplained: failed && !explained }
}
