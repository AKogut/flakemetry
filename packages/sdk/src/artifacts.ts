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
import { OutOfTime, Requests } from './requests'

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
  timeoutMs?: number
  requests?: Requests
  deps?: UploadArtifactsDeps
}

export interface UploadArtifactsResult {
  uploaded: number
  skipped: number
  outOfTime?: string
}

interface PendingArtifact {
  executionIndex: number
  ref: ArtifactRef
  body: Uint8Array<ArrayBuffer>
}

const uploadChunk = async (
  params: UploadArtifactsParams,
  requests: Requests,
  pending: readonly PendingArtifact[],
): Promise<void> => {
  const presign: ArtifactPresignResponse = await requests.send(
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
    async (response) => {
      if (!response.ok) throw new Error(`presign failed with status ${response.status}`)
      return artifactPresignResponseSchema.parse(await response.json())
    },
  )

  for (const item of presign.items) {
    const match = pending.find(
      (candidate) =>
        candidate.executionIndex === item.executionIndex && candidate.ref.name === item.name,
    )
    if (!match) continue

    const stored = await requests.send(
      item.uploadUrl,
      { method: 'PUT', headers: { 'content-type': match.ref.contentType }, body: match.body },
      (response) => response.ok,
    )
    if (!stored) continue

    match.ref.key = item.key
    match.ref.sizeBytes = match.body.byteLength
  }
}

export const uploadArtifacts = async (
  params: UploadArtifactsParams,
): Promise<UploadArtifactsResult> => {
  const { timeoutMs, deps } = params
  const requests = params.requests ?? new Requests({ timeoutMs, fetchImpl: deps?.fetchImpl })
  const readFile = deps?.readFile ?? ((path: string) => new Uint8Array(readFileSync(path)))

  const readIfAllowed = (path: string): Uint8Array<ArrayBuffer> | null => {
    try {
      const body = readFile(resolve(params.rootDir, path))
      return body.byteLength > MAX_ARTIFACT_BYTES ? null : (body as Uint8Array<ArrayBuffer>)
    } catch {
      return null
    }
  }

  const wanted = params.executions.flatMap((execution, executionIndex) =>
    (execution.artifacts ?? [])
      .filter((ref) => !ref.key && isAllowedArtifactContentType(ref.contentType))
      .map((ref) => ({ executionIndex, ref })),
  )

  const uploadAll = async (): Promise<void> => {
    let pending: PendingArtifact[] = []
    for (const { executionIndex, ref } of wanted) {
      const body = readIfAllowed(ref.path)
      if (!body) continue
      pending.push({ executionIndex, ref, body })
      if (pending.length < MAX_ARTIFACTS_PER_PRESIGN) continue
      await uploadChunk(params, requests, pending)
      pending = []
    }
    if (pending.length > 0) await uploadChunk(params, requests, pending)
  }

  let outOfTime: string | undefined
  try {
    await uploadAll()
  } catch (error) {
    if (!(error instanceof OutOfTime)) throw error
    outOfTime = error.message
  }

  const uploaded = wanted.filter(({ ref }) => ref.key).length
  return { uploaded, skipped: wanted.length - uploaded, ...(outOfTime ? { outOfTime } : {}) }
}
