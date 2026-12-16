import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  type ArtifactPresignResponse,
  artifactPresignResponseSchema,
  type ArtifactRef,
  isAllowedArtifactContentType,
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACTS_PER_PRESIGN,
} from '@flakemetry/contracts'

import { trimTrailingSlashes } from './endpoint'

export interface UploadArtifactsDeps {
  fetchImpl?: typeof fetch
  readFile?: (absolutePath: string) => Uint8Array
}

export interface UploadArtifactsParams {
  endpoint: string
  token: string
  idempotencyKey: string
  rootDir: string
  executions: readonly { artifacts?: ArtifactRef[] | null }[]
  deps?: UploadArtifactsDeps
}

export interface UploadArtifactsResult {
  uploaded: number
  skipped: number
}

interface PendingArtifact {
  executionIndex: number
  ref: ArtifactRef
  body: Uint8Array
}

const uploadChunk = async (
  params: UploadArtifactsParams,
  pending: readonly PendingArtifact[],
): Promise<number> => {
  const fetchImpl = params.deps?.fetchImpl ?? fetch
  const presignResponse = await fetchImpl(
    `${trimTrailingSlashes(params.endpoint)}/v1/artifacts/presign`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${params.token}` },
      body: JSON.stringify({
        idempotencyKey: params.idempotencyKey,
        artifacts: pending.map((item) => ({
          executionIndex: item.executionIndex,
          name: item.ref.name,
          contentType: item.ref.contentType,
          sizeBytes: item.body.byteLength,
        })),
      }),
    },
  )

  if (!presignResponse.ok) {
    throw new Error(`presign failed with status ${presignResponse.status}`)
  }

  const presign: ArtifactPresignResponse = artifactPresignResponseSchema.parse(
    await presignResponse.json(),
  )

  let uploaded = 0
  for (const item of presign.items) {
    const match = pending.find(
      (candidate) =>
        candidate.executionIndex === item.executionIndex && candidate.ref.name === item.name,
    )
    if (!match) continue

    const put = await fetchImpl(item.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': match.ref.contentType },
      body: match.body,
    })
    if (!put.ok) continue

    match.ref.key = item.key
    match.ref.sizeBytes = match.body.byteLength
    uploaded += 1
  }

  return uploaded
}

export const uploadArtifacts = async (
  params: UploadArtifactsParams,
): Promise<UploadArtifactsResult> => {
  const readFile = params.deps?.readFile ?? ((path: string) => new Uint8Array(readFileSync(path)))

  const readIfAllowed = (path: string): Uint8Array | null => {
    try {
      const body = readFile(resolve(params.rootDir, path))
      return body.byteLength > MAX_ARTIFACT_BYTES ? null : body
    } catch {
      return null
    }
  }

  let wanted = 0
  let uploaded = 0
  let pending: PendingArtifact[] = []
  for (const [executionIndex, execution] of params.executions.entries()) {
    for (const ref of execution.artifacts ?? []) {
      if (ref.key || !isAllowedArtifactContentType(ref.contentType)) continue
      wanted += 1
      const body = readIfAllowed(ref.path)
      if (!body) continue
      pending.push({ executionIndex, ref, body })
      if (pending.length < MAX_ARTIFACTS_PER_PRESIGN) continue
      uploaded += await uploadChunk(params, pending)
      pending = []
    }
  }
  if (pending.length > 0) uploaded += await uploadChunk(params, pending)

  return { uploaded, skipped: wanted - uploaded }
}
