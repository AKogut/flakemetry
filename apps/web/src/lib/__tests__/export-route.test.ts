import { gunzipSync } from 'node:zlib'

import { createPrismaClient, type MembershipRole } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/projects/[projectId]/settings/data/export/route'

const signedIn = vi.hoisted(() => ({ id: '', email: 'someone@example.test' }))

vi.mock('@/lib/session', () => ({ requireUser: async () => signedIn }))

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const WEBHOOK = 'https://hooks.example.test/services/T000/B000/channel-address'
const FAILURE = 'the server answered 418'

const seed = async () => {
  const org = await prisma.org.create({ data: { name: 'Acme', slug: `export-${Date.now()}` } })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: 'Web', slug: 'web' },
  })
  const tenant = { orgId: org.id, projectId: project.id }
  await prisma.notificationChannel.create({
    data: {
      ...tenant,
      kind: 'slack',
      target: WEBHOOK,
      lastAttemptAt: new Date('2026-12-20T10:31:05Z'),
      lastFailure: FAILURE,
      testState: 'sending',
      testRequestedAt: new Date('2026-12-19T09:30:04Z'),
    },
  })
  await prisma.auditEvent.create({
    data: { ...tenant, action: 'channel.created', target: 'slack' },
  })
  return tenant
}

const downloadAs = async (
  tenant: { orgId: string; projectId: string },
  role: MembershipRole,
): Promise<string> => {
  const user = await prisma.user.create({
    data: {
      email: `${role}-${Date.now()}@example.test`,
      memberships: { create: { orgId: tenant.orgId, role } },
    },
  })
  signedIn.id = user.id
  const response = await GET(new Request('http://localhost/export'), {
    params: Promise.resolve({ projectId: tenant.projectId }),
  })
  return gunzipSync(Buffer.from(await response.arrayBuffer())).toString('utf8')
}

describe.skipIf(!hasDb)('the export of the dashboard', () => {
  beforeEach(async () => {
    await prisma.membership.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it.each(['owner', 'admin'] as const)('has the audit log for an %s', async (role) => {
    const archive = await downloadAs(await seed(), role)

    expect(archive).toContain('"dataset":"audit_event"')
    expect(archive).toContain('channel.created')
    expect(archive).not.toContain(WEBHOOK)
    expect(archive).not.toContain(FAILURE)
  })

  it.each(['member', 'viewer'] as const)('has no audit log for a %s', async (role) => {
    const archive = await downloadAs(await seed(), role)

    expect(archive).not.toContain('audit_event')
    expect(archive).not.toContain('channel.created')
    expect(archive).toContain('"dataset":"notification_channel"')
    expect(archive).not.toContain(WEBHOOK)
    expect(archive).toContain('2026-12-20T10:31:05')
    expect(archive).not.toContain(FAILURE)
    expect(archive).not.toContain('2026-12-19T09:30:04')
  })
})
