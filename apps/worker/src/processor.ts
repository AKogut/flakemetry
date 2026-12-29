import { randomUUID } from 'node:crypto'

import type { LlmProvider } from '@flakemetry/ai'
import type { FlakemetryPlugin, IngestRunBatch } from '@flakemetry/contracts'
import {
  collectPresentTitleKeys,
  computeFingerprint,
  hashParams,
  resolveIdentities,
  storedName,
} from '@flakemetry/core'
import {
  countStatuses,
  type Prisma,
  type PrismaClient,
  runCountFields,
  scrubBatch,
} from '@flakemetry/db'
import { DEFAULT_PLUGIN_TIMEOUT_MS } from '@flakemetry/plugin-host'
import { countRun, readRunDays, scoreInChunks } from '@flakemetry/queries'

import type { EventBus } from './events'
import { refreshParamsHashes } from './params-hash'
import { runAnalyzers } from './plugins'
import type { ProviderPause } from './provider-pause'
import { type FailureRecord, processFailures } from './rca'
import { detectSuiteDurationRegressions, detectSuiteRegressions } from './regressions'
import { updateFlakyTrend } from './rollups'
import { applyScores, type PlannedWrite, planScoreWrites } from './scoring'
import { separateSameNameTests } from './separation'

export interface ProcessContext {
  orgId: string
  projectId: string
  now: Date
  threshold?: number
  minSamples?: number
  provider?: LlmProvider | null
  providerPause?: ProviderPause
  aiEnabled?: boolean
  aiDailyTokenBudget?: number
  quarantineEnabled?: boolean
  quarantineCooldownRuns?: number
  events?: EventBus
  plugins?: readonly FlakemetryPlugin[]
  pluginTimeoutMs?: number
  rcaDeadline?: Date
}

export interface ProcessResult {
  runId: string
  executions: number
  newIdentities: number
  movedIdentities: number
  scoredIdentities: number
}

const runDurationMs = (startedAt: Date, finishedAt: Date | null): number | null =>
  finishedAt ? Math.max(0, finishedAt.getTime() - startedAt.getTime()) : null

const PENDING_IDENTITY = 'pending:'

/**
 * Prisma defaults an interactive transaction to five seconds, which a full suite exceeded
 * before the writes below were batched. The batching is the fix; this is headroom for a
 * loaded database, not a licence to go back to a statement per test.
 */
const TRANSACTION_LIMITS = { timeout: 120_000, maxWait: 15_000 }

interface IdentitySighting {
  id: string
  path: string
  title?: string
  aliases: string[]
}

const writeSightings = async (
  tx: Prisma.TransactionClient,
  sightings: readonly IdentitySighting[],
  seenAt: Date,
): Promise<void> => {
  await tx.$executeRaw`
    UPDATE test_identity AS t SET
      file_path = CASE WHEN t.last_seen_at <= ${seenAt}::timestamp(3) THEN s.path ELSE t.file_path END,
      title = COALESCE(s.title, t.title),
      aliases = t.aliases || ARRAY(
        SELECT added.alias FROM unnest(s.aliases) AS added(alias)
        WHERE added.alias <> ALL(COALESCE(t.aliases, '{}'))
      ),
      last_seen_at = GREATEST(t.last_seen_at, ${seenAt}::timestamp(3))
    FROM jsonb_to_recordset(${JSON.stringify(sightings)}::jsonb)
      AS s(id uuid, path text, title text, aliases text[])
    WHERE t.id = s.id
  `
}

