import { z } from 'zod'

import type { LlmProvider } from './provider'
import { type ScrubbableError, scrubError, scrubText } from './scrub'

export const rcaAnalysisSchema = z.object({
  summary: z.string().min(1),
  likelyCause: z.string().min(1),
  suggestedAction: z.string().min(1),
  confidence: z.number().min(0).max(1),
})

export type RcaAnalysis = z.infer<typeof rcaAnalysisSchema>

export interface PriorAnalysis {
  summary: string
  resolution: string
  sameRun?: boolean
  failedAt?: Date | null
}

/** How the test did in the runs before this one, newest first. */
export interface TestRecord {
  passed: number
  flaky: number
  failed: number
  last: 'pass' | 'flaky' | 'fail'
}

export interface RcaInput {
  testTitle: string
  suite: string
  filePath: string
  error: ScrubbableError
  flakyScore?: number | null
  similarPast?: readonly PriorAnalysis[]
  failedAt?: Date | null
  record?: TestRecord | null
  promptVersion?: string
}

export interface RcaAnswer {
  analysis: RcaAnalysis | null
  model: string
  tokenCost: number
  groundedIn: number
  promptVersion: string
}

export interface RcaOutcome extends RcaAnswer {
  analysis: RcaAnalysis
}

export const isReadable = (answer: RcaAnswer): answer is RcaOutcome => answer.analysis !== null

export const MAX_PRIOR_ANALYSES = 4

export const RCA_PROMPT_LIMITS = {
  name: 1_000,
  errorType: 1_000,
  errorMessage: 12_000,
  errorStack: 12_000,
  priorAnalysis: 1_500,
}

const ROLE =
  'You are a test failure root-cause analyst for a flaky-test intelligence platform. ' +
  'Given a failed test and its scrubbed error, produce a concise, actionable root-cause analysis. '

const ANSWER_FORMAT =
  'Respond with ONLY a JSON object with keys "summary", "likelyCause", "suggestedAction", and ' +
  '"confidence" (a number between 0 and 1). No prose, no markdown fences.'

const PROMPT_ON_ITS_OWN = ROLE + ANSWER_FORMAT

const PROMPT_WITH_EARLIER_ANALYSES =
  ROLE +
  'You may be shown analyses of earlier failures from the same project. Use them when they ' +
  'genuinely explain this failure, and say so in the summary; ignore them when they do not, ' +
  'rather than forcing a match. Let the confidence reflect that: higher when earlier cases ' +
  'corroborate this one, lower when the evidence is thin or the prior cases do not fit. ' +
  ANSWER_FORMAT

const ABOUT_THE_RECORD =
  'You are shown how this test did in the runs before this one. A test that usually passes has no ' +
  'cause that fails it every time, so look for what changed or what varies, and claim nothing ' +
  'about how often it fails that the record contradicts. '

const ABOUT_THE_SAME_RUN =
  'You are shown analyses of other failures in the same run. They are one event seen through ' +
  'several tests: they can point to a shared cause, but they are not a recurrence, and nobody ' +
  'could have acted on them yet. On their own they are no reason for a higher confidence. '

const ABOUT_OTHER_RUNS =
  'You are shown analyses of failures in other runs of the same project. Use them when they ' +
  'genuinely explain this failure, and say so in the summary; ignore them when they do not, ' +
  'rather than forcing a match. Whether anyone followed their advice is unknown. Let the ' +
  'confidence be higher when they corroborate this failure, and lower when the evidence is thin ' +
  'or they do not fit. '

export const RCA_PROMPT_VERSIONS: Record<string, string> = {
  v1: PROMPT_ON_ITS_OWN,
  v2: PROMPT_WITH_EARLIER_ANALYSES,
  v3: PROMPT_ON_ITS_OWN,
  v4: PROMPT_ON_ITS_OWN,
}

const VERSIONS_WITHOUT_EVIDENCE = new Set(['v1', 'v2', 'v3'])

export const RCA_PROMPT_VERSIONS_WITH_HISTORY: Record<string, string> = {
  v3: PROMPT_WITH_EARLIER_ANALYSES,
}

