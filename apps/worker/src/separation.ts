import { randomUUID } from 'node:crypto'

import type { IngestRunBatch } from '@flakemetry/contracts'
import {
  type ExistingIdentity,
  findAliasesOfOtherTests,
  findMoveCandidates,
  type IdentityCandidate,
  normalizeFilePath,
} from '@flakemetry/core'
import { Prisma } from '@flakemetry/db'

import type { RollupContext, RollupDays } from './rollups'

type Transaction = Prisma.TransactionClient

const UNKNOWN_COMMIT = '0000000'
const SAME_CODE_RUNS = 1_000

export interface ReportedRun {
  id: string
  resource: IngestRunBatch['resource']
}

const runsOfTheSameCode = ({ resource }: ReportedRun): Prisma.Sql | null => {
  const { ciProvider, ciRunId, commitSha, branch } = resource
  if (ciProvider !== 'local' && commitSha !== UNKNOWN_COMMIT) {
    return Prisma.sql`r.commit_sha = ${commitSha} AND r.ci_provider <> 'local'`
  }
  if (!ciRunId) return null
  return Prisma.sql`
    r.ci_run_id = ${ciRunId} AND r.ci_provider = ${ciProvider}::"CiProvider"
    AND r.commit_sha = ${commitSha} AND r.branch = ${branch}
  `
}

interface Sighting {
  identityId: string
  alias: string
}

const loadSightings = async (
  tx: Transaction,
  projectId: string,
  run: ReportedRun,
  identityIds: readonly string[],
): Promise<Sighting[]> => {
  const sameCode = runsOfTheSameCode(run)
  if (!sameCode || identityIds.length === 0) return []
  return tx.$queryRaw<Sighting[]>`
    WITH same_code AS MATERIALIZED (
      SELECT r.id FROM run r
      WHERE r.project_id = ${projectId}::uuid AND r.id <> ${run.id}::uuid AND ${sameCode}
      ORDER BY r.started_at DESC
      LIMIT ${SAME_CODE_RUNS}
    ),
    sighting AS MATERIALIZED (
      SELECT DISTINCT e.test_identity_id, e.matched_alias
      FROM same_code JOIN test_execution e ON e.run_id = same_code.id
      WHERE e.matched_alias IS NOT NULL
    )
    SELECT test_identity_id::text AS "identityId", matched_alias AS alias
    FROM sighting
    WHERE test_identity_id = ANY(${[...identityIds]}::uuid[])
  `
}

interface Stitch {
  testIdentityId: string
  level: string
  fromFingerprint: string
  fromFilePath: string | null
  toFilePath: string
  toTitle: string
  runStartedAt: Date | null
  createdAt: Date
}

const loadAutomaticStitches = async (
  tx: Transaction,
  identityIds: readonly string[],
): Promise<Map<string, Map<string, Stitch>>> => {
  const byIdentity = new Map<string, Map<string, Stitch>>()
  if (identityIds.length === 0) return byIdentity
  const stitches = await tx.identityStitch.findMany({
    where: {
      testIdentityId: { in: [...identityIds] },
      level: { not: 'manual' },
      mergedFromIdentityId: null,
    },
    select: {
      testIdentityId: true,
      level: true,
      fromFingerprint: true,
      fromFilePath: true,
      toFilePath: true,
      toTitle: true,
      runStartedAt: true,
      createdAt: true,
    },
  })
  for (const stitch of stitches) {
    const byAlias = byIdentity.get(stitch.testIdentityId) ?? new Map<string, Stitch>()
    byAlias.set(stitch.fromFingerprint, stitch)
    byIdentity.set(stitch.testIdentityId, byAlias)
  }
  return byIdentity
}

interface Separation {
  source: ExistingIdentity
  alias: string
  targetId: string
  stitch: Stitch
}

const planSeparations = (
  stitched: readonly ExistingIdentity[],
  stitches: Map<string, Map<string, Stitch>>,
  fingerprints: ReadonlySet<string>,
  sightings: readonly Sighting[],
): Separation[] => {
  const seenElsewhere = new Map<string, Set<string>>()
  for (const { identityId, alias } of sightings) {
    const seen = seenElsewhere.get(identityId) ?? new Set<string>()
    seen.add(alias)
    seenElsewhere.set(identityId, seen)
  }

  return stitched.flatMap((source) => {
    const automatic = stitches.get(source.id)
    if (!automatic) return []
    const elsewhere = seenElsewhere.get(source.id) ?? new Set<string>()
    const places = [source.fingerprint, ...source.aliases]
    const seen = places.filter(
      (place) =>
        fingerprints.has(place) || elsewhere.has(place === source.fingerprint ? '' : place),
    )
    const aliases = source.aliases.flatMap((fingerprint) => {
      const stitch = automatic.get(fingerprint)
      return stitch ? [{ fingerprint, moved: stitch.level === 'L2' }] : []
    })
    return findAliasesOfOtherTests({ fingerprint: source.fingerprint, aliases }, new Set(seen)).map(
      (alias) => ({ source, alias, targetId: randomUUID(), stitch: automatic.get(alias)! }),
    )
  })
}

