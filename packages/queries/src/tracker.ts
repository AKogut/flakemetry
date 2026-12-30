import { type JsonRecord, testLabel } from '@flakemetry/contracts'
import type { Prisma, PrismaClient } from '@flakemetry/db'

import { insideCell } from './markdown'
import {
  type KnownIssueSource,
  type RcaOccurrence,
  shownReportIds,
  type SignedFailure,
} from './rca'
import type { TrackerIssuesBeforeMerge } from './undo-record'

export interface TrackerPolicy {
  afterDays: number
  recoveryDays: number
}

export interface TrackerIssueState {
  externalId: string
  url: string
  state: string
  lastScore: number | null
  lastRcaReportId: string | null
}

export interface TrackerCandidate {
  testIdentityId: string
  title: string
  params: JsonRecord | null
  suite: string
  filePath: string
  score: number
  flaky: boolean
  /** Start of the current unbroken flaky spell, or null when the test is not in one. */
  flakySince: Date | null
  /** When the test last returned to stable, or null when it has not. */
  stableSince: Date | null
  latestFailureId: string | null
  rcaReportId: string | null
  issue: TrackerIssueState | null
}

export type TrackerAction =
  | { kind: 'open'; candidate: TrackerCandidate }
  | { kind: 'reopen'; candidate: TrackerCandidate; externalId: string }
  | { kind: 'close'; candidate: TrackerCandidate; externalId: string }
  | { kind: 'update'; candidate: TrackerCandidate; externalId: string }

const DAY_MS = 24 * 60 * 60 * 1000

/** Below this the score has not moved enough to be worth another comment on the issue. */
const MATERIAL_SCORE_MOVE = 0.05

const daysSince = (from: Date, now: Date): number => (now.getTime() - from.getTime()) / DAY_MS

const ORDER_OF_WORK: Record<TrackerAction['kind'], number> = {
  close: 0,
  reopen: 1,
  open: 2,
  update: 3,
}

/**
 * Deliberately pure, and deliberately the only place that decides. A sweep that reasons
 * about tickets while also talking to an API ends up filing duplicates the first time a
 * request half-fails, and duplicates are the failure mode people actually notice.
 *
 * Persistence is measured from the start of the current flaky spell rather than from the
 * last failure: a test that flakes, recovers, and flakes again has not been broken for a
 * week, and filing as though it had would be wrong in the direction of noise.
 */
export const planTrackerSync = (
  candidates: readonly TrackerCandidate[],
  policy: TrackerPolicy,
  now: Date = new Date(),
): TrackerAction[] => {
  const actions: TrackerAction[] = []

  for (const candidate of candidates) {
    const open = candidate.issue?.state === 'open'
    const persistent =
      candidate.flaky &&
      candidate.flakySince !== null &&
      daysSince(candidate.flakySince, now) >= policy.afterDays

    if (persistent) {
      if (!candidate.issue) {
        actions.push({ kind: 'open', candidate })
        continue
      }
      if (!open) {
        actions.push({ kind: 'reopen', candidate, externalId: candidate.issue.externalId })
        continue
      }
      const previous = candidate.issue.lastScore
      const scoreMoved =
        previous === null || Math.abs(candidate.score - previous) >= MATERIAL_SCORE_MOVE
      const causeFound = candidate.rcaReportId !== null && candidate.issue.lastRcaReportId === null
      if (scoreMoved || causeFound) {
        actions.push({ kind: 'update', candidate, externalId: candidate.issue.externalId })
      }
      continue
    }

    const recovered =
      !candidate.flaky &&
      candidate.stableSince !== null &&
      daysSince(candidate.stableSince, now) >= policy.recoveryDays

    if (recovered && open && candidate.issue) {
      actions.push({ kind: 'close', candidate, externalId: candidate.issue.externalId })
    }
  }

  return actions.sort((a, b) => ORDER_OF_WORK[a.kind] - ORDER_OF_WORK[b.kind])
}

export interface TrackerCause {
  reportId: string
  summary: string
  failureStartedAt: Date
  writtenFor: RcaOccurrence | null
  knownIssue: KnownIssueSource | null
}

export interface TrackerEvidence {
  reasonCodes: { code: string; message: string }[]
  owners: readonly string[]
  topError: string | null
  cause: TrackerCause | null
  history: { day: Date; flaky: number; total: number }[]
  dashboardUrl: string | null
}

