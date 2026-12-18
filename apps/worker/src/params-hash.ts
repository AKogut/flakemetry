import type { JsonRecord } from '@flakemetry/contracts'
import { computeFingerprint, type ExistingIdentity, hashParams } from '@flakemetry/core'
import type { Prisma } from '@flakemetry/db'

interface StoredIdentity extends ExistingIdentity {
  filePath: string
  params: Prisma.JsonValue
}

export const refreshParamsHashes = async (
  tx: Prisma.TransactionClient,
  stored: readonly StoredIdentity[],
): Promise<ExistingIdentity[]> => {
  const stale = stored.flatMap((identity) => {
    const paramsHash = hashParams(identity.params as JsonRecord | null)
    if (paramsHash === null || paramsHash === identity.paramsHash) return []
    return {
      id: identity.id,
      paramsHash,
      before: computeFingerprint(identity),
      after: computeFingerprint({ ...identity, paramsHash }),
    }
  })
  if (stale.length === 0) return [...stored]

  const refreshed = await tx.$queryRaw<{ id: string; fingerprint: string; paramsHash: string }[]>`
    UPDATE test_identity AS t SET
      params_hash = s."paramsHash",
      fingerprint = CASE
        WHEN t.fingerprint = s.before AND NOT EXISTS (
          SELECT 1 FROM test_identity taken
          WHERE taken.project_id = t.project_id AND taken.fingerprint = s.after
        ) THEN s.after
        ELSE t.fingerprint
      END
    FROM jsonb_to_recordset(${JSON.stringify(stale)}::jsonb)
      AS s(id uuid, "paramsHash" text, before text, after text)
    WHERE t.id = s.id
    RETURNING t.id::text AS id, t.fingerprint, t.params_hash AS "paramsHash"
  `
  const refreshedById = new Map(refreshed.map((row) => [row.id, row]))
  return stored.map((identity) => ({ ...identity, ...refreshedById.get(identity.id) }))
}
