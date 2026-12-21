import { createPrismaClient, type Prisma } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import {
  claimChannelTests,
  listChannels,
  recordChannelAttempt,
  requestChannelTest,
} from '../channels'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

let tenant = { orgId: '', projectId: '' }

const add = (state: Partial<Prisma.NotificationChannelUncheckedCreateInput> = {}) =>
  prisma.notificationChannel.create({
    data: { ...tenant, kind: 'slack', target: 'https://hooks.test/x', ...state },
  })

const read = (id: string) => prisma.notificationChannel.findUniqueOrThrow({ where: { id } })

const secondsAgo = (seconds: number): Date => new Date(Date.now() - seconds * 1000)

const request = (channelId: string) =>
  requestChannelTest(prisma, { projectId: tenant.projectId, channelId })

const progressOf = async (state: Partial<Prisma.NotificationChannelUncheckedCreateInput>) => {
  const { id } = await add(state)
  const channels = await listChannels(prisma, tenant.projectId)
  return channels.find((channel) => channel.id === id)?.test
}

describe.skipIf(!hasDb)('the state of a notification channel', () => {
  beforeEach(async () => {
    await prisma.org.deleteMany()
    const org = await prisma.org.create({
      data: {
        name: 'Acme',
        slug: `channels-${Date.now()}`,
        projects: { create: { name: 'Web shop', slug: 'web' } },
      },
      select: { id: true, projects: { select: { id: true } } },
    })
    tenant = { orgId: org.id, projectId: org.projects[0]!.id }
  })

  afterAll(async () => {
    await prisma.org.deleteMany()
    await prisma.$disconnect()
  })

  it('is empty for a channel that an older version stores', async () => {
    await prisma.$executeRaw`
      INSERT INTO notification_channel (id, org_id, project_id, kind, target, events, enabled, source)
      VALUES (gen_random_uuid(), ${tenant.orgId}::uuid, ${tenant.projectId}::uuid, 'slack',
        'https://hooks.test/x', '{}', true, 'dashboard')
    `

    expect(await listChannels(prisma, tenant.projectId)).toMatchObject([
      { lastDeliveredAt: null, lastAttemptAt: null, lastFailure: null, test: null },
    ])
  })

  describe('asking for a test', () => {
    it('takes one test in ten seconds', async () => {
      const { id } = await add()

      expect(await request(id)).toBe(true)
      const { testRequestedAt } = await read(id)
      expect(await request(id)).toBe(false)
      expect((await read(id)).testRequestedAt).toEqual(testRequestedAt)

      await prisma.notificationChannel.update({
        where: { id },
        data: { testRequestedAt: secondsAgo(9) },
      })
      expect(await request(id)).toBe(false)
      await prisma.notificationChannel.update({
        where: { id },
        data: { testRequestedAt: secondsAgo(11) },
      })
      expect(await request(id)).toBe(true)
    })

    it('takes one of many that arrive together', async () => {
      const { id } = await add()

      const accepted = await Promise.all(Array.from({ length: 8 }, () => request(id)))

      expect(accepted.filter(Boolean)).toHaveLength(1)
    })

    it('limits each channel on its own, and only for its project', async () => {
      const [first, second] = [await add(), await add()]
      expect(await request(first.id)).toBe(true)
      expect(await request(second.id)).toBe(true)

      const other = await prisma.project.create({
        data: { orgId: tenant.orgId, name: 'Other', slug: 'other' },
      })
      const { id } = await add()
      expect(await requestChannelTest(prisma, { projectId: other.id, channelId: id })).toBe(false)
      expect((await read(id)).testState).toBeNull()
    })
  })

  describe('taking a test', () => {
    it('hands it to one worker, with what it needs to send it', async () => {
      const { id } = await add({ kind: 'webhook', secret: 'whsec_1' })
      await request(id)

      const taken = await Promise.all(Array.from({ length: 8 }, () => claimChannelTests(prisma)))

      expect(taken.flat()).toEqual([
        {
          id,
          projectId: tenant.projectId,
          projectName: 'Web shop',
          kind: 'webhook',
          target: 'https://hooks.test/x',
          secret: 'whsec_1',
          requestedAt: (await read(id)).testRequestedAt,
        },
      ])
      expect(await claimChannelTests(prisma)).toEqual([])
    })

    it('passes over a test that another worker is taking at this moment', async () => {
      await request((await add()).id)

      const [first, second] = await prisma.$transaction(async (tx) => [
        await claimChannelTests(tx),
        await claimChannelTests(prisma),
      ])

      expect(first).toHaveLength(1)
      expect(second).toEqual([])
    })

    it('leaves a test that is too old, and one that a worker took and never finished', async () => {
      await add({ testState: 'pending', testRequestedAt: secondsAgo(20) })
      await add({ testState: 'sending', testRequestedAt: secondsAgo(1) })

      expect(await claimChannelTests(prisma)).toEqual([])
    })
  })

  describe('storing an attempt', () => {
    it('keeps the last delivery when a later attempt fails, and forgets the failure after it', async () => {
      const { id } = await add()

      await recordChannelAttempt(prisma, { channelId: id, failure: null })
      const delivered = await read(id)
      expect(delivered.lastDeliveredAt).not.toBeNull()
      expect(delivered.lastDeliveredAt).toEqual(delivered.lastAttemptAt)
      expect(Math.abs(Date.now() - delivered.lastAttemptAt!.getTime())).toBeLessThan(60_000)

      await recordChannelAttempt(prisma, { channelId: id, failure: 'the server answered 404' })
      const failed = await read(id)
      expect(failed.lastFailure).toBe('the server answered 404')
      expect(failed.lastDeliveredAt).toEqual(delivered.lastDeliveredAt)
      expect(failed.lastAttemptAt!.getTime()).toBeGreaterThan(delivered.lastAttemptAt!.getTime())

      await recordChannelAttempt(prisma, { channelId: id, failure: null })
      expect(await read(id)).toMatchObject({ lastFailure: null })
    })

    it('ends the test it answers, and no other', async () => {
      const { id } = await add()
      await request(id)
      const [first] = await claimChannelTests(prisma)

      await recordChannelAttempt(prisma, { channelId: id, failure: null })
      expect((await read(id)).testState).toBe('sending')

      const next = { testState: 'pending', testRequestedAt: new Date() }
      await prisma.notificationChannel.update({ where: { id }, data: next })
      await recordChannelAttempt(prisma, {
        channelId: id,
        failure: null,
        testRequestedAt: first!.requestedAt,
      })
      expect(await read(id)).toMatchObject(next)

      await recordChannelAttempt(prisma, { ...next, channelId: id, failure: null })
      expect((await read(id)).testState).toBeNull()
    })

    it('has nothing to do for a channel that is gone', async () => {
      const { id } = await add()
      await prisma.notificationChannel.delete({ where: { id } })

      await expect(
        recordChannelAttempt(prisma, { channelId: id, failure: null }),
      ).resolves.toBeUndefined()
    })
  })

  describe('listing the channels', () => {
    it('waits for a test only as long as a worker can still answer it', async () => {
      const at = (testState: string, seconds: number) =>
        progressOf({ testState, testRequestedAt: secondsAgo(seconds) })

      expect(await progressOf({})).toBeNull()
      expect(await at('pending', 5)).toBe('waiting')
      expect(await at('pending', 20)).toBe('not picked up')
      expect(await at('sending', 20)).toBe('waiting')
      expect(await at('sending', 60)).toBe('no result')
    })

    it('forgets a lost test once a later message was tried', async () => {
      const lost = { testState: 'sending', testRequestedAt: secondsAgo(600) }

      expect(await progressOf({ ...lost, lastAttemptAt: secondsAgo(700) })).toBe('no result')
      expect(await progressOf({ ...lost, lastAttemptAt: secondsAgo(60) })).toBeNull()
    })

    it('has the channels of one project, oldest first, in an order that no update changes', async () => {
      const createdAt = new Date('2026-12-01T10:00:00Z')
      const sameTime = await Promise.all(Array.from({ length: 4 }, () => add({ createdAt })))
      const oldest = await add({ createdAt: new Date('2026-11-01T10:00:00Z'), events: ['x'] })
      const order = [oldest.id, ...sameTime.map(({ id }) => id).sort()]
      const listed = async () =>
        (await listChannels(prisma, tenant.projectId)).map(({ id, events }) => [id, events])

      const expected = order.map((id) => [id, id === oldest.id ? ['x'] : []])
      expect(await listed()).toEqual(expected)
      await recordChannelAttempt(prisma, { channelId: order[1]!, failure: null })
      expect(await listed()).toEqual(expected)

      const other = await prisma.project.create({
        data: { orgId: tenant.orgId, name: 'Other', slug: 'other' },
      })
      expect(await listChannels(prisma, other.id)).toEqual([])
    })
  })
})
