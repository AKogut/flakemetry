import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { rehearseMigration } from '../../test/migration'
import { createPrismaClient } from '../index'

const hasDb = Boolean(process.env.DATABASE_URL)
const MIGRATION = '20261229110000_lower_case_commits'

describe.skipIf(!hasDb)('the migration that writes the commits in lower case', () => {
  const rehearsal = hasDb ? rehearseMigration(MIGRATION, 'commit_migration') : null
  const prisma = createPrismaClient(rehearsal?.databaseUrl)

  beforeAll(async () => {
    rehearsal!.migrateToTheStateBefore()
    await prisma.$executeRaw`
      INSERT INTO org (id, name, slug) VALUES (gen_random_uuid(), 'Acme', 'acme')
    `
    await prisma.$executeRaw`
      INSERT INTO project (id, org_id, name, slug)
      SELECT gen_random_uuid(), id, 'Web', 'web' FROM org
    `
    await prisma.$executeRaw`
      INSERT INTO run (id, org_id, project_id, idempotency_key, commit_sha, branch, ci_provider,
                       trigger, status, started_at)
      SELECT gen_random_uuid(), org_id, id, sha, sha, 'main', 'jenkins', 'push', 'passed', now()
      FROM project, unnest(ARRAY['ABC1234', 'abc1234', '1234567']) AS sha
    `
    await prisma.$executeRaw`
      INSERT INTO ingestion_job (id, org_id, project_id, idempotency_key, commit_sha, updated_at)
      SELECT gen_random_uuid(), org_id, id, 'job-' || n, sha, now()
      FROM project, unnest(ARRAY['FEEDFACE', NULL]) WITH ORDINALITY AS commits(sha, n)
    `
    rehearsal!.migrateToTheLatest()
  }, 120_000)

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${rehearsal!.schema}" CASCADE`)
    await prisma.$disconnect()
    rehearsal!.cleanUp()
  })

  it('changes the runs and the queue, and nothing but the case', async () => {
    const runs = await prisma.run.findMany({ orderBy: { idempotencyKey: 'asc' } })
    expect(
      Object.fromEntries(runs.map(({ idempotencyKey, commitSha }) => [idempotencyKey, commitSha])),
    ).toEqual({ '1234567': '1234567', ABC1234: 'abc1234', abc1234: 'abc1234' })
    const jobs = await prisma.ingestionJob.findMany({ orderBy: { idempotencyKey: 'asc' } })
    expect(jobs.map(({ commitSha }) => commitSha)).toEqual(['feedface', null])
  })
})
