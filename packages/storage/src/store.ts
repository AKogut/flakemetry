import { createHash } from 'node:crypto'

import { sanitizeObjectKeySegment } from '@flakemetry/contracts'

export interface StoredObject {
  key: string
  size: number
  lastModified: Date
}

export interface PresignUploadOptions {
  contentLength?: number
  ttlSeconds?: number
}

export interface ObjectStore {
  readonly name: string
  presignUpload(key: string, contentType: string, options?: PresignUploadOptions): Promise<string>
  presignDownload(key: string, ttlSeconds?: number): Promise<string>
  put(key: string, body: Uint8Array, contentType: string): Promise<void>
  remove(keys: string[]): Promise<void>
  list(prefix: string): Promise<StoredObject[]>
}

export const DEFAULT_UPLOAD_TTL_SECONDS = 900
export const DEFAULT_DOWNLOAD_TTL_SECONDS = 900

export interface ArtifactKeyParts {
  orgId: string
  projectId: string
  idempotencyKey: string
  executionIndex: number
  name: string
}

const KEY_DIGEST_LENGTH = 12

const runSegment = (idempotencyKey: string): string => {
  const segment = sanitizeObjectKeySegment(idempotencyKey)
  if (segment === idempotencyKey) return segment
  const digest = createHash('sha256').update(idempotencyKey).digest('hex')
  return `${segment}-${digest.slice(0, KEY_DIGEST_LENGTH)}`
}

export const artifactKey = (parts: ArtifactKeyParts): string =>
  [
    'org',
    sanitizeObjectKeySegment(parts.orgId),
    'proj',
    sanitizeObjectKeySegment(parts.projectId),
    'run',
    runSegment(parts.idempotencyKey),
    String(parts.executionIndex),
    sanitizeObjectKeySegment(parts.name),
  ].join('/')

export const orgArtifactPrefix = (orgId: string): string =>
  `org/${sanitizeObjectKeySegment(orgId)}/`

export const projectArtifactPrefix = (orgId: string, projectId: string): string =>
  `org/${sanitizeObjectKeySegment(orgId)}/proj/${sanitizeObjectKeySegment(projectId)}/`
