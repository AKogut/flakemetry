import type { IngestRunBatch } from '@flakemetry/contracts'
import { computeFingerprint } from '@flakemetry/core'
import { createPrismaAdapter, PrismaClient } from '@flakemetry/db'
import { mergeIdentities } from '@flakemetry/queries'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createEventBus } from '../events'
import { type ProcessContext, processJob } from '../processor'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = new PrismaClient({
  adapter: createPrismaAdapter(),
  log: [{ emit: 'event', level: 'query' }],
})
let queries = 0
prisma.$on('query', () => {
  queries += 1
})

const FIRST_DAY = new Date('2026-11-20T10:00:00Z')
const DAY_MS = 86_400_000
const NOW = new Date('2026-12-01T12:00:00Z')

const CART = 'src/cart.test.ts'
const LOGIN = 'src/login.test.ts'
const SEARCH = 'src/search.test.ts'

type Status = 'pass' | 'fail'
type Files = Readonly<Record<string, Status>> | readonly string[]
type Resource = IngestRunBatch['resource']

const startOf = (day: number, minute = 0): Date =>
  new Date(FIRST_DAY.getTime() + day * DAY_MS + minute * 60_000)

const commitOf = (day: number): string => `c0117ed${day}`

const report = (
  key: string,
  day: number,
  files: Files,
  resource: Partial<Resource> = {},
  minute = 0,
): IngestRunBatch => {
  const startedAt = startOf(day, minute)
  const statuses = Array.isArray(files)
    ? files.map((path: string) => [path, 'pass'] as const)
    : (Object.entries(files) as [string, Status][])
  return {
    contractVersion: '0.1.0',
    idempotencyKey: `run-of-${key}`,
    resource: {
      ciProvider: 'github_actions',
      commitSha: commitOf(day),
      branch: 'main',
      trigger: 'push',
      ...resource,
    },
    run: { status: 'passed', startedAt },
    executions: statuses.map(([filePath, status]) => ({
      filePath,
      suite: '',
      title: 'renders',
      status,
      attempt: 1,
      startedAt,
      durationMs: 100,
      ...(status === 'fail' ? { error: { message: `nothing rendered in ${filePath}` } } : {}),
    })),
  }
}

const fingerprintOf = (filePath: string): string =>
  computeFingerprint({ filePath, suite: '', title: 'renders' })

