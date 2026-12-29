import { titleSimilarity } from '@flakemetry/core'
import { Prisma, type PrismaClient } from '@flakemetry/db'

import {
  ARRIVED_AFTER_MERGE,
  COUNTED_COLUMNS,
  divideDailyStats,
  type ExecutionDay,
  MERGED,
  mergeDailyStats,
  readExecutionDays,
  undoMergedDailyStats,
} from './daily-stats'
import { giveBackPluginSignals, mergePluginSignals } from './plugins'
import { alignQuarantineEvents, giveBackQuarantine, mergeQuarantine } from './quarantine'
import { computeIdentityScore, type ScoringOptions } from './scoring'
import { giveBackTrackerIssues, mergeTrackerIssues } from './tracker'
import { parseUndoRecord, toUndoRecord } from './undo-record'

export interface SplitIdentityParams {
  orgId: string
  projectId: string
  sourceIdentityId: string
  fingerprint: string
  userId?: string | null
  scoring?: ScoringOptions
}

export type SplitIdentityOutcome =
  | { status: 'split'; targetIdentityId: string; movedExecutions: number }
  | { status: 'rejected'; reason: string }

const executionCount = (days: readonly ExecutionDay[]): number =>
  days.reduce((count, { total }) => count + total, 0)

const TRANSACTION_LIMITS = { timeout: 240_000, maxWait: 15_000 }

const testsOf = (projectId: string): Prisma.Sql =>
  Prisma.sql`hashtextextended(${`tests:${projectId}`}, 0)`

export const holdTests = async (tx: Prisma.TransactionClient, projectId: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${testsOf(projectId)})`
}

const lockTests = async (
  tx: Prisma.TransactionClient,
  projectId: string,
  testIdentityIds: readonly string[],
): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${testsOf(projectId)})`
  await tx.$queryRaw`
    SELECT id FROM test_identity
    WHERE project_id = ${projectId}::uuid AND id = ANY(${[...testIdentityIds]}::uuid[])
    ORDER BY id FOR UPDATE
  `
}

