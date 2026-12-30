import { existsSync, readFileSync } from 'node:fs'

import { type JunitRun, parseJunitXml, runEndOf, runHasFailure } from '@flakemetry/contracts'
import {
  buildIdempotencyKey,
  IngestClient,
  reasonOf,
  resolveRunContext,
  TestRunRecorder,
} from '@flakemetry/sdk'

import { printable } from '../printable'
import type { CommandModule } from '../registry'
import { reportFolders } from '../report-folder'
import { describeUpload, type UploadOutcome } from './upload'

export const DEFAULT_JUNIT_FILE = 'junit.xml'

export interface UploadRunParams {
  run: JunitRun
  endpoint: string
  token: string
  env: Record<string, string | undefined>
  fetchImpl?: typeof fetch
}

const sendRun = async (params: UploadRunParams): Promise<UploadOutcome> => {
  const { run } = params
  const startedAt = run.startedAt ? new Date(run.startedAt) : new Date()
  const context = resolveRunContext(params.env)
  const recorder = new TestRunRecorder(context)
  recorder.startRun(startedAt)
  for (const execution of run.executions) {
    recorder.record({
      filePath: execution.filePath,
      suite: execution.suite,
      title: execution.title,
      params: execution.params,
      status: execution.status,
      attempt: execution.attempt ?? 1,
      retryOfIndex: execution.retryOfIndex,
      startedAt: execution.startedAt ? new Date(execution.startedAt) : startedAt,
      durationMs: execution.durationMs,
      error: execution.error ?? null,
    })
  }
  recorder.finishRun(runHasFailure(run.executions) ? 'failed' : 'passed', runEndOf(run, startedAt))

  const batch = recorder.toIngestBatch(buildIdempotencyKey(context, params.env))
  const client = new IngestClient({
    endpoint: params.endpoint,
    token: params.token,
    fetchImpl: params.fetchImpl,
  })
  const result = await client.send(batch)
  if (!result.ok) {
    return {
      status: 'failed',
      reason: result.error ?? `ingestion returned status ${result.status ?? 'unknown'}`,
    }
  }

  return {
    status: 'uploaded',
    receiptId: result.ack?.receiptId,
    acceptedExecutions: result.ack?.acceptedExecutions,
    deduplicated: result.ack?.deduplicated,
  }
}

export const uploadParsedRun = async (params: UploadRunParams): Promise<UploadOutcome> => {
  try {
    return await sendRun(params)
  } catch (error) {
    return { status: 'failed', reason: `the run cannot be stored: ${reasonOf(error)}` }
  }
}

export interface JunitUploadParams {
  file: string
  folders?: readonly string[]
  endpoint?: string | null
  token?: string | null
  env: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  readFile?: (path: string) => string
  fileExists?: (path: string) => boolean
}

export const runJunitUpload = async (params: JunitUploadParams): Promise<UploadOutcome> => {
  const readFile = params.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  const fileExists = params.fileExists ?? existsSync

  if (!params.endpoint || !params.token) {
    return {
      status: 'skipped',
      reason: 'endpoint and token are required (set FLAKEMETRY_ENDPOINT and FLAKEMETRY_TOKEN)',
    }
  }
  if (!fileExists(params.file)) {
    return { status: 'failed', reason: `junit file not found: ${params.file}` }
  }

  let run
  try {
    run = parseJunitXml(readFile(params.file), { folders: params.folders })
  } catch (error) {
    return { status: 'failed', reason: `could not parse ${params.file}: ${reasonOf(error)}` }
  }
  if (run.executions.length === 0) {
    return { status: 'skipped', reason: `no test cases found in ${params.file}` }
  }

  return uploadParsedRun({
    run,
    endpoint: params.endpoint,
    token: params.token,
    env: params.env,
    fetchImpl: params.fetchImpl,
  })
}

export const junitCommand: CommandModule = {
  name: 'junit',
  description: 'Ingest a JUnit XML report (pytest, Go, Ruby, JUnit, …)',
  register: (program, context) => {
    program
      .command('junit')
      .description('Map a JUnit XML report onto Flakemetry conventions and upload it')
      .argument('[file]', 'JUnit XML report', DEFAULT_JUNIT_FILE)
      .option(
        '--root-dir <dir>',
        'folder the tests ran in, taken off the absolute paths in a report (default: the current folder)',
      )
      .option('--endpoint <url>', 'ingestion endpoint (overrides FLAKEMETRY_ENDPOINT)')
      .option('--token <token>', 'ingest token (overrides FLAKEMETRY_TOKEN)')
      .option('--fail-on-error', 'exit with a non-zero code if the upload fails', false)
      .action(
        async (
          file: string,
          options: { rootDir?: string; endpoint?: string; token?: string; failOnError?: boolean },
        ) => {
          context.noticeKeysWithoutEffect()
          const endpoint =
            options.endpoint ??
            context.env.FLAKEMETRY_ENDPOINT ??
            context.resolveConfig().config.endpoint
          const token = options.token ?? context.token
          const folders = reportFolders(context.cwd, options.rootDir)
          const outcome = await runJunitUpload({ file, folders, endpoint, token, env: context.env })

          if (outcome.status === 'uploaded') {
            process.stdout.write(describeUpload(outcome))
            return
          }

          process.stderr.write(
            `flakemetry: junit ${outcome.status} — ${printable(outcome.reason ?? '')}\n`,
          )
          if (options.failOnError) process.exitCode = 1
        },
      )
  },
}
