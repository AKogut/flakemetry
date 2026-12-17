import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { rehearseMigration } from '../../test/migration'
import { createPrismaClient } from '../index'

const hasDb = Boolean(process.env.DATABASE_URL)
const MIGRATION = '20261217160000_merge_keeps_history'
const ROWS = 500

describe.skipIf(!hasDb)('the migration that lets a merge give its history back', () => {
  const rehearsal = hasDb ? rehearseMigration(MIGRATION, 'merge_undo_migration') : null
  const prisma = createPrismaClient(rehearsal?.databaseUrl)
  const tables = () => prisma.$queryRaw<{ name: string; filenode: string; checksum: string }[]>`
    SELECT 'identity_merge' AS name, pg_relation_filenode('identity_merge')::text AS filenode,
           md5(string_agg(id::text || source_title || ctid::text, ',' ORDER BY id)) AS checksum
    FROM identity_merge
    UNION ALL
    SELECT 'tracker_issue', pg_relation_filenode('tracker_issue')::text,
           md5(string_agg(id::text || test_identity_id || ctid::text, ',' ORDER BY id))
    FROM tracker_issue
    ORDER BY name
  `
  let before: Awaited<ReturnType<typeof tables>>

  beforeAll(async () => {
    rehearsal!.migrateToTheStateBefore()
    await prisma.$executeRaw`
      WITH org AS (
        INSERT INTO org (id, name, slug) VALUES (gen_random_uuid(), 'Acme', 'acme') RETURNING id
      ), project AS (
        INSERT INTO project (id, org_id, name, slug)
        SELECT gen_random_uuid(), org.id, 'Web', 'web' FROM org RETURNING id, org_id
      ), identity AS (
        INSERT INTO test_identity (id, org_id, project_id, fingerprint, file_path, suite, title)
        SELECT gen_random_uuid(), org_id, id, 'test ' || n, 'src/cart.test.ts', '', 'renders'
        FROM project, generate_series(1, ${ROWS}::int) AS n
        RETURNING id, org_id, project_id
      ), merge AS (
        INSERT INTO identity_merge (
          id, org_id, project_id, target_identity_id, source_identity_id, source_fingerprint,
          source_file_path, source_suite, source_title, source_first_seen_at, source_last_seen_at
        )
        SELECT gen_random_uuid(), org_id, project_id, id, gen_random_uuid(), 'old', 'src/cart.test.ts',
               '', 'renders', now(), now()
        FROM identity
      )
      INSERT INTO tracker_issue (org_id, project_id, test_identity_id, external_id, url)
      SELECT org_id, project_id, id, '7', 'https://github.com/acme/web/issues/7' FROM identity
    `
    before = await tables()
    rehearsal!.migrateToTheLatest()
  }, 180_000)

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${rehearsal!.schema}" CASCADE`)
    await prisma.$disconnect()
    rehearsal!.cleanUp()
  })

  it('does not rewrite the tables', async () => {
    expect(before.map(({ name }) => name)).toEqual(['identity_merge', 'tracker_issue'])
    expect(await tables()).toEqual(before)
  })

  it('leaves the merges and issues that were there as they were', async () => {
    const merges = await prisma.identityMerge.findMany({ select: { undoRecord: true } })
    const issues = await prisma.trackerIssue.findMany({
      select: { testIdentityId: true, supersededById: true },
    })

    expect(merges).toHaveLength(ROWS)
    expect(merges.every(({ undoRecord }) => undoRecord === null)).toBe(true)
    expect(issues).toHaveLength(ROWS)
    expect(
      issues.every((issue) => issue.testIdentityId !== null && issue.supersededById === null),
    ).toBe(true)
  })
})
