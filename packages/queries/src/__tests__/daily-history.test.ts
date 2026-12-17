import { randomUUID } from 'node:crypto'

import {
  createPrismaAdapter,
  deleteExecutions,
  executionsOlderThan,
  Prisma,
  PrismaClient,
  type TestStatus,
} from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { countRun, readRunDays } from '../daily-stats'
import { mergeIdentities, splitIdentity, unmergeIdentity } from '../identity'
import { applyHistoricalRestitch } from '../restitch'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = new PrismaClient({
  adapter: createPrismaAdapter(),
  log: [{ emit: 'event', level: 'query' }],
})
let queries = 0
prisma.$on('query', () => {
  queries += 1
})

const DAY_MS = 24 * 60 * 60 * 1000
const FIRST_DAY = Date.UTC(2026, 0, 1)
const at = (day: number, hour = 0): Date => new Date(FIRST_DAY + day * DAY_MS + hour * 3_600_000)
const keyOf = (day: number): string => at(day).toISOString().slice(0, 10)

interface Attempt {
  status: TestStatus
  attempt?: number
  durationMs?: number
  minute?: number
}

const PASS: Attempt[] = [{ status: 'pass', durationMs: 100 }]
const RETRIED: Attempt[] = [
  { status: 'fail', durationMs: 300, attempt: 1 },
  { status: 'flaky', durationMs: 200, attempt: 2, minute: 30 },
]