const pathWithout = (source: ExistingIdentity, separations: readonly Separation[]): string =>
  separations.reduceRight(
    (path, { stitch }) =>
      normalizeFilePath(path) === normalizeFilePath(stitch.toFilePath)
        ? (stitch.fromFilePath ?? path)
        : path,
    source.filePath ?? '',
  )

const createSeparatedIdentities = async (
  tx: Transaction,
  projectId: string,
  separations: readonly Separation[],
): Promise<Set<string>> => {
  const rows = separations.map(({ source, alias, targetId, stitch }) => ({
    id: targetId,
    source: source.id,
    fingerprint: alias,
    path: stitch.toFilePath,
    title: stitch.toTitle,
    seen: stitch.runStartedAt ?? stitch.createdAt,
  }))
  const created = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO test_identity (
      id, org_id, project_id, fingerprint, file_path, suite, title, params_hash, params, aliases,
      first_seen_at, last_seen_at
    )
    SELECT s.id, t.org_id, t.project_id, s.fingerprint, s.path, t.suite, s.title, t.params_hash,
           t.params, '{}', s.seen, s.seen
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      AS s(id uuid, source uuid, fingerprint text, path text, title text, seen timestamp)
    JOIN test_identity t ON t.id = s.source
    ORDER BY s.fingerprint
    ON CONFLICT (project_id, fingerprint) DO NOTHING
    RETURNING id::text AS id
  `
  if (created.length < separations.length) {
    const stored = await tx.testIdentity.findMany({
      where: { projectId, fingerprint: { in: separations.map(({ alias }) => alias) } },
      select: { id: true, fingerprint: true },
    })
    const idOf = new Map(stored.map((row) => [row.fingerprint, row.id]))
    for (const separation of separations) {
      separation.targetId = idOf.get(separation.alias) ?? separation.targetId
    }
  }
  return new Set(created.map(({ id }) => id))
}

const moveHistory = async (
  tx: Transaction,
  separations: readonly Separation[],
): Promise<RollupDays> => {
  const rows = JSON.stringify(
    separations.map(({ source, alias, targetId }) => ({
      source: source.id,
      alias,
      target: targetId,
    })),
  )
  await tx.$executeRaw`
    UPDATE test_health_event AS event SET test_identity_id = s.target
    FROM jsonb_to_recordset(${rows}::jsonb) AS s(source uuid, alias text, target uuid)
    WHERE event.test_identity_id = s.source AND event.score IS NOT NULL AND s.alias = (
      SELECT e.matched_alias FROM test_execution e
      WHERE e.test_identity_id = s.source AND e.started_at <= event.created_at
      ORDER BY e.started_at DESC LIMIT 1
    )
  `
  const moved = await tx.$queryRaw<{ source: string; target: string; day: Date }[]>`
    WITH moved AS (
      UPDATE test_execution AS e SET test_identity_id = s.target, matched_alias = ''
      FROM jsonb_to_recordset(${rows}::jsonb) AS s(source uuid, alias text, target uuid)
      WHERE e.test_identity_id = s.source AND e.matched_alias = s.alias
      RETURNING s.source, s.target, e.started_at
    )
    SELECT DISTINCT source::text AS source, target::text AS target,
           date_trunc('day', started_at) AS day
    FROM moved
  `
  const days: RollupDays = new Map()
  for (const { source, target, day } of moved) {
    const identityIds = days.get(day.getTime()) ?? new Set<string>()
    identityIds.add(source).add(target)
    days.set(day.getTime(), identityIds)
  }
  return days
}

const groupBySource = (separations: readonly Separation[]): Map<string, Separation[]> => {
  const bySource = new Map<string, Separation[]>()
  for (const separation of separations) {
    const ofSource = bySource.get(separation.source.id) ?? []
    ofSource.push(separation)
    bySource.set(separation.source.id, ofSource)
  }
  return bySource
}

const releaseAliases = async (
  tx: Transaction,
  separations: readonly Separation[],
): Promise<void> => {
  const rows = [...groupBySource(separations)].map(([id, released]) => ({
    id,
    path: pathWithout(released[0]!.source, released),
    released: released.map(({ alias }) => alias),
  }))
  await tx.$executeRaw`
    UPDATE test_identity AS t SET
      file_path = s.path,
      aliases = ARRAY(
        SELECT kept.alias FROM unnest(t.aliases) WITH ORDINALITY AS kept(alias, position)
        WHERE kept.alias <> ALL(s.released) ORDER BY kept.position
      )
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS s(id uuid, path text, released text[])
    WHERE t.id = s.id
  `
}

const refreshLastSeen = async (tx: Transaction, identityIds: readonly string[]): Promise<void> => {
  await tx.$executeRaw`
    UPDATE test_identity AS t SET last_seen_at = COALESCE(
      (
        SELECT r.started_at FROM test_execution e JOIN run r ON r.id = e.run_id
        WHERE e.test_identity_id = t.id ORDER BY e.started_at DESC LIMIT 1
      ),
      t.first_seen_at
    )
    WHERE t.id = ANY(${[...identityIds]}::uuid[])
  `
}

const recordSplits = async (
  tx: Transaction,
  tenant: RollupContext,
  separations: readonly Separation[],
): Promise<void> => {
  await tx.identityChange.createMany({
    data: separations.map(({ source, alias, targetId, stitch }) => ({
      orgId: tenant.orgId,
      projectId: tenant.projectId,
      action: 'split',
      sourceIdentityId: source.id,
      targetIdentityId: targetId,
      fingerprint: alias,
      detail: `${stitch.fromFilePath ?? source.filePath} → ${stitch.toFilePath}`,
    })),
  })
}

const applySeparations = async (
  tx: Transaction,
  tenant: RollupContext,
  separations: readonly Separation[],
): Promise<{ created: Separation[]; rollupDays: RollupDays }> => {
  const createdIds = await createSeparatedIdentities(tx, tenant.projectId, separations)
  const created = separations.filter(({ targetId }) => createdIds.has(targetId))
  const rollupDays = await moveHistory(tx, separations)
  await releaseAliases(tx, separations)
  await refreshLastSeen(tx, [
    ...new Set(separations.flatMap(({ source, targetId }) => [source.id, targetId])),
  ])
  await tx.identityStitch.deleteMany({
    where: {
      testIdentityId: { in: separations.map(({ source }) => source.id) },
      fromFingerprint: { in: separations.map(({ alias }) => alias) },
    },
  })
  await recordSplits(tx, tenant, created)
  return { created, rollupDays }
}

const afterSeparation = (
  existing: readonly ExistingIdentity[],
  separations: readonly Separation[],
): ExistingIdentity[] => {
  const bySource = groupBySource(separations)
  return [
    ...existing.map((entry) => {
      const released = bySource.get(entry.id)
      if (!released) return entry
      const aliases = new Set(released.map(({ alias }) => alias))
      return {
        ...entry,
        filePath: pathWithout(entry, released),
        aliases: entry.aliases.filter((alias) => !aliases.has(alias)),
      }
    }),
    ...separations.map(({ source, alias, targetId, stitch }) => ({
      id: targetId,
      fingerprint: alias,
      suite: source.suite,
      title: stitch.toTitle,
      paramsHash: source.paramsHash,
      aliases: [],
      filePath: stitch.toFilePath,
    })),
  ]
}

export interface SameCodeEvidence {
  existing: ExistingIdentity[]
  seenIdentityIds: Set<string>
  separated: { testIdentityId: string; fingerprint: string }[]
  rescoredIdentityIds: string[]
  rollupDays: RollupDays
}

export const separateSameNameTests = async (
  tx: Transaction,
  tenant: RollupContext,
  run: ReportedRun,
  candidates: readonly IdentityCandidate[],
  existing: readonly ExistingIdentity[],
): Promise<SameCodeEvidence> => {
  const fingerprints = new Set(candidates.map(({ fingerprint }) => fingerprint))
  const withAliases = existing.filter(
    ({ fingerprint, aliases }) =>
      aliases.length > 0 && [fingerprint, ...aliases].some((place) => fingerprints.has(place)),
  )
  const stitches = await loadAutomaticStitches(
    tx,
    withAliases.map(({ id }) => id),
  )
  const moved = withAliases.filter(({ id }) =>
    [...(stitches.get(id)?.values() ?? [])].some(({ level }) => level === 'L2'),
  )
  const sightings = await loadSightings(
    tx,
    tenant.projectId,
    run,
    [...findMoveCandidates(candidates, existing), ...moved].map(({ id }) => id),
  )
  const separations = planSeparations(moved, stitches, fingerprints, sightings)
  const { created, rollupDays } =
    separations.length > 0
      ? await applySeparations(tx, tenant, separations)
      : { created: [], rollupDays: new Map() }

  return {
    existing: afterSeparation(existing, separations),
    seenIdentityIds: new Set([
      ...sightings.map(({ identityId }) => identityId),
      ...separations.map(({ targetId }) => targetId),
    ]),
    separated: created.map(({ targetId, alias }) => ({
      testIdentityId: targetId,
      fingerprint: alias,
    })),
    rescoredIdentityIds: separations.flatMap(({ source, targetId }) => [source.id, targetId]),
    rollupDays,
  }
}