const sparkline = (history: readonly { flaky: number; total: number }[]): string => {
  if (history.length === 0) return ''
  const blocks = '▁▂▃▄▅▆▇█'
  return history
    .map((entry) => {
      const rate = entry.total > 0 ? entry.flaky / entry.total : 0
      const index = Math.min(blocks.length - 1, Math.round(rate * (blocks.length - 1)))
      return blocks[index]
    })
    .join('')
}

export const TRACKER_MARKER = '<!-- flakemetry:tracker -->'

export const trackerTestMarker = (testIdentityId: string): string =>
  `<!-- flakemetry:test:${testIdentityId} -->`

const inlineCode = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ')
  const longest = Math.max(0, ...[...flat.matchAll(/`+/g)].map(([run]) => run.length))
  const fence = '`'.repeat(longest + 1)
  return /^`|`$/.test(flat) ? `${fence} ${flat} ${fence}` : `${fence}${flat}${fence}`
}

const HANDLE = /^@{1,2}[\w.-]+(?:\/[\w.-]+)*$/
const EMAIL = /^[\w.+-]+@[\w.-]+$/

const ownerCell = (owner: string): string =>
  HANDLE.test(owner) || EMAIL.test(owner) ? owner : insideCell(inlineCode(owner))

const codeBlock = (text: string): string => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}\n${text}\n${fence}`
}

const PROSE_WIDTH = 100

const wrapped = (text: string): string =>
  text
    .trim()
    .split(/\r?\n/)
    .flatMap((line) => {
      const rows: string[] = ['']
      for (const word of line.split(/\s+/).filter(Boolean)) {
        const row = rows.at(-1)!
        if (row === '') rows[rows.length - 1] = word
        else if (row.length + 1 + word.length <= PROSE_WIDTH)
          rows[rows.length - 1] = `${row} ${word}`
        else rows.push(word)
      }
      return rows
    })
    .join('\n')

const WEB_PROTOCOLS = new Set(['http:', 'https:'])

const knownIssueLink = (ref: string): string => {
  try {
    const url = new URL(ref)
    return WEB_PROTOCOLS.has(url.protocol) ? `<${url.toString()}>` : inlineCode(ref)
  } catch {
    return inlineCode(ref)
  }
}

const utcMinute = (at: Date): string => {
  const iso = at.toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

const orderOf = (writtenAt: Date, shownAt: Date): string => {
  if (writtenAt.getTime() < shownAt.getTime()) return 'an earlier'
  if (writtenAt.getTime() > shownAt.getTime()) return 'a later'
  return 'another'
}

const writtenForNote = (cause: TrackerCause, testIdentityId: string): string | null => {
  const { writtenFor, failureStartedAt } = cause
  if (!writtenFor) return null
  if (!writtenFor.retained) {
    return writtenFor.startedAt
      ? `Written for ${orderOf(writtenFor.startedAt, failureStartedAt)} failure with the same error, on ${utcMinute(writtenFor.startedAt)}. That failure is no longer retained.`
      : 'Written for a failure with the same error that is no longer retained.'
  }
  const where =
    writtenFor.testIdentityId === testIdentityId
      ? '.'
      : `, in another test: ${inlineCode(writtenFor.testTitle)}.`
  return `Written for ${orderOf(writtenFor.startedAt, failureStartedAt)} failure with the same error, on ${utcMinute(writtenFor.startedAt)}${where}`
}

const sourceOf = ({ knownIssue }: TrackerCause): string => {
  if (!knownIssue) return 'Generated by a language model. Treat it as a lead, not a verdict.'
  const taken = knownIssue.ref
    ? `Taken from known issue ${knownIssueLink(knownIssue.ref)}, which this error's cluster is tracked as.`
    : "Taken from a known issue this error's cluster was tracked as. The reference has since been cleared."
  return `${taken} No language model was asked about this failure.`
}

/**
 * The body carries the evidence rather than a link to it, because whoever picks the ticket
 * up should not need an account on the dashboard to know what they are looking at.
 */