describe.skipIf(!hasDb)('the daily history of a pruned test', { timeout: 30_000 }, () => {
  let tenant = { orgId: '', projectId: '' }

  beforeEach(async () => {
    await prisma.org.deleteMany()
    const org = await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    tenant = { orgId: org.id, projectId: project.id }
  })

  afterAll(() => prisma.$disconnect())

  const createTest = async (fingerprint: string, stitchedOn: Record<string, number> = {}) => {
    const { id } = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint,
        filePath: 'src/cart.test.ts',
        suite: 'cart',
        title: `title of ${fingerprint}`,
        aliases: Object.keys(stitchedOn),
        firstSeenAt: at(0),
        lastSeenAt: at(0),
        stitches: {
          create: Object.entries(stitchedOn).map(([alias, day]) => ({
            ...tenant,
            level: 'L2',
            fromFingerprint: alias,
            fromFilePath: 'src/cart.test.ts',
            fromTitle: `title of ${fingerprint}`,
            toFilePath: `src/${alias}.test.ts`,
            toTitle: `title of ${alias}`,
            runStartedAt: at(day),
            createdAt: at(day),
          })),
        },
      },
    })
    return id
  }

  const ownerOf = async (place: string) =>
    prisma.testIdentity.findFirstOrThrow({
      where: {
        projectId: tenant.projectId,
        OR: [{ fingerprint: place }, { aliases: { has: place } }],
      },
      select: { id: true, fingerprint: true },
    })

  const store = async (startedAt: Date, places: Record<string, Attempt[]>) => {
    const run = await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: randomUUID(),
        commitSha: 'abc1234',
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'push',
        status: 'passed',
        startedAt,
      },
    })
    const executions: Prisma.TestExecutionCreateManyInput[] = []
    for (const [place, attempts] of Object.entries(places)) {
      const owner = await ownerOf(place)
      for (const { status, attempt = 1, durationMs = 0, minute = 0 } of attempts) {
        executions.push({
          ...tenant,
          runId: run.id,
          testIdentityId: owner.id,
          matchedAlias: owner.fingerprint === place ? '' : place,
          ordinal: executions.length,
          status,
          attempt,
          durationMs,
          startedAt: new Date(startedAt.getTime() + minute * 60_000),
        })
      }
    }
    await prisma.testExecution.createMany({ data: executions })
    return run.id
  }

  const ingest = async (startedAt: Date, places: Record<string, Attempt[]>) => {
    const after = await readRunDays(prisma, await store(startedAt, places))
    await prisma.$transaction((tx) => countRun(tx, tenant, { before: [], after }))
  }

  const prune = (before: Date) =>
    deleteExecutions(prisma, executionsOlderThan(before, tenant.projectId))

  const merge = async (targetIdentityId: string, sourceIdentityId: string) => {
    const outcome = await mergeIdentities(prisma, { ...tenant, targetIdentityId, sourceIdentityId })
    if (outcome.status !== 'merged') throw new Error(outcome.reason)
    return outcome
  }

  const undo = async (targetIdentityId: string) => {
    const outcome = await unmergeIdentity(prisma, { ...tenant, targetIdentityId })
    if (outcome.status !== 'unmerged') throw new Error(outcome.reason)
    return outcome.restoredIdentityId
  }

  const split = async (sourceIdentityId: string, fingerprint: string) => {
    const outcome = await splitIdentity(prisma, { ...tenant, sourceIdentityId, fingerprint })
    if (outcome.status !== 'split') throw new Error(outcome.reason)
    return outcome.targetIdentityId
  }

  const rowsOf = async (testIdentityId: string) =>
    Object.fromEntries(
      (
        await prisma.dailyTestStats.findMany({
          where: { testIdentityId },
          orderBy: { day: 'asc' },
          omit: { orgId: true, projectId: true, testIdentityId: true, updatedAt: true },
        })
      ).map(({ day, ...row }) => [day.toISOString().slice(0, 10), row]),
    )

  const totalsOf = async (testIdentityId: string) =>
    Object.fromEntries(
      Object.entries(await rowsOf(testIdentityId)).map(([day, { total }]) => [day, total]),
    )

  const row = {
    total: 10,
    passed: 6,
    failed: 2,
    flaky: 1,
    skipped: 1,
    avgDurationMs: 100,
    durationSamples: 9,
    firstAttemptRuns: 7,
    firstAttemptFailedRuns: 2,
    rerunCount: 2,
    rerunMs: 450,
  }

  const addRows = async (
    testIdentityId: string,
    days: number,
    over: Partial<typeof row & { durationMs: number }> = {},
  ) => {
    await prisma.dailyTestStats.createMany({
      data: Array.from({ length: days }, (_, day) => ({
        ...tenant,
        testIdentityId,
        day: at(day),
        ...row,
        ...over,
      })),
    })
  }

  it('adds up a year of rows on a merge and gives them back on the undo', async () => {
    const target = await createTest('target')
    const source = await createTest('source')
    await addRows(target, 365, { durationMs: 900 })
    await addRows(source, 365, {
      avgDurationMs: 200,
      durationSamples: 3,
      durationMs: 600,
      rerunMs: 50,
    })
    const before = [await rowsOf(target), await rowsOf(source)]

    await merge(target, source)

    const merged = Object.values(await rowsOf(target))
    expect(merged).toHaveLength(365)
    expect(new Set(merged.map((day) => JSON.stringify(day))).size).toBe(1)
    expect(merged[0]).toEqual({
      total: 20,
      passed: 12,
      failed: 4,
      flaky: 2,
      skipped: 2,
      avgDurationMs: 125,
      durationMs: 1500,
      durationSamples: 12,
      firstAttemptRuns: 14,
      firstAttemptFailedRuns: 4,
      rerunCount: 4,
      rerunMs: 500,
    })

    const restored = await undo(target)
    expect([await rowsOf(target), await rowsOf(restored)]).toEqual(before)
  })

  it('keeps the rows of every test the restitch command joins', async () => {
    const candidates = []
    for (const name of ['a', 'b', 'c']) {
      const sourceIdentityId = await createTest(`before ${name}`)
      const targetIdentityId = await createTest(`after ${name}`)
      await addRows(sourceIdentityId, 100)
      candidates.push({
        sourceIdentityId,
        targetIdentityId,
        filePath: '',
        suite: '',
        fromTitle: '',
        toTitle: '',
        confidence: 1,
      })
    }
    const report = await applyHistoricalRestitch(prisma, tenant.orgId, tenant.projectId, candidates)

    expect(report.restitched).toBe(3)
    for (const { targetIdentityId } of candidates) {
      expect(Object.keys(await rowsOf(targetIdentityId))).toHaveLength(100)
    }
  })

  it('gives the rows back when a version that forgot the inner merge made both', async () => {
    const [a, b, c] = [await createTest('a'), await createTest('b'), await createTest('c')]
    for (const day of [0, 1, 2]) {
      await ingest(at(day, 8), { a: RETRIED, b: PASS, c: PASS })
    }
    await prune(at(1))
    const before = [await rowsOf(a), await rowsOf(b), await rowsOf(c)]

    await merge(b, a)
    await merge(c, b)
    await prisma.testExecution.updateMany({
      where: { mergedFromIdentityId: a },
      data: { mergedFromIdentityId: b },
    })
    await prisma.$executeRaw`
      UPDATE identity_merge
      SET undo_record = undo_record - 'marksOfNestedMergesKept' - 'quarantine' - 'pluginSignals',
          created_at = ${at(5)}::timestamp(3) + (created_at - now()::timestamp(3))
    `
    await undo(c)
    await ingest(at(6, 8), { a: PASS })
    await undo(b)

    expect([await rowsOf(a), await rowsOf(b), await rowsOf(c)]).toEqual([
      { ...before[0], [keyOf(6)]: expect.objectContaining({ total: 1, passed: 1 }) },
      before[1],
      before[2],
    ])
  })

  it('rebuilds a day from its executions only while they are all there', async () => {
    const target = await createTest('target')
    const source = await createTest('source')
    for (const day of [0, 1]) {
      await ingest(at(day, 8), { target: RETRIED, source: RETRIED })
      await ingest(at(day, 16), { target: PASS, source: PASS })
    }
    await prune(at(0, 12))

    await merge(target, source)

    const merged = await rowsOf(target)
    const counts = { total: 6, passed: 2, failed: 2, flaky: 2, durationSamples: 6 }
    expect(merged[keyOf(0)]).toMatchObject({ ...counts, rerunCount: 2, rerunMs: 400 })
    expect(merged[keyOf(1)]).toMatchObject({ ...counts, rerunCount: 2, rerunMs: 400 })
    expect(merged[keyOf(1)]).toMatchObject({ firstAttemptRuns: 2, firstAttemptFailedRuns: 1 })
  })

  it('counts the executions whose rollup had not been written yet', async () => {
    const target = await createTest('target')
    const source = await createTest('source')
    await ingest(at(0, 8), { target: PASS, source: PASS })
    await store(at(0, 9), { source: RETRIED })

    await merge(target, source)

    expect(await rowsOf(target)).toEqual({
      [keyOf(0)]: expect.objectContaining({ total: 4, failed: 1, flaky: 1, rerunCount: 1 }),
    })
  })

  it('takes no attempt of one test for a retry of the other', async () => {
    const target = await createTest('target')
    const source = await createTest('source')
    await ingest(at(0, 8), {
      target: [{ status: 'fail' }],
      source: [{ status: 'pass' }, { status: 'pass', attempt: 2, durationMs: 50 }],
    })

    await merge(target, source)
    expect(await rowsOf(target)).toMatchObject({ [keyOf(0)]: { total: 3, rerunCount: 0 } })

    await ingest(at(0, 9), { target: PASS })
    expect(await rowsOf(target)).toMatchObject({ [keyOf(0)]: { total: 4, rerunCount: 0 } })
  })

  it('keeps the measured durations of a run whose other tests were pruned', async () => {
    await createTest('timed')
    const target = await createTest('target')
    const source = await createTest('source')
    await ingest(at(0, 8), {
      timed: PASS,
      source: [{ status: 'pass', durationMs: 0, minute: 30 }],
    })
    expect(await rowsOf(source)).toMatchObject({ [keyOf(0)]: { total: 1, durationSamples: 1 } })
    await prune(new Date(at(0, 8).getTime() + 60_000))

    await merge(target, source)

    expect(await rowsOf(target)).toMatchObject({ [keyOf(0)]: { total: 1, durationSamples: 1 } })
  })

  it('loses no row when two tests are merged into one at the same time', async () => {
    const target = await createTest('target')
    const sources = [await createTest('first'), await createTest('second')]
    for (const id of [target, ...sources]) await addRows(id, 30)

    await Promise.all(sources.map((source) => merge(target, source)))

    expect([...new Set(Object.values(await totalsOf(target)))]).toEqual([30])
  })

  it('asks the database as often for many days as for one', async () => {
    const costOf = async (days: number) => {
      const [target, source] = [`target ${days}`, `source ${days}`]
      const targetId = await createTest(target)
      const sourceId = await createTest(source)
      for (let day = 0; day < days; day += 1) {
        await ingest(at(day, 8), { [target]: PASS, [source]: PASS })
      }
      const measure = async (work: Promise<unknown>) => {
        queries = 0
        await work
        return queries
      }
      return {
        merge: await measure(merge(targetId, sourceId)),
        undo: await measure(undo(targetId)),
      }
    }

    expect(await costOf(12)).toEqual(await costOf(1))
  })

  describe('a split', () => {
    it('leaves the days without executions, and the pruned part of a day, with the original', async () => {
      const source = await createTest('own', { alias: 1 })
      await ingest(at(0, 8), { own: PASS })
      await ingest(at(1, 8), { alias: RETRIED })
      await ingest(at(2, 8), { alias: RETRIED })
      await ingest(at(2, 16), { alias: RETRIED })
      await ingest(at(3, 8), { alias: RETRIED })
      await ingest(at(3, 16), { own: PASS })
      await prune(at(2, 12))

      const target = await split(source, 'alias')

      expect(await totalsOf(source)).toEqual({
        [keyOf(0)]: 1,
        [keyOf(1)]: 2,
        [keyOf(2)]: 2,
        [keyOf(3)]: 1,
      })
      expect(await totalsOf(target)).toEqual({ [keyOf(2)]: 2, [keyOf(3)]: 2 })
      expect((await rowsOf(source))[keyOf(2)]).toEqual({
        total: 2,
        passed: 0,
        failed: 1,
        flaky: 1,
        skipped: 0,
        avgDurationMs: 250,
        durationMs: 500,
        durationSamples: 2,
        firstAttemptRuns: 1,
        firstAttemptFailedRuns: 1,
        rerunCount: 1,
        rerunMs: 200,
      })
      expect((await rowsOf(target))[keyOf(2)]).toEqual((await rowsOf(source))[keyOf(2)])
    })

    it('counts at least the first attempts the original still shows', async () => {
      const original = await createTest('original', { alias: 0 })
      await ingest(at(0, 8), { original: PASS })
      await ingest(at(0, 14), { original: RETRIED, alias: PASS })
      await ingest(at(0, 16), { original: PASS, alias: PASS })
      expect(await rowsOf(original)).toMatchObject({
        [keyOf(0)]: { firstAttemptRuns: 3, firstAttemptFailedRuns: 1 },
      })
      await prune(at(0, 12))

      await split(original, 'alias')

      expect(await rowsOf(original)).toMatchObject({
        [keyOf(0)]: { total: 4, firstAttemptRuns: 2, firstAttemptFailedRuns: 1 },
      })
    })

    it('removes the row of a day that goes to the new test as a whole', async () => {
      const source = await createTest('own', { alias: 1 })
      await ingest(at(0, 8), { own: PASS })
      await ingest(at(1, 8), { alias: PASS })

      const target = await split(source, 'alias')

      expect(await totalsOf(source)).toEqual({ [keyOf(0)]: 1 })
      expect(await totalsOf(target)).toEqual({ [keyOf(1)]: 1 })
    })
  })

  describe('an undo', () => {
    const mergedOverThreeDays = async () => {
      const target = await createTest('target')
      const source = await createTest('source')
      await ingest(at(0, 8), { target: PASS, source: RETRIED })
      await ingest(at(1, 8), { source: RETRIED })
      await ingest(at(2, 8), { target: RETRIED, source: PASS })
      const before = { target: await rowsOf(target), source: await rowsOf(source) }
      await merge(target, source)
      return { target, before }
    }

    it.each([
      ['nothing', at(0)],
      ['a part of a day', at(2, 8.25)],
      ['every execution', at(9)],
    ])('gives both tests their own rows when %s was pruned since the merge', async (_, cutoff) => {
      const { target, before } = await mergedOverThreeDays()
      await prune(cutoff)

      const restored = await undo(target)

      expect({ target: await rowsOf(target), source: await rowsOf(restored) }).toEqual(before)
    })

    it('gives each test what arrived after the merge while its executions are there', async () => {
      const { target, before } = await mergedOverThreeDays()
      await ingest(at(2, 12), { source: RETRIED })
      await ingest(at(3, 8), { target: PASS, source: PASS })
      await prune(at(2))

      const restored = await undo(target)

      expect(await totalsOf(target)).toEqual({ [keyOf(0)]: 1, [keyOf(2)]: 2, [keyOf(3)]: 1 })
      expect(await totalsOf(restored)).toEqual({
        [keyOf(0)]: 2,
        [keyOf(1)]: 2,
        [keyOf(2)]: 3,
        [keyOf(3)]: 1,
      })
      expect((await rowsOf(target))[keyOf(2)]).toEqual(before.target[keyOf(2)])
    })

    it('leaves what arrived after the merge with the remaining test once it is pruned', async () => {
      const { target, before } = await mergedOverThreeDays()
      await ingest(at(2, 12), { source: RETRIED })
      await ingest(at(2, 18), { source: PASS })
      await prune(at(2, 15))

      const restored = await undo(target)

      expect((await totalsOf(target))[keyOf(2)]).toBe(4)
      expect((await totalsOf(restored))[keyOf(2)]).toBe(2)
      expect((await rowsOf(target))[keyOf(0)]).toEqual(before.target[keyOf(0)])
      expect((await rowsOf(restored))[keyOf(1)]).toEqual(before.source[keyOf(1)])
    })

    it('leaves the old rows with the remaining test when the merge has no record of them', async () => {
      const { target } = await mergedOverThreeDays()
      await prisma.identityMerge.updateMany({ data: { undoRecord: Prisma.DbNull } })
      await prune(at(2))

      const restored = await undo(target)

      expect(await totalsOf(target)).toEqual({ [keyOf(0)]: 3, [keyOf(1)]: 2, [keyOf(2)]: 2 })
      expect(await totalsOf(restored)).toEqual({ [keyOf(2)]: 1 })
    })

    it('keeps its record until it is undone', async () => {
      const { target } = await mergedOverThreeDays()
      const stored = { undoRecord: { not: Prisma.AnyNull } }
      expect(await prisma.identityMerge.count({ where: stored })).toBe(1)

      await undo(target)

      expect(await prisma.identityMerge.count({ where: stored })).toBe(0)
    })
  })

  describe('over a random history', () => {
    const PLACES = ['a', 'a moved', 'b', 'b moved', 'c']
    const OUTCOMES: TestStatus[][] = [
      ['pass'],
      ['pass'],
      ['skip'],
      ['fail'],
      ['fail', 'flaky'],
      ['fail', 'fail', 'flaky'],
      ['fail', 'skip'],
      ['pass', 'pass'],
    ]

    const randomFrom = (seed: number) => {
      let state = seed
      const next = (): number => {
        state = (state + 0x6d2b79f5) | 0
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
      }
      const upTo = (limit: number): number => Math.floor(next() * limit)
      return { next, upTo, pick: <T>(items: readonly T[]): T => items[upTo(items.length)]! }
    }
    type Random = ReturnType<typeof randomFrom>

    const randomRun = (
      { next, upTo, pick }: Random,
      places: readonly string[],
    ): Record<string, Attempt[]> => {
      const isTimed = next() < 0.8
      return Object.fromEntries(
        places
          .filter(() => next() < 0.5)
          .map((place) => [
            place,
            pick(OUTCOMES).map((status, index) => ({
              status,
              attempt: index + 1,
              durationMs: isTimed && status !== 'skip' ? upTo(3) * upTo(400) : 0,
              minute: index * 10 + upTo(60),
            })),
          ]),
      )
    }

    const sumsPerDay = async () =>
      prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT day::text, sum(total)::int AS total, sum(passed)::int AS passed,
               sum(failed)::int AS failed, sum(flaky)::int AS flaky, sum(skipped)::int AS skipped,
               sum(duration_samples)::int AS samples, sum(rerun_count)::int AS "rerunCount",
               sum(rerun_ms)::int AS "rerunMs"
        FROM daily_test_stats WHERE project_id = ${tenant.projectId}::uuid
        GROUP BY day ORDER BY day
      `

    const contradictions = () =>
      prisma.$queryRaw<unknown[]>`
        SELECT * FROM daily_test_stats
        WHERE project_id = ${tenant.projectId}::uuid AND (
          total = 0 OR total <> passed + failed + flaky + skipped
          OR first_attempt_runs > total - skipped
          OR first_attempt_failed_runs > first_attempt_runs
          OR rerun_count > total - skipped
        )
      `

    const seeds = (count: number) => Array.from({ length: count }, (_, seed) => seed + 1)

    it.each(seeds(12))('undoing every merge gives back the same rows, seed %i', async (seed) => {
      const random = randomFrom(seed)
      const [a, b, c] = [await createTest('a'), await createTest('b'), await createTest('c')]
      for (let run = 0; run < 12; run += 1) {
        await ingest(at(random.upTo(4), random.upTo(22)), randomRun(random, ['a', 'b', 'c']))
      }
      const before = [await rowsOf(a), await rowsOf(b), await rowsOf(c)]

      await prune(at(0, random.next() * 48))
      await merge(a, b)
      await prune(at(1, random.next() * 48))
      await merge(a, c)
      await prune(at(2, random.next() * 72))
      const restoredC = await undo(a)
      const restoredB = await undo(a)

      expect([await rowsOf(a), await rowsOf(restoredB), await rowsOf(restoredC)]).toEqual(before)
    })

    it.each(seeds(12))('undoing nested merges gives back the same rows, seed %i', async (seed) => {
      const random = randomFrom(seed)
      const [a, b, c] = [await createTest('a'), await createTest('b'), await createTest('c')]
      for (let run = 0; run < 12; run += 1) {
        await ingest(at(random.upTo(4), random.upTo(22)), randomRun(random, ['a', 'b', 'c']))
      }
      const before = [await rowsOf(a), await rowsOf(b), await rowsOf(c)]

      await prune(at(0, random.next() * 48))
      await merge(b, a)
      await prune(at(1, random.next() * 48))
      await merge(c, b)
      await prune(at(2, random.next() * 72))
      expect([await undo(c), await undo(b)]).toEqual([b, a])

      expect([await rowsOf(a), await rowsOf(b), await rowsOf(c)]).toEqual(before)
    })

    it.each(seeds(24))('no operation changes the sums of a day, seed %i', async (seed) => {
      const random = randomFrom(seed)
      const { next, upTo, pick } = random
      await createTest('a', { 'a moved': 1 })
      await createTest('b', { 'b moved': 2 })
      await createTest('c')
      let today = 4
      for (let run = 0; run < 12; run += 1) {
        await ingest(at(upTo(today), upTo(22)), randomRun(random, PLACES))
      }

      const applied: string[] = []
      const operations: Record<string, () => Promise<{ status: string } | void>> = {
        prune: async () => {
          await prune(at(upTo(today), next() * 24))
        },
        merge: async () => {
          const tests = await prisma.testIdentity.findMany({ orderBy: { title: 'asc' } })
          const outcome = await mergeIdentities(prisma, {
            ...tenant,
            targetIdentityId: pick(tests).id,
            sourceIdentityId: pick(tests).id,
          })
          if (next() < 0.2) {
            await prisma.identityMerge.updateMany({ data: { undoRecord: Prisma.DbNull } })
          }
          return outcome
        },
        undo: async () => {
          const merges = await prisma.identityMerge.findMany({ where: { undoneAt: null } })
          if (merges.length === 0) return { status: 'rejected' }
          return unmergeIdentity(prisma, {
            ...tenant,
            targetIdentityId: pick(merges).targetIdentityId,
          })
        },
        split: async () => {
          const stitches = await prisma.identityStitch.findMany()
          if (stitches.length === 0) return { status: 'rejected' }
          const stitch = pick(stitches)
          return splitIdentity(prisma, {
            ...tenant,
            sourceIdentityId: stitch.testIdentityId,
            fingerprint: stitch.fromFingerprint,
          })
        },
      }

      for (let step = 0; step < 8; step += 1) {
        if (next() < 0.3) {
          await ingest(at(today, upTo(22)), randomRun(random, PLACES))
          today += upTo(2)
          applied.push('arrive')
        }
        const name = pick(Object.keys(operations))
        const before = await sumsPerDay()
        const outcome = await operations[name]!()
        applied.push(outcome?.status === 'rejected' ? `${name} rejected` : name)
        expect(await sumsPerDay(), applied.join(', ')).toEqual(before)
        expect(await contradictions(), applied.join(', ')).toEqual([])
      }
    })
  })
})
