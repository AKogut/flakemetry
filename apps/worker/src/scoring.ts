import type { HealthEventKind, JsonRecord } from '@flakemetry/contracts'
import type { Prisma, PrismaClient } from '@flakemetry/db'
import { holdTests, type ScoredIdentity } from '@flakemetry/queries'

import type { ProcessContext } from './processor'

type QuarantineTransition = 'quarantined' | 'unquarantined' | null

const QUARANTINE_REASON = 'auto: flaky score above threshold'

/**
 * A decision, not a write. Keeping it pure is what lets a whole run's transitions be
 * applied in one statement each instead of a transaction per test — and it stays readable
 * as the rule it is.
 */
export const decideQuarantine = (
  identity: { quarantined: boolean; quarantineOverride: string | null },
  isCandidate: boolean,
  recent: readonly { status: string }[],
  cooldownRuns: number,
): QuarantineTransition => {
  // A person has decided about this test, so the scorer does not get a vote. Without this
  // the next run silently reverts them: a manually quarantined test that is not a
  // candidate gets released below, and a manually released test that still is gets
  // quarantined again — the control would appear to work and then undo itself.
  if (identity.quarantineOverride !== null) return null

  if (isCandidate && !identity.quarantined) return 'quarantined'

  if (!isCandidate && identity.quarantined) {
    const window = recent.slice(-Math.max(cooldownRuns, 1))
    const stable =
      cooldownRuns <= 0 ||
      (window.length >= cooldownRuns &&
        window.every((execution) => execution.status === 'pass' || execution.status === 'skip'))
    if (stable) return 'unquarantined'
  }

  return null
}

export interface PlannedWrite {
  identityId: string
  scored: Omit<ScoredIdentity, 'executions'>
  transition: QuarantineTransition
  healthEvents: HealthEventKind[]
  becameFlaky: boolean
}

/**
 * Every decision for the run, taken in memory from what the batched read already loaded.
 * Nothing here touches the database, so the whole plan can then be written with a handful
 * of statements rather than a transaction per test.
 */
export const planScoreWrites = (
  scores: ReadonlyMap<string, ScoredIdentity>,
  ctx: ProcessContext,
): PlannedWrite[] => {
  const planned: PlannedWrite[] = []

  for (const [identityId, { executions, ...scored }] of scores) {
    const { result, identity, previousQuarantineCandidate } = scored
    const becameFlaky = result.quarantineCandidate && !previousQuarantineCandidate
    const stabilized = !result.quarantineCandidate && previousQuarantineCandidate

    const healthEvents: HealthEventKind[] = []
    if (becameFlaky) healthEvents.push('flaked')
    if (stabilized) healthEvents.push('stabilized')

    const transition =
      ctx.quarantineEnabled && identity
        ? decideQuarantine(
            identity,
            result.quarantineCandidate,
            executions,
            ctx.quarantineCooldownRuns ?? 0,
          )
        : null
    if (transition) healthEvents.push(transition)

    planned.push({ identityId, scored, transition, healthEvents, becameFlaky })
  }

  return planned
}

/**
 * One statement for every score instead of one upsert each. The rows travel as a single
 * json parameter rather than fourteen placeholders per test, which keeps a five-thousand
 * test suite well inside Postgres's parameter ceiling.
 */
const writeScores = async (
  tx: Prisma.TransactionClient,
  planned: readonly PlannedWrite[],
  now: Date,
): Promise<void> => {
  const rows = planned.map(({ identityId, scored }) => ({
    testIdentityId: identityId,
    orgId: scored.data.orgId,
    projectId: scored.data.projectId,
    score: scored.data.score,
    flipRate: scored.data.flipRate,
    passOnRerunRate: scored.data.passOnRerunRate,
    sameShaVariance: scored.data.sameShaVariance,
    entropy: scored.data.entropy,
    failIsolation: scored.data.failIsolation,
    reasonCodes: scored.data.reasonCodes,
    quarantineCandidate: scored.data.quarantineCandidate,
    lastFlakedAt: scored.data.lastFlakedAt?.toISOString() ?? null,
    modelVersion: scored.data.modelVersion,
  }))

  await tx.$executeRaw`
    INSERT INTO flaky_score (
      test_identity_id, org_id, project_id, score, flip_rate, pass_on_rerun_rate,
      same_sha_variance, entropy, fail_isolation, reason_codes, quarantine_candidate,
      last_flaked_at, model_version, updated_at
    )
    SELECT
      (row->>'testIdentityId')::uuid,
      (row->>'orgId')::uuid,
      (row->>'projectId')::uuid,
      (row->>'score')::double precision,
      (row->>'flipRate')::double precision,
      (row->>'passOnRerunRate')::double precision,
      (row->>'sameShaVariance')::double precision,
      (row->>'entropy')::double precision,
      (row->>'failIsolation')::double precision,
      row->'reasonCodes',
      (row->>'quarantineCandidate')::boolean,
      (row->>'lastFlakedAt')::timestamp(3),
      row->>'modelVersion',
      ${now}::timestamp(3)
    FROM jsonb_array_elements(${JSON.stringify(rows)}::jsonb) AS row
    ON CONFLICT (test_identity_id) DO UPDATE SET
      score = EXCLUDED.score,
      flip_rate = EXCLUDED.flip_rate,
      pass_on_rerun_rate = EXCLUDED.pass_on_rerun_rate,
      same_sha_variance = EXCLUDED.same_sha_variance,
      entropy = EXCLUDED.entropy,
      fail_isolation = EXCLUDED.fail_isolation,
      reason_codes = EXCLUDED.reason_codes,
      quarantine_candidate = EXCLUDED.quarantine_candidate,
      last_flaked_at = EXCLUDED.last_flaked_at,
      model_version = EXCLUDED.model_version,
      updated_at = EXCLUDED.updated_at
  `
}

