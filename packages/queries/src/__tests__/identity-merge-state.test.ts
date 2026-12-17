import { randomUUID } from 'node:crypto'

import { createPrismaClient, type Prisma } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { getTestHealthMetrics } from '../health'
import { mergeIdentities, splitIdentity, unmergeIdentity } from '../identity'
import { setQuarantine } from '../quarantine'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const DAY_MS = 24 * 60 * 60 * 1000
const FIRST_DAY = Date.now() - 20 * DAY_MS
const dayAt = (day: number): Date => new Date(FIRST_DAY + day * DAY_MS)

describe.skipIf(!hasDb)('what a merge keeps of the merged test', () => {
  let tenant = { orgId: '', projectId: '' }
  let person = ''

  beforeEach(async () => {
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
    const org = await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web', codeowners: '* @acme/web' },
    })
    const user = await prisma.user.create({ data: { name: 'Olena' } })
    tenant = { orgId: org.id, projectId: project.id }
    person = user.id
  })

  afterAll(() => prisma.$disconnect())

  const createTest = async (
    fingerprint: string,
    data: Partial<Prisma.TestIdentityUncheckedCreateInput> = {},
  ): Promise<string> => {
    const { id } = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint,
        filePath: 'src/cart.test.ts',
        suite: 'cart',
        title: `title of ${fingerprint}`,
        firstSeenAt: dayAt(0),
        lastSeenAt: dayAt(0),
        ...data,
      },
    })
    return id
  }

  const execute = async (testIdentityId: string, name: string, matchedAlias: string | null) => {
    const startedAt = dayAt(Number.parseInt(name, 10))
    await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: name,
        commitSha: 'abc1234',
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'push',
        status: 'passed',
        startedAt,
        executions: {
          create: {
            ...tenant,
            testIdentityId,
            ordinal: 0,
            status: 'pass',
            durationMs: 10,
            startedAt,
            matchedAlias,
          },
        },
      },
    })
  }

  const runsOf = async (testIdentityId: string) =>
    (
      await prisma.testExecution.findMany({
        where: { testIdentityId },
        select: { run: { select: { idempotencyKey: true } } },
        orderBy: { startedAt: 'asc' },
      })
    ).map(({ run }) => run.idempotencyKey)

  const merge = async (targetIdentityId: string, sourceIdentityId: string) => {
    const outcome = await mergeIdentities(prisma, {
      ...tenant,
      targetIdentityId,
      sourceIdentityId,
      userId: person,
    })
    if (outcome.status !== 'merged') throw new Error(outcome.reason)
    return outcome
  }

  const undo = async (targetIdentityId: string) => {
    const outcome = await unmergeIdentity(prisma, { ...tenant, targetIdentityId })
    if (outcome.status !== 'unmerged') throw new Error(outcome.reason)
    return outcome.restoredIdentityId
  }

  describe('its identity', () => {
    it('comes back under its old id', async () => {
      const target = await createTest('target')
      const source = await createTest('source')

      await merge(target, source)

      expect(await undo(target)).toBe(source)
      await merge(target, source)
      expect(await undo(target)).toBe(source)
    })

    it('can be undone from the outer merge to the inner one', async () => {
      const [a, b, c] = [await createTest('a'), await createTest('b'), await createTest('c')]
      await execute(a, '1 a', '')
      await execute(a, '2 a, matched before this was kept', null)
      await execute(b, '3 b', '')
      await execute(c, '4 c', '')
      for (const [testIdentityId, kind] of [
        [a, 'flaky_detected'],
        [b, 'stabilized'],
      ] as const) {
        await prisma.testHealthEvent.create({ data: { ...tenant, testIdentityId, kind } })
      }

      await merge(b, a)
      await execute(b, '5 a, after the inner merge', 'a')
      await merge(c, b)
      await execute(c, '6 a, after the outer merge', 'a')

      expect(await undo(c)).toBe(b)
      expect(await runsOf(c)).toEqual(['4 c'])
      expect(await undo(b)).toBe(a)
      expect(await runsOf(b)).toEqual(['3 b'])
      expect(await runsOf(a)).toEqual([
        '1 a',
        '2 a, matched before this was kept',
        '5 a, after the inner merge',
        '6 a, after the outer merge',
      ])
      const events = await prisma.testHealthEvent.findMany({ orderBy: { kind: 'asc' } })
      expect(events.map((event) => [event.kind, event.testIdentityId])).toEqual([
        ['flaky_detected', a],
        ['stabilized', b],
      ])
      expect(
        await prisma.testExecution.count({ where: { mergedFromIdentityId: { not: null } } }),
      ).toBe(0)
    })

    it('keeps the parameters when a stitch is split off', async () => {
      const params = { browser: 'webkit', locale: 'uk' }
      const source = await createTest('own', {
        paramsHash: 'hash',
        params,
        aliases: ['alias'],
        stitches: {
          create: {
            ...tenant,
            level: 'L3',
            fromFingerprint: 'alias',
            fromFilePath: 'src/cart.test.ts',
            fromTitle: 'adds one item',
            toFilePath: 'src/cart.test.ts',
            toTitle: 'adds an item',
            runStartedAt: dayAt(3),
          },
        },
      })

      const outcome = await splitIdentity(prisma, {
        ...tenant,
        sourceIdentityId: source,
        fingerprint: 'alias',
      })
      if (outcome.status !== 'split') throw new Error(outcome.reason)

      expect(
        await prisma.testIdentity.findUniqueOrThrow({
          where: { id: outcome.targetIdentityId },
          select: { paramsHash: true, params: true },
        }),
      ).toEqual({ paramsHash: 'hash', params })
    })
  })

  describe('its quarantine', () => {
    const quarantineOf = (id: string) =>
      prisma.testIdentity.findUniqueOrThrow({
        where: { id },
        select: {
          quarantined: true,
          quarantineReason: true,
          quarantineOverride: true,
          quarantineOverrideBy: true,
          quarantineOverrideAt: true,
        },
      })

    const decide = (
      testIdentityId: string,
      decision: 'quarantined' | 'released' | 'auto',
      reason: string | null = null,
    ) => setQuarantine(prisma, { ...tenant, testIdentityId, decision, reason, userId: person })

    const byTheScorer = { quarantined: true, quarantineReason: 'auto: flaky score above threshold' }

    const lastChange = () =>
      prisma.identityChange.findFirstOrThrow({
        where: { action: 'merge' },
        select: { detail: true },
      })

    const backlogTrend = async () => {
      const { quarantine } = await getTestHealthMetrics(prisma, tenant.projectId, 30, '@acme/web')
      return [quarantine.currentBacklog, quarantine.trend.at(-1)?.count ?? 0]
    }

    it('holds for the remaining test, and goes back with the undo', async () => {
      const target = await createTest('target')
      const source = await createTest('source')
      await decide(source, 'quarantined', 'waits for the new api')
      const before = [await quarantineOf(target), await quarantineOf(source)]

      await merge(target, source)
      expect(await quarantineOf(target)).toEqual(before[1])
      expect(await backlogTrend()).toEqual([1, 1])

      expect(await undo(target)).toBe(source)
      expect([await quarantineOf(target), await quarantineOf(source)]).toEqual(before)
      expect(await backlogTrend()).toEqual([1, 1])
    })

    it('takes over a release by hand from a test that only the scorer held', async () => {
      const target = await createTest('target', byTheScorer)
      const source = await createTest('source')
      await decide(source, 'released')
      const before = [await quarantineOf(target), await quarantineOf(source)]

      await merge(target, source)
      expect(await quarantineOf(target)).toEqual(before[1])
      expect(await backlogTrend()).toEqual([0, 0])

      await undo(target)
      expect([await quarantineOf(target), await quarantineOf(source)]).toEqual(before)
      expect(await backlogTrend()).toEqual([1, 1])
    })

    it('gives way to a decision about the remaining test, which names it', async () => {
      const target = await createTest('target')
      const source = await createTest('source')
      await decide(target, 'released')
      await decide(source, 'quarantined', 'waits for the new api')
      const before = [await quarantineOf(target), await quarantineOf(source)]

      const outcome = await merge(target, source)
      expect(await quarantineOf(target)).toEqual(before[0])
      expect(outcome.droppedDecision).toBe('quarantined by hand — waits for the new api')
      expect((await lastChange()).detail).toBe(
        'title of source → title of target; dropped: quarantined by hand — waits for the new api',
      )
      expect(await backlogTrend()).toEqual([0, 0])

      await undo(target)
      expect([await quarantineOf(target), await quarantineOf(source)]).toEqual(before)
      expect(await backlogTrend()).toEqual([1, 1])
    })

    it('stays until the scorer decides when the scorer had put it there', async () => {
      const target = await createTest('target')
      const source = await createTest('source', byTheScorer)
      const before = [await quarantineOf(target), await quarantineOf(source)]

      const outcome = await merge(target, source)
      expect(await quarantineOf(target)).toEqual(before[1])
      expect(outcome.droppedDecision).toBeNull()
      expect((await lastChange()).detail).toBe('title of source → title of target')

      await undo(target)
      expect([await quarantineOf(target), await quarantineOf(source)]).toEqual(before)
    })

    it('goes back through nested merges to the test it was decided about', async () => {
      const [a, b, c] = [await createTest('a'), await createTest('b'), await createTest('c')]
      await decide(a, 'quarantined', 'waits for the new api')
      const before = [await quarantineOf(a), await quarantineOf(b), await quarantineOf(c)]

      await merge(b, a)
      await merge(c, b)
      expect(await quarantineOf(c)).toEqual(before[0])

      await undo(c)
      await undo(b)
      expect([await quarantineOf(a), await quarantineOf(b), await quarantineOf(c)]).toEqual(before)
      expect(await backlogTrend()).toEqual([1, 1])
    })

    it('leaves what a person decided after the merge with the remaining test', async () => {
      const target = await createTest('target')
      const source = await createTest('source')
      await decide(source, 'quarantined', 'waits for the new api')
      const before = await quarantineOf(source)
      await merge(target, source)
      await decide(target, 'released')
      const decided = await quarantineOf(target)

      await undo(target)

      expect([await quarantineOf(target), await quarantineOf(source)]).toEqual([decided, before])
    })
  })

  describe('its plugin signals', () => {
    const runId = randomUUID()

    const signal = async (testIdentityId: string, code: string, message: string, data?: object) => {
      await prisma.pluginSignal.create({
        data: {
          ...tenant,
          testIdentityId,
          runId,
          plugin: 'slow-tests',
          code,
          severity: 'warning',
          message,
          data,
          createdAt: dayAt(1),
          updatedAt: dayAt(2),
        },
      })
    }

    const signalsOf = (testIdentityId: string) =>
      prisma.pluginSignal.findMany({
        where: { testIdentityId },
        orderBy: { code: 'asc' },
        omit: { id: true, testIdentityId: true },
      })

    const messagesOf = async (testIdentityId: string) =>
      (await signalsOf(testIdentityId)).map(({ message }) => message)

    it('move where the remaining test has none of the kind, and come back with the undo', async () => {
      const target = await createTest('target')
      const source = await createTest('source')
      await signal(target, 'slow', 'the target is slow')
      await signal(source, 'slow', 'the source is slow')
      await signal(source, 'timeout', 'the source times out', { limitMs: 500 })
      const before = [await signalsOf(target), await signalsOf(source)]

      await merge(target, source)
      expect(await messagesOf(target)).toEqual(['the target is slow', 'the source times out'])

      await undo(target)
      expect([await signalsOf(target), await signalsOf(source)]).toEqual(before)
    })

    it('go back through nested merges to the test they were about', async () => {
      const [a, b, c] = [await createTest('a'), await createTest('b'), await createTest('c')]
      await signal(a, 'timeout', 'a times out')
      await signal(b, 'slow', 'b is slow')
      const before = [await signalsOf(a), await signalsOf(b), await signalsOf(c)]

      await merge(b, a)
      await merge(c, b)
      expect(await messagesOf(c)).toEqual(['b is slow', 'a times out'])

      await undo(c)
      await undo(b)
      expect([await signalsOf(a), await signalsOf(b), await signalsOf(c)]).toEqual(before)
    })

    it('stay with the remaining test when a later run reported them again', async () => {
      const target = await createTest('target')
      const source = await createTest('source')
      await signal(source, 'timeout', 'the source times out')

      await merge(target, source)
      await prisma.pluginSignal.updateMany({
        data: { runId: randomUUID(), message: 'the merged test times out' },
      })
      await undo(target)

      expect(await messagesOf(target)).toEqual(['the merged test times out'])
      expect(await messagesOf(source)).toEqual(['the source times out'])
    })
  })
})