describe.skipIf(!hasDb)('tests with the same name in different files', () => {
  let ctx: ProcessContext
  let created: string[] = []
  let moved: string[] = []

  beforeEach(async () => {
    await prisma.org.deleteMany()
    const org = await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    created = []
    moved = []
    const events = createEventBus()
    events.on('identity.created', ({ fingerprint }) => created.push(fingerprint))
    events.on('identity.moved', ({ alias }) => moved.push(alias))
    ctx = { orgId: org.id, projectId: project.id, now: NOW, events }
  })

  afterAll(() => prisma.$disconnect())

  const ingest = (...args: Parameters<typeof report>) => processJob(prisma, report(...args), ctx)

  const storedTests = () =>
    prisma.testIdentity.findMany({
      orderBy: { filePath: 'asc' },
      include: {
        executions: { orderBy: { startedAt: 'asc' }, include: { run: true } },
        stitches: true,
        dailyStats: { orderBy: { day: 'asc' } },
        healthEvents: { orderBy: { createdAt: 'asc' } },
        flakyScore: true,
      },
    })

  const histories = async (): Promise<Record<string, string[]>> => {
    const tests = await storedTests()
    for (const test of tests) {
      const places = ['', ...test.aliases]
      for (const { matchedAlias } of test.executions) {
        if (matchedAlias !== null) expect(places).toContain(matchedAlias)
      }
      expect(test.flakyScore).not.toBeNull()
      expect(test.lastSeenAt).toEqual(test.executions.at(-1)!.run.startedAt)
      const perDay = new Map<string, number>()
      for (const { startedAt } of test.executions) {
        const day = startedAt.toISOString().slice(0, 10)
        perDay.set(day, (perDay.get(day) ?? 0) + 1)
      }
      expect(test.dailyStats.map((row) => [row.day.toISOString().slice(0, 10), row.total])).toEqual(
        [...perDay],
      )
    }
    expect(new Set(tests.map(({ filePath }) => filePath)).size).toBe(tests.length)
    return Object.fromEntries(
      tests.map((test) => [
        test.filePath,
        test.executions.map(({ run }) => run.idempotencyKey.replace('run-of-', '')),
      ]),
    )
  }

  const storeMergedByTheOldCode = async (paths: readonly string[], days: readonly number[]) => {
    const tenant = { orgId: ctx.orgId, projectId: ctx.projectId }
    const [own, ...aliases] = paths as [string, ...string[]]
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: fingerprintOf(own),
        aliases: aliases.map(fingerprintOf),
        filePath: paths.at(-1)!,
        suite: '',
        title: 'renders',
        firstSeenAt: startOf(days[0]!),
        lastSeenAt: startOf(days.at(-1)!),
        stitches: {
          create: aliases.map((alias, index) => ({
            ...tenant,
            level: 'L2',
            fromFingerprint: fingerprintOf(alias),
            fromFilePath: paths[index],
            fromTitle: 'renders',
            toFilePath: alias,
            toTitle: 'renders',
            runStartedAt: startOf(days[0]!),
          })),
        },
        dailyStats: {
          create: days.map((day) => ({
            orgId: ctx.orgId,
            projectId: ctx.projectId,
            day: new Date(startOf(day).toISOString().slice(0, 10)),
            total: paths.length,
            passed: paths.length,
          })),
        },
      },
    })
    for (const day of days) {
      await prisma.run.create({
        data: {
          ...tenant,
          idempotencyKey: `run-of-old-${day}`,
          commitSha: commitOf(day),
          branch: 'main',
          ciProvider: 'github_actions',
          trigger: 'push',
          status: 'passed',
          startedAt: startOf(day),
          executions: {
            create: paths.map((_, ordinal) => ({
              ...tenant,
              testIdentityId: identity.id,
              ordinal,
              status: 'pass' as const,
              durationMs: 100,
              startedAt: startOf(day),
            })),
          },
        },
      })
    }
    return identity
  }

  it('keeps two files of one run apart', async () => {
    const result = await ingest('1', 0, [CART, LOGIN])

    expect(result).toMatchObject({ newIdentities: 2, movedIdentities: 0 })
    expect(await histories()).toEqual({ [CART]: ['1'], [LOGIN]: ['1'] })
  })

  it('keeps three files apart from run to run, each with its own score', async () => {
    const files = { [CART]: 'pass', [LOGIN]: 'fail', [SEARCH]: 'pass' } as const
    for (const day of [0, 1, 2, 3, 4, 5]) await ingest(`${day}`, day, files)

    const every = ['0', '1', '2', '3', '4', '5']
    expect(await histories()).toEqual({ [CART]: every, [LOGIN]: every, [SEARCH]: every })
    expect([created.length, moved.length]).toEqual([3, 0])
    expect(await prisma.identityStitch.count()).toBe(0)
    for (const { flakyScore } of await storedTests()) {
      expect(flakyScore).toMatchObject({ sameShaVariance: 0, flipRate: 0, entropy: 0 })
    }
  })

  it('adds a second file with the name to a test that is already known', async () => {
    await ingest('1', 0, [CART])
    await ingest('2', 1, [LOGIN, CART])

    expect(await histories()).toEqual({ [CART]: ['1', '2'], [LOGIN]: ['2'] })
    expect(moved).toEqual([])
  })

  it.each([
    ['the known file first', [CART, LOGIN], []],
    ['the new file first', [LOGIN, CART], [fingerprintOf(LOGIN)]],
  ])('keeps the files of two shards apart, %s', async (_, order, takenForMoved) => {
    await ingest('1', 0, [CART])
    for (const [index, file] of order.entries()) {
      await ingest(`2-${file}`, 1, [file], { ciRunId: '9001', shardIndex: index + 1 }, -index)
    }
    expect(moved).toEqual(takenForMoved)
    expect(await histories()).toEqual({
      [CART]: ['1', `2-${CART}`],
      [LOGIN]: [`2-${LOGIN}`],
    })

    await ingest('3', 2, [CART, LOGIN])

    expect(await histories()).toEqual({
      [CART]: ['1', `2-${CART}`, '3'],
      [LOGIN]: [`2-${LOGIN}`, '3'],
    })
    expect(await prisma.identityStitch.count()).toBe(0)
    expect((await storedTests()).map(({ aliases }) => aliases)).toEqual([[], []])
  })

  it.each([
    { what: 'one large local run', ciRunId: 'local-1f0c', branch: 'main' },
    { what: 'a run with a long id', ciRunId: 'nightly '.repeat(200), branch: 'main' },
    { what: 'a run of a long branch', ciRunId: 'local-1f0c', branch: 'feature/'.repeat(200) },
  ])('keeps the parts of $what apart', async ({ ciRunId, branch }) => {
    const part = { ciProvider: 'local', commitSha: '0000000', ciRunId, branch } as const
    await ingest('1-part1', 0, [CART], part)
    await ingest('1-part2', 0, [LOGIN], part)

    expect(await histories()).toEqual({ [CART]: ['1-part1'], [LOGIN]: ['1-part2'] })
  })

  it('takes a run of only the new file for a move, and corrects it on the next full run', async () => {
    await ingest('1', 0, { [CART]: 'pass' })
    await ingest('2', 1, { [LOGIN]: 'fail' })
    expect(await histories()).toEqual({ [LOGIN]: ['1', '2'] })
    const [before] = await storedTests()
    created = []

    const result = await ingest('3', 2, { [CART]: 'pass', [LOGIN]: 'fail' })

    expect(await histories()).toEqual({ [CART]: ['1', '3'], [LOGIN]: ['2', '3'] })
    expect(result).toMatchObject({ newIdentities: 1, movedIdentities: 0, scoredIdentities: 2 })
    const [cart, login] = await storedTests()
    expect(cart).toMatchObject({ id: before!.id, aliases: [], stitches: [] })
    expect(cart!.flakyScore).toMatchObject({ flipRate: 0, entropy: 0 })
    expect(login).toMatchObject({ fingerprint: fingerprintOf(LOGIN), firstSeenAt: startOf(1) })
    expect(login!.executions.every(({ matchedAlias }) => matchedAlias === '')).toBe(true)
    expect(created).toEqual([fingerprintOf(LOGIN)])
    expect(await prisma.identityChange.findMany()).toMatchObject([
      {
        action: 'split',
        userId: null,
        sourceIdentityId: cart!.id,
        targetIdentityId: login!.id,
        fingerprint: fingerprintOf(LOGIN),
        detail: `${CART} → ${LOGIN}`,
      },
    ])
  })

  it('corrects a wrong move from two shards, whichever of them comes last', async () => {
    await ingest('1', 0, [CART])
    await ingest('2', 1, [LOGIN])
    await ingest('3-cart', 2, [CART], { ciRunId: '9003' })
    expect(await histories()).toEqual({ [CART]: ['1', '2', '3-cart'] })

    await ingest('3-login', 2, [LOGIN], { ciRunId: '9003' })

    expect(await histories()).toEqual({ [CART]: ['1', '3-cart'], [LOGIN]: ['2', '3-login'] })
  })

  it('corrects a wrong move from a shard that comes late, and shows where the test is', async () => {
    await ingest('1', 0, [CART])
    await ingest('2', 1, [LOGIN])
    await ingest('3-cart', 2, [CART], { ciRunId: '9003' })
    await ingest('4', 3, [LOGIN])
    await ingest('3-login', 2, [LOGIN], { ciRunId: '9003' }, 1)

    expect(await histories()).toEqual({
      [CART]: ['1', '3-cart'],
      [LOGIN]: ['2', '3-login', '4'],
    })
  })

  it('ends with two tests when several workers process the runs at once', async () => {
    await ingest('1', 0, [CART])
    await Promise.all([
      ingest('2-login', 1, [LOGIN], { ciRunId: '9002' }),
      ingest('2-cart', 1, [CART], { ciRunId: '9002' }),
    ])
    await ingest('3', 2, [LOGIN])
    await Promise.all([ingest('4', 3, [CART, LOGIN]), ingest('5', 4, [CART, LOGIN])])

    expect(await histories()).toEqual({
      [CART]: ['1', '2-cart', '4', '5'],
      [LOGIN]: ['2-login', '3', '4', '5'],
    })
    expect(await prisma.identityChange.count()).toBeLessThanOrEqual(1)
  })

  it('gives the health events of the wrong move to the test that caused them', async () => {
    await ingest('1', 0, [CART])
    await ingest('2', 1, [LOGIN])
    const [merged] = await storedTests()
    const event = { orgId: ctx.orgId, projectId: ctx.projectId, testIdentityId: merged!.id }
    await prisma.testHealthEvent.createMany({
      data: [
        { ...event, kind: 'flaked', score: 0.9, createdAt: startOf(0) },
        { ...event, kind: 'stabilized', score: 0.1, createdAt: startOf(1) },
        { ...event, kind: 'quarantined', createdAt: startOf(1, 5) },
      ],
    })

    await ingest('3', 2, [CART, LOGIN])

    const kinds = (await storedTests()).map((test) => test.healthEvents.map(({ kind }) => kind))
    expect(kinds).toEqual([['flaked', 'quarantined'], ['stabilized']])
  })

  it('touches no day but those of the executions that go', async () => {
    await ingest('1', 3, [CART])
    const [cart] = await storedTests()
    const pruned = {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      testIdentityId: cart!.id,
      day: new Date('2026-05-01'),
      total: 7,
      passed: 7,
    }
    await prisma.dailyTestStats.create({ data: pruned })
    await ingest('2', 4, [LOGIN])
    await ingest('3', 5, [CART, LOGIN])

    const days = (await storedTests()).map((test) =>
      test.dailyStats.map(({ day, total }) => [day.toISOString().slice(5, 10), total]),
    )
    expect(days).toEqual([
      [
        ['05-01', 7],
        ['11-23', 1],
        ['11-25', 1],
      ],
      [
        ['11-24', 1],
        ['11-25', 1],
      ],
    ])
  })

  it('separates every alias but the first when the original file is gone', async () => {
    const merged = await storeMergedByTheOldCode([CART, LOGIN, SEARCH], [0])
    await ingest('1', 1, [SEARCH, LOGIN])

    expect(await histories()).toEqual({
      [LOGIN]: ['old-0', 'old-0', 'old-0', '1'],
      [SEARCH]: ['1'],
    })
    const [login] = await storedTests()
    expect(login).toMatchObject({ id: merged.id, aliases: [fingerprintOf(LOGIN)] })
  })

  describe('a file that moved', () => {
    const MOVED = 'src/shop/basket.test.ts'

    it('keeps its history', async () => {
      await ingest('1', 0, [CART])
      const result = await ingest('2', 1, [MOVED])
      await ingest('3', 2, [MOVED])

      expect(result).toMatchObject({ newIdentities: 0, movedIdentities: 1 })
      expect(moved).toEqual([fingerprintOf(MOVED)])
      expect(await histories()).toEqual({ [MOVED]: ['1', '2', '3'] })
    })

    it.each([
      ['first', [MOVED, LOGIN]],
      ['last', [LOGIN, MOVED]],
    ])('keeps its history when its shard comes %s', async (_, order) => {
      await ingest('1', 0, [CART, LOGIN])
      await ingest('2', 1, [CART, LOGIN])
      const renamedTo = 'src/shop/cart.test.ts'
      for (const file of order) {
        const shard = file === MOVED ? 'moved' : 'login'
        await ingest(`3-${shard}`, 2, [file === MOVED ? renamedTo : file], { ciRunId: '9003' })
      }

      expect(await histories()).toEqual({
        [LOGIN]: ['1', '2', '3-login'],
        [renamedTo]: ['1', '2', '3-moved'],
      })
    })

    it('keeps its history when two jobs report the move at once', async () => {
      await ingest('1', 0, [CART])
      await Promise.all(
        ['2-node22', '2-node24'].map((job) => ingest(job, 1, [MOVED], { ciRunId: '9002' })),
      )
      await ingest('3', 2, [MOVED])

      const [test, ...others] = await storedTests()
      expect(others).toEqual([])
      expect(test).toMatchObject({ filePath: MOVED, aliases: [fingerprintOf(MOVED)] })
      expect(test!.executions).toHaveLength(4)
    })

    it('stays one test while an older branch still reports the old path', async () => {
      const oldBranch = { branch: 'feature', commitSha: 'feedfeed' }
      await ingest('1', 0, [CART])
      await ingest('2', 1, [MOVED])
      await ingest('3', 2, [CART], oldBranch)
      expect(await histories()).toEqual({ [CART]: ['1', '2', '3'] })

      await ingest('4', 3, [MOVED])
      await ingest('5', 4, [CART], { ...oldBranch, commitSha: 'feedfeee' })
      await ingest('6', 5, [MOVED])

      expect(await histories()).toEqual({ [MOVED]: ['1', '2', '3', '4', '5', '6'] })
      expect(await prisma.identityChange.count()).toBe(0)
      expect(moved).toHaveLength(1)
    })

    it('shows the place it was last seen at, also when an older run arrives late', async () => {
      await ingest('1', 0, [CART])
      await ingest('3', 3, [MOVED])
      await ingest('2', 1, [CART])

      expect(await histories()).toEqual({ [MOVED]: ['1', '2', '3'] })
      const [test] = await storedTests()
      expect(test!.lastSeenAt).toEqual(startOf(3))
    })

    it('keeps its history on a laptop, where every run is at the same commit', async () => {
      const laptop = { ciProvider: 'local', commitSha: 'abcdef1' } as const
      await ingest('1', 0, [CART], laptop)
      await ingest('2', 1, [MOVED], laptop)

      expect(await histories()).toEqual({ [MOVED]: ['1', '2'] })
    })

    it('keeps its history when a build of another branch has the same number', async () => {
      const build = { ciProvider: 'jenkins', ciRunId: '12' } as const
      await ingest('1', 0, [CART], build)
      await ingest('2', 1, [MOVED], { ...build, branch: 'feature' })

      expect(await histories()).toEqual({ [MOVED]: ['1', '2'] })
    })

    it('keeps its history with every other file of its folder', async () => {
      const after = [CART, LOGIN, SEARCH].map((path) => path.replace('src/', 'src/pages/'))
      await ingest('1', 0, [CART, LOGIN, SEARCH])
      const result = await ingest('2', 1, after)

      expect(result).toMatchObject({ newIdentities: 0, movedIdentities: 3 })
      expect(await histories()).toEqual(Object.fromEntries(after.map((path) => [path, ['1', '2']])))
    })

    it('keeps its history with every other file of its folder in shards', async () => {
      const after = [CART, LOGIN, SEARCH].map((path) => path.replace('src/', 'src/pages/'))
      await ingest('1', 0, [CART, LOGIN, SEARCH])
      for (const path of after) await ingest(path, 1, [path], { ciRunId: '9002' })

      expect(await histories()).toEqual(
        Object.fromEntries(after.map((path) => [path, ['1', path]])),
      )
    })
  })

  it.each([
    ['two known tests', ['src/a/index.test.ts', 'src/b/index.test.ts'], ['src/c/index.test.ts']],
    ['two new files', [CART], ['src/a/basket.test.ts', 'src/b/basket.test.ts']],
  ])('starts a new history when %s could be the move', async (_, before, after) => {
    await ingest('1', 0, before)
    const result = await ingest('2', 1, after)

    expect(result).toMatchObject({ newIdentities: after.length, movedIdentities: 0 })
    expect(await histories()).toEqual({
      ...Object.fromEntries(before.map((path) => [path, ['1']])),
      ...Object.fromEntries(after.map((path) => [path, ['2']])),
    })
  })

  it('leaves two tests merged when a person merged them', async () => {
    await ingest('1', 0, [CART, LOGIN])
    const [cart, login] = await storedTests()
    const outcome = await mergeIdentities(prisma, {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      targetIdentityId: cart!.id,
      sourceIdentityId: login!.id,
    })
    expect(outcome.status).toBe('merged')

    await ingest('2', 1, [CART, LOGIN])
    await ingest('3-cart', 2, [CART], { ciRunId: '9003' })
    await ingest('3-login', 2, [LOGIN], { ciRunId: '9003' })

    const tests = await storedTests()
    expect(tests).toHaveLength(1)
    expect(tests[0]).toMatchObject({ id: cart!.id, aliases: [fingerprintOf(LOGIN)] })
    expect(tests[0]!.executions).toHaveLength(6)
    expect(await prisma.identityChange.count({ where: { action: 'split' } })).toBe(0)
  })

  it('keeps a merge by a person when one of the merged files moves', async () => {
    await ingest('1', 0, [CART, LOGIN])
    const [cart, login] = await storedTests()
    await mergeIdentities(prisma, {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      targetIdentityId: cart!.id,
      sourceIdentityId: login!.id,
    })
    await ingest('2', 1, ['src/shop/cart.test.ts'])
    await ingest('3', 2, ['src/shop/cart.test.ts', LOGIN])

    const tests = await storedTests()
    expect(tests).toHaveLength(1)
    expect(tests[0]!.executions).toHaveLength(5)
  })

  it('keeps a merge by a person when the merged file had moved before', async () => {
    const renamedTo = 'src/shop/login.test.ts'
    await ingest('1', 0, [CART, LOGIN])
    await ingest('2', 1, [CART, renamedTo])
    const [cart, login] = await storedTests()
    expect(login!.aliases).toEqual([fingerprintOf(renamedTo)])
    await mergeIdentities(prisma, {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      targetIdentityId: cart!.id,
      sourceIdentityId: login!.id,
    })
    await ingest('3', 2, [CART, renamedTo])

    const tests = await storedTests()
    expect(tests).toHaveLength(1)
    expect(tests[0]!.executions).toHaveLength(6)
  })

  describe('tests the old code merged', () => {
    it('are separate from the next run on, and leave the old runs with the first of them', async () => {
      const merged = await storeMergedByTheOldCode([CART, LOGIN, SEARCH], [0, 1])
      await ingest('1', 2, [CART, LOGIN, SEARCH])
      await ingest('2', 3, [CART, LOGIN, SEARCH])

      const old = ['old-0', 'old-0', 'old-0', 'old-1', 'old-1', 'old-1']
      expect(await histories()).toEqual({
        [CART]: [...old, '1', '2'],
        [LOGIN]: ['1', '2'],
        [SEARCH]: ['1', '2'],
      })
      const [cart, login] = await storedTests()
      expect(cart).toMatchObject({ id: merged.id, aliases: [], stitches: [] })
      expect(login!.firstSeenAt).toEqual(startOf(0))
    })

    it('are separate after the first run in shards', async () => {
      await storeMergedByTheOldCode([CART, LOGIN], [0])
      await ingest('1-login', 1, [LOGIN], { ciRunId: '9001' })
      await ingest('1-cart', 1, [CART], { ciRunId: '9001' })

      expect(await histories()).toEqual({
        [CART]: ['old-0', 'old-0', '1-cart'],
        [LOGIN]: ['1-login'],
      })
    })

    it('are not told apart by runs from before', async () => {
      await storeMergedByTheOldCode([CART, LOGIN], [1])
      await ingest('1', 1, [LOGIN], {}, 1)

      expect(await histories()).toEqual({ [LOGIN]: ['old-1', 'old-1', '1'] })
    })
  })

  it('changes nothing when a batch is processed again', async () => {
    const snapshot = async () => ({
      tests: await prisma.testIdentity.findMany({ orderBy: { id: 'asc' } }),
      executions: await prisma.testExecution.findMany({
        orderBy: { id: 'asc' },
        omit: { errorSignatureId: true },
      }),
      stitches: await prisma.identityStitch.findMany(),
      changes: await prisma.identityChange.findMany(),
      daily: await prisma.dailyTestStats.findMany({
        orderBy: [{ testIdentityId: 'asc' }, { day: 'asc' }],
        omit: { updatedAt: true },
      }),
    })
    const batches: Parameters<typeof report>[] = [
      ['1', 0, [CART]],
      ['2', 1, [LOGIN]],
      ['3', 2, [CART, LOGIN]],
    ]
    for (const batch of batches) {
      await ingest(...batch)
      const once = await snapshot()
      const again = await ingest(...batch)
      expect(again).toMatchObject({ newIdentities: 0, movedIdentities: 0 })
      expect(await snapshot()).toEqual(once)
    }
  })

  it('asks the database as often for many such tests as for a few', async () => {
    const costOf = async (count: number) => {
      const paths = (folder: string) =>
        Array.from({ length: count }, (_, index) => `${folder}/${count}-${index}.test.ts`)
      const resource = { branch: `with-${count}` }
      const measure = async (work: Promise<unknown>) => {
        queries = 0
        await work
        return queries
      }
      const day = count === 20 ? 0 : 5
      const unique = (batch: IngestRunBatch): IngestRunBatch => ({
        ...batch,
        executions: batch.executions.map((execution) => ({
          ...execution,
          title: `renders ${execution.filePath.split('/').at(-1)}`,
        })),
      })
      const process = (key: string, offset: number, files: string[]) =>
        measure(
          processJob(prisma, unique(report(`${count}-${key}`, day + offset, files, resource)), ctx),
        )
      return {
        first: await process('1', 0, paths('src')),
        unchanged: await process('2', 1, paths('src')),
        folderMoved: await process('3', 2, paths('src/pages')),
        stillMoved: await process('4', 3, paths('src/pages')),
        bothAlive: await process('5', 4, [...paths('src'), ...paths('src/pages')]),
      }
    }

    const few = await costOf(20)
    const many = await costOf(80)

    process.stdout.write(`\nqueries per run: ${JSON.stringify(many)}\n`)
    expect(many).toEqual(few)
    expect(many.unchanged).toBeLessThanOrEqual(many.first)
    expect(many.stillMoved - many.unchanged).toBeLessThanOrEqual(2)
    expect(await prisma.testIdentity.count()).toBe(200)
  })
})
