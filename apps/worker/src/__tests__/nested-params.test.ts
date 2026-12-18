import { createHash } from 'node:crypto'

import type { IngestRunBatch, JsonRecord } from '@flakemetry/contracts'
import { computeFingerprint, hashParams } from '@flakemetry/core'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { type ProcessContext, processJob } from '../processor'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const PATH = 'src/menu.test.ts'
const MOVED_PATH = 'src/menus/menu.test.ts'
const ADMIN = { user: { role: 'admin' }, size: 1 }
const GUEST = { size: 1, user: { role: 'guest' } }
const FLAT = { variant: 'webkit', size: 1 }

const hashOfTheOldCode = (params: JsonRecord): string =>
  createHash('sha256')
    .update(JSON.stringify(params, Object.keys(params).sort()))
    .digest('hex')
    .slice(0, 16)

const placeOf = (params: JsonRecord, filePath = PATH, title = 'opens'): string =>
  computeFingerprint({ filePath, suite: 'menu', title, paramsHash: hashParams(params) })

describe.skipIf(!hasDb)('tests with nested parameters', () => {
  let ctx: ProcessContext

  beforeEach(async () => {
    await prisma.org.deleteMany()
    const org = await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    ctx = { orgId: org.id, projectId: project.id, now: new Date('2026-12-18T12:00:00Z') }
  })

  afterAll(() => prisma.$disconnect())

  const report = (
    day: number,
    cases: readonly JsonRecord[],
    { filePath = PATH, title = 'opens', commitSha = `c0117ed${day}`, key = `run-of-${day}` } = {},
  ) => {
    const startedAt = new Date(Date.UTC(2026, 11, day, 9))
    const batch: IngestRunBatch = {
      contractVersion: '0.1.0',
      idempotencyKey: key,
      resource: { ciProvider: 'github_actions', commitSha, branch: 'main', trigger: 'push' },
      run: { status: 'passed', startedAt },
      executions: cases.map((params) => ({
        filePath,
        suite: 'menu',
        title,
        params,
        status: 'pass',
        attempt: 1,
        startedAt,
        durationMs: 10,
      })),
    }
    return processJob(prisma, batch, ctx)
  }

  const storeAsTheOldCodeDid = async () => {
    const places = new Map<string, string>()
    for (const test of await prisma.testIdentity.findMany()) {
      const paramsHash = hashOfTheOldCode(test.params as JsonRecord)
      for (const filePath of [PATH, MOVED_PATH]) {
        for (const title of ['opens', 'opens quickly']) {
          places.set(
            placeOf(test.params as JsonRecord, filePath, title),
            computeFingerprint({ filePath, suite: 'menu', title, paramsHash }),
          )
        }
      }
      await prisma.testIdentity.update({
        where: { id: test.id },
        data: {
          paramsHash,
          fingerprint: places.get(test.fingerprint)!,
          aliases: test.aliases.map((alias) => places.get(alias)!),
        },
      })
    }
    for (const [after, before] of places) {
      await prisma.testExecution.updateMany({
        where: { matchedAlias: after },
        data: { matchedAlias: before },
      })
      await prisma.identityStitch.updateMany({
        where: { fromFingerprint: after },
        data: { fromFingerprint: before },
      })
    }
  }

  const histories = async () => {
    const tests = await prisma.testIdentity.findMany({
      include: { executions: { include: { run: true }, orderBy: { startedAt: 'asc' } } },
    })
    return Object.fromEntries(
      tests.map(({ params, executions }) => [
        (params as { user?: { role: string } }).user?.role ?? 'flat',
        executions.map(({ run }) => run.idempotencyKey.replace('run-of-', '')),
      ]),
    )
  }

  it('gives each set its own history', async () => {
    await report(1, [ADMIN, GUEST, FLAT])
    await report(2, [FLAT, GUEST, ADMIN])

    expect(await histories()).toEqual({ admin: ['1', '2'], guest: ['1', '2'], flat: ['1', '2'] })
  })

  describe('with a history stored by the old code', () => {
    it.each([
      ['a new commit', 'c0117ed3'],
      ['the commit of a run stored before', 'c0117ed2'],
    ])('keeps it with the case that was reported first, on %s', async (_kind, commitSha) => {
      await report(1, [ADMIN, FLAT])
      await report(2, [ADMIN, FLAT])
      await storeAsTheOldCodeDid()
      const before = await prisma.testIdentity.findMany({ orderBy: { id: 'asc' } })
      const admin = before.find(({ params }) => 'user' in (params as JsonRecord))!
      await prisma.testIdentity.update({ where: { id: admin.id }, data: { quarantined: true } })

      await report(3, [GUEST, ADMIN, FLAT], { commitSha })
      await report(4, [ADMIN, GUEST, FLAT], { commitSha })

      expect(await histories()).toEqual({
        admin: ['1', '2', '3', '4'],
        guest: ['3', '4'],
        flat: ['1', '2', '3', '4'],
      })
      const kept = await prisma.testIdentity.findUniqueOrThrow({ where: { id: admin.id } })
      expect(kept).toMatchObject({
        fingerprint: placeOf(ADMIN),
        paramsHash: hashParams(ADMIN),
        aliases: [],
        quarantined: true,
      })
      expect(await prisma.identityStitch.count()).toBe(0)
    })

    it.each([
      ['moved before', { filePath: MOVED_PATH }, { filePath: MOVED_PATH }],
      ['renamed before', { title: 'opens quickly' }, { title: 'opens quickly' }],
      ['moved since', {}, { filePath: MOVED_PATH }],
    ])('keeps it for a test that was %s', async (_kind, earlier, later) => {
      await report(1, [ADMIN])
      await report(2, [ADMIN], earlier)
      await storeAsTheOldCodeDid()

      await report(3, [ADMIN, GUEST], later)
      await report(4, [ADMIN, GUEST], later)

      expect(await histories()).toEqual({ admin: ['1', '2', '3', '4'], guest: ['3', '4'] })
    })

    it('leaves it alone when the case already has a new one', async () => {
      await report(1, [ADMIN])
      await storeAsTheOldCodeDid()
      const old = await prisma.testIdentity.findFirstOrThrow()
      await prisma.testIdentity.create({
        data: {
          orgId: old.orgId,
          projectId: old.projectId,
          filePath: old.filePath,
          suite: old.suite,
          title: old.title,
          params: ADMIN,
          paramsHash: hashParams(ADMIN),
          fingerprint: placeOf(ADMIN),
        },
      })

      await report(2, [ADMIN])

      const tests = await prisma.testIdentity.findMany({ include: { _count: true } })
      expect(tests.map((test) => [test.id === old.id, test._count.executions]).sort()).toEqual([
        [false, 1],
        [true, 1],
      ])
    })
  })
})
