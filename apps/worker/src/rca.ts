import {
  buildRcaRequest,
  estimateTokens,
  isReadable,
  isRefusedRequest,
  type LlmProvider,
  type PriorAnalysis,
  type RcaAnswer,
  type RcaInput,
  type RcaOutcome,
  requestAnalysis,
  scrubText,
  type TestRecord,
} from '@flakemetry/ai'
import { KNOWN_ISSUE_MODEL } from '@flakemetry/contracts'
import { computeErrorSignature, type ErrorSignatureResult, errorTokens } from '@flakemetry/core'
import type { PrismaClient } from '@flakemetry/db'
import {
  MOST_REFUSED_REQUESTS,
  startOfUtcDay,
  TEST_HISTORY_LIMIT,
  TEST_HISTORY_ORDER,
  tokensSpentSince,
} from '@flakemetry/queries'

import {
  assignCluster,
  lacksWordsOf,
  recordClusterOccurrence,
  refreshSignatureTokens,
  resolveClusterThreshold,
} from './clustering'
import type { EventBus } from './events'
import { createProviderPause, type ProviderPause } from './provider-pause'
import { workerMetrics } from './telemetry'

export { resolveClusterThreshold }

export interface FailureRecord {
  executionId: string
  filePath: string
  suite: string
  title: string
  errorType: string | null
  errorMessage: string
  errorStack: string | null
}

export interface SignedFailure {
  message: string
  stack: string | null
  signature: ErrorSignatureResult
}

export const signFailure = (
  failure: Pick<FailureRecord, 'filePath' | 'errorMessage' | 'errorStack'>,
): SignedFailure => {
  const message = scrubText(failure.errorMessage)
  const stack = failure.errorStack == null ? null : scrubText(failure.errorStack)
  const { filePath } = failure
  return { message, stack, signature: computeErrorSignature(message, stack, { filePath }) }
}

export interface RcaEvidence {
  similarPast: readonly PriorAnalysis[]
  failedAt?: Date | null
  record?: TestRecord | null
}

export const rcaInputFor = (
  failure: Omit<FailureRecord, 'executionId'>,
  evidence: RcaEvidence,
): RcaInput => ({
  testTitle: failure.title,
  suite: failure.suite,
  filePath: failure.filePath,
  error: { type: failure.errorType, message: failure.errorMessage, stack: failure.errorStack },
  ...evidence,
})

export interface RcaContext {
  orgId: string
  projectId: string
  now: Date
  provider?: LlmProvider | null
  aiEnabled?: boolean
  dailyTokenBudget?: number
  events?: EventBus
  deadline?: Date
  providerPause?: ProviderPause
}

const LEASE_SPENT = "the job's lease has no time left for analysis"

const abortAt = (deadline: Date): AbortSignal => {
  const controller = new AbortController()
  setTimeout(
    () => controller.abort(new Error(LEASE_SPENT)),
    Math.max(0, deadline.getTime() - Date.now()),
  ).unref()
  return controller.signal
}

export interface AnalysisSubject {
  signatureId: string
  representative: FailureRecord
  representativeStartedAt: Date | null
  testIdentityId: string | null
  clusterId: string | null
}

export interface SimilarAnalysis extends PriorAnalysis {
  signatureId: string
}

interface SignatureGroup extends AnalysisSubject {
  isNew: boolean
}

/**
 * Reuses a cluster's known-issue answer instead of paying for a fresh analysis.
 * No notification is emitted: a failure we already recognise is
 * exactly the noise the known-issue path exists to remove.
 */
const explainFromKnownIssue = async (
  prisma: PrismaClient,
  ctx: RcaContext,
  group: SignatureGroup,
): Promise<void> => {
  if (!group.clusterId) return

  const cluster = await prisma.errorCluster.findFirst({
    where: { id: group.clusterId, projectId: ctx.projectId },
    select: { knownIssueRef: true },
  })
  const knownIssueRef = cluster?.knownIssueRef
  if (!knownIssueRef) return

  const existing = await prisma.rcaReport.findUnique({
    where: { executionId: group.representative.executionId },
    select: { id: true },
  })
  if (existing) return

  const prior = await prisma.rcaReport.findFirst({
    where: { projectId: ctx.projectId, signature: { clusterId: group.clusterId } },
    orderBy: { createdAt: 'desc' },
    select: { signatureId: true, summary: true, likelyCause: true, suggestedAction: true },
  })

  await prisma.rcaReport.create({
    data: {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      executionId: group.representative.executionId,
      executionStartedAt: group.representativeStartedAt,
      signatureId: group.signatureId,
      summary: prior ? prior.summary : `Known issue ${knownIssueRef}`,
      likelyCause: prior
        ? prior.likelyCause
        : `This failure matches a cluster already tracked as ${knownIssueRef}.`,
      suggestedAction: prior ? prior.suggestedAction : `Follow ${knownIssueRef}.`,
      confidence: 1,
      similarPast: prior
        ? [
            {
              signatureId: prior.signatureId,
              summary: prior.summary,
              resolution: prior.suggestedAction,
            },
          ]
        : [],
      llmModel: KNOWN_ISSUE_MODEL,
      tokenCost: 0,
    },
  })

  workerMetrics.rcaSkipped.add(1)
}

