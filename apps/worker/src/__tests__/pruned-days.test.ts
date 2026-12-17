import type { IngestRunBatch } from '@flakemetry/contracts'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { processJob } from '../processor'
import { capRawExecutions } from '../retention'
import { pruneRawExecutions } from '../rollups'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const NOW = new Date('2026-07-20T12:00:00Z')
const MINUTE_MS = 60_000

type Executions = IngestRunBatch['executions']

describe.skipIf(!hasDb)(
  'the daily rows of a day that is partly pruned',
  { timeout: 60_000 },
  () => {
    let tenant = { orgId: '', projectId: '' }

    const createProject = async (slug: string) => {
      const project = await prisma.project.create({
        data: { name: slug, slug, org: { create: { name: slug, slug } } },
      })
      return { orgId: project.orgId, projectId: project.id }
    }

    beforeEach(async () => {
      await prisma.org.deleteMany()
      tenant = await createProject('web')
    })

    afterAll(() => prisma.$disconnect())

    const test = (title: string, over: Partial<Executions[number]> = {}): Executions[number] => ({
      filePath: 'src/cart.test.ts',
      suite: 'cart',
      title,
      status: 'pass',
      attempt: 1,
      startedAt: new Date(0),
      durationMs: 100,
      ...over,
    })

    const report = (
      idempotencyKey: string,
      startedAt: Date,
      executions: Executions,
      into = tenant,
    ) =>
      processJob(
        prisma,
        {
          contractVersion: '0.1.0',
          idempotencyKey,
          resource: {
            ciProvider: 'github_actions',
            commitSha: 'abc1234',
            branch: 'main',
            trigger: 'push',
          },
          run: { status: 'passed', startedAt },
          executions: executions.map((execution) => ({
            ...execution,
            startedAt: new Date(startedAt.getTime() + execution.startedAt.getTime()),
          })),
        },
        { ...into, now: NOW },
      )

    const pruneBefore = (cutoff: Date) =>
      pruneRawExecutions(prisma, {
        olderThanDays: 0,
        now: cutoff,
        projectId: tenant.projectId,
      })

    const omitted = { orgId: true, projectId: true, updatedAt: true } as const

    const testRows = async ({ projectId } = tenant) => {
      const rows = await prisma.dailyTestStats.findMany({
        where: { projectId },
        omit: { ...omitted, testIdentityId: true },
        include: { identity: { select: { title: true, suite: true } } },
        orderBy: [{ day: 'asc' }, { identity: { suite: 'asc' } }, { identity: { title: 'asc' } }],
      })
      return rows.map(({ day, identity, ...row }) => ({
        key: `${identity.title} on ${day.toISOString().slice(0, 10)}`,
        suite: identity.suite,
        ...row,
      }))
    }

    const suiteRows = async ({ projectId } = tenant) => {
      const rows = await prisma.suiteDaily.findMany({
        where: { projectId },
        omit: omitted,
        orderBy: [{ day: 'asc' }, { suite: 'asc' }],
      })
      return rows.map(({ day, suite, ...row }) => ({
        key: `${suite} on ${day.toISOString().slice(0, 10)}`,
        ...row,
      }))
    }

    const took = (durationMs: number, durationSamples: number) => ({
      avgDurationMs: Math.round(durationMs / durationSamples),
      durationMs,
      durationSamples,
    })

    const at = (time: string): Date => new Date(`2026-07-${time}:00Z`)

    it('add up with a run that arrives late', async () => {
      await report('1', at('10T08:00'), [test('adds'), test('removes', { status: 'fail' })])
      await report('2', at('10T09:00'), [test('adds', { durationMs: 200 }), test('removes')])
      await pruneBefore(at('11T00:00'))

      await report('late', at('10T10:00'), [
        test('adds', { status: 'fail', durationMs: 300 }),
        test('adds', { status: 'flaky', attempt: 2, durationMs: 600, startedAt: new Date(1000) }),
      ])

      expect(await testRows()).toEqual([
        {
          key: 'adds on 2026-07-10',
          suite: 'cart',
          total: 4,
          passed: 2,
          failed: 1,
          flaky: 1,
          skipped: 0,
          ...took(1200, 4),
          firstAttemptRuns: 3,
          firstAttemptFailedRuns: 1,
          rerunCount: 1,
          rerunMs: 600,
        },
        expect.objectContaining({ key: 'removes on 2026-07-10', total: 2, passed: 1, failed: 1 }),
      ])
      expect(await suiteRows()).toEqual([
        {
          key: 'cart on 2026-07-10',
          total: 6,
          passed: 3,
          failed: 2,
          flaky: 1,
          skipped: 0,
          ...took(1400, 6),
          rerunCount: 1,
          rerunMs: 600,
        },
      ])
    })

    it('never get smaller under a limit that is lower than a day of runs', async () => {
      const totals: [number, number][] = []
      for (let run = 0; run < 6; run += 1) {
        await report(`${run}`, new Date(at('16T08:00').getTime() + run * MINUTE_MS), [
          test('adds'),
          test('removes'),
        ])
        await capRawExecutions(prisma, tenant.projectId, 3)
        totals.push([(await testRows())[0]!.total, (await suiteRows())[0]!.total])
      }

      expect(await prisma.testExecution.count()).toBe(3)
      expect(totals).toEqual([1, 2, 3, 4, 5, 6].map((runs) => [runs, runs * 2]))
    })

    it.each([
      ['nothing is pruned', async () => 0],
      ['some of it is pruned', () => capRawExecutions(prisma, tenant.projectId, 3)],
      ['all of it is pruned', () => pruneBefore(at('11T00:00'))],
    ])('count a run once when it is reported again after %s', async (_, prune) => {
      const executions = [
        test('adds'),
        test('removes', { status: 'fail', startedAt: new Date(1000) }),
        test('removes', { status: 'flaky', attempt: 2, startedAt: new Date(2000) }),
        test('"after each" hook for cart', { status: 'fail', startedAt: new Date(3000) }),
      ]
      await report('earlier', at('10T07:00'), [test('adds', { durationMs: 900 })])
      await report('1', at('10T08:00'), executions)
      const once = [await testRows(), await suiteRows()]

      await prune()
      await report('1', at('10T08:00'), executions)
      expect([await testRows(), await suiteRows()]).toEqual(once)

      await report('1', at('10T08:00'), [...executions, test('checks out')])
      expect((await testRows()).map(({ key, total }) => [key, total])).toEqual([
        ['"after each" hook for cart on 2026-07-10', 1],
        ['adds on 2026-07-10', 2],
        ['checks out on 2026-07-10', 1],
        ['removes on 2026-07-10', 2],
      ])
      expect(await suiteRows()).toEqual([{ ...once[1]![0], total: 5, passed: 3, ...took(1300, 5) }])
    })

    it('follow a run that is reported again with another result', async () => {
      await report('1', at('10T08:00'), [test('adds'), test('removes')])
      await pruneBefore(at('11T00:00'))
      await report('2', at('10T09:00'), [test('adds', { status: 'fail' }), test('removes')])
      await report('2', at('10T09:00'), [test('adds', { durationMs: 300 })])

      expect(await testRows()).toEqual([
        expect.objectContaining({
          key: 'adds on 2026-07-10',
          total: 2,
          passed: 2,
          failed: 0,
          firstAttemptFailedRuns: 0,
          ...took(400, 2),
        }),
        expect.objectContaining({ key: 'removes on 2026-07-10', total: 1, ...took(100, 1) }),
      ])
      expect(await suiteRows()).toEqual([
        expect.objectContaining({ total: 3, passed: 3, failed: 0, ...took(500, 3) }),
      ])
    })

    it('stay when a run touches the day with other tests only', async () => {
      await report('1', at('10T08:00'), [test('adds'), test('removes', { suite: 'stock' })])
      await pruneBefore(at('11T00:00'))

      await report('2', at('10T23:59'), [
        test('adds'),
        test('removes', { suite: 'stock', startedAt: new Date(2 * MINUTE_MS) }),
      ])

      const expected = [
        ['2026-07-10', 2],
        ['2026-07-10', 1],
        ['2026-07-11', 1],
      ]
      for (const rows of [await testRows(), await suiteRows()]) {
        expect(rows.map(({ key, total }) => [key.slice(-10), total])).toEqual(expected)
      }
    })

    it('count every shard when several arrive at the same time', async () => {
      const shards = ['adds', 'removes', 'checks out', 'empties', 'restores']
      await report(
        'earlier',
        at('10T07:00'),
        shards.map((title) => test(title)),
      )
      await pruneBefore(at('11T00:00'))

      await Promise.all(
        shards.map((title, shard) =>
          report(`shard ${shard}`, at(`10T08:0${shard}`), [test(title)]),
        ),
      )

      expect((await testRows()).map(({ total }) => total)).toEqual([2, 2, 2, 2, 2])
      expect((await suiteRows()).map(({ total }) => total)).toEqual([10])
    })

    it.each([
      ['has no sum', null],
      ['was written by the version before', 100],
    ])('start from the average when the row %s', async (_, durationMs) => {
      await report('1', at('10T08:00'), [test('adds'), test('adds', { attempt: 2 })])
      await pruneBefore(at('11T00:00'))
      const averaged = { data: { avgDurationMs: 300, durationMs } }
      await prisma.dailyTestStats.updateMany(averaged)
      await prisma.suiteDaily.updateMany(averaged)

      await report('2', at('10T09:00'), [test('adds', { durationMs: 900 })])

      expect(await testRows()).toEqual([expect.objectContaining(took(1500, 3))])
      expect(await suiteRows()).toEqual([expect.objectContaining(took(1500, 3))])
    })

    const randomFrom = (seed: number) => {
      let state = seed
      const next = (): number => {
        state = (state * 48_271) % 2_147_483_647
        return state / 2_147_483_647
      }
      return { next, upTo: (limit: number): number => Math.floor(next() * limit) }
    }

    it.each(Array.from({ length: 20 }, (_, seed) => seed + 1))(
      'are those of a project that never prunes, seed %i',
      async (seed) => {
        const { next, upTo } = randomFrom(seed)
        const whole = await createProject('whole')
        const runs: [key: string, startedAt: Date, executions: Executions][] = []
        const randomTest = (): Executions => {
          const name = `test ${upTo(5)}`
          const suite = ['cart', 'stock'][upTo(2)]!
          const startedAt = new Date(upTo(90) * MINUTE_MS)
          const base = { suite, startedAt, durationMs: upTo(4) * 400 }
          if (next() < 0.15) return [test(name, { ...base, status: 'skip', durationMs: 0 })]
          if (next() < 0.7) return [test(name, { ...base, status: next() < 0.8 ? 'pass' : 'fail' })]
          return [
            test(name, { ...base, status: 'fail' }),
            test(name, { ...base, status: 'flaky', attempt: 2 }),
          ]
        }

        for (let step = 0; step < 14; step += 1) {
          const again = runs.length > 0 && next() < 0.3
          const run = again
            ? runs[upTo(runs.length)]!
            : ([`${step}`, new Date(at('10T00:00').getTime() + upTo(48 * 60) * MINUTE_MS), []] as [
                string,
                Date,
                Executions,
              ])
          if (!again) runs.push(run)
          if (!again || next() < 0.5) run[2].push(...randomTest(), ...randomTest())
          await report(...run, tenant)
          await report(...run, whole)
          if (next() < 0.6) await capRawExecutions(prisma, tenant.projectId, 1 + upTo(12))
        }

        expect(await testRows(tenant)).toEqual(await testRows(whole))
        expect(await suiteRows(tenant)).toEqual(await suiteRows(whole))
      },
    )
  },
)
