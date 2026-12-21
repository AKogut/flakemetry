import { createHash, randomUUID } from 'node:crypto'

import {
  type CiProvider,
  commitShaSchema,
  type IngestRunBatch,
  MAX_ARTIFACT_BYTES,
  type RunTrigger,
  type TestStatus,
  UNKNOWN_COMMIT,
} from '@flakemetry/contracts'

import { describeRefused, uploadArtifacts } from './artifacts'
import { IngestClient, type IngestResult } from './client'
import { findCodeowners, uploadCodeowners } from './codeowners'
import { deliverSafely, notice, reasonOf } from './guard'
import { findNotificationRouting, uploadNotificationRouting } from './notifications'
import { fitIdempotencyKey } from './parts'
import type { RunContext, TestRunRecorder } from './recorder'
import { DEFAULT_BUDGET_MS, DEFAULT_TIMEOUT_MS, OutOfTime, Requests } from './requests'
import { writeResultsFile } from './results-file'
import { shouldDeliverRun } from './sampling'

export interface ShardInfo {
  current: number
  total: number
}

const prNumberFromRef = (ref: string | undefined): number | null => {
  if (!ref) return null
  const match = /refs\/pull\/(\d+)\//.exec(ref)
  return match ? Number(match[1]) : null
}

const pick = (value: string | undefined): string | undefined =>
  value && value.length > 0 ? value : undefined

