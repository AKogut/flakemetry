import { createHash } from 'node:crypto'

import { type JsonRecord, type JsonValue, SPAN_ATTR } from '@flakemetry/contracts'

export const normalizeFilePath = (filePath: string): string => {
  const segments: string[] = []
  for (const segment of filePath.replaceAll('\\', '/').split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..' && segments.length > 0 && segments[segments.length - 1] !== '..') {
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.join('/').toLowerCase()
}

const canonicalJson = (value: JsonValue): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key]!)}`)
  return `{${entries.join(',')}}`
}

const PARAMS_HASH = /^[0-9a-f]{16}$/

export const hashParams = (params: JsonRecord | null | undefined): string | null => {
  if (!params || Object.keys(params).length === 0) return null
  const hashBeforeScrubbing = params[SPAN_ATTR.paramsHash]
  if (typeof hashBeforeScrubbing === 'string' && PARAMS_HASH.test(hashBeforeScrubbing)) {
    return hashBeforeScrubbing
  }
  const canonical = canonicalJson(JSON.parse(JSON.stringify(params)) as JsonValue)
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16)
}

export interface FingerprintInput {
  filePath: string
  suite: string
  title: string
  paramsHash?: string | null
}

export const computeFingerprint = (input: FingerprintInput): string => {
  const parts = [
    normalizeFilePath(input.filePath),
    input.suite.trim(),
    input.title.trim(),
    input.paramsHash ?? '',
  ]
  return `sha256:${createHash('sha256').update(parts.join(' ')).digest('hex')}`
}
