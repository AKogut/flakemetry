import { spawn } from 'node:child_process'
import { resolve } from 'node:path'

import {
  buildIdempotencyKey,
  IngestClient,
  resolveRunContext,
  TestRunRecorder,
} from '@flakemetry/sdk'

import type { CommandModule } from '../registry'
import { createTemporaryResults, DEFAULT_RESULTS_FILE, watchResults } from '../results-files'
import { describeUpload, runUpload, type UploadOutcome } from './upload'

export interface WrappedCommand {
  command: string
  args: string[]
}

/**
 * `flakemetry run -- pnpm test` and `flakemetry run pnpm test` both read naturally, so both
 * are accepted; everything after the first `--` is the command.
 */
export const parseWrappedCommand = (argv: readonly string[]): WrappedCommand | null => {
  const separator = argv.indexOf('--')
  const parts = (separator === -1 ? argv : argv.slice(separator + 1)).filter(
    (part) => part.length > 0,
  )
  const [command, ...args] = parts
  return command ? { command, args } : null
}

type Env = Record<string, string | undefined>

export type Spawner = (command: string, args: string[], env?: Env) => Promise<number>

const defaultSpawner: Spawner = (command, args, env) =>
  new Promise((done) => {
    const child = spawn(command, args, { stdio: 'inherit', shell: false, env })
    child.on('error', () => done(127))
    child.on('close', (code, signal) => done(signal ? 1 : (code ?? 1)))
  })

export interface RunResult {
  exitCode: number
  upload: UploadOutcome | null
  uploads: UploadOutcome[]
}

export interface RunParams {
  command: WrappedCommand
  file?: string
  endpoint?: string | null
  token?: string | null
  spawner?: Spawner
  upload?: (file: string) => Promise<UploadOutcome>
  reportNoTests?: () => Promise<boolean>
  fileExists?: (path: string) => boolean
  onNotice?: (message: string) => void
  env?: Env
  fetchImpl?: typeof fetch
}

const reportRunWithoutTests = async (params: RunParams): Promise<boolean> => {
  if (!params.endpoint || !params.token) return false
  const env = params.env ?? process.env
  const context = resolveRunContext(env)
  const recorder = new TestRunRecorder(context)
  const now = new Date()
  recorder.startRun(now)
  recorder.finishRun('failed', now)
  const client = new IngestClient({
    endpoint: params.endpoint,
    token: params.token,
    fetchImpl: params.fetchImpl,
  })
  const result = await client.send(recorder.toIngestBatch(buildIdempotencyKey(context, env)))
  return result.ok
}

/**
 * The wrapped command's exit code is the exit code, always. A test suite that failed must
 * still fail, and — the part that actually matters — an upload that fails must never turn a
 * green build red. Results are most worth having exactly when the suite failed, so the upload
 * runs regardless of the outcome and is only ever allowed to warn.
 */
export const runWrapped = async (params: RunParams): Promise<RunResult> => {
  const env = params.env ?? process.env
  const named = params.file || env.FLAKEMETRY_OUTPUT_FILE
  if (named) return runAndUpload(params, env, named, null)

  const temporary = createTemporaryResults()
  try {
    return await runAndUpload(params, env, DEFAULT_RESULTS_FILE, temporary?.file ?? null)
  } finally {
    temporary?.remove()
  }
}

const uploadFile = async (params: RunParams, file: string): Promise<UploadOutcome> => {
  try {
    return params.upload !== undefined
      ? await params.upload(file)
      : await runUpload({
          file,
          endpoint: params.endpoint,
          token: params.token,
          fetchImpl: params.fetchImpl,
        })
  } catch (error) {
    return { status: 'failed', reason: error instanceof Error ? error.message : String(error) }
  }
}