const asNumber = (value: string | undefined): number | null => {
  if (!value) return null
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

interface CiSignals {
  provider: CiProvider
  commitSha?: string
  branch?: string
  runId?: string
  attempt?: string
  prNumber: number | null
  trigger: RunTrigger
  shardIndex?: number | null
  shardTotal?: number | null
}

type Env = Record<string, string | undefined>

/**
 * Every provider below already had a value in the CiProvider enum and nothing that ever
 * produced it. A run outside GitHub Actions arrived as `local` at commit "0000000" on
 * branch "local", which collapses a project's whole history onto one commit — and
 * scoring reads "same commit, different result" as flakiness, so it manufactured that
 * signal for every test. The pull-request gate and shard correlation were equally blind.
 */
const DETECTORS: ((env: Env) => CiSignals | null)[] = [
  (env) =>
    env.GITHUB_ACTIONS === 'true'
      ? {
          provider: 'github_actions',
          commitSha: pick(env.GITHUB_SHA),
          branch: pick(env.GITHUB_REF_NAME),
          runId: pick(env.GITHUB_RUN_ID),
          attempt: pick(env.GITHUB_RUN_ATTEMPT),
          prNumber: prNumberFromRef(pick(env.GITHUB_REF)),
          trigger:
            env.GITHUB_EVENT_NAME === 'pull_request'
              ? 'pull_request'
              : env.GITHUB_EVENT_NAME === 'schedule'
                ? 'schedule'
                : 'push',
        }
      : null,

  (env) =>
    env.GITLAB_CI === 'true'
      ? {
          provider: 'gitlab_ci',
          commitSha: pick(env.CI_COMMIT_SHA),
          branch: pick(env.CI_COMMIT_REF_NAME),
          runId: pick(env.CI_PIPELINE_ID),
          attempt: pick(env.CI_JOB_ID),
          prNumber: asNumber(pick(env.CI_MERGE_REQUEST_IID)),
          trigger:
            env.CI_PIPELINE_SOURCE === 'merge_request_event'
              ? 'pull_request'
              : env.CI_PIPELINE_SOURCE === 'schedule'
                ? 'schedule'
                : 'push',
          shardIndex: asNumber(pick(env.CI_NODE_INDEX)),
          shardTotal: asNumber(pick(env.CI_NODE_TOTAL)),
        }
      : null,

  (env) =>
    env.CIRCLECI === 'true'
      ? {
          provider: 'circleci',
          commitSha: pick(env.CIRCLE_SHA1),
          branch: pick(env.CIRCLE_BRANCH),
          runId: pick(env.CIRCLE_WORKFLOW_ID) ?? pick(env.CIRCLE_BUILD_NUM),
          attempt: pick(env.CIRCLE_BUILD_NUM),
          // CIRCLE_PULL_REQUEST is the pull request URL, not its number.
          prNumber: asNumber(/\/(\d+)\/?$/.exec(env.CIRCLE_PULL_REQUEST ?? '')?.[1]),
          trigger: env.CIRCLE_PULL_REQUEST ? 'pull_request' : 'push',
          // CircleCI numbers parallel containers from zero; Flakemetry counts from one.
          shardIndex: (() => {
            const raw = env.CIRCLE_NODE_INDEX
            if (raw === undefined || raw === '') return null
            const parsed = Number(raw)
            return Number.isInteger(parsed) && parsed >= 0 ? parsed + 1 : null
          })(),
          shardTotal: asNumber(pick(env.CIRCLE_NODE_TOTAL)),
        }
      : null,

  (env) =>
    pick(env.JENKINS_URL)
      ? {
          provider: 'jenkins',
          commitSha: pick(env.GIT_COMMIT),
          branch: pick(env.BRANCH_NAME) ?? pick(env.GIT_BRANCH),
          runId: pick(env.BUILD_ID) ?? pick(env.BUILD_NUMBER),
          attempt: pick(env.BUILD_NUMBER),
          prNumber: asNumber(pick(env.CHANGE_ID)),
          trigger: pick(env.CHANGE_ID) ? 'pull_request' : 'push',
        }
      : null,
]

export const detectCi = (env: Env): CiSignals | null => {
  for (const detect of DETECTORS) {
    const signals = detect(env)
    if (signals) return signals
  }
  return null
}

const shardFromEnv = (env: Env): ShardInfo | null => {
  const current = asNumber(pick(env.FLAKEMETRY_SHARD_INDEX))
  const total = asNumber(pick(env.FLAKEMETRY_SHARD_TOTAL))
  return current != null && total != null ? { current, total } : null
}

const usableShard = (shard: ShardInfo | null | undefined): ShardInfo | null =>
  shard && shard.total > 1 && shard.current >= 1 && shard.current <= shard.total ? shard : null

const resolveCommit = (...candidates: (string | undefined)[]): string => {
  const named = candidates.flatMap((candidate) => candidate?.trim() || [])
  const commit = named.find((candidate) => commitShaSchema.safeParse(candidate).success)
  if (commit) return commit
  if (named[0]) {
    notice(`the commit was left out of the run (${JSON.stringify(named[0])} is not a commit SHA)`)
  }
  return UNKNOWN_COMMIT
}

export const resolveRunContext = (
  env: Record<string, string | undefined>,
  shard?: ShardInfo | null,
): RunContext => {
  const ci = detectCi(env)
  const explicitShard = usableShard(shard) ?? usableShard(shardFromEnv(env))

  return {
    project: pick(env.FLAKEMETRY_PROJECT) ?? 'local/project',
    variant: pick(env.FLAKEMETRY_VARIANT) ?? null,
    commitSha: resolveCommit(ci?.commitSha, env.FLAKEMETRY_COMMIT_SHA),
    branch: ci?.branch ?? pick(env.FLAKEMETRY_BRANCH) ?? 'local',
    ciProvider: ci?.provider ?? 'local',
    trigger: ci?.trigger ?? 'manual',
    ciRunId: ci?.runId ?? null,
    prNumber: ci?.prNumber ?? null,
    shardIndex: explicitShard
      ? explicitShard.current
      : (ci?.shardTotal ?? 0) > 1
        ? (ci?.shardIndex ?? null)
        : null,
    shardTotal: explicitShard
      ? explicitShard.total
      : (ci?.shardTotal ?? 0) > 1
        ? (ci?.shardTotal ?? null)
        : null,
  }
}

export const buildIdempotencyKey = (
  context: RunContext,
  env: Record<string, string | undefined>,
): string => {
  const explicit = env.FLAKEMETRY_IDEMPOTENCY_KEY
  if (explicit) return fitIdempotencyKey(explicit)
  if (context.ciRunId) {
    // Fall back to the GitHub variable so a hand-built context keeps working when
    // detection finds nothing to go on.
    const attempt = detectCi(env)?.attempt ?? pick(env.GITHUB_RUN_ATTEMPT) ?? '1'
    const shard = context.shardIndex != null ? `-shard${context.shardIndex}` : ''
    const variant = context.variant
      ? `-${context.variant.replace(/[^\w.-]+/g, '-').slice(0, 40)}`
      : ''
    return fitIdempotencyKey(
      `${context.ciProvider}-${context.ciRunId}-${attempt}${shard}${variant}`,
    )
  }
  return `local-${randomUUID()}`
}

export interface FlakemetryDeliveryOptions {
  endpoint?: string
  token?: string
  outputFile?: string
  transport?: 'otlp' | 'json'
  bufferDir?: string | null
  sampleRate?: number
  timeoutMs?: number
  budgetMs?: number
  rng?: () => number
}

const resolveSampleRate = (
  options: FlakemetryDeliveryOptions,
  env: Record<string, string | undefined>,
): number => {
  if (options.sampleRate != null) return options.sampleRate
  const parsed = env.FLAKEMETRY_SAMPLE_RATE ? Number(env.FLAKEMETRY_SAMPLE_RATE) : NaN
  return Number.isFinite(parsed) ? parsed : 1
}

const resolveDuration = (
  option: number | undefined,
  variable: string | undefined,
  fallback: number,
): number => [option, Number(variable)].find((value) => value != null && value > 0) ?? fallback

interface Target {
  endpoint: string
  token: string
  requests: Requests
}

interface Skipped {
  what: string
  why: string
}

const deliverArtifacts = async (
  recorder: TestRunRecorder,
  idempotencyKey: string,
  target: Target,
  rootDir: string,
): Promise<Skipped[]> => {
  try {
    const { uploaded, skipped, refused, outOfTime } = await uploadArtifacts({
      ...target,
      idempotencyKey,
      rootDir,
      executions: recorder.recorded,
    })
    if (uploaded > 0) notice(`uploaded ${uploaded} artifact(s)`)
    if (refused) notice(describeRefused(refused))
    if (outOfTime) return [{ what: `${skipped} artifact(s)`, why: outOfTime }]
    if (skipped > 0) {
      notice(
        `${skipped} artifact(s) not sent, missing or over ${MAX_ARTIFACT_BYTES / 1024 / 1024} MB`,
      )
    }
  } catch (error) {
    notice(`artifact upload skipped (${reasonOf(error)})`)
  }
  return []
}

const refuse = (reason: string): never => {
  throw new Error(`the server did not accept it: ${reason}`)
}

const syncOne = async (what: string, sync: () => Promise<string | null>): Promise<Skipped[]> => {
  try {
    const synced = await sync()
    if (synced) notice(`synced ${synced}`)
  } catch (error) {
    if (error instanceof OutOfTime) return [{ what, why: error.message }]
    notice(`${what} sync skipped (${reasonOf(error)})`)
  }
  return []
}

const syncReporterConfig = async (
  target: Target,
  rootDir: string,
  env: Record<string, string | undefined>,
): Promise<Skipped[]> => {
  const codeowners = await syncOne('CODEOWNERS', async () => {
    const content = findCodeowners(rootDir, env)
    if (!content) return null
    await uploadCodeowners({ ...target, content, onRefused: refuse })
    return 'CODEOWNERS'
  })
  const notifications = await syncOne('notification routing', async () => {
    const routing = findNotificationRouting(rootDir)
    if (!routing) return null
    await uploadNotificationRouting({ ...target, routing, onRefused: refuse })
    return `${routing.channels.length} notification channel(s) from config`
  })
  return [...codeowners, ...notifications]
}

const CONTENT_DIGEST_LENGTH = 12

export const scopeKeyToContent = (
  idempotencyKey: string,
  recorder: TestRunRecorder,
  env: Record<string, string | undefined>,
): string => {
  if (!recorder.context.ciRunId || env.FLAKEMETRY_IDEMPOTENCY_KEY) return idempotencyKey
  if (recorder.recorded.length === 0) return idempotencyKey
  const content = recorder.recorded
    .map((test) =>
      JSON.stringify([
        test.fingerprint,
        test.status,
        test.attempt ?? 1,
        test.durationMs,
        test.startedAt,
      ]),
    )
    .sort()
    .join('\n')
  const digest = createHash('sha256').update(content).digest('hex').slice(0, CONTENT_DIGEST_LENGTH)
  return fitIdempotencyKey(idempotencyKey, `-${digest}`)
}

const flushBuffer = async (client: IngestClient): Promise<Skipped[]> => {
  try {
    const { flushed, remaining, outOfTime } = await client.flushBuffered()
    if (flushed > 0) notice(`flushed ${flushed} buffered run(s)`)
    if (outOfTime) return [{ what: `${remaining} buffered run(s)`, why: outOfTime }]
  } catch (error) {
    notice(`buffered runs not sent (${reasonOf(error)})`)
  }
  return []
}

const namesOf = (skipped: readonly Skipped[]): string => skipped.map(({ what }) => what).join(', ')

const reportSkipped = (skipped: readonly Skipped[]): void => {
  const [first] = skipped
  if (first) notice(`${namesOf(skipped)} not sent (${first.why})`)
}

const reportDelivery = (outcome: IngestResult, skipped: readonly Skipped[]): void => {
  const { otlpError } = outcome
  if (outcome.ok) {
    if (otlpError) notice(`sent as json, because the otlp export failed (${otlpError})`)
    if (outcome.ack?.deduplicated) notice('this run was already received, nothing new was stored')
    reportSkipped(skipped)
    return
  }
  const otlp = otlpError ? `, over otlp: ${otlpError}` : ''
  const buffer = outcome.buffered
    ? ', buffered'
    : outcome.bufferError
      ? `, not buffered: ${outcome.bufferError}`
      : ''
  const others = skipped.length > 0 ? `, also not sent: ${namesOf(skipped)}` : ''
  notice(`upload skipped (${outcome.error ?? `status ${outcome.status}`}${otlp}${buffer}${others})`)
}

const deliver = async (
  recorder: TestRunRecorder,
  baseIdempotencyKey: string,
  options: FlakemetryDeliveryOptions,
  env: Record<string, string | undefined>,
  rootDir: string,
): Promise<void> => {
  const requests = new Requests({
    timeoutMs: resolveDuration(
      options.timeoutMs,
      env.FLAKEMETRY_REQUEST_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS,
    ),
    budgetMs: resolveDuration(
      options.budgetMs,
      env.FLAKEMETRY_DELIVERY_BUDGET_MS,
      DEFAULT_BUDGET_MS,
    ),
  })
  const idempotencyKey = scopeKeyToContent(fitIdempotencyKey(baseIdempotencyKey), recorder, env)
  const outputFile = options.outputFile ?? env.FLAKEMETRY_OUTPUT_FILE
  const writeFile = (batch: IngestRunBatch): boolean => {
    if (!outputFile) return false
    try {
      writeResultsFile(outputFile, batch, rootDir)
      return true
    } catch (error) {
      notice(`the results file was not written (${reasonOf(error)})`)
      return false
    }
  }
  const written = writeFile(recorder.toIngestBatch(idempotencyKey))

  const endpoint = options.endpoint ?? env.FLAKEMETRY_ENDPOINT
  const token = options.token ?? env.FLAKEMETRY_TOKEN
  if (!endpoint || !token) return

  const early = { endpoint, token, requests: requests.half() }
  const skipped = await deliverArtifacts(recorder, idempotencyKey, early, rootDir)
  const batch = recorder.toIngestBatch(idempotencyKey)
  if (written) writeFile(batch)
  skipped.push(...(await syncReporterConfig(early, rootDir, env)))

  const transport = options.transport ?? (env.FLAKEMETRY_TRANSPORT === 'json' ? 'json' : 'otlp')
  const clientOptions = {
    endpoint,
    token,
    transport,
    project: recorder.context.project,
    compression: env.FLAKEMETRY_COMPRESSION === 'gzip',
    bufferDir: options.bufferDir ?? env.FLAKEMETRY_BUFFER_DIR ?? null,
  }
  skipped.push(
    ...(await flushBuffer(new IngestClient({ ...clientOptions, requests: early.requests }))),
  )

  if (!shouldDeliverRun(batch, { sampleRate: resolveSampleRate(options, env), rng: options.rng })) {
    reportSkipped(skipped)
    return
  }

  const client = new IngestClient({ ...clientOptions, requests })
  reportDelivery(await client.send(batch), skipped)
}

export const deliverRun = (
  recorder: TestRunRecorder,
  baseIdempotencyKey: string,
  options: FlakemetryDeliveryOptions,
  env: Record<string, string | undefined>,
  rootDir: string = process.cwd(),
): Promise<void> =>
  deliverSafely(() => deliver(recorder, baseIdempotencyKey, options, env, rootDir))

const VALID_STATUSES: readonly TestStatus[] = ['pass', 'fail', 'flaky', 'skip']

export const assertConformantBatch = (batch: IngestRunBatch): void => {
  if (batch.executions.length === 0) {
    throw new Error('conformance: batch has no executions')
  }
  for (const execution of batch.executions) {
    if (!execution.filePath || !execution.title) {
      throw new Error('conformance: execution is missing identity (filePath/title)')
    }
    if (!VALID_STATUSES.includes(execution.status)) {
      throw new Error(`conformance: execution has an invalid status "${execution.status}"`)
    }
    if ((execution.attempt ?? 1) < 1) {
      throw new Error('conformance: execution attempt must be >= 1')
    }
  }
}