const lockRun = async (
  tx: Prisma.TransactionClient,
  projectId: string,
  idempotencyKey: string,
): Promise<void> => {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtextextended(${`run:${projectId}:${idempotencyKey}`}, 0))
  `
}

export const processJob = async (
  prisma: PrismaClient,
  received: IngestRunBatch,
  ctx: ProcessContext,
): Promise<ProcessResult> => {
  // The queue scrubs what it stores. A job queued before it did still holds the raw text.
  const batch = scrubBatch(received)
  const tenant = { orgId: ctx.orgId, projectId: ctx.projectId }
  const { ciRunId } = batch.resource
  const resource = {
    ...batch.resource,
    branch: storedName(batch.resource.branch),
    ciRunId: ciRunId == null ? null : storedName(ciRunId),
  }
  const startedAt = batch.run.startedAt
  const finishedAt = batch.run.finishedAt ?? null

  const affected = new Set<string>()
  const rescored = new Set<string>()
  const createdEvents: { testIdentityId: string; projectId: string; fingerprint: string }[] = []
  const movedEvents: { testIdentityId: string; projectId: string; alias: string }[] = []
  const failures: FailureRecord[] = []
  let newIdentities = 0
  let movedIdentities = 0

  const counts = runCountFields(
    countStatuses(batch.executions.map((execution) => execution.status)),
  )

  const runKey = {
    projectId_idempotencyKey: { projectId: ctx.projectId, idempotencyKey: batch.idempotencyKey },
  }

  const runId = await prisma.$transaction(async (tx) => {
    await lockRun(tx, ctx.projectId, batch.idempotencyKey)
    const reported = await tx.run.findUnique({
      where: runKey,
      select: { passedCount: true, failedCount: true, skippedCount: true, flakyCount: true },
    })
    const reportedExecutions = Object.values(reported ?? {}).reduce((sum, count) => sum + count, 0)
    const run = await tx.run.upsert({
      where: runKey,
      create: {
        ...tenant,
        idempotencyKey: batch.idempotencyKey,
        commitSha: resource.commitSha,
        branch: resource.branch,
        prNumber: resource.prNumber ?? null,
        ciProvider: resource.ciProvider,
        ciRunId: resource.ciRunId,
        shardIndex: resource.shardIndex ?? null,
        shardTotal: resource.shardTotal ?? null,
        variant: resource.variant ?? null,
        trigger: resource.trigger,
        status: batch.run.status,
        startedAt,
        finishedAt,
        durationMs: runDurationMs(startedAt, finishedAt),
        otelTraceId: batch.run.traceId ?? null,
        ...counts,
        storedExecutions: batch.executions.length,
      },
      update: {
        status: batch.run.status,
        finishedAt,
        durationMs: runDurationMs(startedAt, finishedAt),
        otelTraceId: batch.run.traceId ?? null,
        ...counts,
        storedExecutions: batch.executions.length,
      },
      select: { id: true },
    })

    const prepared = batch.executions.map((execution) => {
      const paramsHash = hashParams(execution.params ?? null)
      const fingerprint = computeFingerprint({
        filePath: execution.filePath,
        suite: execution.suite,
        title: execution.title,
        paramsHash,
      })
      const stored = {
        ...execution,
        filePath: storedName(execution.filePath),
        suite: storedName(execution.suite),
        title: storedName(execution.title),
      }
      return { execution: stored, paramsHash, fingerprint }
    })

    const fingerprints = [...new Set(prepared.map((item) => item.fingerprint))]
    const suites = [...new Set(prepared.map((item) => item.execution.suite))]
    const titles = [...new Set(prepared.map((item) => item.execution.title))]
    const filePaths = [...new Set(prepared.map((item) => item.execution.filePath))]

    const storedIdentities =
      prepared.length === 0
        ? []
        : await tx.testIdentity.findMany({
            where: {
              projectId: ctx.projectId,
              OR: [
                { fingerprint: { in: fingerprints } },
                { aliases: { hasSome: fingerprints } },
                { suite: { in: suites }, title: { in: titles } },
                { filePath: { in: filePaths } },
              ],
            },
            select: {
              id: true,
              fingerprint: true,
              suite: true,
              title: true,
              paramsHash: true,
              params: true,
              aliases: true,
              filePath: true,
            },
          })
    const identities = await refreshParamsHashes(tx, storedIdentities)
    const candidates = prepared.map(({ execution, paramsHash, fingerprint }) => ({
      fingerprint,
      suite: execution.suite,
      title: execution.title,
      paramsHash,
      filePath: execution.filePath,
    }))
    const { existing, seenIdentityIds, separated, rescoredIdentityIds, movedDays } =
      await separateSameNameTests(tx, tenant, { id: run.id, resource }, candidates, identities)
    newIdentities += separated.length
    for (const test of separated) createdEvents.push({ ...test, projectId: ctx.projectId })

    const resolutions = resolveIdentities(candidates, existing, {
      presentTitleKeys: collectPresentTitleKeys(candidates),
      seenIdentityIds,
    })
    const knownById = new Map(existing.map((entry) => [entry.id, entry]))

    const assignments: string[] = []
    const matchedAliases: string[] = []
    const sightings = new Map<string, IdentitySighting>()
    const stitches: Prisma.IdentityStitchCreateManyInput[] = []
    const additions = new Map<string, Prisma.TestIdentityCreateManyInput>()

    for (const { execution, paramsHash, fingerprint } of prepared) {
      const resolution = resolutions.get(fingerprint)!
      if (resolution.kind === 'new') {
        assignments.push(`${PENDING_IDENTITY}${fingerprint}`)
        matchedAliases.push('')
        if (additions.has(fingerprint)) continue
        newIdentities += 1
        additions.set(fingerprint, {
          ...tenant,
          fingerprint,
          filePath: execution.filePath,
          suite: execution.suite,
          title: execution.title,
          paramsHash,
          params: (execution.params ?? null) as Prisma.InputJsonValue,
          firstSeenAt: startedAt,
          lastSeenAt: startedAt,
        })
        createdEvents.push({
          testIdentityId: `${PENDING_IDENTITY}${fingerprint}`,
          projectId: ctx.projectId,
          fingerprint,
        })
        continue
      }

      const { identityId } = resolution
      const known = knownById.get(identityId)!
      const isOwnPlace = known.fingerprint === fingerprint
      assignments.push(identityId)
      matchedAliases.push(isOwnPlace ? '' : fingerprint)

      const earlier = sightings.get(identityId)
      const sighting = earlier ?? { id: identityId, path: execution.filePath, aliases: [] }
      if (isOwnPlace) sighting.path = execution.filePath
      sightings.set(identityId, sighting)
      if (resolution.kind === 'exact' || earlier) continue

      movedIdentities += 1
      sighting.aliases.push(resolution.addAlias)
      if (resolution.kind === 'renamed') sighting.title = execution.title
      stitches.push({
        ...tenant,
        testIdentityId: identityId,
        level: resolution.level,
        fromFingerprint: resolution.addAlias,
        fromFilePath: known.filePath ?? null,
        fromTitle: known.title,
        toFilePath: execution.filePath,
        toTitle: execution.title,
        confidence: resolution.kind === 'renamed' ? resolution.confidence : null,
        runStartedAt: startedAt,
      })
      movedEvents.push({
        testIdentityId: identityId,
        projectId: ctx.projectId,
        alias: resolution.addAlias,
      })
    }

    const identityIdByFingerprint = new Map<string, string>()
    if (additions.size > 0) {
      await tx.testIdentity.createMany({ data: [...additions.values()], skipDuplicates: true })
      // Re-read rather than trusting the ids we generated: a concurrent run for the same
      // project may have inserted the same fingerprint first, in which case skipDuplicates
      // dropped ours and the authoritative id is theirs.
      const stored = await tx.testIdentity.findMany({
        where: { projectId: ctx.projectId, fingerprint: { in: [...additions.keys()] } },
        select: { id: true, fingerprint: true },
      })
      for (const row of stored) identityIdByFingerprint.set(row.fingerprint, row.id)
    }

    const settle = (id: string): string => {
      if (!id.startsWith(PENDING_IDENTITY)) return id
      const resolved = identityIdByFingerprint.get(id.slice(PENDING_IDENTITY.length))
      if (!resolved) throw new Error(`identity ${id} was not persisted`)
      return resolved
    }

    const isUnchanged = ({ id, path, title, aliases }: IdentitySighting): boolean =>
      path === knownById.get(id)?.filePath && title === undefined && aliases.length === 0
    const unchanged = [...sightings.values()].filter(isUnchanged)
    const changed = [...sightings.values()].filter((sighting) => !isUnchanged(sighting))
    if (unchanged.length > 0) {
      await tx.testIdentity.updateMany({
        where: { id: { in: unchanged.map(({ id }) => id) }, lastSeenAt: { lt: startedAt } },
        data: { lastSeenAt: startedAt },
      })
    }
    if (changed.length > 0) await writeSightings(tx, changed, startedAt)

    if (stitches.length > 0) await tx.identityStitch.createMany({ data: stitches })

    for (const id of assignments) affected.add(settle(id))
    for (const id of [...affected, ...rescoredIdentityIds]) rescored.add(id)
    for (const event of createdEvents) event.testIdentityId = settle(event.testIdentityId)

    const prior = await tx.testExecution.findMany({
      where: { runId: run.id },
      select: { id: true, ordinal: true },
    })
    // Reprocessing the same idempotency key has to keep execution ids stable — RCA reports
    // and artifacts reference them — so reuse what is already stored for each ordinal.
    const executionIds: string[] = prepared.map(() => randomUUID())
    for (const row of prior) {
      if (row.ordinal != null && row.ordinal < executionIds.length)
        executionIds[row.ordinal] = row.id
    }

    const executionFields = prepared.map(({ execution }, ordinal) => ({
      testIdentityId: settle(assignments[ordinal]!),
      matchedAlias: matchedAliases[ordinal]!,
      attempt: execution.attempt,
      retryOf:
        execution.retryOfIndex != null && execution.retryOfIndex < ordinal
          ? (executionIds[execution.retryOfIndex] ?? null)
          : null,
      status: execution.status,
      durationMs: execution.durationMs,
      errorMessage: execution.error?.message ?? null,
      otelTraceId: execution.traceId ?? batch.run.traceId ?? null,
      otelSpanId: execution.spanId ?? null,
      artifactsRef: (execution.artifacts ?? null) as Prisma.InputJsonValue,
      attributes: (execution.attributes ?? null) as Prisma.InputJsonValue,
      spans: (execution.spans ?? null) as Prisma.InputJsonValue,
      startedAt: execution.startedAt,
    }))

    const stored = new Set(prior.map(({ ordinal }) => ordinal))
    const executions = executionFields.map((fields, ordinal) => ({
      ...tenant,
      id: executionIds[ordinal]!,
      runId: run.id,
      ordinal,
      ...fields,
    }))
    const missing = executions.filter(({ ordinal }) => !stored.has(ordinal))
    const isCounted = ({ ordinal }: { ordinal: number }): boolean => ordinal < reportedExecutions

    await tx.testExecution.createMany({ data: missing.filter(isCounted) })
    const before = reported ? await readRunDays(tx, run.id) : []
    await tx.testExecution.createMany({
      data: missing.filter((execution) => !isCounted(execution)),
    })
    for (const { ordinal } of prior) {
      if (ordinal == null || ordinal >= executionFields.length) continue
      await tx.testExecution.update({
        where: { runId_ordinal: { runId: run.id, ordinal } },
        data: executionFields[ordinal]!,
        select: { id: true },
      })
    }

    for (const [ordinal, { execution }] of prepared.entries()) {
      if (!execution.error) continue
      failures.push({
        executionId: executionIds[ordinal]!,
        filePath: execution.filePath,
        suite: execution.suite,
        title: execution.title,
        errorType: execution.error.type ?? null,
        errorMessage: execution.error.message,
        errorStack: execution.error.stack ?? null,
      })
    }

    await tx.testExecution.deleteMany({
      where: {
        runId: run.id,
        OR: [{ ordinal: null }, { ordinal: { gte: batch.executions.length } }],
      },
    })

    await countRun(tx, tenant, {
      before,
      after: await readRunDays(tx, run.id),
      moved: movedDays,
    })

    return run.id
  }, TRANSACTION_LIMITS)

  for (const event of createdEvents) ctx.events?.emit('identity.created', event)
  for (const event of movedEvents) ctx.events?.emit('identity.moved', event)

  const planned: PlannedWrite[] = []
  const chunks = scoreInChunks(prisma, ctx.orgId, ctx.projectId, [...rescored], {
    now: ctx.now,
    threshold: ctx.threshold,
    minSamples: ctx.minSamples,
  })
  for await (const scores of chunks) planned.push(...planScoreWrites(scores, ctx))
  await applyScores(prisma, planned, ctx, TRANSACTION_LIMITS)

  if (affected.size > 0) await updateFlakyTrend(prisma, tenant, ctx.now)

  if (ctx.events) {
    const day = new Date(startedAt)
    day.setUTCHours(0, 0, 0, 0)
    const regressions = await detectSuiteRegressions(prisma, ctx.projectId, day)
    for (const regression of regressions) {
      ctx.events.emit('suite.regressed', { projectId: ctx.projectId, ...regression })
    }
    const slowdowns = await detectSuiteDurationRegressions(prisma, ctx.projectId, day)
    for (const slowdown of slowdowns) {
      ctx.events.emit('suite.slowed', { projectId: ctx.projectId, ...slowdown })
    }
  }

  await processFailures(
    prisma,
    {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      now: ctx.now,
      provider: ctx.provider,
      providerPause: ctx.providerPause,
      aiEnabled: ctx.aiEnabled,
      dailyTokenBudget: ctx.aiDailyTokenBudget,
      events: ctx.events,
      deadline: ctx.rcaDeadline,
    },
    failures,
  )

  if (ctx.plugins && ctx.plugins.length > 0) {
    await runAnalyzers(
      prisma,
      ctx.plugins,
      { orgId: ctx.orgId, projectId: ctx.projectId, runId },
      { timeoutMs: ctx.pluginTimeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS },
    )
  }

  ctx.events?.emit('run.processed', {
    runId,
    projectId: ctx.projectId,
    executions: batch.executions.length,
    newIdentities,
    movedIdentities,
  })

  return {
    runId,
    executions: batch.executions.length,
    newIdentities,
    movedIdentities,
    scoredIdentities: rescored.size,
  }
}
