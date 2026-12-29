import {
  type ExistingIdentity,
  type IdentityCandidate,
  RENAME_CANDIDATE_LIMIT,
} from '@flakemetry/core'
import type { Prisma } from '@flakemetry/db'

import { refreshParamsHashes } from './params-hash'

type Transaction = Prisma.TransactionClient

type PlacedCandidate = IdentityCandidate & { filePath: string }

const KNOWN_TEST = {
  id: true,
  fingerprint: true,
  suite: true,
  title: true,
  paramsHash: true,
  params: true,
  aliases: true,
  filePath: true,
  lastSeenAt: true,
} as const

const distinct = (values: readonly string[]): string[] => [...new Set(values)]

const loadByName = async (
  tx: Transaction,
  projectId: string,
  candidates: readonly PlacedCandidate[],
): Promise<ExistingIdentity[]> => {
  const fingerprints = distinct(candidates.map(({ fingerprint }) => fingerprint))
  const suites = distinct(candidates.map(({ suite }) => suite))
  const titles = distinct(candidates.map(({ title }) => title))
  const stored = await tx.testIdentity.findMany({
    where: {
      projectId,
      OR: [
        { fingerprint: { in: fingerprints } },
        { aliases: { hasSome: fingerprints } },
        { suite: { in: suites }, title: { in: titles } },
      ],
    },
    select: KNOWN_TEST,
  })
  return refreshParamsHashes(tx, stored)
}

const loadLastSeenBeside = async (
  tx: Transaction,
  projectId: string,
  candidates: readonly PlacedCandidate[],
  limit: number,
): Promise<ExistingIdentity[]> => {
  if (candidates.length === 0) return []
  const places = new Map(
    candidates.map(({ filePath, suite, paramsHash }) => [
      JSON.stringify([filePath, suite, paramsHash]),
      { path: filePath, suite, params: paramsHash ?? '' },
    ]),
  )
  const paths = distinct(candidates.map(({ filePath }) => filePath))
  return tx.$queryRaw<ExistingIdentity[]>`
    WITH in_file AS MATERIALIZED (
      SELECT id, last_seen_at, file_path, suite, coalesce(params_hash, '') AS params
      FROM test_identity
      WHERE project_id = ${projectId}::uuid AND file_path = ANY(${paths}::text[])
    ),
    ranked AS (
      SELECT in_file.id, row_number() OVER (
        PARTITION BY in_file.file_path, in_file.suite, in_file.params
        ORDER BY in_file.last_seen_at DESC, in_file.id
      ) AS position
      FROM in_file
      JOIN jsonb_to_recordset(${JSON.stringify([...places.values()])}::jsonb)
        AS place(path text, suite text, params text)
        ON place.path = in_file.file_path AND place.suite = in_file.suite
          AND place.params = in_file.params
    )
    SELECT t.id::text AS id, t.fingerprint, t.suite, t.title, t.params_hash AS "paramsHash",
           coalesce(t.aliases, '{}') AS aliases, t.file_path AS "filePath", t.last_seen_at AS "lastSeenAt"
    FROM ranked JOIN test_identity t ON t.id = ranked.id
    WHERE ranked.position <= ${limit}
  `
}

export const loadKnownTests = async (
  tx: Transaction,
  projectId: string,
  candidates: readonly PlacedCandidate[],
): Promise<ExistingIdentity[]> => {
  if (candidates.length === 0) return []
  const known = await loadByName(tx, projectId, candidates)
  const places = new Set(known.flatMap(({ fingerprint, aliases }) => [fingerprint, ...aliases]))
  const unknown = candidates.filter(({ fingerprint }) => !places.has(fingerprint))
  const beside = await loadLastSeenBeside(
    tx,
    projectId,
    unknown,
    RENAME_CANDIDATE_LIMIT + candidates.length,
  )
  const loaded = new Set(known.map(({ id }) => id))
  return [...known, ...beside.filter(({ id }) => !loaded.has(id))]
}
