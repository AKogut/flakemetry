import {
  analyzeFailure,
  type LlmProvider,
  type PriorAnalysis,
  type RcaInput,
  type RcaOutcome,
  scrubText,
  type TestRecord,
} from '@flakemetry/ai'
import { KNOWN_ISSUE_MODEL } from '@flakemetry/contracts'
import { computeErrorSignature, type ErrorSignatureResult, errorTokens } from '@flakemetry/core'
import type { PrismaClient } from '@flakemetry/db'
import { TEST_HISTORY_LIMIT, TEST_HISTORY_ORDER } from '@flakemetry/queries'

import { assignCluster, recordClusterOccurrence, resolveClusterThreshold } from './clustering'
import type { EventBus } from './events'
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
  failure: Pick<FailureRecord, 'errorMessage' | 'errorStack'>,
): SignedFailure => {
  const message = scrubText(failure.errorMessage)
  const stack = failure.errorStack == null ? null : scrubText(failure.errorStack)
  return { message, stack, signature: computeErrorSignature(message, stack) }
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

const startOfUtcDay = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))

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
 * Returns false when the cluster has no known issue, or when this execution already
 * carries a report. No notification is emitted: a failure we already recognise is
 * exactly the noise the known-issue path exists to remove.
 */
const explainFromKnownIssue = async (
  prisma: PrismaClient,
  ctx: RcaContext,
  group: SignatureGroup,
): Promise<boolean> => {
  if (!group.clusterId) return false

  const cluster = await prisma.errorCluster.findFirst({
    where: { id: group.clusterId, projectId: ctx.projectId },
    select: { knownIssueRef: true },
  })
  const knownIssueRef = cluster?.knownIssueRef
  if (!knownIssueRef) return false

  const existing = await prisma.rcaReport.findUnique({
    where: { executionId: group.representative.executionId },
    select: { id: true },
  })
  if (existing) return true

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
  return true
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

export const processFailures = async (
  prisma: PrismaClient,
  ctx: RcaContext,
  failures: FailureRecord[],
): Promise<void> => {
  if (failures.length === 0) return

  const clusterThreshold = resolveClusterThreshold()
  const groups = new Map<string, SignatureGroup>()

  for (const failure of failures) {
    const { message: scrubbedMessage, signature } = signFailure(failure)
    const execution = await prisma.testExecution.findUnique({
      where: { id: failure.executionId },
      select: { errorSignatureId: true, testIdentityId: true, startedAt: true },
    })
    const existing = await prisma.errorSignature.findUnique({
      where: {
        projectId_normalizedHash: {
          projectId: ctx.projectId,
          normalizedHash: signature.normalizedHash,
        },
      },
      select: { id: true, clusterId: true },
    })

    let signatureId: string
    let signatureClusterId: string | null = null
    let isNew = false
    if (existing) {
      signatureId = existing.id
      signatureClusterId = existing.clusterId
      const alreadyCounted = execution?.errorSignatureId === signatureId
      await prisma.errorSignature.update({
        where: { id: signatureId },
        data: {
          ...(alreadyCounted ? {} : { occurrenceCount: { increment: 1 } }),
          lastSeenAt: ctx.now,
        },
      })
      if (existing.clusterId && !alreadyCounted) {
        await recordClusterOccurrence(prisma, existing.clusterId, ctx.now)
      }
    } else {
      const tokens = [...errorTokens(scrubbedMessage, signature.stackTemplate)]
      const assignment = await assignCluster(
        prisma,
        { orgId: ctx.orgId, projectId: ctx.projectId, now: ctx.now },
        { tokens, sampleMessage: scrubbedMessage, threshold: clusterThreshold },
      )
      signatureClusterId = assignment.clusterId
      const created = await prisma.errorSignature.create({
        data: {
          orgId: ctx.orgId,
          projectId: ctx.projectId,
          normalizedHash: signature.normalizedHash,
          sampleMessage: scrubbedMessage,
          stackTemplate: signature.stackTemplate,
          clusterId: assignment.clusterId,
          tokens,
          firstSeenAt: ctx.now,
          lastSeenAt: ctx.now,
        },
        select: { id: true },
      })
      signatureId = created.id
      await recordClusterOccurrence(prisma, assignment.clusterId, ctx.now)
      isNew = true
    }

    if (execution?.errorSignatureId !== signatureId) {
      await prisma.testExecution.update({
        where: { id: failure.executionId },
        data: { errorSignatureId: signatureId },
      })
    }

    if (!groups.has(signature.normalizedHash))
      groups.set(signature.normalizedHash, {
        signatureId,
        representative: failure,
        representativeStartedAt: execution?.startedAt ?? null,
        testIdentityId: execution?.testIdentityId ?? null,
        clusterId: signatureClusterId,
        isNew,
      })
  }

  // A cluster with a known issue already has its answer. Reusing it costs nothing and
  // keeps repeat failures labelled, so it runs before the provider is even considered:
  // known failures are explained whether or not AI is configured or in budget.
  // Deliberately not restricted to new signatures. A repeat of a signature we already
  // know is exactly the case this exists for, and the analysis path skips those
  // entirely — so without this they would carry no explanation at all.
  for (const group of groups.values()) {
    if (!group.clusterId) continue
    const explained = await explainFromKnownIssue(prisma, ctx, group)
    if (explained) group.isNew = false
  }

  const provider = ctx.provider
  const budget = ctx.dailyTokenBudget ?? 0
  if (!provider || !ctx.aiEnabled || budget <= 0) return

  const spentAgg = await prisma.rcaReport.aggregate({
    where: { projectId: ctx.projectId, createdAt: { gte: startOfUtcDay(ctx.now) } },
    _sum: { tokenCost: true },
  })
  let spent = spentAgg._sum.tokenCost ?? 0
  let outOfTime = 0

  for (const group of groups.values()) {
    if (!group.isNew) continue
    if (spent >= budget) {
      workerMetrics.rcaBudgetExhausted.add(1)
      // Said out loud, not only counted. A metric nobody self-hosting is scraping is the
      // difference between "analysis is off today" and nobody ever finding out why the
      // explanations stopped.
      ctx.events?.emit('ai.budget.spent', { projectId: ctx.projectId, spent, budget })
      break
    }
    if (ctx.deadline && ctx.deadline.getTime() <= Date.now()) {
      outOfTime += 1
      continue
    }

    const alreadyReported = await prisma.rcaReport.findFirst({
      where: { signatureId: group.signatureId },
      select: { id: true },
    })
    if (alreadyReported) continue

    const evidence = await evidenceFor(prisma, ctx.projectId, group)
    let outcome
    try {
      outcome = await analyzeFailure(
        provider,
        rcaInputFor(group.representative, evidence),
        ctx.deadline ? { signal: abortAt(ctx.deadline) } : {},
      )
    } catch (error) {
      workerMetrics.rcaSkipped.add(1)
      process.stderr.write(
        `worker: rca failed for signature ${group.signatureId}: ${error instanceof Error ? error.message : String(error)}\n`,
      )
      continue
    }
    if (!outcome) {
      workerMetrics.rcaSkipped.add(1)
      continue
    }

    await saveAnalysis(prisma, ctx, group, evidence.similarPast, outcome)

    spent += outcome.tokenCost
    workerMetrics.rcaGenerated.add(1)
    ctx.events?.emit('rca.created', {
      executionId: group.representative.executionId,
      projectId: ctx.projectId,
      signatureId: group.signatureId,
      model: outcome.model,
      tokenCost: outcome.tokenCost,
    })
  }

  if (outOfTime > 0) {
    workerMetrics.rcaSkipped.add(outOfTime)
    process.stderr.write(
      `worker: rca skipped ${outOfTime} new signature(s) in project ${ctx.projectId}: ${LEASE_SPENT}\n`,
    )
  }
}