const runAndUpload = async (
  params: RunParams,
  env: Env,
  file: string,
  temporaryFile: string | null,
): Promise<RunResult> => {
  const spawner = params.spawner ?? defaultSpawner
  const notice = params.onNotice ?? (() => undefined)
  const exists = params.fileExists
  const written = exists ? () => (exists(file) ? [file] : []) : watchResults(file)
  const writtenTemporarily = temporaryFile ? watchResults(temporaryFile) : () => []

  const exitCode = await spawner(params.command.command, params.command.args, {
    ...env,
    FLAKEMETRY_OUTPUT_FILE: env.FLAKEMETRY_OUTPUT_FILE || resolve(temporaryFile ?? file),
  })

  const files = written()
  const temporaryFiles = writtenTemporarily()
  if (files.length + temporaryFiles.length === 0) {
    const skipped: UploadOutcome = {
      status: 'skipped',
      reason: temporaryFile ? 'the command wrote no results file' : `no results file at ${file}`,
    }
    notice(`flakemetry: nothing to upload — ${skipped.reason}`)
    if (exitCode !== 0) {
      const reported = await (
        params.reportNoTests ?? (() => reportRunWithoutTests(params))
      )().catch(() => false)
      if (reported) notice('flakemetry: reported a failed run with no tests')
    }
    return { exitCode, upload: skipped, uploads: [] }
  }

  const { FLAKEMETRY_ENDPOINT: endpoint, FLAKEMETRY_TOKEN: token } = env
  const reporterDelivers =
    Boolean(endpoint && token) &&
    (params.endpoint ?? endpoint) === endpoint &&
    (params.token ?? token) === token
  const uploads: UploadOutcome[] = []
  for (const path of [...files, ...(reporterDelivers ? [] : temporaryFiles)]) {
    const upload = await uploadFile(params, path)
    uploads.push(upload)
    if (upload.status === 'failed') {
      notice(`flakemetry: results were not uploaded — ${upload.reason ?? 'unknown reason'}`)
    }
    if (upload.status === 'skipped') {
      notice(`flakemetry: nothing uploaded — ${upload.reason ?? 'no results file'}`)
    }
  }
  if (uploads.length === 0) {
    const skipped: UploadOutcome = {
      status: 'skipped',
      reason: 'the reporter sends its own results',
    }
    return { exitCode, upload: skipped, uploads }
  }

  const upload = uploads.find((outcome) => outcome.status === 'failed') ?? uploads.at(-1) ?? null
  return { exitCode, upload, uploads }
}

export const runCommand: CommandModule = {
  name: 'run',
  description: 'Run a test command and upload its results afterwards',
  register: (program, context) => {
    program
      .command('run')
      .description('Wrap a test command: run it, upload the results, exit with its code')
      .argument('<command...>', 'the command to run, optionally after --')
      .option('--file <path>', 'results file the reporter writes (a temporary one by default)')
      .option('--endpoint <url>', 'ingestion endpoint (overrides FLAKEMETRY_ENDPOINT)')
      .option('--token <token>', 'ingest token (overrides FLAKEMETRY_TOKEN)')
      .allowUnknownOption()
      .action(
        async (parts: string[], options: { file?: string; endpoint?: string; token?: string }) => {
          const command = parseWrappedCommand(parts)
          if (!command) {
            process.stderr.write('flakemetry: nothing to run\n')
            process.exitCode = 1
            return
          }

          // Resolved without raising. A typo in flakemetry.yml must not be the reason a
          // test suite never runs: the wrapper exists so that Flakemetry can never fail a
          // build, and refusing to start the command would be the worst way to break that.
          const attempt = context.tryResolveConfig()
          if (attempt.error) {
            process.stderr.write(`flakemetry: ignoring the config — ${attempt.error}\n`)
          }
          context.noticeKeysWithoutEffect()

          const result = await runWrapped({
            command,
            file: options.file,
            endpoint:
              options.endpoint ??
              context.env.FLAKEMETRY_ENDPOINT ??
              attempt.resolved?.config.endpoint,
            token: options.token ?? context.token,
            onNotice: (message) => process.stderr.write(`${message}\n`),
          })

          for (const upload of result.uploads) {
            if (upload.status === 'uploaded') process.stdout.write(describeUpload(upload))
          }

          process.exitCode = result.exitCode
        },
      )
  },
}
