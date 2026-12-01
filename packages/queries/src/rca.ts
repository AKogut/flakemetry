import { KNOWN_ISSUE_MODEL, type RcaGetResult, type RcaSimilarPast } from '@flakemetry/contracts'
import type { PrismaClient } from '@flakemetry/db'

import { TEST_HISTORY_ORDER } from './history'

export interface RetainedOccurrence {
  retained: true
  executionId: string
  testIdentityId: string
  testTitle: string
  startedAt: Date
  reachable: boolean
}

export interface PrunedOccurrence {
  retained: false
  startedAt: Date | null
}

export type RcaOccurrence = RetainedOccurrence | PrunedOccurrence

export interface KnownIssueSource {
  ref: string | null
}

export interface ExecutionRca {
  report: NonNullable<RcaGetResult>
  writtenFor: RcaOccurrence | null
  knownIssue: KnownIssueSource | null
}

export interface AnalysisCandidate {
  id: string
  errorSignatureId: string | null
  rcaReport: { id: string } | null
}

export interface SignedFailure {
  id: string
  errorSignatureId: string | null
}

const REPORT_SELECT = {
  id: true,
  projectId: true,
  executionId: true,
  executionStartedAt: true,
  signatureId: true,
  summary: true,
  likelyCause: true,
  suggestedAction: true,
  confidence: true,
  similarPast: true,
  llmModel: true,
  tokenCost: true,
  createdAt: true,
  execution: {
    select: {
      testIdentityId: true,
      status: true,
      startedAt: true,
      identity: { select: { title: true } },
    },
  },
} as const

const findReport = async (prisma: PrismaClient, projectId: string, executionId: string) => {
  const execution = await prisma.testExecution.findFirst({
    where: { id: executionId, projectId },
    select: { errorSignatureId: true },
  })
  if (!execution) return null

  const own = await prisma.rcaReport.findFirst({
    where: { executionId, projectId },
    select: REPORT_SELECT,
  })
  if (own || !execution.errorSignatureId) return own

  return prisma.rcaReport.findFirst({
    where: { projectId, signatureId: execution.errorSignatureId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: REPORT_SELECT,
  })
}

type FoundReport = NonNullable<Awaited<ReturnType<typeof findReport>>>

const toResult = (report: FoundReport): NonNullable<RcaGetResult> => ({
  id: report.id,
  projectId: report.projectId,
  executionId: report.executionId,
  signatureId: report.signatureId,
  summary: report.summary,
  likelyCause: report.likelyCause,
  suggestedAction: report.suggestedAction,
  confidence: report.confidence,
  similarPast: report.similarPast as RcaSimilarPast[],
  llmModel: report.llmModel,
  tokenCost: report.tokenCost,
  createdAt: report.createdAt,
})

export const getRca = async (
  prisma: PrismaClient,
  projectId: string,
  executionId: string,
): Promise<RcaGetResult> => {
  const report = await findReport(prisma, projectId, executionId)
  return report ? toResult(report) : null
}

const occurrenceOf = async (
  prisma: PrismaClient,
  projectId: string,
  report: FoundReport,
  historyLimit: number,
): Promise<RcaOccurrence> => {
  const { execution, executionId } = report
  if (!execution || !executionId) return { retained: false, startedAt: report.executionStartedAt }

  const window = await prisma.testExecution.findMany({
    where: { projectId, testIdentityId: execution.testIdentityId },
    orderBy: TEST_HISTORY_ORDER,
    take: historyLimit,
    select: { id: true },
  })

  return {
    retained: true,
    executionId,
    testIdentityId: execution.testIdentityId,
    testTitle: execution.identity.title,
    startedAt: execution.startedAt,
    reachable: execution.status === 'fail' && window.some((row) => row.id === executionId),
  }
}

const knownIssueOf = async (
  prisma: PrismaClient,
  projectId: string,
  report: FoundReport,
): Promise<KnownIssueSource | null> => {
  if (report.llmModel !== KNOWN_ISSUE_MODEL) return null
  const signature = await prisma.errorSignature.findFirst({
    where: { id: report.signatureId, projectId },
    select: { cluster: { select: { knownIssueRef: true } } },
  })
  return { ref: signature?.cluster?.knownIssueRef || null }
}

export const getExecutionRca = async (
  prisma: PrismaClient,
  projectId: string,
  executionId: string,
  historyLimit: number,
): Promise<ExecutionRca | null> => {
  const report = await findReport(prisma, projectId, executionId)
  if (!report) return null

  const [writtenFor, knownIssue] = await Promise.all([
    report.executionId === executionId
      ? null
      : occurrenceOf(prisma, projectId, report, historyLimit),
    knownIssueOf(prisma, projectId, report),
  ])

  return { report: toResult(report), writtenFor, knownIssue }
}

export const shownReportIds = async (
  prisma: PrismaClient,
  projectId: string,
  executions: readonly SignedFailure[],
): Promise<Map<string, string>> => {
  if (executions.length === 0) return new Map()

  const own = await prisma.rcaReport.findMany({
    where: { projectId, executionId: { in: executions.map((execution) => execution.id) } },
    select: { id: true, executionId: true },
  })
  const shown = new Map(
    own.flatMap((report) => (report.executionId ? [[report.executionId, report.id] as const] : [])),
  )

  const signatureIds = [
    ...new Set(
      executions.flatMap((execution) =>
        !shown.has(execution.id) && execution.errorSignatureId !== null
          ? [execution.errorSignatureId]
          : [],
      ),
    ),
  ]
  if (signatureIds.length === 0) return shown

  const newest = await prisma.$queryRaw<{ id: string; signature_id: string }[]>`
    SELECT DISTINCT ON (signature_id) id, signature_id
    FROM rca_report
    WHERE project_id = ${projectId}::uuid
      AND signature_id = ANY(${signatureIds}::uuid[])
    ORDER BY signature_id, created_at DESC, id DESC
  `
  const bySignature = new Map(newest.map((report) => [report.signature_id, report.id]))
  for (const execution of executions) {
    const reportId =
      execution.errorSignatureId === null ? undefined : bySignature.get(execution.errorSignatureId)
    if (!shown.has(execution.id) && reportId) shown.set(execution.id, reportId)
  }
  return shown
}

export const analysedExecutionIds = async (
  prisma: PrismaClient,
  projectId: string,
  executions: readonly AnalysisCandidate[],
): Promise<Set<string>> => {
  const signatureIds = [
    ...new Set(
      executions.flatMap((execution) =>
        execution.rcaReport === null && execution.errorSignatureId !== null
          ? [execution.errorSignatureId]
          : [],
      ),
    ),
  ]
  const analysed =
    signatureIds.length === 0
      ? []
      : await prisma.rcaReport.groupBy({
          by: ['signatureId'],
          where: { projectId, signatureId: { in: signatureIds } },
        })
  const signatures = new Set(analysed.map((row) => row.signatureId))

  return new Set(
    executions
      .filter(
        (execution) =>
          execution.rcaReport !== null ||
          (execution.errorSignatureId !== null && signatures.has(execution.errorSignatureId)),
      )
      .map((execution) => execution.id),
  )
}
