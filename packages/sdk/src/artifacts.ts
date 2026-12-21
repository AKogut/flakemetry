import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  type ArtifactPresignResponse,
  artifactPresignResponseSchema,
  type ArtifactRef,
  distinctArtifactNames,
  isAllowedArtifactContentType,
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACT_NAME_LENGTH,
  MAX_ARTIFACTS_PER_PRESIGN,
  sanitizeObjectKeySegment,
} from '@flakemetry/contracts'

import { trimTrailingSlashes } from './endpoint'
import { describeRefusal } from './refusal'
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

export interface RefusedArtifacts {
  count: number
  reason: string
}

export interface UploadArtifactsResult {
  uploaded: number
  skipped: number
  refused?: RefusedArtifacts
  outOfTime?: string
}

interface PendingArtifact {
  executionIndex: number
  askedName: string
  ref: ArtifactRef
  body: Uint8Array<ArrayBuffer>
}

export const describeRefused = ({ count, reason }: RefusedArtifacts): string =>
  `${count} artifact(s) refused by the storage with ${reason}`

const withinLimit = (name: string): string =>
  name.length > MAX_ARTIFACT_NAME_LENGTH ? sanitizeObjectKeySegment(name) : name

const uploadChunk = async (
  params: UploadArtifactsParams,
  requests: Requests,
  pending: readonly PendingArtifact[],
  refusals: string[],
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
          name: item.askedName,
          contentType: item.ref.contentType,
          sizeBytes: item.body.byteLength,
        })),
      }),
    },
    async (response) => {
      if (!response.ok) {
        throw new Error(`presign failed with ${await describeRefusal(response, params.token)}`)
      }
      return artifactPresignResponseSchema.parse(await response.json())
    },
  )

  for (const item of presign.items) {
    const match = pending.find(
      (candidate) =>
        candidate.executionIndex === item.executionIndex && candidate.askedName === item.name,
    )
    if (!match) continue

    const refusal = await requests.send(
      item.uploadUrl,
      { method: 'PUT', headers: { 'content-type': match.ref.contentType }, body: match.body },
      (response) => (response.ok ? null : describeRefusal(response, params.token)),
    )
    if (refusal) {
      refusals.push(refusal)
      continue
    }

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

  const recorded = params.executions.flatMap((execution, executionIndex) =>
    (execution.artifacts ?? []).map((ref) => ({ executionIndex, name: ref.name, ref })),
  )
  const askedNames = distinctArtifactNames(recorded).map(withinLimit)
  const wanted = recorded
    .map(({ executionIndex, ref }, index) => ({
      executionIndex,
      askedName: askedNames[index]!,
      ref,
    }))
    .filter(({ ref }) => !ref.key && isAllowedArtifactContentType(ref.contentType))

  const refusals: string[] = []
  const uploadAll = async (): Promise<void> => {
    let pending: PendingArtifact[] = []
    for (const artifact of wanted) {
      const body = readIfAllowed(artifact.ref.path)
      if (!body) continue
      pending.push({ ...artifact, body })
      if (pending.length < MAX_ARTIFACTS_PER_PRESIGN) continue
      await uploadChunk(params, requests, pending, refusals)
      pending = []
    }
    if (pending.length > 0) await uploadChunk(params, requests, pending, refusals)
  }

  let outOfTime: string | undefined
  try {
    await uploadAll()
  } catch (error) {
    if (!(error instanceof OutOfTime)) throw error
    outOfTime = error.message
  }

  const uploaded = wanted.filter(({ ref }) => ref.key).length
  const [reason] = refusals
  return {
    uploaded,
    skipped: wanted.length - uploaded - refusals.length,
    ...(reason ? { refused: { count: refusals.length, reason } } : {}),
    ...(outOfTime ? { outOfTime } : {}),
  }
}
