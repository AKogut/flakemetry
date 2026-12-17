import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { rehearseMigration } from '../../test/migration'
import { createPrismaClient } from '../index'

const hasDb = Boolean(process.env.DATABASE_URL)
const MIGRATION = '20261217120000_execution_matched_alias'
const EXECUTIONS = 500

describe.skipIf(!hasDb)('the migration that records how an execution was matched', () => {
  const rehearsal = hasDb ? rehearseMigration(MIGRATION, 'matched_alias_migration') : null
  const prisma = createPrismaClient(rehearsal?.databaseUrl)
  const table = async (): Promise<{ filenode: string; checksum: string; rows: number }> => {
    const [state] = await prisma.$queryRaw<{ filenode: string; checksum: string; rows: number }[]>`
      SELECT pg_relation_filenode('test_execution')::text AS filenode,
             md5(string_agg(id::text || test_identity_id || status || ctid::text, ',' ORDER BY id)) AS checksum,
             count(*)::int AS rows
      FROM test_execution
    `
    return state!
  }
  let before: Awaited<ReturnType<typeof table>>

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
        SELECT gen_random_uuid(), org_id, id, 'own', 'src/cart.test.ts', '', 'renders' FROM project
        RETURNING id
      ), run AS (
        INSERT INTO run (id, org_id, project_id, idempotency_key, commit_sha, branch, ci_provider, trigger, status, started_at)
        SELECT gen_random_uuid(), org_id, id, 'run-1', 'abc1234', 'main', 'github_actions', 'push', 'passed', now() FROM project
        RETURNING id
      )
      INSERT INTO test_execution (id, org_id, project_id, run_id, test_identity_id, status, duration_ms, started_at)
      SELECT gen_random_uuid(), project.org_id, project.id, run.id, identity.id, 'pass', 10, now()
      FROM project, identity, run, generate_series(1, ${EXECUTIONS}::int)
    `
    before = await table()
    rehearsal!.migrateToTheLatest()
  }, 180_000)

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${rehearsal!.schema}" CASCADE`)
    await prisma.$disconnect()
    rehearsal!.cleanUp()
  })

  it('does not rewrite the table', async () => {
    expect(before.rows).toBe(EXECUTIONS)
    expect(await table()).toEqual(before)
  })

  it('leaves the rows that were there without an answer', async () => {
    expect(await prisma.testExecution.count({ where: { matchedAlias: null } })).toBe(EXECUTIONS)
  })
})