const knownTests = async (
  tx: Prisma.TransactionClient,
  planned: readonly PlannedWrite[],
): Promise<Set<string>> => {
  const tests = await tx.testIdentity.findMany({
    where: { id: { in: planned.map(({ identityId }) => identityId) } },
    select: { id: true },
  })
  return new Set(tests.map(({ id }) => id))
}

const latestEventTimes = async (
  prisma: PrismaClient,
  planned: readonly PlannedWrite[],
): Promise<Map<string, Date>> => {
  const identityIds = planned
    .filter((plan) => plan.healthEvents.length > 0)
    .map((plan) => plan.identityId)
  if (identityIds.length === 0) return new Map()

  const rows = await prisma.testHealthEvent.groupBy({
    by: ['testIdentityId'],
    where: { testIdentityId: { in: identityIds } },
    _max: { createdAt: true },
  })
  return new Map(
    rows.flatMap((row) => (row._max.createdAt ? [[row.testIdentityId, row._max.createdAt]] : [])),
  )
}

const afterLatestEvent = (asOf: Date, latest: Date | undefined): Date =>
  latest && latest >= asOf ? new Date(latest.getTime() + 1) : asOf

export const applyScores = async (
  prisma: PrismaClient,
  planned: readonly PlannedWrite[],
  ctx: ProcessContext,
  limits: { timeout: number; maxWait: number },
): Promise<void> => {
  if (planned.length === 0) return

  const latestEvents = await latestEventTimes(prisma, planned)

  // One transaction for the run rather than one per test. That is stronger than what it
  // replaces, not weaker: a quarantine transition and the health event recording it could
  // previously land for some tests and not others if the process died mid-loop.
  const written = await prisma.$transaction(async (tx) => {
    await holdTests(tx, ctx.projectId)
    const known = await knownTests(tx, planned)
    const kept = planned.filter(({ identityId }) => known.has(identityId))
    const changing = (kind: QuarantineTransition): string[] =>
      kept.filter(({ transition }) => transition === kind).map(({ identityId }) => identityId)
    const quarantining = changing('quarantined')
    const releasing = changing('unquarantined')
    const healthEvents = kept.flatMap(({ identityId, scored, healthEvents: kinds }) =>
      kinds.map((kind) => ({
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        testIdentityId: identityId,
        kind,
        score: scored.result.score,
        createdAt: afterLatestEvent(scored.asOf, latestEvents.get(identityId)),
      })),
    )
    await writeScores(tx, kept, ctx.now)

    if (quarantining.length > 0) {
      await tx.testIdentity.updateMany({
        where: { id: { in: quarantining } },
        data: { quarantined: true, quarantineReason: QUARANTINE_REASON },
      })
    }
    if (releasing.length > 0) {
      await tx.testIdentity.updateMany({
        where: { id: { in: releasing } },
        data: { quarantined: false, quarantineReason: null },
      })
    }
    if (healthEvents.length > 0) await tx.testHealthEvent.createMany({ data: healthEvents })
    await ctx.confirmLease?.(tx)
    return kept
  }, limits)

  for (const { identityId, scored, transition, becameFlaky } of written) {
    const { identity, result } = scored

    if (identity && becameFlaky) {
      ctx.events?.emit('flaky.detected', {
        testIdentityId: identityId,
        projectId: ctx.projectId,
        title: identity.title,
        params: identity.params as JsonRecord | null,
        suite: identity.suite,
        filePath: identity.filePath,
        score: result.score,
      })
    }

    if (identity && transition) {
      ctx.events?.emit('quarantine.changed', {
        testIdentityId: identityId,
        projectId: ctx.projectId,
        title: identity.title,
        params: identity.params as JsonRecord | null,
        suite: identity.suite,
        quarantined: transition === 'quarantined',
        reason: transition === 'quarantined' ? QUARANTINE_REASON : null,
      })
    }

    ctx.events?.emit('score.updated', {
      testIdentityId: identityId,
      projectId: ctx.projectId,
      score: result.score,
      quarantineCandidate: result.quarantineCandidate,
    })
  }
}