/** Stamped onto every report, so a change in eval numbers can be attributed to a prompt. */
export const ACTIVE_RCA_PROMPT_VERSION = 'v4'

export const RCA_SYSTEM_PROMPT = RCA_PROMPT_VERSIONS[ACTIVE_RCA_PROMPT_VERSION] as string

export interface RcaRequest {
  system: string
  prompt: string
  promptVersion: string
  groundedIn: number
}

const priorsOf = (input: RcaInput): readonly PriorAnalysis[] =>
  (input.similarPast ?? []).slice(0, MAX_PRIOR_ANALYSES)

const versionOf = (input: RcaInput): string => input.promptVersion ?? ACTIVE_RCA_PROMPT_VERSION

export const buildRcaSystemPrompt = (input: RcaInput): string => {
  const version = versionOf(input)
  const priors = priorsOf(input)
  if (VERSIONS_WITHOUT_EVIDENCE.has(version)) {
    const withHistory = priors.length > 0 ? RCA_PROMPT_VERSIONS_WITH_HISTORY[version] : undefined
    return withHistory ?? (RCA_PROMPT_VERSIONS[version] as string)
  }
  return [
    ROLE,
    input.record ? ABOUT_THE_RECORD : '',
    priors.some((prior) => prior.sameRun) ? ABOUT_THE_SAME_RUN : '',
    priors.some((prior) => !prior.sameRun) ? ABOUT_OTHER_RUNS : '',
    ANSWER_FORMAT,
  ].join('')
}

const HOUR_MS = 3_600_000

