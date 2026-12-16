import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { gunzipSync } from 'node:zlib'

import {
  ACTIVE_RCA_PROMPT_VERSION,
  analyzeFailure,
  type LlmProvider,
  type LlmResult,
  type RcaAnalysis,
  rcaAnalysisSchema,
  resolveProvider,
} from '@flakemetry/ai'
import { type IngestRunBatch, ingestRunBatchSchema } from '@flakemetry/contracts'

import { type FailureRecord, rcaInputFor, signFailure } from './rca'

export const DEFAULT_TRIAL_SIGNATURES = 10
export const MAX_TRIAL_SIGNATURES = 25

const EXCERPT_CHARS = 600
const RESPONSE_CHARS = 400

export interface TrialArgs {
  history: string
  signatures: number
  requested: number
  out?: string
  summary?: string
}

export type TrialArgsResult = { ok: true; args: TrialArgs } | { ok: false; reason: string }

export const parseTrialArgs = (argv: readonly string[]): TrialArgsResult => {
  const flag = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`)
    if (index < 0) return undefined
    const value = argv[index + 1]
    return value === undefined || value.startsWith('--') ? undefined : value
  }

  const history = flag('history')
  if (!history) return { ok: false, reason: '--history <directory> is required' }

  const raw = flag('signatures')
  const requested = raw === undefined ? DEFAULT_TRIAL_SIGNATURES : Number(raw)
  if (!Number.isInteger(requested) || requested < 1) {
    return { ok: false, reason: `--signatures must be a whole number above 0, got "${raw}"` }
  }

  return {
    ok: true,
    args: {
      history,
      signatures: Math.min(requested, MAX_TRIAL_SIGNATURES),
      requested,
      out: flag('out'),
      summary: flag('summary'),
    },
  }
}

export interface HistoryBatch {
  project: string
  source: string
  batch: IngestRunBatch
}

export const readHistory = (root: string): HistoryBatch[] =>
  readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort()
    .flatMap((project) =>
      readdirSync(join(root, project))
        .filter((name) => name.endsWith('.json.gz'))
        .sort()
        .map((source) => ({
          project,
          source,
          batch: ingestRunBatchSchema.parse(
            JSON.parse(gunzipSync(readFileSync(join(root, project, source))).toString('utf8')),
          ),
        })),
    )

export type TrialFailure = Omit<FailureRecord, 'executionId'>

export interface SignatureCandidate {
  project: string
  hash: string
  occurrences: number
  tests: number
  firstSeen: string
  failure: TrialFailure
  message: string
  stack: string | null
}

export const collectSignatures = (
  batches: readonly HistoryBatch[],
): Map<string, SignatureCandidate[]> => {
  const byProject = new Map<string, Map<string, SignatureCandidate & { titles: Set<string> }>>()

  for (const { project, source, batch } of batches) {
    const signatures = byProject.get(project) ?? new Map()
    byProject.set(project, signatures)
    for (const execution of batch.executions) {
      if (!execution.error) continue
      const failure: TrialFailure = {
        filePath: execution.filePath,
        suite: execution.suite,
        title: execution.title,
        errorType: execution.error.type ?? null,
        errorMessage: execution.error.message,
        errorStack: execution.error.stack ?? null,
      }
      const signed = signFailure(failure)
      const hash = signed.signature.normalizedHash
      const known = signatures.get(hash)
      if (known) {
        known.occurrences += 1
        known.titles.add(failure.title)
        continue
      }
      signatures.set(hash, {
        project,
        hash,
        occurrences: 1,
        tests: 0,
        titles: new Set([failure.title]),
        firstSeen: source,
        failure,
        message: signed.message,
        stack: signed.stack,
      })
    }
  }

  return new Map(
    [...byProject.entries()]
      .filter(([, signatures]) => signatures.size > 0)
      .map(([project, signatures]) => [
        project,
        [...signatures.values()]
          .map(({ titles, ...candidate }) => ({ ...candidate, tests: titles.size }))
          .sort(
            (a, b) =>
              b.occurrences - a.occurrences ||
              a.firstSeen.localeCompare(b.firstSeen) ||
              a.hash.localeCompare(b.hash),
          ),
      ]),
  )
}

export const pickSignatures = <T>(
  byProject: ReadonlyMap<string, readonly T[]>,
  limit: number,
): T[] => {
  const queues = [...byProject.keys()].sort().map((project) => byProject.get(project) ?? [])
  const deepest = Math.max(0, ...queues.map((queue) => queue.length))
  const picked: T[] = []
  for (let rank = 0; rank < deepest && picked.length < limit; rank += 1) {
    for (const queue of queues) {
      const candidate = queue[rank]
      if (candidate && picked.length < limit) picked.push(candidate)
    }
  }
  return picked
}

export const explainUnparsed = (text: string): string => {
  if (text.trim() === '') return 'the model answered with nothing'
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return 'the answer holds no JSON object'
  let value: unknown
  try {
    value = JSON.parse(text.slice(start, end + 1))
  } catch {
    return 'the answer is not valid JSON'
  }
  const parsed = rcaAnalysisSchema.safeParse(value)
  if (parsed.success) return 'the answer did not parse'
  const issues = parsed.error.issues.map(
    (issue) => `${issue.path.join('.') || 'the object'}: ${issue.message}`,
  )
  return `the JSON does not match the analysis schema (${issues.join('; ')})`
}

export interface TrialEntry {
  project: string
  hash: string
  occurrences: number
  tests: number
  firstSeen: string
  test: string
  filePath: string
  errorType: string | null
  message: string
  stack: string | null
  excerpt: string
  seconds: number
  inputTokens: number | null
  outputTokens: number | null
  analysis: RcaAnalysis | null
  problem: string | null
  response: string | null
}

const clip = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit)}…` : text

const excerptOf = (candidate: SignatureCandidate): string =>
  clip(
    candidate.stack ? `${candidate.message}\n${candidate.stack}` : candidate.message,
    EXCERPT_CHARS,
  )

const recordingProvider = (provider: LlmProvider) => {
  let last: LlmResult | null = null
  const recorder: LlmProvider = {
    name: provider.name,
    model: provider.model,
    async complete(request) {
      last = await provider.complete(request)
      return last
    },
  }
  return { provider: recorder, last: (): LlmResult | null => last }
}

export const runTrial = async (
  provider: LlmProvider,
  candidates: readonly SignatureCandidate[],
  options: { clock?: () => number; onEntry?: (entry: TrialEntry, index: number) => void } = {},
): Promise<TrialEntry[]> => {
  const clock = options.clock ?? (() => performance.now())
  const entries: TrialEntry[] = []

  for (const candidate of candidates) {
    const recorder = recordingProvider(provider)
    const started = clock()
    let analysis: RcaAnalysis | null = null
    let problem: string | null = null
    try {
      const outcome = await analyzeFailure(
        recorder.provider,
        rcaInputFor(candidate.failure, { similarPast: [] }),
      )
      analysis = outcome?.analysis ?? null
      if (!outcome) problem = explainUnparsed(recorder.last()?.text ?? '')
    } catch (error) {
      problem = `the request failed: ${error instanceof Error ? error.message : String(error)}`
    }
    const seconds = (clock() - started) / 1000
    const result = recorder.last()

    const entry: TrialEntry = {
      project: candidate.project,
      hash: candidate.hash,
      occurrences: candidate.occurrences,
      tests: candidate.tests,
      firstSeen: candidate.firstSeen,
      test: candidate.failure.suite
        ? `${candidate.failure.suite} › ${candidate.failure.title}`
        : candidate.failure.title,
      filePath: candidate.failure.filePath,
      errorType: candidate.failure.errorType,
      message: candidate.message,
      stack: candidate.stack,
      excerpt: excerptOf(candidate),
      seconds,
      inputTokens: result?.inputTokens ?? null,
      outputTokens: result?.outputTokens ?? null,
      analysis,
      problem,
      response: analysis || !result ? null : clip(result.text, RESPONSE_CHARS),
    }
    entries.push(entry)
    options.onEntry?.(entry, entries.length - 1)
  }

  return entries
}

export const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

export interface TrialReport {
  provider: string
  model: string
  temperature: number | null
  promptVersion: string
  host: { cpu: string; cpus: number; memoryGb: number }
  signaturesInHistory: Record<string, number>
  requested: number
  totals: {
    analysed: number
    parsed: number
    unparsed: number
    medianSeconds: number
    maxSeconds: number
    totalSeconds: number
  }
  entries: TrialEntry[]
}

export const buildReport = (
  provider: Pick<LlmProvider, 'name' | 'model' | 'temperature'>,
  byProject: ReadonlyMap<string, readonly SignatureCandidate[]>,
  requested: number,
  entries: TrialEntry[],
  host: TrialReport['host'] = {
    cpu: cpus()[0]?.model ?? 'unknown',
    cpus: cpus().length,
    memoryGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
  },
): TrialReport => {
  const seconds = entries.map((entry) => entry.seconds)
  const parsed = entries.filter((entry) => entry.analysis).length
  return {
    provider: provider.name,
    model: provider.model,
    temperature: provider.temperature ?? null,
    promptVersion: ACTIVE_RCA_PROMPT_VERSION,
    host,
    signaturesInHistory: Object.fromEntries(
      [...byProject.entries()].map(([project, candidates]) => [project, candidates.length]),
    ),
    requested,
    totals: {
      analysed: entries.length,
      parsed,
      unparsed: entries.length - parsed,
      medianSeconds: median(seconds),
      maxSeconds: Math.max(0, ...seconds),
      totalSeconds: seconds.reduce((sum, value) => sum + value, 0),
    },
    entries,
  }
}

const fenced = (text: string): string => {
  const longest = Math.max(0, ...[...text.matchAll(/~+/g)].map((match) => match[0].length))
  const fence = '~'.repeat(Math.max(3, longest + 1))
  return `${fence}text\n${text}\n${fence}`
}

export const inline = (text: string): string =>
  text.replace(/\s+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').trim()

const secondsOf = (value: number): string => `${value.toFixed(1)} s`

const renderEntry = (entry: TrialEntry, index: number): string => {
  const lines = [
    `### ${index + 1}. ${entry.project} · \`${entry.hash.slice(0, 8)}\``,
    '',
    `${inline(entry.test)} (\`${inline(entry.filePath)}\`). Seen ${entry.occurrences} times across ${entry.tests} test(s), first in \`${entry.firstSeen}\`.`,
    '',
    fenced(entry.excerpt),
    '',
  ]
  if (entry.analysis) {
    lines.push(
      `- **Likely cause:** ${inline(entry.analysis.likelyCause)}`,
      `- **Suggested action:** ${inline(entry.analysis.suggestedAction)}`,
      `- **Confidence:** ${entry.analysis.confidence}`,
    )
  } else {
    lines.push(`- **Not parsed:** ${inline(entry.problem ?? 'no answer')}`)
  }
  lines.push(`- **Time:** ${secondsOf(entry.seconds)}`)
  if (entry.response) lines.push('', fenced(entry.response))
  return lines.join('\n')
}

export const renderSummary = (report: TrialReport): string => {
  const inHistory = Object.entries(report.signaturesInHistory)
    .map(([project, count]) => `${project} ${count}`)
    .join(', ')
  const capped =
    report.requested > MAX_TRIAL_SIGNATURES
      ? ` ${report.requested} were asked for and the cap is ${MAX_TRIAL_SIGNATURES}.`
      : ''
  return [
    '## Root-cause analysis of real demo failures',
    '',
    `\`${inline(report.model)}\` through ${report.provider}, prompt ${report.promptVersion}, on ${report.host.cpus} × ${inline(report.host.cpu)} with ${report.host.memoryGb} GB. Distinct signatures in the history: ${inHistory}.${capped}`,
    '',
    ...report.entries.map((entry, index) => `${renderEntry(entry, index)}\n`),
    '### Totals',
    '',
    '| | |',
    '| --- | --- |',
    `| Model | \`${inline(report.model)}\` (${report.provider}) |`,
    `| Temperature | ${report.temperature ?? "the provider's own"} |`,
    `| Prompt version | ${report.promptVersion} |`,
    `| Parsed | ${report.totals.parsed} of ${report.totals.analysed} |`,
    `| Not parsed | ${report.totals.unparsed} |`,
    `| Median per signature | ${secondsOf(report.totals.medianSeconds)} |`,
    `| Slowest signature | ${secondsOf(report.totals.maxSeconds)} |`,
    `| All signatures | ${secondsOf(report.totals.totalSeconds)} |`,
    '',
  ].join('\n')
}

const main = async (): Promise<void> => {
  const parsed = parseTrialArgs(process.argv.slice(2))
  if (!parsed.ok) {
    process.stderr.write(`worker: ${parsed.reason}\n`)
    process.exitCode = 1
    return
  }
  const { history, signatures, requested, out, summary } = parsed.args

  const provider = resolveProvider(process.env)
  if (!provider) {
    process.stderr.write(
      'worker: no LLM provider configured — set FLAKEMETRY_AI_* to run a trial\n',
    )
    process.exitCode = 1
    return
  }

  const byProject = collectSignatures(readHistory(history))
  const picked = pickSignatures(byProject, signatures)
  if (picked.length === 0) {
    process.stderr.write(`worker: no failures with an error in ${history}\n`)
    process.exitCode = 1
    return
  }

  const entries = await runTrial(provider, picked, {
    onEntry: (entry, index) =>
      process.stdout.write(
        `worker: ${index + 1}/${picked.length} ${entry.project} ${entry.hash.slice(0, 8)} ` +
          `${entry.analysis ? 'parsed' : `not parsed (${entry.problem})`} in ${secondsOf(entry.seconds)}\n`,
      ),
  })
  const report = buildReport(provider, byProject, requested, entries)

  if (out) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
  }
  if (summary) appendFileSync(summary, renderSummary(report))

  process.stdout.write(
    `worker: ${report.model} parsed ${report.totals.parsed} of ${report.totals.analysed}, ` +
      `median ${secondsOf(report.totals.medianSeconds)}, slowest ${secondsOf(report.totals.maxSeconds)}\n`,
  )
  if (report.totals.parsed === 0) {
    process.stderr.write('worker: no analysis parsed\n')
    process.exitCode = 1
  }
}

if (process.argv[1]?.endsWith('rca-trial.ts') || process.argv[1]?.endsWith('rca-trial.js')) {
  void main()
}
