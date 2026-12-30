import { type JsonRecord, testLabel } from '@flakemetry/contracts'
import { describeAnswer, detectCi } from '@flakemetry/sdk'

import { printable, printableJson, printableLines } from '../printable'
import type { CommandModule } from '../registry'
import { askServer, NOT_FROM_FLAKEMETRY, readAnswer } from '../server-request'

export const GATE_STRICTNESS = ['off', 'new', 'any'] as const

export type GateStrictness = (typeof GATE_STRICTNESS)[number]

export const DEFAULT_GATE_RETRIES = 10

const RETRY_DELAY_MS = 3000
const MAX_UNANSWERED = 3

export interface GateTest {
  testIdentityId: string
  filePath: string
  title: string
  variant?: string | null
  params?: JsonRecord | null
  status: 'fail' | 'flaky'
  score: number | null
  quarantined: boolean
  classification: 'new_failure' | 'known_flake'
}

export interface GateProgress {
  complete: boolean
  waiting: boolean
  queuedBatches: number
  failedBatches: number
  reason: string | null
}

export interface Gate {
  commitSha: string
  branch: string
  baseBranch: string
  newFailures: number
  knownFlakes: number
  strictness: GateStrictness
  verdict: 'pass' | 'block'
  tests: GateTest[]
  progress?: GateProgress
}

