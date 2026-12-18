import { isKnownCommit, type ReasonCode, type TestStatus } from '@flakemetry/contracts'

import { computeErrorSignature } from './error-signature'

export const SCORING_MODEL_VERSION = '0.6.0'

export interface ExecutionPoint {
  status: TestStatus
  commitSha: string
  attempt: number
  startedAt: Date
  runId?: string
  runFailureCount?: number
  inMassFailure?: boolean
  inSharedFailure?: boolean
}

export interface ScoringConfig {
  now: Date
  threshold?: number
  minSamples?: number
  halfLifeDays?: number
  priorAlpha?: number
  priorBeta?: number
  windowSize?: number
}

export interface FlakyScoreResult {
  score: number
  flipRate: number
  passOnRerunRate: number
  sameShaVariance: number
  entropy: number
  failIsolation: number
  reasonCodes: ReasonCode[]
  quarantineCandidate: boolean
  modelVersion: string
  sampleSize: number
}

const DEFAULTS = {
  threshold: 0.8,
  minSamples: 5,
  halfLifeDays: 14,
  priorAlpha: 1,
  priorBeta: 1,
  windowSize: 500,
}

const WEIGHTS = {
  sameShaVariance: 0.4,
  instability: 0.2,
  flipRate: 0.15,
  passOnRerunRate: 0.1,
  entropy: 0.1,
  failIsolation: 0.05,
}

export const MASS_FAILURE = { minFailures: 5, minShare: 0.5 } as const

export const isMassFailureRun = (run: { failed: number; executed: number }): boolean =>
  run.failed >= MASS_FAILURE.minFailures && run.failed / run.executed >= MASS_FAILURE.minShare

export const SHARED_FAILURE = { minTests: 5, minShare: 0.1 } as const

export interface RunFailure {
  testId: string
  message: string | null
  recoveredInRun: boolean
}