export const renderTrackerIssue = (
  candidate: TrackerCandidate,
  evidence: TrackerEvidence,
): string => {
  const lines = [
    TRACKER_MARKER,
    trackerTestMarker(candidate.testIdentityId),
    `**${inlineCode(testLabel(candidate))}** in ${inlineCode(candidate.filePath)} has been flaky since ${candidate.flakySince?.toISOString().slice(0, 10) ?? 'recently'}.`,
    '',
    `| | |`,
    `|---|---|`,
    `| Flaky score | **${candidate.score.toFixed(2)}** |`,
    `| Suite | ${candidate.suite ? insideCell(inlineCode(candidate.suite)) : '—'} |`,
  ]

  if (evidence.owners.length > 0) {
    lines.push(`| Owner | ${evidence.owners.map(ownerCell).join(', ')} |`)
  }
  if (evidence.history.length > 0) {
    lines.push(
      `| Flake rate | \`${sparkline(evidence.history)}\` last ${evidence.history.length}d |`,
    )
  }
  lines.push('')

  if (evidence.reasonCodes.length > 0) {
    lines.push('### Why it is scored flaky', '')
    for (const reason of evidence.reasonCodes)
      lines.push(`- **${reason.code}** — ${reason.message}`)
    lines.push('')
  }

  if (evidence.topError) {
    lines.push('### Most common failure', '', codeBlock(evidence.topError.slice(0, 800)), '')
  }

  if (evidence.cause) {
    lines.push('### Suggested cause', '')
    const note = writtenForNote(evidence.cause, candidate.testIdentityId)
    if (note) lines.push(note, '')
    lines.push(codeBlock(wrapped(evidence.cause.summary)), '', sourceOf(evidence.cause), '')
  }

  if (evidence.dashboardUrl) {
    lines.push(`[Open in Flakemetry](${evidence.dashboardUrl})`, '')
  }

  lines.push(
    '<sub>Opened and maintained by Flakemetry. It closes itself when the test stays stable.</sub>',
  )

  return lines.join('\n')
}

const latestFailures = async (
  prisma: PrismaClient,
  projectId: string,
  testIdentityIds: readonly string[],
): Promise<Map<string, SignedFailure>> => {
  const rows = await prisma.$queryRaw<
    { test_identity_id: string; id: string; error_signature_id: string | null }[]
  >`
    SELECT test.id AS test_identity_id, failure.id, failure.error_signature_id
    FROM unnest(${testIdentityIds as string[]}::uuid[]) AS test(id)
    CROSS JOIN LATERAL (
      SELECT e.id, e.error_signature_id
      FROM test_execution e
      WHERE e.project_id = ${projectId}::uuid
        AND e.test_identity_id = test.id
        AND e.error_message IS NOT NULL
      ORDER BY e.started_at DESC, e.id DESC
      LIMIT 1
    ) AS failure
  `
  return new Map(
    rows.map((row) => [
      row.test_identity_id,
      { id: row.id, errorSignatureId: row.error_signature_id },
    ]),
  )
}

export interface SweepLimits {
  timeout: number
  maxWait: number
}

