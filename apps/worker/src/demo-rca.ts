import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  analyzeFailure,
  isReadable,
  type LlmProvider,
  type RcaAnalysis,
  resolveProvider,
} from '@flakemetry/ai'
import { createPrismaClient, type PrismaClient } from '@flakemetry/db'
import { shownFailures } from '@flakemetry/queries'

import { type AnalysisSubject, evidenceFor, rcaInputFor, saveAnalysis, signFailure } from './rca'
import { type HistoryBatch, inline, pickSignatures, readHistory } from './rca-trial'

export const ANALYSES_FILE = 'analyses.json'
export const DEFAULT_NIGHTLY_ANALYSES = 10
export const MAX_NIGHTLY_ANALYSES = 25
export const FAILED_REQUESTS_BEFORE_GIVING_UP = 2

const LOGGED_WITHOUT_AN_ERROR = 'test failed'

export interface DemoRcaArgs {
  history: string
  limit: number
  summary?: string
}

export type DemoRcaArgsResult = { ok: true; args: DemoRcaArgs } | { ok: false; reason: string }

export const parseDemoRcaArgs = (argv: readonly string[]): DemoRcaArgsResult => {
  const flag = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`)
    if (index < 0) return undefined
    const value = argv[index + 1]
    return value === undefined || value.startsWith('--') ? undefined : value
  }

  const history = flag('history')
  if (!history) return { ok: false, reason: '--history <directory> is required' }

  const raw = flag('limit')
  const limit = raw === undefined ? DEFAULT_NIGHTLY_ANALYSES : Number(raw)
  if (!Number.isInteger(limit) || limit < 0 || limit > MAX_NIGHTLY_ANALYSES) {
    return {
      ok: false,
      reason: `--limit must be a whole number from 0 to ${MAX_NIGHTLY_ANALYSES}, got "${raw}"`,
    }
  }
  return { ok: true, args: { history, limit, summary: flag('summary') } }
}

export interface SavedAnalysis extends RcaAnalysis {
  test: string
  title: string
  failedAt: string
  similarPast: { signature: string; summary: string; resolution: string | null }[]
  model: string
  promptVersion: string
  tokens: number
  analysedAt: string
}

export type SavedAnalyses = Record<string, Record<string, SavedAnalysis>>

export const readAnalyses = (history: string): SavedAnalyses => {
  const file = join(history, ANALYSES_FILE)
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as SavedAnalyses) : {}
}

const sorted = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))

export const writeAnalyses = (history: string, analyses: SavedAnalyses): void => {
  const ordered = sorted(
    Object.fromEntries(Object.entries(analyses).map(([slug, saved]) => [slug, sorted(saved)])),
  )
  writeFileSync(join(history, ANALYSES_FILE), `${JSON.stringify(ordered, null, 2)}\n`)
}

export interface DemoProject {
  id: string
  orgId: string
  slug: string
}

const failureOf = (prisma: PrismaClient, project: DemoProject, analysis: SavedAnalysis) =>
  prisma.testExecution.findFirst({
    where: {
      projectId: project.id,
      errorSignatureId: { not: null },
      startedAt: new Date(analysis.failedAt),
      identity: { fingerprint: analysis.test },
    },
    orderBy: { attempt: 'desc' },
    select: { errorSignature: { select: { normalizedHash: true } } },
  })

export const rekeyAnalyses = async (
  prisma: PrismaClient,
  project: DemoProject,
  saved: Record<string, SavedAnalysis>,
): Promise<{ analyses: Record<string, SavedAnalysis>; moved: number }> => {
  const known = await prisma.errorSignature.findMany({
    where: { projectId: project.id, normalizedHash: { in: Object.keys(saved) } },
    select: { normalizedHash: true },
  })
  const taken = new Set(known.map((signature) => signature.normalizedHash))
  const movedTo = new Map<string, string>()
  for (const [hash, analysis] of Object.entries(saved)) {
    if (taken.has(hash)) continue
    const current = (await failureOf(prisma, project, analysis))?.errorSignature?.normalizedHash
    if (!current || taken.has(current)) continue
    movedTo.set(hash, current)
    taken.add(current)
  }
  if (movedTo.size === 0) return { analyses: saved, moved: 0 }

  const analyses = Object.fromEntries(
    Object.entries(saved).map(([hash, analysis]) => [
      movedTo.get(hash) ?? hash,
      {
        ...analysis,
        similarPast: analysis.similarPast.map((prior) => ({
          ...prior,
          signature: movedTo.get(prior.signature) ?? prior.signature,
        })),
      },
    ]),
  )
  return { analyses, moved: movedTo.size }
}

export const restoreAnalyses = async (
  prisma: PrismaClient,
  project: DemoProject,
  saved: Record<string, SavedAnalysis>,
): Promise<{ restored: number; unmatched: number }> => {
  const signatures = await prisma.errorSignature.findMany({
    where: { projectId: project.id },
    select: { id: true, normalizedHash: true, _count: { select: { rcaReports: true } } },
  })
  const byHash = new Map(signatures.map((signature) => [signature.normalizedHash, signature]))

  let restored = 0
  let unmatched = 0
  for (const [hash, analysis] of Object.entries(saved)) {
    const signature = byHash.get(hash)
    if (!signature) {
      unmatched += 1
      continue
    }
    if (signature._count.rcaReports > 0) continue

    const failedAt = new Date(analysis.failedAt)
    const execution = await prisma.testExecution.findFirst({
      where: {
        projectId: project.id,
        errorSignatureId: signature.id,
        startedAt: failedAt,
        identity: { fingerprint: analysis.test },
      },
      orderBy: { attempt: 'desc' },
      select: { id: true },
    })
    await prisma.rcaReport.create({
      data: {
        orgId: project.orgId,
        projectId: project.id,
        executionId: execution?.id ?? null,
        executionStartedAt: failedAt,
        signatureId: signature.id,
        summary: analysis.summary,
        likelyCause: analysis.likelyCause,
        suggestedAction: analysis.suggestedAction,
        confidence: analysis.confidence,
        similarPast: analysis.similarPast.flatMap(({ signature: prior, summary, resolution }) => {
          const signatureId = byHash.get(prior)?.id
          return signatureId ? [{ signatureId, summary, resolution }] : []
        }),
        llmModel: analysis.model,
        promptVersion: analysis.promptVersion,
        tokenCost: analysis.tokens,
        createdAt: new Date(analysis.analysedAt),
      },
    })
    restored += 1
  }
  return { restored, unmatched }
}

export interface PendingAnalysis {
  project: DemoProject
  hash: string
  fingerprint: string
  tests: number
  subject: AnalysisSubject & { representativeStartedAt: Date }
}

export const pendingAnalyses = async (
  prisma: PrismaClient,
  project: DemoProject,
  batches: readonly HistoryBatch[],
): Promise<PendingAnalysis[]> => {
  const shown = await shownFailures(prisma, project.id)
  const bySignature = new Map<string, typeof shown>()
  for (const failure of shown) {
    if (!failure.errorSignatureId) continue
    const same = bySignature.get(failure.errorSignatureId) ?? []
    same.push(failure)
    bySignature.set(failure.errorSignatureId, same)
  }

  const signatures = await prisma.errorSignature.findMany({
    where: { id: { in: [...bySignature.keys()] }, rcaReports: { none: {} } },
    select: {
      id: true,
      normalizedHash: true,
      clusterId: true,
      sampleMessage: true,
      stackTemplate: true,
    },
  })
  const batchByKey = new Map(
    batches
      .filter((entry) => entry.project === project.slug)
      .map(({ batch }) => [batch.idempotencyKey, batch]),
  )

  const pending: PendingAnalysis[] = []
  for (const signature of signatures) {
    if (signature.sampleMessage === LOGGED_WITHOUT_AN_ERROR && signature.stackTemplate === '') {
      continue
    }
    const failures = (bySignature.get(signature.id) ?? []).sort(
      (a, b) =>
        b.startedAt.getTime() - a.startedAt.getTime() || a.executionId.localeCompare(b.executionId),
    )
    const newest = failures[0]
    if (!newest) continue

    const stored = await prisma.testExecution.findUniqueOrThrow({
      where: { id: newest.executionId },
      select: {
        ordinal: true,
        run: { select: { idempotencyKey: true } },
        identity: { select: { fingerprint: true } },
      },
    })
    const recorded =
      stored.ordinal === null
        ? undefined
        : batchByKey.get(stored.run.idempotencyKey)?.executions[stored.ordinal]
    if (!recorded?.error) continue

    const representative = {
      executionId: newest.executionId,
      filePath: recorded.filePath,
      suite: recorded.suite,
      title: recorded.title,
      errorType: recorded.error.type ?? null,
      errorMessage: recorded.error.message,
      errorStack: recorded.error.stack ?? null,
    }
    if (signFailure(representative).signature.normalizedHash !== signature.normalizedHash) continue

    pending.push({
      project,
      hash: signature.normalizedHash,
      fingerprint: stored.identity.fingerprint,
      tests: failures.length,
      subject: {
        signatureId: signature.id,
        clusterId: signature.clusterId,
        testIdentityId: newest.testIdentityId,
        representative,
        representativeStartedAt: newest.startedAt,
      },
    })
  }
  return pending.sort((a, b) => b.tests - a.tests || a.hash.localeCompare(b.hash))
}

export interface NightlyResult {
  restored: number
  unmatched: number
  pending: number
  written: { project: string; analysis: SavedAnalysis; tests: number }[]
  unreadable: number
  problems: string[]
}

export const analyseDemo = async (
  prisma: PrismaClient,
  provider: LlmProvider | null,
  history: string,
  limit: number,
  now: () => Date = () => new Date(),
): Promise<NightlyResult> => {
  const analyses = readAnalyses(history)
  const batches = readHistory(history)
  const projects = await prisma.project.findMany({
    where: { slug: { in: [...new Set(batches.map((entry) => entry.project))] } },
    orderBy: { slug: 'asc' },
    select: { id: true, orgId: true, slug: true },
  })
  const result: NightlyResult = {
    restored: 0,
    unmatched: 0,
    pending: 0,
    written: [],
    unreadable: 0,
    problems: [],
  }

  const pending = new Map<string, PendingAnalysis[]>()
  for (const project of projects) {
    const current = await rekeyAnalyses(prisma, project, analyses[project.slug] ?? {})
    if (current.moved > 0) {
      analyses[project.slug] = current.analyses
      writeAnalyses(history, analyses)
    }
    const { restored, unmatched } = await restoreAnalyses(prisma, project, current.analyses)
    result.restored += restored
    result.unmatched += unmatched
    pending.set(project.slug, await pendingAnalyses(prisma, project, batches))
  }
  result.pending = [...pending.values()].reduce((sum, queue) => sum + queue.length, 0)
  if (!provider) return result

  let failedInARow = 0
  for (const { project, hash, fingerprint, tests, subject } of pickSignatures(pending, limit)) {
    const evidence = await evidenceFor(prisma, project.id, subject)
    const { similarPast } = evidence
    let outcome
    try {
      outcome = await analyzeFailure(provider, rcaInputFor(subject.representative, evidence))
    } catch (error) {
      result.problems.push(error instanceof Error ? error.message : String(error))
      failedInARow += 1
      if (failedInARow >= FAILED_REQUESTS_BEFORE_GIVING_UP) break
      continue
    }
    failedInARow = 0
    if (!isReadable(outcome)) {
      result.unreadable += 1
      continue
    }
    await saveAnalysis(
      prisma,
      { orgId: project.orgId, projectId: project.id },
      subject,
      similarPast,
      outcome,
    )

    const priors = await prisma.errorSignature.findMany({
      where: { id: { in: similarPast.map((prior) => prior.signatureId) } },
      select: { id: true, normalizedHash: true },
    })
    const hashOf = new Map(priors.map((prior) => [prior.id, prior.normalizedHash]))
    const analysis: SavedAnalysis = {
      test: fingerprint,
      title: subject.representative.title,
      failedAt: subject.representativeStartedAt.toISOString(),
      ...outcome.analysis,
      similarPast: similarPast.flatMap(({ signatureId, summary, resolution }) => {
        const signature = hashOf.get(signatureId)
        return signature ? [{ signature, summary, resolution }] : []
      }),
      model: outcome.model,
      promptVersion: outcome.promptVersion,
      tokens: outcome.tokenCost,
      analysedAt: now().toISOString(),
    }
    analyses[project.slug] = { ...analyses[project.slug], [hash]: analysis }
    writeAnalyses(history, analyses)
    result.written.push({ project: project.slug, analysis, tests })
  }
  return result
}

export const renderNight = (result: NightlyResult, model: string | null): string => {
  const left = result.pending - result.written.length
  const lines = [
    '## Root-cause analysis on the demo',
    '',
    model === null
      ? `No model key, so nothing new was analysed. ${result.restored} saved, ${left} waiting.`
      : `\`${inline(model)}\`: ${result.written.length} new, ${result.restored} saved earlier, ${left} waiting. ${result.written.reduce((sum, { analysis }) => sum + analysis.tokens, 0)} tokens in the new ones.`,
  ]
  if (result.unmatched > 0) {
    lines.push('', `${result.unmatched} saved analyses match no failure in the history any more.`)
  }
  if (result.unreadable > 0) {
    lines.push('', `${result.unreadable} answers were not a readable analysis.`)
  }
  for (const problem of result.problems) lines.push('', `- Request failed: ${inline(problem)}`)
  for (const { project, analysis, tests } of result.written) {
    lines.push(
      '',
      `### ${project}: ${inline(analysis.title)}`,
      '',
      `Shown on ${tests} ${tests === 1 ? 'test' : 'tests'}.`,
      '',
      `- **Summary:** ${inline(analysis.summary)}`,
      `- **Likely cause:** ${inline(analysis.likelyCause)}`,
      `- **Suggested action:** ${inline(analysis.suggestedAction)}`,
      `- **Confidence:** ${analysis.confidence}`,
      `- **Tokens:** ${analysis.tokens}`,
    )
  }
  return `${lines.join('\n')}\n`
}

const main = async (): Promise<void> => {
  const parsed = parseDemoRcaArgs(process.argv.slice(2))
  if (!parsed.ok) {
    process.stderr.write(`worker: ${parsed.reason}\n`)
    process.exitCode = 1
    return
  }
  const { history, limit, summary } = parsed.args
  const provider = resolveProvider(process.env)
  const prisma = createPrismaClient()
  try {
    const result = await analyseDemo(prisma, provider, history, limit)
    const night = renderNight(result, provider?.model ?? null)
    process.stdout.write(night)
    if (summary) appendFileSync(summary, night)
    if (result.problems.length > 0) {
      process.stdout.write(
        `::warning::${result.problems.length} root-cause request(s) failed, the last with: ${inline(result.problems.at(-1) ?? '')}\n`,
      )
    }
  } finally {
    await prisma.$disconnect()
  }
}

if (process.argv[1]?.endsWith('demo-rca.ts') || process.argv[1]?.endsWith('demo-rca.js')) {
  void main()
}