export const findSharedFailures = (
  failures: readonly RunFailure[],
  executed: number,
): Set<string> => {
  const testsByError = new Map<string, string[]>()
  for (const { testId, message, recoveredInRun } of failures) {
    if (recoveredInRun || !message) continue
    const { template } = computeErrorSignature(message)
    const tests = testsByError.get(template) ?? []
    tests.push(testId)
    testsByError.set(template, tests)
  }

  const shared = new Set<string>()
  for (const tests of testsByError.values()) {
    if (tests.length < SHARED_FAILURE.minTests) continue
    if (tests.length / executed < SHARED_FAILURE.minShare) continue
    for (const testId of tests) shared.add(testId)
  }
  return shared
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

const isGreen = (status: TestStatus): boolean => status === 'pass' || status === 'flaky'
const isRed = (status: TestStatus): boolean => status === 'fail'

const DAY_MS = 86_400_000

const percent = (value: number): number => Math.round(value * 100)

const hasDifferentResults = (graded: readonly TestStatus[]): boolean =>
  graded.includes('flaky') || (graded.some(isGreen) && graded.some(isRed))

const computeSameShaVariance = (byCommit: readonly TestStatus[][]): number => {
  let comparable = 0
  let mixed = 0
  for (const statuses of byCommit) {
    const graded = statuses.filter((status) => status !== 'skip')
    const different = hasDifferentResults(graded)
    if (graded.length < 2 && !different) continue
    comparable += 1
    if (different) mixed += 1
  }
  return comparable === 0 ? 0 : mixed / comparable
}

const computeFlipRate = (ordered: TestStatus[]): number => {
  const graded = ordered.filter((status) => status !== 'skip')
  if (graded.length < 2) return 0
  let transitions = 0
  for (let i = 1; i < graded.length; i += 1) {
    if (isGreen(graded[i]!) !== isGreen(graded[i - 1]!)) transitions += 1
  }
  return transitions / (graded.length - 1)
}

type GroupKey = string | ExecutionPoint

const sameCode = (point: ExecutionPoint): GroupKey =>
  isKnownCommit(point.commitSha) ? point.commitSha : (point.runId ?? point)

const sameRun = (point: ExecutionPoint): GroupKey => point.runId ?? sameCode(point)

const groupPoints = (
  points: readonly ExecutionPoint[],
  keyOf: (point: ExecutionPoint) => GroupKey,
): ExecutionPoint[][] => {
  const groups = new Map<GroupKey, ExecutionPoint[]>()
  for (const point of points) {
    const key = keyOf(point)
    const group = groups.get(key) ?? []
    group.push(point)
    groups.set(key, group)
  }
  return [...groups.values()]
}

const computePassOnRerun = (points: readonly ExecutionPoint[]): number => {
  let retried = 0
  let recovered = 0
  for (const run of groupPoints(points, sameRun)) {
    const ordered = [...run].sort((a, b) => a.attempt - b.attempt)
    ordered.forEach((point, index) => {
      const previous = ordered[index - 1]
      if (previous && point.attempt > previous.attempt && isRed(previous.status)) {
        retried += 1
        if (isGreen(point.status)) recovered += 1
      } else if (point.status === 'flaky') {
        retried += 1
        recovered += 1
      }
    })
  }
  return retried === 0 ? 0 : recovered / retried
}

const computeFailIsolation = (
  points: readonly ExecutionPoint[],
): { ratio: number; failures: number } => {
  const failures = points.filter((point) => isRed(point.status))
  const withContext = failures.filter((point) => point.runFailureCount != null)
  if (withContext.length === 0) return { ratio: 0, failures: failures.length }
  const isolated = withContext.filter((point) => (point.runFailureCount ?? 0) <= 1).length
  return { ratio: isolated / withContext.length, failures: failures.length }
}

const computeEntropy = (green: number, red: number): number => {
  const total = green + red
  if (total === 0) return 0
  const pGreen = green / total
  const pRed = red / total
  const term = (p: number) => (p === 0 ? 0 : -p * Math.log2(p))
  return term(pGreen) + term(pRed)
}

export type SetAsideKind = 'mass' | 'shared'

export const SET_ASIDE_REASON: Readonly<Record<SetAsideKind, { code: string; because: string }>> = {
  mass: {
    code: 'MASS_FAILURES_SET_ASIDE',
    because: 'most of the suite failed in the same run',
  },
  shared: {
    code: 'SHARED_FAILURES_SET_ASIDE',
    because:
      'many tests failed with the same error in one run and this test passed on that commit in another',
  },
}

type SetAsideCounts = Record<SetAsideKind, number>

const setAsideAs = (point: ExecutionPoint): SetAsideKind | null => {
  if (!isRed(point.status)) return null
  if (point.inMassFailure) return 'mass'
  return point.inSharedFailure ? 'shared' : null
}

const setAsideReasons = (counts: SetAsideCounts): ReasonCode[] =>
  (['mass', 'shared'] as const)
    .filter((kind) => counts[kind] > 0)
    .map((kind) => ({
      code: SET_ASIDE_REASON[kind].code,
      message: `${counts[kind]} failure(s) not counted, because ${SET_ASIDE_REASON[kind].because}`,
    }))

const buildReasonCodes = (signals: {
  passOnRerunRate: number
  sameShaVariance: number
  flipRate: number
  sameShaMixedCommits: number
  instability: number
  entropy: number
  failIsolation: number
  failures: number
  setAside: SetAsideCounts
  sampleSize: number
}): ReasonCode[] => {
  const codes: ReasonCode[] = []
  if (signals.sameShaVariance > 0) {
    codes.push({
      code: 'SAME_SHA_VARIANCE',
      message: `different results on ${signals.sameShaMixedCommits} identical commit(s)`,
    })
  }
  if (signals.instability > 0.35 && signals.failures > 0) {
    codes.push({
      code: 'RECENT_INSTABILITY',
      message: `recently unstable — ${percent(signals.instability)}% time-decayed failure weight`,
    })
  }
  if (signals.flipRate > 0.3) {
    codes.push({
      code: 'HIGH_FLIP_RATE',
      message: `flipped pass/fail at ${percent(signals.flipRate)}% of run transitions`,
    })
  }
  if (signals.passOnRerunRate > 0.2) {
    codes.push({
      code: 'PASS_ON_RERUN',
      message: `passed on rerun in ${percent(signals.passOnRerunRate)}% of retried runs`,
    })
  }
  if (signals.entropy > 0.5) {
    codes.push({
      code: 'MIXED_OUTCOMES',
      message: `unpredictable pass/fail mix (entropy ${signals.entropy.toFixed(2)} of 1.00)`,
    })
  }
  if (signals.failIsolation > 0.5 && signals.failures >= 2) {
    codes.push({
      code: 'FAIL_ISOLATION',
      message: `failed alone in ${percent(signals.failIsolation)}% of failing runs, pointing at the test not the environment`,
    })
  }
  codes.push(...setAsideReasons(signals.setAside))
  if (codes.length === 0) {
    codes.push({
      code: 'STABLE',
      message: `no flakiness signals across ${signals.sampleSize} sample(s)`,
    })
  }
  return codes
}

export const computeFlakyScore = (
  history: readonly ExecutionPoint[],
  config: ScoringConfig,
): FlakyScoreResult => {
  const settings = { ...DEFAULTS, ...config }
  const graded = history.filter((point) => point.status !== 'skip')
  const windowed = [...graded]
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
    .slice(-settings.windowSize)
  const ordered = windowed.filter((point) => setAsideAs(point) === null)
  const setAside = {
    mass: windowed.filter((point) => setAsideAs(point) === 'mass').length,
    shared: windowed.filter((point) => setAsideAs(point) === 'shared').length,
  }

  if (ordered.length === 0) {
    return {
      score: 0,
      flipRate: 0,
      passOnRerunRate: 0,
      sameShaVariance: 0,
      entropy: 0,
      failIsolation: 0,
      reasonCodes:
        windowed.length > 0
          ? setAsideReasons(setAside)
          : [
              {
                code: 'NEVER_EXECUTED',
                message: `skipped in all ${history.length} run(s), so there is nothing to score`,
              },
            ],
      quarantineCandidate: false,
      modelVersion: SCORING_MODEL_VERSION,
      sampleSize: 0,
    }
  }

  const statusesByCommit = groupPoints(ordered, sameCode).map((points) =>
    points.map(({ status }) => status),
  )

  const sameShaVariance = computeSameShaVariance(statusesByCommit)
  const sameShaMixedCommits = statusesByCommit.filter(hasDifferentResults).length
  const flipRate = computeFlipRate(ordered.map((point) => point.status))
  const passOnRerunRate = computePassOnRerun(ordered)

  const halfLifeMs = settings.halfLifeDays * DAY_MS
  const decayConstant = Math.LN2 / halfLifeMs
  let alpha = settings.priorAlpha
  let beta = settings.priorBeta
  let greenWeighted = 0
  let redWeighted = 0
  for (const point of ordered) {
    const ageMs = Math.max(0, settings.now.getTime() - point.startedAt.getTime())
    const weight = Math.exp(-decayConstant * ageMs)
    if (isGreen(point.status)) {
      alpha += weight
      greenWeighted += 1
    } else if (isRed(point.status)) {
      beta += weight
      redWeighted += 1
    }
  }

  const stability = alpha / (alpha + beta)
  const instability = 1 - stability
  const entropy = computeEntropy(greenWeighted, redWeighted)
  const { ratio: failIsolation, failures } = computeFailIsolation(ordered)

  const sampleSize = ordered.length

  const score = clamp01(
    WEIGHTS.sameShaVariance * sameShaVariance +
      WEIGHTS.instability * instability +
      WEIGHTS.flipRate * flipRate +
      WEIGHTS.passOnRerunRate * passOnRerunRate +
      WEIGHTS.entropy * entropy +
      WEIGHTS.failIsolation * failIsolation,
  )

  const reasonCodes = buildReasonCodes({
    passOnRerunRate,
    sameShaVariance,
    flipRate,
    sameShaMixedCommits,
    instability,
    entropy,
    failIsolation,
    failures,
    setAside,
    sampleSize,
  })
  const quarantineCandidate =
    score >= (settings.threshold ?? DEFAULTS.threshold) &&
    sampleSize >= (settings.minSamples ?? DEFAULTS.minSamples)

  return {
    score,
    flipRate,
    passOnRerunRate,
    sameShaVariance,
    entropy,
    failIsolation,
    reasonCodes,
    quarantineCandidate,
    modelVersion: SCORING_MODEL_VERSION,
    sampleSize,
  }
}
