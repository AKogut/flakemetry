import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { listAuditEvents, recordAudit } from '../audit'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const seed = async () => {
  const slug = `audit-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: 'Web', slug } })
  return { orgId: org.id, projectId: project.id }
}

const person = (name: string | null, email: string) =>
  prisma.user.create({ data: { name, email }, select: { id: true } })

describe.skipIf(!hasDb)('the audit log', () => {
  beforeEach(async () => {
    await prisma.auditEvent.deleteMany()
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('names who did it and to whom after both have left the workspace', async () => {
    const { orgId } = await seed()
    const dana = await person('Dana Admin', 'dana@example.test')
    const petro = await person(null, 'petro@example.test')
    await recordAudit(prisma, {
      orgId,
      actorId: dana.id,
      action: 'member.removed',
      target: petro.id,
    })

    const { items } = await listAuditEvents(prisma, orgId)

    expect(items).toMatchObject([
      { actorName: 'Dana Admin', target: petro.id, targetName: 'petro@example.test' },
    ])
  })

  it('names the token, invitation, team or test an entry is about', async () => {
    const tenant = await seed()
    const { orgId } = tenant
    const token = await prisma.ingestToken.create({
      data: { ...tenant, name: 'github-actions', tokenHash: randomUUID(), revokedAt: new Date() },
    })
    const invitation = await prisma.invitation.create({
      data: { orgId, email: 'new@example.test', tokenHash: randomUUID(), expiresAt: new Date() },
    })
    const team = await prisma.team.create({ data: { orgId, name: 'Checkout', slug: 'checkout' } })
    const test = await prisma.testIdentity.create({
      data: { ...tenant, fingerprint: 'fp', filePath: 'a.ts', suite: 's', title: 'pays by card' },
    })
    for (const { id } of [token, invitation, team, test]) {
      await recordAudit(prisma, { orgId, action: 'x', target: id })
    }

    const { items } = await listAuditEvents(prisma, orgId)

    expect(items.map(({ targetName }) => targetName).sort()).toEqual([
      'Checkout',
      'github-actions',
      'new@example.test',
      'pays by card',
    ])
  })

  it('leaves what is not an id, or no longer exists, without a name', async () => {
    const { orgId } = await seed()
    const gone = randomUUID()
    for (const target of ['slack', gone, null]) {
      await recordAudit(prisma, { orgId, actorId: gone, action: 'x', target })
    }

    const { items } = await listAuditEvents(prisma, orgId)

    expect(items.map(({ actorName, targetName }) => [actorName, targetName])).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ])
  })

  it('does not name a token or a test of another workspace', async () => {
    const mine = await seed()
    const theirs = await seed()
    const token = await prisma.ingestToken.create({
      data: { ...theirs, name: 'their secret name', tokenHash: randomUUID() },
    })
    await recordAudit(prisma, { orgId: mine.orgId, action: 'token.revoked', target: token.id })

    const { items } = await listAuditEvents(prisma, mine.orgId)

    expect(items).toMatchObject([{ target: token.id, targetName: null }])
  })

  it('gives every entry once over its pages, also those of the same moment', async () => {
    const { orgId } = await seed()
    const createdAt = new Date('2026-12-21T10:00:00Z')
    await prisma.auditEvent.createMany({
      data: Array.from({ length: 7 }, (_, index) => ({
        orgId,
        action: `a${index}`,
        createdAt: index < 5 ? createdAt : new Date(createdAt.getTime() + index),
      })),
    })

    const seen: string[] = []
    let cursor: string | undefined
    do {
      const page = await listAuditEvents(prisma, orgId, { limit: 3, cursor })
      seen.push(...page.items.map(({ action }) => action))
      cursor = page.nextCursor ?? undefined
    } while (cursor)

    expect(seen).toHaveLength(7)
    expect(seen.slice(0, 2)).toEqual(['a6', 'a5'])
    expect(new Set(seen).size).toBe(7)
  })
})