const findNestedMerges = async (
  tx: Prisma.TransactionClient,
  projectId: string,
  testIdentityId: string,
): Promise<string[]> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    WITH RECURSIVE nested AS (
      SELECT source_identity_id AS id FROM identity_merge
      WHERE project_id = ${projectId}::uuid AND target_identity_id = ${testIdentityId}::uuid
        AND undone_at IS NULL
      UNION
      SELECT deeper.source_identity_id FROM nested
      JOIN identity_merge deeper ON deeper.target_identity_id = nested.id
      WHERE deeper.project_id = ${projectId}::uuid AND deeper.undone_at IS NULL
    )
    SELECT id::text AS id FROM nested
  `
  return rows.map(({ id }) => id)
}

export const splitIdentity = async (
  prisma: PrismaClient,
  params: SplitIdentityParams,
): Promise<SplitIdentityOutcome> => {
  const { orgId, projectId, sourceIdentityId, fingerprint } = params

  const result = await prisma.$transaction(async (tx): Promise<SplitIdentityOutcome> => {
    await lockTests(tx, projectId, [sourceIdentityId])

    const source = await tx.testIdentity.findFirst({
      where: { id: sourceIdentityId, projectId },
      select: {
        id: true,
        fingerprint: true,
        filePath: true,
        suite: true,
        title: true,
        paramsHash: true,
        params: true,
        aliases: true,
        lastSeenAt: true,
      },
    })
    if (!source) return { status: 'rejected', reason: 'test identity not found' }
    if (!source.aliases.includes(fingerprint))
      return { status: 'rejected', reason: 'that fingerprint is not stitched into this test' }

    const stitches = await tx.identityStitch.findMany({
      where: { testIdentityId: sourceIdentityId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        level: true,
        fromFingerprint: true,
        fromFilePath: true,
        fromTitle: true,
        toFilePath: true,
        toTitle: true,
        runStartedAt: true,
        createdAt: true,
      },
    })

    const stitch = stitches.find((entry) => entry.fromFingerprint === fingerprint)
    if (!stitch) return { status: 'rejected', reason: 'no recorded stitch for that fingerprint' }
    if (stitches[0]?.id !== stitch.id)
      return {
        status: 'rejected',
        reason: 'only the most recent stitch can be split; split newer stitches first',
      }
    if (stitch.level === 'manual')
      return {
        status: 'rejected',
        reason: 'a manual merge interleaves both histories and cannot be split apart automatically',
      }

    const existingTarget = await tx.testIdentity.findFirst({
      where: { projectId, fingerprint },
      select: { id: true },
    })
    if (existingTarget)
      return { status: 'rejected', reason: 'an identity with that fingerprint already exists' }

    const boundary = stitch.runStartedAt ?? stitch.createdAt

    const target = await tx.testIdentity.create({
      data: {
        orgId,
        projectId,
        fingerprint,
        filePath: stitch.toFilePath,
        suite: source.suite,
        title: stitch.toTitle,
        paramsHash: source.paramsHash,
        params: source.params ?? Prisma.DbNull,
        firstSeenAt: boundary,
        lastSeenAt: source.lastSeenAt,
      },
      select: { id: true },
    })

    const moved = await readExecutionDays(
      tx,
      Prisma.sql`
        UPDATE test_execution AS e
        SET test_identity_id = ${target.id}::uuid,
            matched_alias = CASE e.matched_alias WHEN ${fingerprint} THEN '' END
        WHERE e.project_id = ${projectId}::uuid AND e.test_identity_id = ${sourceIdentityId}::uuid
          AND (
            e.matched_alias = ${fingerprint}
            OR (e.matched_alias IS NULL AND e.started_at >= ${boundary}::timestamp(3))
          )
        RETURNING ${sourceIdentityId}::uuid AS test_identity_id, ${target.id}::text AS portion,
                  CASE e.matched_alias WHEN '' THEN ${fingerprint} END AS matched_alias,
                  ${COUNTED_COLUMNS}
      `,
    )

    await tx.testHealthEvent.updateMany({
      where: { projectId, testIdentityId: sourceIdentityId, createdAt: { gte: boundary } },
      data: { testIdentityId: target.id },
    })

    await tx.testIdentity.update({
      where: { id: sourceIdentityId },
      data: {
        aliases: source.aliases.filter((alias) => alias !== fingerprint),
        filePath: stitch.fromFilePath ?? source.filePath,
        title: stitch.fromTitle ?? source.title,
      },
    })

    await tx.identityStitch.delete({ where: { id: stitch.id } })

    await divideDailyStats(tx, { orgId, projectId }, moved)

    await tx.identityChange.create({
      data: {
        orgId,
        projectId,
        userId: params.userId ?? null,
        action: 'split',
        sourceIdentityId,
        targetIdentityId: target.id,
        fingerprint,
        detail: `${stitch.fromTitle ?? source.title} → ${stitch.toTitle}`,
      },
    })

    return {
      status: 'split',
      targetIdentityId: target.id,
      movedExecutions: executionCount(moved),
    }
  }, TRANSACTION_LIMITS)
  if (result.status === 'rejected') return result

  const scoring = params.scoring ?? { now: new Date() }
  for (const identityId of [sourceIdentityId, result.targetIdentityId]) {
    const scored = await computeIdentityScore(prisma, orgId, projectId, identityId, scoring)
    await prisma.flakyScore.upsert({
      where: { testIdentityId: identityId },
      create: { testIdentityId: identityId, ...scored.data },
      update: scored.data,
    })
  }

  return result
}

export interface MergeIdentitiesParams {
  orgId: string
  projectId: string
  targetIdentityId: string
  sourceIdentityId: string
  userId?: string | null
  auditAction?: string
  scoring?: ScoringOptions
}

export type MergeIdentitiesOutcome =
  | { status: 'merged'; movedExecutions: number; droppedDecision: string | null }
  | { status: 'rejected'; reason: string }

export interface MergeCandidate {
  id: string
  title: string
  filePath: string
  lastSeenAt: Date
}

export const MERGE_CANDIDATE_LIMIT = 25
const MOST_COMPARED_TESTS = 1_000
const NEVER_RAN_TOGETHER = 0.5

const timeBetween = (
  a: { firstSeenAt: Date; lastSeenAt: Date },
  b: { firstSeenAt: Date; lastSeenAt: Date },
): number =>
  Math.max(
    a.firstSeenAt.getTime() - b.lastSeenAt.getTime(),
    b.firstSeenAt.getTime() - a.lastSeenAt.getTime(),
  )

export const findMergeCandidates = async (
  prisma: PrismaClient,
  projectId: string,
  identityId: string,
  limit = MERGE_CANDIDATE_LIMIT,
): Promise<MergeCandidate[]> => {
  const identity = await prisma.testIdentity.findFirst({
    where: { id: identityId, projectId },
    select: { suite: true, paramsHash: true, title: true, firstSeenAt: true, lastSeenAt: true },
  })
  if (!identity) return []

  const siblings = (where: Prisma.TestIdentityWhereInput) =>
    prisma.testIdentity.findMany({
      where: {
        ...where,
        projectId,
        suite: identity.suite,
        paramsHash: identity.paramsHash,
        id: { not: identityId },
      },
      orderBy: { lastSeenAt: 'desc' },
      take: MOST_COMPARED_TESTS,
      select: { id: true, title: true, filePath: true, firstSeenAt: true, lastSeenAt: true },
    })
  const neverTogether: Prisma.TestIdentityWhereInput[] = [
    { lastSeenAt: { lte: identity.firstSeenAt } },
    { firstSeenAt: { gte: identity.lastSeenAt } },
  ]
  const [apart, together] = await Promise.all([
    siblings({ OR: neverTogether }),
    siblings({ NOT: { OR: neverTogether } }),
  ])

  return [
    ...apart.map((test) => ({ test, bonus: NEVER_RAN_TOGETHER })),
    ...together.map((test) => ({ test, bonus: 0 })),
  ]
    .map(({ test, bonus }) => ({
      test,
      fit: bonus + titleSimilarity(identity.title, test.title),
      gap: Math.abs(timeBetween(identity, test)),
    }))
    .sort((a, b) => b.fit - a.fit || a.gap - b.gap || (a.test.id < b.test.id ? -1 : 1))
    .slice(0, limit)
    .map(({ test: { id, title, filePath, lastSeenAt } }) => ({ id, title, filePath, lastSeenAt }))
}

export const mergeIdentities = async (
  prisma: PrismaClient,
  params: MergeIdentitiesParams,
): Promise<MergeIdentitiesOutcome> => {
  const { orgId, projectId, targetIdentityId, sourceIdentityId } = params

  if (targetIdentityId === sourceIdentityId)
    return { status: 'rejected', reason: 'cannot merge a test into itself' }

  const result = await prisma.$transaction(async (tx): Promise<MergeIdentitiesOutcome> => {
    await lockTests(tx, projectId, [targetIdentityId, sourceIdentityId])

    const select = {
      id: true,
      fingerprint: true,
      filePath: true,
      suite: true,
      title: true,
      paramsHash: true,
      params: true,
      aliases: true,
      firstSeenAt: true,
      lastSeenAt: true,
    }
    const find = (id: string) => tx.testIdentity.findFirst({ where: { id, projectId }, select })
    const target = await find(targetIdentityId)
    const source = await find(sourceIdentityId)
    if (!target || !source) return { status: 'rejected', reason: 'test identity not found' }
    if (target.paramsHash !== source.paramsHash)
      return {
        status: 'rejected',
        reason:
          'these are different parameterized cases; merging them would collide their histories',
      }

    const nested = await findNestedMerges(tx, projectId, sourceIdentityId)
    const moved = await readExecutionDays(
      tx,
      Prisma.sql`
        UPDATE test_execution AS e
        SET test_identity_id = ${targetIdentityId}::uuid,
            merged_from_identity_id =
              CASE WHEN e.merged_from_identity_id = ANY(${nested}::uuid[])
              THEN e.merged_from_identity_id ELSE ${sourceIdentityId}::uuid END,
            matched_alias =
              CASE e.matched_alias WHEN '' THEN ${source.fingerprint} ELSE e.matched_alias END
        WHERE e.project_id = ${projectId}::uuid AND e.test_identity_id = ${sourceIdentityId}::uuid
        RETURNING ${sourceIdentityId}::uuid AS test_identity_id, '' AS portion,
                  CASE e.matched_alias WHEN ${source.fingerprint} THEN '' ELSE e.matched_alias END
                    AS matched_alias,
                  ${COUNTED_COLUMNS}
      `,
    )
    const trackerIssues = await mergeTrackerIssues(tx, sourceIdentityId, targetIdentityId)
    const pluginSignals = await mergePluginSignals(tx, sourceIdentityId, targetIdentityId)
    const quarantine = await mergeQuarantine(tx, sourceIdentityId, targetIdentityId)
    const history = await mergeDailyStats(
      tx,
      { orgId, projectId },
      sourceIdentityId,
      targetIdentityId,
      moved,
    )
    await tx.testHealthEvent.updateMany({
      where: {
        projectId,
        testIdentityId: sourceIdentityId,
        OR: [{ mergedFromIdentityId: null }, { mergedFromIdentityId: { notIn: nested } }],
      },
      data: { mergedFromIdentityId: sourceIdentityId },
    })
    await tx.testHealthEvent.updateMany({
      where: { projectId, testIdentityId: sourceIdentityId },
      data: { testIdentityId: targetIdentityId },
    })
    await alignQuarantineEvents(tx, { orgId, projectId }, [targetIdentityId])
    await tx.identityStitch.updateMany({
      where: { testIdentityId: sourceIdentityId, mergedFromIdentityId: null },
      data: { mergedFromIdentityId: sourceIdentityId },
    })
    await tx.identityStitch.updateMany({
      where: { testIdentityId: sourceIdentityId },
      data: { testIdentityId: targetIdentityId },
    })

    await tx.identityStitch.create({
      data: {
        orgId,
        projectId,
        testIdentityId: targetIdentityId,
        level: 'manual',
        fromFingerprint: source.fingerprint,
        fromFilePath: source.filePath,
        fromTitle: source.title,
        toFilePath: target.filePath,
        toTitle: target.title,
        mergedFromIdentityId: sourceIdentityId,
      },
    })

    await tx.identityMerge.create({
      data: {
        orgId,
        projectId,
        targetIdentityId,
        sourceIdentityId,
        sourceFingerprint: source.fingerprint,
        sourceFilePath: source.filePath,
        sourceSuite: source.suite,
        sourceTitle: source.title,
        sourceParamsHash: source.paramsHash,
        sourceParams: (source.params ?? null) as Prisma.InputJsonValue,
        sourceAliases: source.aliases,
        sourceFirstSeenAt: source.firstSeenAt,
        sourceLastSeenAt: source.lastSeenAt,
        undoRecord: toUndoRecord({
          history,
          trackerIssues,
          pluginSignals,
          quarantine: quarantine.before,
        }),
      },
    })

    await tx.testIdentity.update({
      where: { id: targetIdentityId },
      data: {
        aliases: [...new Set([...target.aliases, ...source.aliases, source.fingerprint])],
        firstSeenAt:
          source.firstSeenAt < target.firstSeenAt ? source.firstSeenAt : target.firstSeenAt,
        lastSeenAt: source.lastSeenAt > target.lastSeenAt ? source.lastSeenAt : target.lastSeenAt,
      },
    })

    await tx.testIdentity.delete({ where: { id: sourceIdentityId } })

    await tx.identityChange.create({
      data: {
        orgId,
        projectId,
        userId: params.userId ?? null,
        action: params.auditAction ?? 'merge',
        sourceIdentityId,
        targetIdentityId,
        fingerprint: source.fingerprint,
        detail: `${source.title} → ${target.title}${
          quarantine.droppedDecision ? `; dropped: ${quarantine.droppedDecision}` : ''
        }`,
      },
    })

    return {
      status: 'merged',
      movedExecutions: executionCount(moved),
      droppedDecision: quarantine.droppedDecision,
    }
  }, TRANSACTION_LIMITS)
  if (result.status === 'rejected') return result

  const scoring = params.scoring ?? { now: new Date() }
  const scored = await computeIdentityScore(prisma, orgId, projectId, targetIdentityId, scoring)
  await prisma.flakyScore.upsert({
    where: { testIdentityId: targetIdentityId },
    create: { testIdentityId: targetIdentityId, ...scored.data },
    update: scored.data,
  })

  return result
}

export interface IdentityChangeEntry {
  action: string
  fingerprint: string
  detail: string | null
  createdAt: Date
  actor: string | null
}

export const listIdentityChanges = async (
  prisma: PrismaClient,
  projectId: string,
  limit = 20,
): Promise<IdentityChangeEntry[]> => {
  const rows = await prisma.identityChange.findMany({
    where: { projectId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      action: true,
      fingerprint: true,
      detail: true,
      createdAt: true,
      user: { select: { name: true, email: true } },
    },
  })
  return rows.map((row) => ({
    action: row.action,
    fingerprint: row.fingerprint,
    detail: row.detail,
    createdAt: row.createdAt,
    actor: row.user?.name ?? row.user?.email ?? null,
  }))
}

export interface UnmergeIdentityParams {
  orgId: string
  projectId: string
  targetIdentityId: string
  userId?: string | null
  scoring?: ScoringOptions
}

export type UnmergeIdentityOutcome =
  | { status: 'unmerged'; restoredIdentityId: string; restoredExecutions: number }
  | { status: 'rejected'; reason: string }

export const unmergeIdentity = async (
  prisma: PrismaClient,
  params: UnmergeIdentityParams,
): Promise<UnmergeIdentityOutcome> => {
  const { orgId, projectId, targetIdentityId } = params

  const result = await prisma.$transaction(async (tx): Promise<UnmergeIdentityOutcome> => {
    await lockTests(tx, projectId, [targetIdentityId])

    const target = await tx.testIdentity.findFirst({
      where: { id: targetIdentityId, projectId },
      select: { id: true, aliases: true },
    })
    if (!target) return { status: 'rejected', reason: 'test identity not found' }

    const merge = await tx.identityMerge.findFirst({
      where: { projectId, targetIdentityId, undoneAt: null },
      orderBy: { createdAt: 'desc' },
    })
    if (!merge) return { status: 'rejected', reason: 'this test has no merge left to undo' }

    const collision = await tx.testIdentity.findFirst({
      where: { projectId, fingerprint: merge.sourceFingerprint },
      select: { id: true },
    })
    if (collision)
      return {
        status: 'rejected',
        reason: 'a test with the merged-in fingerprint exists again; undoing would collide with it',
      }

    const nested = await findNestedMerges(tx, projectId, merge.sourceIdentityId)
    const contributors = [merge.sourceIdentityId, ...nested]
    const restored = await tx.testIdentity.create({
      data: {
        id: merge.sourceIdentityId,
        orgId,
        projectId,
        fingerprint: merge.sourceFingerprint,
        filePath: merge.sourceFilePath,
        suite: merge.sourceSuite,
        title: merge.sourceTitle,
        paramsHash: merge.sourceParamsHash,
        params: (merge.sourceParams ?? null) as Prisma.InputJsonValue,
        aliases: merge.sourceAliases,
        firstSeenAt: merge.sourceFirstSeenAt,
        lastSeenAt: merge.sourceLastSeenAt,
      },
      select: { id: true },
    })

    const undoRecord = parseUndoRecord(merge.undoRecord)
    const isMerged = undoRecord?.marksOfNestedMergesKept
      ? Prisma.sql`given.merged_from_identity_id = ANY(${contributors}::uuid[])`
      : Prisma.sql`(
          given.merged_from_identity_id IS NOT NULL
          OR given.started_at < ${merge.createdAt}::timestamp(3)
        )`
    const portion = undoRecord
      ? Prisma.sql`CASE WHEN ${isMerged} THEN ${MERGED} ELSE ${ARRIVED_AFTER_MERGE} END`
      : Prisma.sql`${restored.id}`
    const movedBack = await readExecutionDays(
      tx,
      Prisma.sql`
        UPDATE test_execution AS e
        SET test_identity_id = ${restored.id}::uuid,
            merged_from_identity_id =
              CASE WHEN given.merged_from_identity_id = ANY(${nested}::uuid[])
              THEN given.merged_from_identity_id END,
            matched_alias =
              CASE e.matched_alias WHEN ${merge.sourceFingerprint} THEN '' ELSE e.matched_alias END
        FROM test_execution AS given
        WHERE given.id = e.id
          AND e.project_id = ${projectId}::uuid AND e.test_identity_id = ${targetIdentityId}::uuid
          AND (
            e.merged_from_identity_id = ANY(${contributors}::uuid[])
            OR e.matched_alias = ANY(${[merge.sourceFingerprint, ...merge.sourceAliases]}::text[])
          )
        RETURNING ${targetIdentityId}::uuid AS test_identity_id, (${portion})::text AS portion,
                  given.matched_alias, ${COUNTED_COLUMNS}
      `,
    )
    await tx.testHealthEvent.updateMany({
      where: {
        projectId,
        testIdentityId: targetIdentityId,
        mergedFromIdentityId: { in: contributors },
      },
      data: { testIdentityId: restored.id },
    })
    await tx.testHealthEvent.updateMany({
      where: { testIdentityId: restored.id, mergedFromIdentityId: merge.sourceIdentityId },
      data: { mergedFromIdentityId: null },
    })
    // The stitch this merge wrote is the newest manual one carrying the marker,
    // because the merge created it after moving the source's own stitches across.
    // Only that one is undone; anything else the source brought with it — including
    // a manual merge it had absorbed earlier — travels back with it.
    const ownStitch = await tx.identityStitch.findFirst({
      where: {
        testIdentityId: targetIdentityId,
        level: 'manual',
        mergedFromIdentityId: merge.sourceIdentityId,
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    })
    if (ownStitch) await tx.identityStitch.delete({ where: { id: ownStitch.id } })

    await tx.identityStitch.updateMany({
      where: {
        testIdentityId: targetIdentityId,
        OR: [
          { mergedFromIdentityId: merge.sourceIdentityId },
          { fromFingerprint: { in: merge.sourceAliases } },
        ],
      },
      data: { testIdentityId: restored.id },
    })
    await tx.identityStitch.updateMany({
      where: { testIdentityId: restored.id, mergedFromIdentityId: merge.sourceIdentityId },
      data: { mergedFromIdentityId: null },
    })

    const givenBack = new Set([...merge.sourceAliases, merge.sourceFingerprint])
    await tx.testIdentity.update({
      where: { id: targetIdentityId },
      data: { aliases: target.aliases.filter((alias) => !givenBack.has(alias)) },
    })

    if (undoRecord?.quarantine) {
      await giveBackQuarantine(tx, undoRecord.quarantine, targetIdentityId, restored.id)
    }
    await alignQuarantineEvents(tx, { orgId, projectId }, [targetIdentityId, restored.id])

    if (undoRecord) {
      await giveBackPluginSignals(
        tx,
        { orgId, projectId },
        undoRecord.pluginSignals,
        targetIdentityId,
        restored.id,
      )
      await giveBackTrackerIssues(tx, undoRecord.trackerIssues, targetIdentityId, restored.id)
      await undoMergedDailyStats(
        tx,
        { orgId, projectId },
        targetIdentityId,
        restored.id,
        movedBack,
        undoRecord.history,
      )
    } else {
      await divideDailyStats(tx, { orgId, projectId }, movedBack)
    }

    await tx.identityMerge.update({
      where: { id: merge.id },
      data: { undoneAt: new Date(), undoRecord: Prisma.DbNull },
    })

    await tx.identityChange.create({
      data: {
        orgId,
        projectId,
        userId: params.userId ?? null,
        action: 'unmerge',
        sourceIdentityId: targetIdentityId,
        targetIdentityId: restored.id,
        fingerprint: merge.sourceFingerprint,
        detail: `${merge.sourceTitle} restored`,
      },
    })

    return {
      status: 'unmerged',
      restoredIdentityId: restored.id,
      restoredExecutions: executionCount(movedBack),
    }
  }, TRANSACTION_LIMITS)
  if (result.status === 'rejected') return result

  const scoring = params.scoring ?? { now: new Date() }
  for (const identityId of [targetIdentityId, result.restoredIdentityId]) {
    const scored = await computeIdentityScore(prisma, orgId, projectId, identityId, scoring)
    await prisma.flakyScore.upsert({
      where: { testIdentityId: identityId },
      create: { testIdentityId: identityId, ...scored.data },
      update: scored.data,
    })
  }

  return result
}
