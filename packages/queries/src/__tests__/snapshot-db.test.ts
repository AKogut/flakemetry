import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'
import { afterAll, describe, expect, it } from 'vitest'

import { listMembers } from '../members'
import { listTeams } from '../teams'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const PEOPLE = 60

const seedTeam = async () => {
  const slug = `leaving-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const userIds = Array.from({ length: PEOPLE }, () => randomUUID())
  await prisma.user.createMany({
    data: userIds.map((id) => ({ id, name: slug, email: `${id}@example.test` })),
  })
  await prisma.membership.createMany({
    data: userIds.map((userId) => ({ userId, orgId: org.id })),
  })
  const team = await prisma.team.create({ data: { orgId: org.id, name: slug, slug } })
  await prisma.teamMember.createMany({
    data: userIds.map((userId) => ({ userId, orgId: org.id, teamId: team.id })),
  })
  return { orgId: org.id, userIds }
}

const readWhile = async (
  change: () => Promise<void>,
  read: () => Promise<unknown>,
): Promise<void> => {
  let isChanging = true
  const changed = change().finally(() => {
    isChanging = false
  })
  while (isChanging) await Promise.all([read(), read(), read()])
  await changed
}

describe.skipIf(!hasDb)('lists read while people leave', { timeout: 60_000 }, () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('lists the members while accounts are deleted', async () => {
    const { orgId, userIds } = await seedTeam()

    await readWhile(
      async () => {
        for (const id of userIds) await prisma.user.delete({ where: { id } })
      },
      () => listMembers(prisma, orgId),
    )

    expect(await listMembers(prisma, orgId)).toEqual([])
  })

  it('lists the teams while people are removed from the workspace', async () => {
    const { orgId, userIds } = await seedTeam()

    await readWhile(
      async () => {
        for (const userId of userIds) {
          await prisma.membership.delete({ where: { userId_orgId: { userId, orgId } } })
        }
      },
      () => listTeams(prisma, orgId),
    )

    expect((await listTeams(prisma, orgId)).map((team) => team.members)).toEqual([[]])
  })
})