const counted = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? '' : 's'}`

const distance = (prior: Date | null | undefined, failure: Date | null | undefined): string => {
  if (!prior || !failure) return 'at an unknown time'
  const hours = (failure.getTime() - prior.getTime()) / HOUR_MS
  const away = Math.abs(hours)
  if (away < 1) return 'within an hour of this one'
  const length =
    away < 48 ? counted(Math.round(away), 'hour') : counted(Math.round(away / 24), 'day')
  return `${length} ${hours > 0 ? 'before' : 'after'} this one`
}

const recordLine = ({ passed, flaky, failed, last }: TestRecord): string => {
  const outcomes = { pass: 'passed', flaky: 'passed on a retry', fail: 'failed' }
  return (
    `Runs before this one (the last ${passed + flaky + failed}): passed ${passed}, ` +
    `passed on a retry ${flaky}, failed ${failed}. The latest of them ${outcomes[last]}.`
  )
}

const evidenceLines = (input: RcaInput): string[] => {
  const priors = priorsOf(input)
  const sameRun = priors.filter((prior) => prior.sameRun)
  const otherRuns = priors.filter((prior) => !prior.sameRun)
  const lines: string[] = []
  if (input.record) lines.push('', recordLine(input.record))
  if (sameRun.length > 0) {
    lines.push('', `Other failures in the same run (${sameRun.length}):`)
    sameRun.forEach((prior, index) => {
      lines.push(`${index + 1}. Analysis: ${prior.summary}`, `   Advice: ${prior.resolution}`)
    })
  }
  if (otherRuns.length > 0) {
    lines.push('', `Failures in other runs of this project (${otherRuns.length}):`)
    otherRuns.forEach((prior, index) => {
      lines.push(
        `${index + 1}. Failed ${distance(prior.failedAt, input.failedAt)}. Analysis: ${prior.summary}`,
        `   Advice: ${prior.resolution}`,
      )
    })
  }
  return lines
}

const undatedLines = (input: RcaInput): string[] => {
  const priors = priorsOf(input)
  if (priors.length === 0) return []
  return [
    '',
    `Earlier failures in this project (${priors.length}), most recent first:`,
    ...priors.flatMap((prior, index) => [
      `${index + 1}. Cause: ${prior.summary}`,
      `   Resolution: ${prior.resolution}`,
    ]),
  ]
}

const scrubInput = (input: RcaInput): RcaInput => ({
  ...input,
  testTitle: scrubText(input.testTitle),
  suite: scrubText(input.suite),
  filePath: scrubText(input.filePath),
  error: scrubError(input.error),
  similarPast: input.similarPast?.map((prior) => ({
    ...prior,
    summary: scrubText(prior.summary),
    resolution: scrubText(prior.resolution),
  })),
})

const ROOM_FOR_THE_NOTE = 60

const withoutMiddle = (text: string, limit: number): string => {
  if (text.length <= limit) return text
  const half = Math.floor((limit - ROOM_FOR_THE_NOTE) / 2)
  const start = text.slice(0, half).replace(/[\uD800-\uDBFF]$/, '')
  const end = text.slice(-half).replace(/^[\uDC00-\uDFFF]/, '')
  const leftOut = text.length - start.length - end.length
  return `${start} [... ${leftOut} characters left out here ...] ${end}`
}

const cutInput = (input: RcaInput): RcaInput => {
  const { name, errorType, errorMessage, errorStack, priorAnalysis } = RCA_PROMPT_LIMITS
  const { type, message, stack } = input.error
  return {
    ...input,
    testTitle: withoutMiddle(input.testTitle, name),
    suite: withoutMiddle(input.suite, name),
    filePath: withoutMiddle(input.filePath, name),
    error: {
      type: type == null ? type : withoutMiddle(type, errorType),
      message: withoutMiddle(message, errorMessage),
      stack: stack == null ? stack : withoutMiddle(stack, errorStack),
    },
    similarPast: input.similarPast?.map((prior) => ({
      ...prior,
      summary: withoutMiddle(prior.summary, priorAnalysis),
      resolution: withoutMiddle(prior.resolution, priorAnalysis),
    })),
  }
}

export const buildRcaPrompt = (raw: RcaInput): string => {
  const input = cutInput(scrubInput(raw))
  const { error } = input
  const lines = [`Test: ${input.suite} › ${input.testTitle}`, `File: ${input.filePath}`]
  if (input.flakyScore != null) lines.push(`Current flaky score: ${input.flakyScore.toFixed(2)}`)
  lines.push(`Error type: ${error.type ?? 'unknown'}`, `Error message: ${error.message}`)
  if (error.stack) lines.push(`Stack:\n${error.stack}`)
  const evidence = VERSIONS_WITHOUT_EVIDENCE.has(versionOf(input)) ? undatedLines : evidenceLines
  return [...lines, ...evidence(input)].join('\n')
}

export const parseRcaAnalysis = (text: string): RcaAnalysis | null => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    const parsed = rcaAnalysisSchema.safeParse(JSON.parse(text.slice(start, end + 1)))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export const buildRcaRequest = (input: RcaInput): RcaRequest => ({
  system: buildRcaSystemPrompt(input),
  prompt: buildRcaPrompt(input),
  promptVersion: versionOf(input),
  groundedIn: priorsOf(input).length,
})

const BYTES_PER_TOKEN = 3

export const estimateTokens = ({ system, prompt }: RcaRequest): number =>
  Math.ceil((Buffer.byteLength(system) + Buffer.byteLength(prompt)) / BYTES_PER_TOKEN)

export interface AnalyzeOptions {
  signal?: AbortSignal
}

export const requestAnalysis = async (
  provider: LlmProvider,
  { system, prompt, promptVersion, groundedIn }: RcaRequest,
  options: AnalyzeOptions = {},
): Promise<RcaAnswer> => {
  const result = await provider.complete({
    system,
    prompt,
    maxTokens: 1024,
    ...(options.signal ? { signal: options.signal } : {}),
  })
  return {
    analysis: parseRcaAnalysis(result.text),
    model: provider.model,
    tokenCost: result.inputTokens + result.outputTokens,
    groundedIn,
    promptVersion,
  }
}

export const analyzeFailure = async (
  provider: LlmProvider,
  input: RcaInput,
  options: AnalyzeOptions = {},
): Promise<RcaAnswer> => requestAnalysis(provider, buildRcaRequest(input), options)
