import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createProjectChannelLoader, createProjectNameLoader, mapChannelRows } from '../channels'

describe('mapChannelRows', () => {
  it('maps enabled slack/discord rows to notify channels and defaults empty events to all', () => {
    const channels = mapChannelRows([
      { id: '1', kind: 'slack', target: 'https://slack.test', events: ['flaky_detected'] },
      { id: '2', kind: 'discord', target: 'https://discord.test', events: [] },
    ])
    expect(channels).toHaveLength(2)
    expect(channels[0]).toMatchObject({ id: 'db:1', kind: 'slack', types: ['flaky_detected'] })
    expect(channels[1]?.types.length).toBeGreaterThan(1)
  })

  it('drops unknown kinds and empty targets', () => {
    expect(
      mapChannelRows([
        { id: '1', kind: 'webhook', target: 'https://x.test', events: [] },
        { id: '2', kind: 'slack', target: '', events: [] },
      ]),
    ).toHaveLength(0)
  })

  it('keeps a teams channel', () => {
    expect(
      mapChannelRows([{ id: '4', kind: 'teams', target: 'https://teams.test', events: [] }]),
    ).toMatchObject([{ id: 'db:4', kind: 'teams', webhookUrl: 'https://teams.test' }])
  })

  it('keeps an email channel', () => {
    const channels = mapChannelRows([
      { id: '3', kind: 'email', target: 'alerts@acme.com', events: ['rca_ready'] },
    ])
    expect(channels).toHaveLength(1)
    expect(channels[0]).toMatchObject({ id: 'db:3', kind: 'email', webhookUrl: 'alerts@acme.com' })
  })
})

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

describe.skipIf(!hasDb)('createProjectChannelLoader', () => {
  beforeEach(async () => {
    await prisma.notificationChannel.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('loads only enabled channels for the project', async () => {
    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    const tenant = { orgId: org.id, projectId: project.id }
    await prisma.notificationChannel.create({
      data: { ...tenant, kind: 'slack', target: 'https://slack.test', events: ['flaky_detected'] },
    })
    await prisma.notificationChannel.create({
      data: {
        ...tenant,
        kind: 'discord',
        target: 'https://discord.test',
        events: [],
        enabled: false,
      },
    })

    const load = createProjectChannelLoader(prisma)
    const channels = await load(project.id)
    expect(channels).toHaveLength(1)
    expect(channels[0]?.kind).toBe('slack')
  })

  it('reads the name a project has now, and none for a deleted project', async () => {
    const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
    const { id } = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    const nameOf = createProjectNameLoader(prisma)

    expect(await nameOf(id)).toBe('Web')
    await prisma.project.update({ where: { id }, data: { name: 'Shop' } })
    expect(await nameOf(id)).toBe('Shop')
    await prisma.project.delete({ where: { id } })
    expect(await nameOf(id)).toBeNull()
  })
})
