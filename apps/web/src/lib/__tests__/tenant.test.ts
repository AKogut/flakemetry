import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { listAccessibleProjects, requireProjectAccess, resolveProjectViewer } from '../tenant'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const seedWorkspace = async (label: string) => {
  const user = await prisma.user.create({
    data: { name: label, email: `${label}-${Date.now()}@example.test` },
  })
  const org = await prisma.org.create({
    data: {
      name: `${label} org`,
      slug: `${label}-${Date.now()}`,
      memberships: { create: { userId: user.id, role: 'owner' } },
    },
  })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: `${label} project`, slug: 'web' },
  })
  return { userId: user.id, orgId: org.id, projectId: project.id }
}

describe.skipIf(!hasDb)('tenant isolation', () => {
  beforeEach(async () => {
    await prisma.projectGrant.deleteMany()
    await prisma.membership.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('lists only the projects a user is a member of', async () => {
    const alice = await seedWorkspace('alice')
    await seedWorkspace('bob')

    const projects = await listAccessibleProjects(alice.userId)

    expect(projects).toHaveLength(1)
    expect(projects[0]?.id).toBe(alice.projectId)
    expect(projects[0]?.role).toBe('owner')
  })

  it('grants access to a project inside the user own org', async () => {
    const alice = await seedWorkspace('alice')

    const project = await requireProjectAccess(alice.userId, alice.projectId)

    expect(project.id).toBe(alice.projectId)
    expect(project.orgId).toBe(alice.orgId)
  })

  it('refuses a project belonging to another org', async () => {
    const alice = await seedWorkspace('alice')
    const bob = await seedWorkspace('bob')

    await expect(requireProjectAccess(alice.userId, bob.projectId)).rejects.toThrow(/NEXT_REDIRECT/)
  })

  it('treats an id that is not one as a project nobody can open', async () => {
    const alice = await seedWorkspace('alice')

    for (const id of ['not-a-project', '', `${alice.projectId}x`]) {
      await expect(requireProjectAccess(alice.userId, id)).rejects.toThrow(/NEXT_REDIRECT/)
      expect(await resolveProjectViewer(alice.userId, id)).toBeNull()
      expect(await resolveProjectViewer(null, id)).toBeNull()
    }
  })

  it('refuses access once the membership is removed', async () => {
    const alice = await seedWorkspace('alice')
    await prisma.membership.deleteMany({ where: { userId: alice.userId } })

    await expect(requireProjectAccess(alice.userId, alice.projectId)).rejects.toThrow(
      /NEXT_REDIRECT/,
    )
    expect(await listAccessibleProjects(alice.userId)).toHaveLength(0)
  })

  it('sees a second project added to an org the user belongs to', async () => {
    const alice = await seedWorkspace('alice')
    await prisma.project.create({
      data: { orgId: alice.orgId, name: 'Second', slug: 'second' },
    })

    const projects = await listAccessibleProjects(alice.userId)

    expect(projects).toHaveLength(2)
  })

  describe('restricted projects', () => {
    const joinAs = async (orgId: string, role: 'member' | 'viewer') => {
      const user = await prisma.user.create({
        data: { name: role, email: `${role}-${Math.random()}@example.test` },
      })
      await prisma.membership.create({ data: { orgId, userId: user.id, role } })
      return user.id
    }

    it('hides a restricted project from a member without a grant, on the list and by id', async () => {
      const alice = await seedWorkspace('alice')
      await prisma.project.update({ where: { id: alice.projectId }, data: { restricted: true } })
      const open = await prisma.project.create({
        data: { orgId: alice.orgId, name: 'Open', slug: 'open' },
      })
      const member = await joinAs(alice.orgId, 'member')

      expect((await listAccessibleProjects(member)).map((project) => project.id)).toEqual([open.id])
      await expect(requireProjectAccess(member, alice.projectId)).rejects.toThrow(/NEXT_REDIRECT/)
      expect((await requireProjectAccess(alice.userId, alice.projectId)).role).toBe('owner')
    })

    it('opens a restricted project to a grant, with the role of the grant', async () => {
      const alice = await seedWorkspace('alice')
      await prisma.project.update({ where: { id: alice.projectId }, data: { restricted: true } })
      const viewer = await joinAs(alice.orgId, 'viewer')
      await prisma.projectGrant.create({
        data: { orgId: alice.orgId, projectId: alice.projectId, userId: viewer, role: 'member' },
      })

      const project = await requireProjectAccess(viewer, alice.projectId)

      expect(project.role).toBe('member')
      expect(project.orgRole).toBe('viewer')
    })

    const teamWith = async (orgId: string, userIds: string[]) => {
      const team = await prisma.team.create({
        data: { orgId, name: `team-${Math.random()}`, slug: `team-${Math.random()}` },
      })
      for (const userId of userIds) {
        await prisma.teamMember.create({ data: { teamId: team.id, orgId, userId } })
      }
      return team.id
    }

    it('opens a restricted project to everyone in a granted team, with the team role', async () => {
      const alice = await seedWorkspace('alice')
      await prisma.project.update({ where: { id: alice.projectId }, data: { restricted: true } })
      const inTeam = await joinAs(alice.orgId, 'viewer')
      const outside = await joinAs(alice.orgId, 'member')
      const teamId = await teamWith(alice.orgId, [inTeam])
      await prisma.projectGrant.create({
        data: { orgId: alice.orgId, projectId: alice.projectId, teamId, role: 'member' },
      })

      expect((await requireProjectAccess(inTeam, alice.projectId)).role).toBe('member')
      expect((await listAccessibleProjects(inTeam)).map((project) => project.id)).toEqual([
        alice.projectId,
      ])
      await expect(requireProjectAccess(outside, alice.projectId)).rejects.toThrow(/NEXT_REDIRECT/)
    })

    it('gives the strongest grant that reaches someone, from them or a team', async () => {
      const alice = await seedWorkspace('alice')
      await prisma.project.update({ where: { id: alice.projectId }, data: { restricted: true } })
      const person = await joinAs(alice.orgId, 'member')
      const teamId = await teamWith(alice.orgId, [person])
      await prisma.projectGrant.create({
        data: { orgId: alice.orgId, projectId: alice.projectId, userId: person, role: 'viewer' },
      })
      await prisma.projectGrant.create({
        data: { orgId: alice.orgId, projectId: alice.projectId, teamId, role: 'member' },
      })

      expect((await requireProjectAccess(person, alice.projectId)).role).toBe('member')
      expect((await listAccessibleProjects(person))[0]?.role).toBe('member')
    })

    it('takes team access away when someone leaves the team', async () => {
      const alice = await seedWorkspace('alice')
      await prisma.project.update({ where: { id: alice.projectId }, data: { restricted: true } })
      const person = await joinAs(alice.orgId, 'member')
      const teamId = await teamWith(alice.orgId, [person])
      await prisma.projectGrant.create({
        data: { orgId: alice.orgId, projectId: alice.projectId, teamId, role: 'viewer' },
      })
      expect((await requireProjectAccess(person, alice.projectId)).role).toBe('viewer')

      await prisma.teamMember.deleteMany({ where: { teamId, userId: person } })

      await expect(requireProjectAccess(person, alice.projectId)).rejects.toThrow(/NEXT_REDIRECT/)
      expect(await listAccessibleProjects(person)).toEqual([])
    })

    it('ignores a grant on a project in another workspace', async () => {
      const alice = await seedWorkspace('alice')
      const bob = await seedWorkspace('bob')
      await prisma.project.update({ where: { id: bob.projectId }, data: { restricted: true } })
      await prisma.projectGrant.create({
        data: { orgId: bob.orgId, projectId: bob.projectId, userId: alice.userId, role: 'member' },
      })

      await expect(requireProjectAccess(alice.userId, bob.projectId)).rejects.toThrow(
        /NEXT_REDIRECT/,
      )
    })
  })
})

describe.skipIf(!hasDb)('public projects', () => {
  beforeEach(async () => {
    await prisma.projectGrant.deleteMany()
    await prisma.membership.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
  })

  const publish = (projectId: string, data = { public: true }) =>
    prisma.project.update({ where: { id: projectId }, data })

  it('shows a private project to nobody outside it', async () => {
    const alice = await seedWorkspace('alice')
    const bob = await seedWorkspace('bob')

    expect(await resolveProjectViewer(null, alice.projectId)).toBeNull()
    expect(await resolveProjectViewer(bob.userId, alice.projectId)).toBeNull()
  })

  it('shows a public project to a visitor as a viewer who is not a member', async () => {
    const alice = await seedWorkspace('alice')
    await publish(alice.projectId)

    const viewer = await resolveProjectViewer(null, alice.projectId)

    expect(viewer?.isMember).toBe(false)
    expect(viewer?.project.role).toBe('viewer')
    expect(viewer?.project.orgRole).toBe('viewer')
  })

  it('gives someone signed in from another workspace nothing more than a visitor', async () => {
    const alice = await seedWorkspace('alice')
    const bob = await seedWorkspace('bob')
    await publish(alice.projectId)

    const viewer = await resolveProjectViewer(bob.userId, alice.projectId)

    expect(viewer?.isMember).toBe(false)
    expect(viewer?.project.role).toBe('viewer')
  })

  it('keeps a member on their own role when the project is public', async () => {
    const alice = await seedWorkspace('alice')
    await publish(alice.projectId)

    const viewer = await resolveProjectViewer(alice.userId, alice.projectId)

    expect(viewer?.isMember).toBe(true)
    expect(viewer?.project.role).toBe('owner')
  })

  it('fails closed when a project is somehow both public and restricted', async () => {
    const alice = await seedWorkspace('alice')
    await prisma.project.update({
      where: { id: alice.projectId },
      data: { public: true, restricted: true },
    })

    expect(await resolveProjectViewer(null, alice.projectId)).toBeNull()
  })

  it('leaves the other projects of the workspace private', async () => {
    const alice = await seedWorkspace('alice')
    const other = await prisma.project.create({
      data: { orgId: alice.orgId, name: 'other', slug: 'other' },
    })
    await publish(alice.projectId)

    expect(await resolveProjectViewer(null, other.id)).toBeNull()
  })

  it('does not add a public project to the list of someone outside it', async () => {
    const alice = await seedWorkspace('alice')
    const bob = await seedWorkspace('bob')
    await publish(alice.projectId)

    const listed = await listAccessibleProjects(bob.userId)
    expect(listed.map((project) => project.id)).not.toContain(alice.projectId)
  })
})