export const whileOnlyTrackerSweep = async <T>(
  prisma: PrismaClient,
  projectId: string,
  limits: SweepLimits,
  sweep: (stillOnlySweep: () => Promise<void>) => Promise<T>,
): Promise<T | null> =>
  prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ taken: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${`tracker-sweep:${projectId}`}, 0)) AS taken
    `
    if (!lock?.taken) return null
    return sweep(async () => {
      await tx.$queryRaw`SELECT 1`
    })
  }, limits)

const TRACKED_TEST = {
  id: true,
  title: true,
  params: true,
  suite: true,
  filePath: true,
  flakyScore: { select: { score: true, quarantineCandidate: true } },
  trackerIssue: {
    select: {
      externalId: true,
      url: true,
      state: true,
      lastScore: true,
      lastRcaReportId: true,
    },
  },
} satisfies Prisma.TestIdentitySelect

const testsWithOpenIssue = async (prisma: PrismaClient, projectId: string) => {
  const issues = await prisma.trackerIssue.findMany({
    where: { projectId, state: 'open' },
    orderBy: { lastSyncedAt: 'asc' },
    select: { identity: { select: TRACKED_TEST } },
  })
  return issues.flatMap(({ identity }) => (identity ? [identity] : []))
}

const flakiestWithoutOpenIssue = async (prisma: PrismaClient, projectId: string, limit: number) => {
  const scores = await prisma.flakyScore.findMany({
    where: {
      projectId,
      quarantineCandidate: true,
      identity: { NOT: { trackerIssue: { is: { state: 'open' } } } },
    },
    orderBy: { score: 'desc' },
    take: limit,
    select: { identity: { select: TRACKED_TEST } },
  })
  return scores.map(({ identity }) => identity)
}

export const collectTrackerCandidates = async (
  prisma: PrismaClient,
  projectId: string,
  limitWithoutOpenIssue = 200,
): Promise<TrackerCandidate[]> => {
  const tests = [
    ...(await testsWithOpenIssue(prisma, projectId)),
    ...(await flakiestWithoutOpenIssue(prisma, projectId, limitWithoutOpenIssue)),
  ]
  if (tests.length === 0) return []

  const identityIds = tests.map((test) => test.id)
  const events = await prisma.testHealthEvent.findMany({
    where: {
      projectId,
      testIdentityId: { in: identityIds },
      kind: { in: ['flaked', 'stabilized'] },
    },
    select: { testIdentityId: true, kind: true, createdAt: true },
  })
  events.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())

  const spells = new Map<string, { flakySince: Date | null; stableSince: Date | null }>()
  for (const event of events) {
    const current = spells.get(event.testIdentityId) ?? { flakySince: null, stableSince: null }
    if (event.kind === 'flaked') {
      // Only the first 'flaked' of an unbroken spell counts, so a test that keeps flaking
      // does not reset its own clock and never reaches the threshold.
      if (current.flakySince === null) current.flakySince = event.createdAt
      current.stableSince = null
    } else {
      current.flakySince = null
      current.stableSince = event.createdAt
    }
    spells.set(event.testIdentityId, current)
  }

  const failures = await latestFailures(prisma, projectId, identityIds)
  const reports = await shownReportIds(prisma, projectId, [...failures.values()])

  return tests.map((test) => {
    const failure = failures.get(test.id) ?? null
    return {
      testIdentityId: test.id,
      title: test.title,
      params: test.params as JsonRecord | null,
      suite: test.suite,
      filePath: test.filePath,
      score: test.flakyScore?.score ?? 0,
      flaky: test.flakyScore?.quarantineCandidate ?? false,
      flakySince: spells.get(test.id)?.flakySince ?? null,
      stableSince: spells.get(test.id)?.stableSince ?? null,
      latestFailureId: failure?.id ?? null,
      rcaReportId: failure ? (reports.get(failure.id) ?? null) : null,
      issue: test.trackerIssue,
    }
  })
}

export const mergeTrackerIssues = async (
  tx: Prisma.TransactionClient,
  sourceIdentityId: string,
  targetIdentityId: string,
): Promise<TrackerIssuesBeforeMerge> => {
  const issues = await tx.trackerIssue.findMany({
    where: { testIdentityId: { in: [sourceIdentityId, targetIdentityId] } },
    select: { id: true, testIdentityId: true, state: true },
  })
  const source = issues.find((issue) => issue.testIdentityId === sourceIdentityId)
  const target = issues.find((issue) => issue.testIdentityId === targetIdentityId)
  if (source) {
    const sourceContinues = !target || (source.state === 'open' && target.state !== 'open')
    const [continued, superseded] = sourceContinues ? [source, target] : [target, source]
    if (superseded) {
      await tx.trackerIssue.update({
        where: { id: superseded.id },
        data: { testIdentityId: null, supersededById: continued.id },
      })
    }
    if (sourceContinues) {
      await tx.trackerIssue.update({
        where: { id: source.id },
        data: { testIdentityId: targetIdentityId, lastScore: null },
      })
    }
  }
  return { source: source?.id ?? null, target: target?.id ?? null }
}

export const giveBackTrackerIssues = async (
  tx: Prisma.TransactionClient,
  issues: TrackerIssuesBeforeMerge,
  targetIdentityId: string,
  restoredIdentityId: string,
): Promise<void> => {
  if (!issues.source) return
  await tx.trackerIssue.updateMany({
    where: { id: issues.source },
    data: { testIdentityId: restoredIdentityId, supersededById: null, lastScore: null },
  })
  if (!issues.target) return
  await tx.trackerIssue.updateMany({
    where: { id: issues.target },
    data: { testIdentityId: targetIdentityId, supersededById: null },
  })
}

export interface SupersededIssue {
  id: string
  externalId: string
  url: string
  continuedBy: { externalId: string; url: string }
}

export const collectSupersededIssues = async (
  prisma: PrismaClient,
  projectId: string,
  provider: string,
): Promise<SupersededIssue[]> => {
  const superseded = await prisma.trackerIssue.findMany({
    where: { projectId, provider, state: 'open', supersededById: { not: null } },
    orderBy: { openedAt: 'asc' },
    select: { id: true, externalId: true, url: true, supersededById: true },
  })
  const continued = await prisma.trackerIssue.findMany({
    where: { id: { in: superseded.map((issue) => issue.supersededById!) } },
    select: { id: true, externalId: true, url: true },
  })
  const byId = new Map(continued.map((issue) => [issue.id, issue]))
  return superseded.flatMap(({ id, externalId, url, supersededById }) => {
    const continuedBy = byId.get(supersededById!)
    return continuedBy ? [{ id, externalId, url, continuedBy }] : []
  })
}