const PRIOR_FIELDS = {
  signatureId: true,
  summary: true,
  suggestedAction: true,
  executionStartedAt: true,
  execution: { select: { runId: true } },
} as const

const priorAnalysesOf = async (
  prisma: PrismaClient,
  projectId: string,
  subject: AnalysisSubject,
  runId: string | null,
): Promise<SimilarAnalysis[]> => {
  const sameTest = subject.testIdentityId
    ? await prisma.rcaReport.findMany({
        where: {
          projectId,
          signatureId: { not: subject.signatureId },
          execution: { testIdentityId: subject.testIdentityId },
        },
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: PRIOR_FIELDS,
      })
    : []
  const clusterSiblings = subject.clusterId
    ? await prisma.rcaReport.findMany({
        where: {
          projectId,
          signatureId: { not: subject.signatureId },
          signature: { clusterId: subject.clusterId },
          ...(subject.testIdentityId
            ? { execution: { testIdentityId: { not: subject.testIdentityId } } }
            : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: PRIOR_FIELDS,
      })
    : []

  const seenSignatures = new Set<string>()
  return [...sameTest, ...clusterSiblings]
    .filter((prior) => {
      if (seenSignatures.has(prior.signatureId)) return false
      seenSignatures.add(prior.signatureId)
      return true
    })
    .slice(0, 4)
    .map((prior) => ({
      signatureId: prior.signatureId,
      summary: prior.summary,
      resolution: prior.suggestedAction,
      sameRun: runId !== null && prior.execution?.runId === runId,
      failedAt: prior.executionStartedAt,
    }))
}

const recordOf = async (
  prisma: PrismaClient,
  projectId: string,
  testIdentityId: string,
  runId: string,
  failedAt: Date,
): Promise<TestRecord | null> => {
  const executions = await prisma.testExecution.findMany({
    where: {
      projectId,
      testIdentityId,
      runId: { not: runId },
      startedAt: { lte: failedAt },
      status: { not: 'skip' },
    },
    orderBy: TEST_HISTORY_ORDER,
    take: TEST_HISTORY_LIMIT,
    select: { runId: true, status: true },
  })
  const lastOfRun = new Map<string, string>()
  for (const { runId: run, status } of executions) {
    if (!lastOfRun.has(run)) lastOfRun.set(run, status)
  }
  const outcomes = [...lastOfRun.values()] as TestRecord['last'][]
  const last = outcomes[0]
  if (!last) return null
  const count = (outcome: TestRecord['last']): number =>
    outcomes.filter((status) => status === outcome).length
  return { passed: count('pass'), flaky: count('flaky'), failed: count('fail'), last }
}

export interface SubjectEvidence extends RcaEvidence {
  similarPast: SimilarAnalysis[]
}

export const evidenceFor = async (
  prisma: PrismaClient,
  projectId: string,
  subject: AnalysisSubject,
): Promise<SubjectEvidence> => {
  const execution = await prisma.testExecution.findUnique({
    where: { id: subject.representative.executionId },
    select: { runId: true, startedAt: true },
  })
  const similarPast = await priorAnalysesOf(prisma, projectId, subject, execution?.runId ?? null)
  const record =
    execution && subject.testIdentityId
      ? await recordOf(
          prisma,
          projectId,
          subject.testIdentityId,
          execution.runId,
          execution.startedAt,
        )
      : null
  return { similarPast, failedAt: execution?.startedAt ?? null, record }
}

export const saveAnalysis = async (
  prisma: PrismaClient,
  ctx: Pick<RcaContext, 'orgId' | 'projectId'>,
  subject: AnalysisSubject,
  similarPast: SimilarAnalysis[],
  outcome: RcaOutcome,
): Promise<void> => {
  await prisma.rcaReport.create({
    data: {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      executionId: subject.representative.executionId,
      executionStartedAt: subject.representativeStartedAt,
      signatureId: subject.signatureId,
      summary: outcome.analysis.summary,
      likelyCause: outcome.analysis.likelyCause,
      suggestedAction: outcome.analysis.suggestedAction,
      confidence: outcome.analysis.confidence,
      similarPast: similarPast.map(({ signatureId, summary, resolution }) => ({
        signatureId,
        summary,
        resolution,
      })),
      llmModel: outcome.model,
      promptVersion: outcome.promptVersion,
      tokenCost: outcome.tokenCost,
    },
  })
}

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
const CLAIM_WITHOUT_A_DEADLINE_MS = 10 * MINUTE_MS

export const waitAfterUnusedAnswers = (count: number): number =>
  Math.min(DAY_MS * 2 ** (count - 1), 7 * DAY_MS)

export const waitAfterFailedRequests = (count: number): number =>
  count < 2 ? 0 : Math.min(5 * MINUTE_MS * 2 ** (count - 2), DAY_MS)

export const MOST_REFUSALS_IN_A_ROW = 5

interface Attempts {
  unusedAnswers: number
  failedRequests: number
  refusedRequests: number
  refusedBy: string | null
}

const dueForAnalysis = async (
  prisma: PrismaClient,
  signatureIds: string[],
  now: Date,
  model: string,
): Promise<Map<string, Attempts>> => {
  const due = await prisma.errorSignature.findMany({
    where: {
      id: { in: signatureIds },
      rcaReports: { none: {} },
      AND: [
        { OR: [{ analysisAfter: null }, { analysisAfter: { lte: now } }] },
        {
          OR: [{ refusedRequests: { lt: MOST_REFUSED_REQUESTS } }, { refusedBy: { not: model } }],
        },
      ],
    },
    select: {
      id: true,
      unusedAnswers: true,
      failedRequests: true,
      refusedRequests: true,
      refusedBy: true,
    },
  })
  return new Map(due.map(({ id, ...attempts }) => [id, attempts]))
}

const claimAnalysis = async (
  prisma: PrismaClient,
  signatureId: string,
  now: Date,
  until: Date,
): Promise<boolean> => {
  const claimed = await prisma.$executeRaw`
    UPDATE error_signature
    SET analysis_after = ${until}::timestamp(3), oversized_request = NULL
    WHERE id = ${signatureId}::uuid
      AND (analysis_after IS NULL OR analysis_after <= ${now}::timestamp(3))
      AND NOT EXISTS (SELECT 1 FROM rca_report WHERE signature_id = ${signatureId}::uuid)
  `
  return claimed === 1
}

const recordUnusedAnswer = async (
  prisma: PrismaClient,
  ctx: RcaContext,
  signatureId: string,
  attempts: Attempts,
  answer: RcaAnswer,
): Promise<void> => {
  const unusedAnswers = attempts.unusedAnswers + 1
  await prisma.$transaction([
    prisma.rcaUnusedAnswer.create({
      data: {
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        signatureId,
        llmModel: answer.model,
        promptVersion: answer.promptVersion,
        tokenCost: answer.tokenCost,
      },
    }),
    prisma.errorSignature.update({
      where: { id: signatureId },
      data: {
        unusedAnswers,
        failedRequests: 0,
        refusedRequests: 0,
        refusedBy: null,
        analysisAfter: new Date(ctx.now.getTime() + waitAfterUnusedAnswers(unusedAnswers)),
      },
    }),
  ])
}

const recordFailedRequest = async (
  prisma: PrismaClient,
  ctx: RcaContext,
  signatureId: string,
  attempts: Attempts,
): Promise<void> => {
  const failedRequests = attempts.failedRequests + 1
  await prisma.errorSignature.update({
    where: { id: signatureId },
    data: {
      failedRequests,
      analysisAfter: new Date(ctx.now.getTime() + waitAfterFailedRequests(failedRequests)),
    },
  })
}

const recordRefusedRequest = async (
  prisma: PrismaClient,
  ctx: RcaContext,
  signatureId: string,
  attempts: Attempts,
  model: string,
): Promise<void> => {
  const refusedRequests = attempts.refusedBy === model ? attempts.refusedRequests + 1 : 1
  await prisma.errorSignature.update({
    where: { id: signatureId },
    data: {
      refusedRequests,
      refusedBy: model,
      failedRequests: 0,
      analysisAfter: new Date(ctx.now.getTime() + waitAfterUnusedAnswers(refusedRequests)),
    },
  })
}

const isTaken = (error: unknown): boolean => (error as { code?: string }).code === 'P2002'

interface StoredSignature {
  id: string
  clusterId: string | null
  tokens: string[]
}

const findSignature = async (
  prisma: PrismaClient,
  projectId: string,
  { normalizedHash, formerHashes, stackTemplate }: ErrorSignatureResult,
  tokens: string[],
): Promise<StoredSignature | null> => {
  const stored = () =>
    prisma.errorSignature.findUnique({
      where: { projectId_normalizedHash: { projectId, normalizedHash } },
      select: { id: true, clusterId: true, tokens: true },
    })
  const current = await stored()
  if (current && lacksWordsOf(current.tokens, tokens)) {
    await refreshSignatureTokens(prisma, current)
  }
  if (current || formerHashes.length === 0) return current
  try {
    for (const formerHash of formerHashes) {
      const { count } = await prisma.errorSignature.updateMany({
        where: { projectId, normalizedHash: formerHash },
        data: { normalizedHash, stackTemplate, tokens },
      })
      if (count > 0) break
    }
  } catch (error) {
    if (!isTaken(error)) throw error
  }
  return stored()
}

const SIGNATURE_TRANSACTION_LIMITS = { timeout: 60_000, maxWait: 15_000 }

const createSignature = async (
  prisma: PrismaClient,
  ctx: Pick<RcaContext, 'orgId' | 'projectId' | 'now'>,
  { normalizedHash, stackTemplate }: ErrorSignatureResult,
  { tokens, sampleMessage }: { tokens: string[]; sampleMessage: string },
): Promise<{ id: string; clusterId: string | null; isNew: boolean }> => {
  const { orgId, projectId, now } = ctx
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`error-signatures:${projectId}`}, 0))
    `
    const stored = await tx.errorSignature.findUnique({
      where: { projectId_normalizedHash: { projectId, normalizedHash } },
      select: { id: true, clusterId: true },
    })
    if (stored) return { ...stored, isNew: false }

    const { clusterId } = await assignCluster(
      tx,
      { orgId, projectId, now },
      { tokens, sampleMessage, threshold: resolveClusterThreshold() },
    )
    const created = await tx.errorSignature.create({
      data: {
        orgId,
        projectId,
        normalizedHash,
        sampleMessage,
        stackTemplate,
        clusterId,
        tokens,
        occurrenceCount: 0,
        firstSeenAt: now,
        lastSeenAt: now,
      },
      select: { id: true },
    })
    await recordClusterOccurrence(tx, clusterId, now)
    return { id: created.id, clusterId, isNew: true }
  }, SIGNATURE_TRANSACTION_LIMITS)
}

const countOccurrence = async (
  prisma: PrismaClient,
  executionId: string,
  signatureId: string,
  now: Date,
): Promise<boolean> => {
  const [counted] = await prisma.$queryRaw<{ linked: number }[]>`
    WITH linked AS (
      UPDATE test_execution SET error_signature_id = ${signatureId}::uuid
      WHERE id = ${executionId}::uuid
        AND error_signature_id IS DISTINCT FROM ${signatureId}::uuid
      RETURNING 1
    )
    UPDATE error_signature
    SET occurrence_count = greatest(1, occurrence_count + (SELECT count(*) FROM linked)),
        last_seen_at = ${now}::timestamp(3)
    WHERE id = ${signatureId}::uuid
    RETURNING (SELECT count(*)::int FROM linked) AS linked
  `
  return counted?.linked === 1
}

export const processFailures = async (
  prisma: PrismaClient,
  ctx: RcaContext,
  failures: FailureRecord[],
): Promise<void> => {
  if (failures.length === 0) return

  const groups = new Map<string, SignatureGroup>()

  for (const failure of failures) {
    const { message: scrubbedMessage, signature } = signFailure(failure)
    const execution = await prisma.testExecution.findUnique({
      where: { id: failure.executionId },
      select: { testIdentityId: true, startedAt: true },
    })
    const tokens = [...errorTokens(scrubbedMessage, signature.stackTemplate)]
    const existing = await findSignature(prisma, ctx.projectId, signature, tokens)
    const {
      id: signatureId,
      clusterId,
      isNew,
    } = existing
      ? { ...existing, isNew: false }
      : await createSignature(prisma, ctx, signature, { tokens, sampleMessage: scrubbedMessage })

    const isCounted = await countOccurrence(prisma, failure.executionId, signatureId, ctx.now)
    if (clusterId && !isNew && isCounted) await recordClusterOccurrence(prisma, clusterId, ctx.now)

    if (!groups.has(signature.normalizedHash))
      groups.set(signature.normalizedHash, {
        signatureId,
        representative: failure,
        representativeStartedAt: execution?.startedAt ?? null,
        testIdentityId: execution?.testIdentityId ?? null,
        clusterId,
        isNew,
      })
  }

  // A cluster with a known issue already has its answer. Reusing it costs nothing and
  // keeps repeat failures labelled, so it runs before the provider is even considered:
  // known failures are explained whether or not AI is configured or in budget.
  // Deliberately not restricted to new signatures. A repeat of a signature we already
  // know is exactly the case this exists for, and the analysis path skips those that
  // have a report — so without this they would carry no explanation of their own.
  for (const group of groups.values()) await explainFromKnownIssue(prisma, ctx, group)

  const provider = ctx.provider
  const budget = ctx.dailyTokenBudget ?? 0
  if (!provider || !ctx.aiEnabled || budget <= 0) return

  const due = await dueForAnalysis(
    prisma,
    [...groups.values()].map((group) => group.signatureId),
    ctx.now,
    provider.model,
  )
  const candidates = [...groups.values()]
    .filter((group) => due.has(group.signatureId))
    .sort((a, b) => Number(b.isNew) - Number(a.isNew))
  const today = startOfUtcDay(ctx.now)
  const pause = ctx.providerPause ?? createProviderPause()
  const leave = (count: number, reason: string): void => {
    workerMetrics.rcaSkipped.add(count)
    process.stderr.write(
      `worker: rca left ${count} signature(s) in project ${ctx.projectId} for later: ${reason}\n`,
    )
  }
  const announceSpentBudget = (spent: number): void => {
    workerMetrics.rcaBudgetExhausted.add(1)
    // Said out loud, not only counted. A metric nobody self-hosting is scraping is the
    // difference between "analysis is off today" and nobody ever finding out why the
    // explanations stopped.
    ctx.events?.emit('ai.budget.spent', { projectId: ctx.projectId, spent, budget })
  }
  let refusedInARow = 0

  for (const [index, group] of candidates.entries()) {
    const { signatureId } = group
    const attempts = due.get(signatureId)!
    if (ctx.deadline && ctx.deadline.getTime() <= Date.now()) {
      leave(candidates.length - index, LEASE_SPENT)
      break
    }
    if (pause.isOn()) {
      leave(candidates.length - index, 'the model provider does not answer')
      break
    }
    if (refusedInARow >= MOST_REFUSALS_IN_A_ROW) {
      leave(candidates.length - index, 'the model provider refuses one request after another')
      break
    }
    const spent = await tokensSpentSince(prisma, ctx.projectId, today)
    if (spent >= budget) {
      announceSpentBudget(spent)
      break
    }

    const evidence = await evidenceFor(prisma, ctx.projectId, group)
    const request = buildRcaRequest(rcaInputFor(group.representative, evidence))
    const tokens = estimateTokens(request)
    if (tokens > budget) {
      leave(1, `a request of about ${tokens} tokens is larger than the daily budget of ${budget}`)
      await prisma.errorSignature.update({
        where: { id: signatureId },
        data: { oversizedRequest: tokens },
      })
      continue
    }
    if (spent + tokens > budget) {
      announceSpentBudget(spent)
      break
    }

    const claimedUntil = ctx.deadline ?? new Date(ctx.now.getTime() + CLAIM_WITHOUT_A_DEADLINE_MS)
    if (!(await claimAnalysis(prisma, signatureId, ctx.now, claimedUntil))) continue

    const lease = ctx.deadline ? abortAt(ctx.deadline) : null
    let answer: RcaAnswer
    try {
      answer = await requestAnalysis(provider, request, lease ? { signal: lease } : {})
    } catch (error) {
      workerMetrics.rcaSkipped.add(1)
      process.stderr.write(
        `worker: rca failed for signature ${signatureId}: ${error instanceof Error ? error.message : String(error)}\n`,
      )
      if (isRefusedRequest(error)) {
        refusedInARow += 1
        await recordRefusedRequest(prisma, ctx, signatureId, attempts, provider.model)
        continue
      }
      if (!lease?.aborted) pause.failed()
      await recordFailedRequest(prisma, ctx, signatureId, attempts)
      continue
    }
    refusedInARow = 0
    pause.answered()
    if (!isReadable(answer)) {
      workerMetrics.rcaSkipped.add(1)
      await recordUnusedAnswer(prisma, ctx, signatureId, attempts, answer)
      continue
    }

    try {
      await saveAnalysis(prisma, ctx, group, evidence.similarPast, answer)
    } catch (error) {
      await recordUnusedAnswer(prisma, ctx, signatureId, attempts, answer)
      throw error
    }

    workerMetrics.rcaGenerated.add(1)
    ctx.events?.emit('rca.created', {
      executionId: group.representative.executionId,
      projectId: ctx.projectId,
      signatureId,
      model: answer.model,
      tokenCost: answer.tokenCost,
    })
  }
}
