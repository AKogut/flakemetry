import { existsSync, readFileSync } from 'node:fs'

import { type IngestRunBatch, MAX_ARTIFACT_BYTES, recordedRunSchema } from '@flakemetry/contracts'
import {
  describeRefused,
  IngestClient,
  reasonOf,
  resultsRootDir,
  uploadArtifacts,
  type UploadArtifactsResult,
} from '@flakemetry/sdk'

import { createArtifactReader } from '../artifact-reader'
import { printable } from '../printable'
import type { CommandModule } from '../registry'
import { DEFAULT_RESULTS_FILE } from '../results-files'

export { DEFAULT_RESULTS_FILE }

export type UploadStatus = 'uploaded' | 'skipped' | 'failed'

export interface UploadOutcome {
  status: UploadStatus
  reason?: string
  receiptId?: string
  acceptedExecutions?: number
  deduplicated?: boolean
  artifacts?: ArtifactOutcome
}

export interface ArtifactOutcome extends UploadArtifactsResult {
  error?: string
}

export const describeArtifacts = (artifacts: ArtifactOutcome | undefined): string => {
  const { uploaded = 0, skipped = 0, refused, error } = artifacts ?? {}
  return [
    ...(uploaded > 0 ? [`flakemetry: uploaded ${uploaded} artifact(s)\n`] : []),
    ...(refused ? [`flakemetry: ${describeRefused(refused)}\n`] : []),
    ...(skipped > 0
      ? [
          `flakemetry: ${skipped} artifact(s) not sent, missing, hidden, outside the workspace or over ${MAX_ARTIFACT_BYTES / 1024 / 1024} MB\n`,
        ]
      : []),
    ...(error ? [`flakemetry: artifact upload skipped (${printable(error)})\n`] : []),
  ].join('')
}

export const describeUpload = (outcome: UploadOutcome): string =>
  describeArtifacts(outcome.artifacts) +
  (outcome.deduplicated
    ? `flakemetry: already received, nothing new stored (receipt ${outcome.receiptId ?? 'n/a'})\n`
    : `flakemetry: uploaded ${outcome.acceptedExecutions ?? 0} execution(s) (receipt ${outcome.receiptId ?? 'n/a'})\n`)

export interface UploadParams {
  file: string
  endpoint?: string | null
  token?: string | null
  fetchImpl?: typeof fetch
  readFile?: (path: string) => string
  fileExists?: (path: string) => boolean
  cwd?: string
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const sendArtifacts = async (
  params: UploadParams & { endpoint: string; token: string },
  batch: IngestRunBatch,
  rootDir: string,
): Promise<ArtifactOutcome> => {
  try {
    return await uploadArtifacts({
      endpoint: params.endpoint,
      token: params.token,
      idempotencyKey: batch.idempotencyKey,
      rootDir,
      executions: batch.executions,
      deps: {
        fetchImpl: params.fetchImpl,
        readFile: createArtifactReader(params.cwd ?? process.cwd()),
      },
    })
  } catch (error) {
    return { uploaded: 0, skipped: 0, error: reasonOf(error) }
  }
}

export const runUpload = async (params: UploadParams): Promise<UploadOutcome> => {
  const readFile = params.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  const fileExists = params.fileExists ?? existsSync

  const { endpoint, token } = params
  if (!endpoint || !token)
    return {
      status: 'skipped',
      reason: 'endpoint and token are required (set FLAKEMETRY_ENDPOINT and FLAKEMETRY_TOKEN)',
    }

  if (!fileExists(params.file))
    return { status: 'failed', reason: `results file not found: ${params.file}` }

  let raw: unknown
  try {
    raw = JSON.parse(readFile(params.file))
  } catch (error) {
    return {
      status: 'failed',
      reason: `could not parse ${params.file}: ${messageOf(error)}`,
    }
  }

  const parsed = recordedRunSchema.safeParse(raw)
  if (!parsed.success)
    return {
      status: 'failed',
      reason: `invalid results file: ${reasonOf(parsed.error)}`,
    }

  const artifacts = await sendArtifacts(
    { ...params, endpoint, token },
    parsed.data,
    resultsRootDir(params.file, raw),
  )

  const client = new IngestClient({ endpoint, token, fetchImpl: params.fetchImpl })
  const result = await client.send(parsed.data)
  if (!result.ok)
    return {
      status: 'failed',
      reason: result.error ?? `ingestion returned status ${result.status ?? 'unknown'}`,
    }

  return {
    status: 'uploaded',
    receiptId: result.ack?.receiptId,
    acceptedExecutions: result.ack?.acceptedExecutions,
    deduplicated: result.ack?.deduplicated,
    artifacts,
  }
}

export const uploadCommand: CommandModule = {
  name: 'upload',
  description: 'Upload a recorded test run to the ingestion API',
  register: (program, context) => {
    program
      .command('upload')
      .description('Send a Flakemetry results file to the ingestion API')
      .argument('[file]', 'results file written by the reporter', DEFAULT_RESULTS_FILE)
      .option('--endpoint <url>', 'ingestion endpoint (overrides FLAKEMETRY_ENDPOINT)')
      .option('--token <token>', 'ingest token (overrides FLAKEMETRY_TOKEN)')
      .option('--fail-on-error', 'exit with a non-zero code if the upload fails', false)
      .action(
        async (
          file: string,
          options: { endpoint?: string; token?: string; failOnError?: boolean },
        ) => {
          context.noticeKeysWithoutEffect()
          const endpoint =
            options.endpoint ??
            context.env.FLAKEMETRY_ENDPOINT ??
            context.resolveConfig().config.endpoint
          const token = options.token ?? context.token
          const outcome = await runUpload({ file, endpoint, token })

          if (outcome.status === 'uploaded') {
            process.stdout.write(describeUpload(outcome))
            return
          }

          process.stderr.write(
            `flakemetry: upload ${outcome.status} — ${printable(outcome.reason ?? '')}\n`,
          )
          if (options.failOnError) process.exitCode = 1
        },
      )
  },
}
