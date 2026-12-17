import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { rehearseMigration } from '../../test/migration'
import { createPrismaClient } from '../index'

const hasDb = Boolean(process.env.DATABASE_URL)
const MIGRATION = '20261217180000_reconnect_nested_merges'

describe.skipIf(!hasDb)('the migration that finds the merges an undo had stranded', () => {
  const rehearsal = hasDb ? rehearseMigration(MIGRATION, 'nested_merge_migration') : null
  const prisma = createPrismaClient(rehearsal?.databaseUrl)
  const [org, project, elsewhere] = [randomUUID(), randomUUID(), randomUUID()]

  const createTest = async (fingerprint: string, projectId = project) => {
    const id = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO test_identity (id, org_id, project_id, fingerprint, file_path, suite, title)
      VALUES (${id}::uuid, ${org}::uuid, ${projectId}::uuid, ${fingerprint}, 'cart.ts', '', 'renders')
    `
    return id
  }

  const createMerge = async (
    source: string,
    fingerprint: string,
    target: string,
    { undone = false, projectId = project } = {},
  ) => {
    const id = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO identity_merge (
        id, org_id, project_id, target_identity_id, source_identity_id, source_fingerprint,
        source_file_path, source_suite, source_title, source_first_seen_at, source_last_seen_at,
        undone_at
      )
      VALUES (${id}::uuid, ${org}::uuid, ${projectId}::uuid, ${target}::uuid, ${source}::uuid,
              ${fingerprint}, 'cart.ts', '', 'renders', now(), now(),
              CASE WHEN ${undone} THEN now() END)
    `
    return id
  }

  const expected = new Map<string, string>()

  beforeAll(async () => {
    rehearsal!.migrateToTheStateBefore()
    await prisma.$executeRaw`INSERT INTO org (id, name, slug) VALUES (${org}::uuid, 'Acme', 'acme')`
    for (const [id, slug] of [
      [project, 'web'],
      [elsewhere, 'api'],
    ]) {
      await prisma.$executeRaw`
        INSERT INTO project (id, org_id, name, slug) VALUES (${id}::uuid, ${org}::uuid, ${slug}, ${slug})
      `
    }
    const outer = await createTest('outer')

    const restoredOnce = randomUUID()
    expected.set(
      await createMerge(randomUUID(), 'inner of once', restoredOnce),
      await createTest('once'),
    )
    expected.set(await createMerge(restoredOnce, 'once', outer, { undone: true }), outer)

    const [first, second] = [randomUUID(), randomUUID()]
    const restoredTwice = await createTest('twice')
    expected.set(await createMerge(randomUUID(), 'inner of twice', first), restoredTwice)
    expected.set(await createMerge(first, 'twice', outer, { undone: true }), outer)
    expected.set(await createMerge(second, 'twice', outer, { undone: true }), outer)

    const [before, after] = [randomUUID(), randomUUID()]
    expected.set(await createMerge(randomUUID(), 'inner of again', before), after)
    expected.set(await createMerge(before, 'again', outer, { undone: true }), outer)
    expected.set(await createMerge(after, 'again', outer), outer)

    const stillMerged = randomUUID()
    expected.set(await createMerge(randomUUID(), 'inner of nested', stillMerged), stillMerged)
    expected.set(await createMerge(stillMerged, 'nested', outer), outer)

    const finished = randomUUID()
    await createTest('finished')
    expected.set(
      await createMerge(randomUUID(), 'inner of finished', finished, { undone: true }),
      finished,
    )
    expected.set(await createMerge(finished, 'finished', outer, { undone: true }), outer)

    const gone = randomUUID()
    await createTest('gone', elsewhere)
    expected.set(await createMerge(randomUUID(), 'inner of gone', gone), gone)
    expected.set(await createMerge(gone, 'gone', outer, { undone: true }), outer)

    rehearsal!.migrateToTheLatest()
  }, 180_000)

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${rehearsal!.schema}" CASCADE`)
    await prisma.$disconnect()
    rehearsal!.cleanUp()
  })

  it('points each at the test that came back, and leaves every other merge alone', async () => {
    const merges = await prisma.identityMerge.findMany({
      select: { id: true, targetIdentityId: true },
    })
    expect(new Map(merges.map((merge) => [merge.id, merge.targetIdentityId]))).toEqual(expected)
  })
})