export interface GateQuery {
  endpoint: string
  token: string
  commitSha: string
  baseBranch: string
  strictness: GateStrictness
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export type GateOutcome =
  | { ok: true; gate: Gate; markdown: string }
  | { ok: false; retry: boolean; unanswered?: boolean; reason: string; hint?: string }

const refusal = (answer: string): { reason: string; hint?: string } => {
  if (answer.includes('invalid_commit_sha')) {
    return {
      reason: 'the server refused the commit sha',
      hint: 'pass 7 to 40 hexadecimal characters with --commit',
    }
  }
  if (answer.includes('invalid_base_branch')) {
    return { reason: 'the server refused the base branch', hint: 'pass a branch name with --base' }
  }
  return { reason: answer }
}

const readGate = async (response: Response, query: GateQuery): Promise<GateOutcome> => {
  if (response.status === 400) {
    return { ok: false, retry: false, ...refusal(await describeAnswer(response, query.token)) }
  }
  if (response.status === 403) {
    return {
      ok: false,
      retry: false,
      reason: 'the token is valid but not allowed to read',
      hint: 'create a token with the "ingest" or "read" scope under Settings → Ingest tokens',
    }
  }
  if (response.status === 401) {
    return {
      ok: false,
      retry: false,
      reason: 'the token was rejected',
      hint: 'check FLAKEMETRY_TOKEN',
    }
  }
  if (!response.ok) {
    return {
      ok: false,
      retry: response.status === 429 || response.status >= 500,
      reason: await describeAnswer(response, query.token),
    }
  }

  const body = (await readAnswer(response)) as {
    found?: boolean
    gate?: Gate
    markdown?: string
    progress?: GateProgress
  } | null
  if (typeof body?.found !== 'boolean') return { ok: false, retry: true, ...NOT_FROM_FLAKEMETRY }
  if (!body.found || !body.gate) {
    const known = body.progress?.reason ? `, ${body.progress.reason}` : ''
    return {
      ok: false,
      retry: true,
      reason: `no processed run found for ${query.commitSha.slice(0, 7)} yet${known}`,
      hint: 'upload the results for this commit first, or raise --retries',
    }
  }
  return { ok: true, gate: body.gate, markdown: body.markdown ?? '' }
}

export const fetchGate = async (query: GateQuery): Promise<GateOutcome> => {
  const { endpoint, token, commitSha, baseBranch, strictness, timeoutMs, fetchImpl } = query
  const outcome = await askServer(
    {
      endpoint,
      path: '/v1/runs/gate',
      token,
      query: { commitSha, baseBranch, strictness },
      timeoutMs,
      fetchImpl,
    },
    (response) => readGate(response, query),
  )
  if (!('why' in outcome)) return outcome
  const { why, ...problem } = outcome
  return { ...problem, retry: why !== 'wrong endpoint', unanswered: why === 'silent' }
}

export interface GateWait extends GateQuery {
  retries?: number
  sleep?: (ms: number) => Promise<void>
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const isUnanswered = (outcome: GateOutcome): boolean => !outcome.ok && outcome.unanswered === true

const isWorthAsking = (outcome: GateOutcome): boolean =>
  outcome.ok ? outcome.gate.progress?.waiting === true : outcome.retry

export const waitForGate = async (wait: GateWait): Promise<GateOutcome> => {
  const { retries = DEFAULT_GATE_RETRIES, sleep = pause, ...query } = wait
  let outcome = await fetchGate(query)
  let unanswered = Number(isUnanswered(outcome))
  for (let attempt = 2; attempt <= retries && isWorthAsking(outcome); attempt += 1) {
    if (unanswered >= MAX_UNANSWERED) break
    await sleep(RETRY_DELAY_MS)
    const next = await fetchGate(query)
    unanswered += Number(isUnanswered(next))
    if (next.ok || !outcome.ok) outcome = next
  }
  return outcome
}

const labelOf = (test: GateTest): string =>
  test.classification === 'new_failure'
    ? 'new failure'
    : test.quarantined
      ? 'quarantined'
      : 'known flake'

const missingFrom = (gate: Gate): string | null =>
  gate.progress?.complete === false ? (gate.progress.reason ?? 'some results are missing') : null

const verdictOf = (gate: Gate): string => {
  if (gate.verdict === 'block') return 'blocked'
  return missingFrom(gate) ? 'incomplete' : 'passed'
}

export const renderGate = (gate: Gate): string => {
  const verdict = verdictOf(gate)
  const counts = `${gate.newFailures} new failure(s), ${gate.knownFlakes} known flake(s)`
  const summary = `flakemetry: gate ${verdict} against ${printable(gate.baseBranch)} — ${counts}`
  const rows = gate.tests.map((test) => {
    const score = typeof test.score === 'number' ? test.score.toFixed(2) : ' n/a'
    return printable(`  ${labelOf(test)}  ${score}  ${testLabel(test)}  ${test.filePath}`)
  })
  return [summary, ...rows].join('\n')
}

export interface GateParams {
  endpoint?: string | null
  token?: string | null
  env?: Record<string, string | undefined>
  commit?: string
  base?: string
  strictness?: string
  retries?: string
  json?: boolean
  markdown?: boolean
  failOnError?: boolean
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

export interface GateResult {
  exitCode: number
  stdout: string
  stderr: string
}

const isStrictness = (value: string): value is GateStrictness =>
  (GATE_STRICTNESS as readonly string[]).includes(value)

const refused = (message: string): GateResult => ({
  exitCode: 1,
  stdout: '',
  stderr: `flakemetry: ${message}\n`,
})

const incomplete = (gate: Gate, missing: string): string => {
  const subject = gate.verdict === 'block' ? 'the verdict is incomplete' : 'no gate verdict'
  const hint = gate.progress?.waiting ? ' (raise --retries to wait longer)' : ''
  return `flakemetry: ${subject} — ${printable(missing)}${hint}\n`
}

export const runGate = async (params: GateParams): Promise<GateResult> => {
  const env = params.env ?? {}
  const strictness = params.strictness ?? 'new'
  if (!isStrictness(strictness)) {
    return refused(`--strictness must be off, new or any, not "${strictness}"`)
  }
  const retries = Number(params.retries ?? DEFAULT_GATE_RETRIES)
  if (!Number.isInteger(retries) || retries < 1) {
    return refused(`--retries must be a whole number of 1 or more, not "${params.retries}"`)
  }
  if (params.json && params.markdown) {
    return refused('pass one of --json or --markdown, not both')
  }

  const noVerdict = (reason: string, hint?: string): GateResult => ({
    exitCode: params.failOnError ? 1 : 0,
    stdout: '',
    stderr: `flakemetry: no gate verdict — ${printable(reason)}${hint ? ` (${hint})` : ''}\n`,
  })

  if (!params.endpoint || !params.token) {
    return noVerdict(
      'endpoint and token are required',
      'set FLAKEMETRY_ENDPOINT and FLAKEMETRY_TOKEN',
    )
  }
  const commitSha = params.commit || env.FLAKEMETRY_COMMIT_SHA || detectCi(env)?.commitSha
  if (!commitSha) {
    return noVerdict('no commit to gate', 'pass --commit or set FLAKEMETRY_COMMIT_SHA')
  }
  const baseBranch = params.base || env.FLAKEMETRY_BASE_BRANCH
  if (!baseBranch) {
    return noVerdict(
      'no base branch to compare against',
      'pass --base or set FLAKEMETRY_BASE_BRANCH',
    )
  }

  const outcome = await waitForGate({
    endpoint: params.endpoint,
    token: params.token,
    commitSha,
    baseBranch,
    strictness,
    retries,
    fetchImpl: params.fetchImpl,
    sleep: params.sleep,
  })
  if (!outcome.ok) return noVerdict(outcome.reason, outcome.hint)

  const stdout = params.json
    ? printableJson(outcome.gate, 2)
    : params.markdown
      ? printableLines(outcome.markdown)
      : renderGate(outcome.gate)
  const isBlocked = outcome.gate.verdict === 'block'
  const missing = missingFrom(outcome.gate)
  return {
    exitCode: isBlocked || (missing && params.failOnError) ? 1 : 0,
    stdout: `${stdout}\n`,
    stderr: missing ? incomplete(outcome.gate, missing) : '',
  }
}

export const gateCommand: CommandModule = {
  name: 'gate',
  description: 'Fail the build when a commit brings a new failure',
  register: (program, context) => {
    program
      .command('gate')
      .description('Ask for the gate verdict of a commit and exit 1 when it blocks')
      .option('--commit <sha>', 'commit to gate (default: FLAKEMETRY_COMMIT_SHA, then the CI)')
      .option('--base <branch>', 'branch to compare against (default: FLAKEMETRY_BASE_BRANCH)')
      .option('--strictness <off|new|any>', 'what blocks the build', 'new')
      .option('--retries <n>', 'attempts while results are still to come, 3 s apart', '10')
      .option('--markdown', 'print the comment the server rendered', false)
      .option('--json', 'machine-readable output', false)
      .option(
        '--fail-on-error',
        'exit with a non-zero code when there is no verdict or it is incomplete',
        false,
      )
      .option('--endpoint <url>', 'API endpoint (overrides FLAKEMETRY_ENDPOINT)')
      .option('--token <token>', 'ingest or read token (overrides FLAKEMETRY_TOKEN)')
      .action(
        async (options: {
          commit?: string
          base?: string
          strictness?: string
          retries?: string
          markdown?: boolean
          json?: boolean
          failOnError?: boolean
          endpoint?: string
          token?: string
        }) => {
          if (!options.json) context.noticeKeysWithoutEffect()
          const endpoint =
            options.endpoint ??
            context.env.FLAKEMETRY_ENDPOINT ??
            context.resolveConfig().config.endpoint
          const result = await runGate({
            endpoint,
            token: options.token ?? context.token,
            env: context.env,
            commit: options.commit,
            base: options.base,
            strictness: options.strictness,
            retries: options.retries,
            json: options.json,
            markdown: options.markdown,
            failOnError: options.failOnError,
          })

          if (result.stdout) process.stdout.write(result.stdout)
          if (result.stderr) process.stderr.write(result.stderr)
          if (result.exitCode !== 0) process.exitCode = result.exitCode
        },
      )
  },
}
