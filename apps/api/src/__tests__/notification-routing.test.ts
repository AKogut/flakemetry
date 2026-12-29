import { createPrismaClient, generateToken, hashToken } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { buildApp } from '../app'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const seedToken = async () => {
  const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: 'Web', slug: 'web' } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(raw) },
  })
  return { raw, orgId: org.id, projectId: project.id }
}

describe.skipIf(!hasDb)('PUT /v1/notifications/routing', () => {
  beforeEach(async () => {
    await prisma.notificationChannel.deleteMany()
    await prisma.ingestToken.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('replaces config-sourced channels and leaves dashboard channels intact', async () => {
    const { raw, orgId, projectId } = await seedToken()
    await prisma.notificationChannel.create({
      data: {
        orgId,
        projectId,
        kind: 'slack',
        target: 'https://dash',
        events: [],
        source: 'dashboard',
      },
    })
    await prisma.notificationChannel.create({
      data: {
        orgId,
        projectId,
        kind: 'discord',
        target: 'https://old',
        events: [],
        source: 'config',
      },
    })
    const app = buildApp({ prisma })

    const res = await app.inject({
      method: 'PUT',
      url: '/v1/notifications/routing',
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        channels: [{ kind: 'email', target: 'alerts@acme.com', events: ['rca_ready'] }],
      },
    })

    expect(res.statusCode).toBe(200)
    const channels = await prisma.notificationChannel.findMany({ where: { projectId } })
    const bySource = channels.reduce<Record<string, number>>((acc, c) => {
      acc[c.source] = (acc[c.source] ?? 0) + 1
      return acc
    }, {})
    expect(bySource).toEqual({ dashboard: 1, config: 1 })
    const config = channels.find((c) => c.source === 'config')
    expect(config).toMatchObject({ kind: 'email', target: 'alerts@acme.com' })
    await app.close()
  })

  it.each([
    ['51 recipients', 51, 'the channel has more than 50 recipients'],
    ['an address that is too long', 5_000, 'the address is longer than 4096 characters'],
  ])('refuses %s and keeps the channels it had', async (_name, count, message) => {
    const { raw, orgId, projectId } = await seedToken()
    const kept = { orgId, projectId, kind: 'email', target: 'qa@acme.com', source: 'config' }
    await prisma.notificationChannel.create({ data: kept })
    const app = buildApp({ prisma })
    const target = Array.from({ length: count }, (_, index) => `qa${index}@acme.com`).join(', ')

    const res = await app.inject({
      method: 'PUT',
      url: '/v1/notifications/routing',
      headers: { authorization: `Bearer ${raw}` },
      payload: { channels: [{ kind: 'email', target }] },
    })

    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual({
      error: 'invalid_payload',
      issues: [{ path: 'channels.0.target', message }],
    })
    expect(await prisma.notificationChannel.findMany({ where: { projectId } })).toMatchObject([
      kept,
    ])
    await app.close()
  })

  it('takes 50 recipients in one channel', async () => {
    const { raw, projectId } = await seedToken()
    const app = buildApp({ prisma })
    const target = Array.from(
      { length: 50 },
      (_, index) => `Quality ${index} <quality.assurance.${index}@engineering.acme.example.com>`,
    ).join(', ')

    const res = await app.inject({
      method: 'PUT',
      url: '/v1/notifications/routing',
      headers: { authorization: `Bearer ${raw}` },
      payload: { channels: [{ kind: 'email', target }] },
    })

    expect(res.statusCode).toBe(200)
    expect(await prisma.notificationChannel.findMany({ where: { projectId } })).toMatchObject([
      { target },
    ])
    await app.close()
  })

  it('stores a teams channel', async () => {
    const { raw, projectId } = await seedToken()
    const app = buildApp({ prisma })
    const channel = { kind: 'teams', target: 'https://teams.test/hook', events: ['flaky_detected'] }

    const res = await app.inject({
      method: 'PUT',
      url: '/v1/notifications/routing',
      headers: { authorization: `Bearer ${raw}` },
      payload: { channels: [channel] },
    })

    expect(res.statusCode).toBe(200)
    expect(await prisma.notificationChannel.findMany({ where: { projectId } })).toMatchObject([
      { ...channel, source: 'config' },
    ])
    await app.close()
  })

  describe('with channels that were synced before', () => {
    const teams = { kind: 'teams', target: 'https://teams.test/hook', events: ['flaky_detected'] }
    const email = { kind: 'email', target: 'alerts@acme.com', events: [] as string[] }
    const failed = {
      lastAttemptAt: new Date('2026-12-20T10:31:05Z'),
      lastDeliveredAt: new Date('2026-12-03T09:00:01Z'),
      lastFailure: 'the server answered 404',
      testState: 'sending',
      testRequestedAt: new Date('2026-12-20T10:31:00Z'),
    }

    const synced = async () => {
      const { raw, projectId } = await seedToken()
      const app = buildApp({ prisma })
      const sync = async (channels: unknown[]) => {
        const { statusCode } = await app.inject({
          method: 'PUT',
          url: '/v1/notifications/routing',
          headers: { authorization: `Bearer ${raw}` },
          payload: { channels },
        })
        expect(statusCode).toBe(200)
      }
      const stored = () =>
        prisma.notificationChannel.findMany({ where: { projectId }, orderBy: { kind: 'asc' } })
      await sync([teams, email])
      await prisma.notificationChannel.updateMany({ where: { kind: 'teams' }, data: failed })
      return { sync, stored, before: await stored() }
    }

    it('leaves an unchanged channel exactly as it was', async () => {
      const { sync, stored, before } = await synced()

      await sync([teams, email])
      await sync([email, teams])

      expect(before).toMatchObject([email, { ...teams, ...failed }])
      expect(await stored()).toEqual(before)
    })

    it('keeps the state of a channel whose events changed', async () => {
      const { sync, stored, before } = await synced()
      const events = ['rca_ready', 'suite_slowed']

      await sync([{ ...teams, events }, email])

      expect(await stored()).toEqual([before[0], { ...before[1], events }])
    })

    it('starts over for a new address and drops the channel that is gone', async () => {
      const { sync, stored, before } = await synced()
      const target = 'https://teams.test/other'

      await sync([{ ...teams, target }])

      const after = await stored()
      expect(after).toMatchObject([
        { kind: 'teams', target, lastAttemptAt: null, lastFailure: null },
      ])
      expect(before.map(({ id }) => id)).not.toContain(after[0]?.id)
    })

    it('keeps two channels with one address apart by their events', async () => {
      const { sync, stored } = await synced()
      const second = { ...teams, events: ['rca_ready'] }
      await sync([teams, second])
      const before = await stored()

      await sync([second, teams])

      expect(before).toHaveLength(2)
      expect(await stored()).toEqual(before)
    })

    it('stores each channel once when the shards of a run sync at the same time', async () => {
      const { sync, stored } = await synced()
      const added = { ...teams, target: 'https://teams.test/new' }

      await Promise.all(Array.from({ length: 8 }, () => sync([added, email])))

      expect(await stored()).toMatchObject([email, added])
    })
  })

  it('clears config channels when given an empty routing', async () => {
    const { raw, orgId, projectId } = await seedToken()
    await prisma.notificationChannel.create({
      data: {
        orgId,
        projectId,
        kind: 'slack',
        target: 'https://old',
        events: [],
        source: 'config',
      },
    })
    const app = buildApp({ prisma })

    const res = await app.inject({
      method: 'PUT',
      url: '/v1/notifications/routing',
      headers: { authorization: `Bearer ${raw}` },
      payload: { channels: [] },
    })

    expect(res.statusCode).toBe(200)
    expect(await prisma.notificationChannel.count({ where: { projectId } })).toBe(0)
    await app.close()
  })

  it('says which channel is wrong, and keeps the ones that were stored', async () => {
    const { raw, orgId, projectId } = await seedToken()
    await prisma.notificationChannel.create({
      data: { orgId, projectId, kind: 'discord', target: 'https://old', source: 'config' },
    })
    const app = buildApp({ prisma })

    const res = await app.inject({
      method: 'PUT',
      url: '/v1/notifications/routing',
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        channels: [
          { kind: 'slack', target: 'https://new' },
          { kind: 'pigeon', target: 'x' },
        ],
      },
    })

    expect(res.statusCode).toBe(400)
    expect(res.json()).toMatchObject({
      error: 'invalid_payload',
      issues: [{ path: 'channels.1.kind', message: expect.stringContaining('slack') }],
    })
    expect(await prisma.notificationChannel.findMany({ where: { projectId } })).toMatchObject([
      { kind: 'discord', target: 'https://old' },
    ])
    await app.close()
  })

  it('refuses an email address that nobody gets mail at, and keeps what was stored', async () => {
    const { raw, orgId, projectId } = await seedToken()
    await prisma.notificationChannel.create({
      data: { orgId, projectId, kind: 'email', target: 'old@acme.com', source: 'config' },
    })
    const app = buildApp({ prisma })

    const res = await app.inject({
      method: 'PUT',
      url: '/v1/notifications/routing',
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        channels: [
          { kind: 'email', target: 'qa@acme.com' },
          { kind: 'email', target: 'a@acme.com b@acme.com' },
          { kind: 'slack', target: 'https://hooks.test/x' },
          { kind: 'email', target: 'https://hooks.test/token' },
        ],
      },
    })

    expect(res.statusCode).toBe(400)
    const message = expect.stringContaining('needs an address such as qa@acme.com')
    expect(res.json()).toEqual({
      error: 'invalid_payload',
      issues: [
        { path: 'channels.1.target', message },
        { path: 'channels.3.target', message },
      ],
    })
    expect(res.body).not.toContain('token')
    expect(await prisma.notificationChannel.findMany({ where: { projectId } })).toMatchObject([
      { kind: 'email', target: 'old@acme.com' },
    ])
    await app.close()
  })

  it('stores a list of addresses and a named one as they are', async () => {
    const { raw, projectId } = await seedToken()
    const app = buildApp({ prisma })
    const targets = ['QA <qa@acme.com>', 'a@acme.com, b@acme.com']

    const res = await app.inject({
      method: 'PUT',
      url: '/v1/notifications/routing',
      headers: { authorization: `Bearer ${raw}` },
      payload: { channels: targets.map((target) => ({ kind: 'email', target })) },
    })

    expect(res.statusCode).toBe(200)
    const stored = await prisma.notificationChannel.findMany({ where: { projectId } })
    expect(stored.map(({ target }) => target).sort()).toEqual(targets)
    await app.close()
  })

  it('rejects an unauthenticated request', async () => {
    const app = buildApp({ prisma })
    const res = await app.inject({
      method: 'PUT',
      url: '/v1/notifications/routing',
      payload: { channels: [] },
    })
    expect(res.statusCode).toBe(401)
    await app.close()
  })
})
