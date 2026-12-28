import { createPrismaClient } from '@flakemetry/db'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import TeamsPage from '@/app/projects/[projectId]/settings/teams/page'

const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('@/lib/session', () => ({
  requireUser: async () => ({ id: signedIn.id, name: null, email: null, image: null }),
}))

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

describe.skipIf(!hasDb)('the projects of a team on the Teams page', () => {
  let orgId = ''
  let openId = ''
  let teamId = ''

  beforeEach(async () => {
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
    orgId = (await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })).id
    teamId = (await prisma.team.create({ data: { orgId, name: 'QA', slug: 'qa' } })).id
    openId = await createProject('Shop', false)
    await createProject('Payments', true)
  })

  afterAll(() => prisma.$disconnect())

  const createProject = async (name: string, restricted: boolean): Promise<string> => {
    const { id } = await prisma.project.create({
      data: { orgId, name, slug: name.toLowerCase(), restricted },
    })
    await prisma.projectGrant.create({ data: { orgId, projectId: id, teamId, role: 'member' } })
    return id
  }

  const join = async (role: 'owner' | 'admin' | 'member' | 'viewer'): Promise<string> => {
    const { id } = await prisma.user.create({
      data: { name: role, memberships: { create: { orgId, role } } },
    })
    return id
  }

  const pageFor = async (userId: string): Promise<string> => {
    signedIn.id = userId
    return renderToStaticMarkup(await TeamsPage({ params: Promise.resolve({ projectId: openId }) }))
  }

  it.each(['member', 'viewer'] as const)('hides a restricted one from a %s', async (role) => {
    const page = await pageFor(await join(role))

    expect(page).toContain('Access: Shop (member)')
    expect(page).not.toContain('Payments')
  })

  it('does not say that a team has no grants when it has hidden ones', async () => {
    await prisma.projectGrant.deleteMany({ where: { projectId: openId } })

    const page = await pageFor(await join('member'))

    expect(page).toContain('No grants to projects you can open.')
    expect(page).not.toContain('Payments')
  })

  it.each(['owner', 'admin'] as const)('shows all of them to an %s', async (role) => {
    expect(await pageFor(await join(role))).toContain('Access: Shop (member), Payments (member)')
  })

  it('shows a restricted one to a member of the team that is granted it', async () => {
    const userId = await join('viewer')
    await prisma.teamMember.create({ data: { orgId, teamId, userId } })

    expect(await pageFor(userId)).toContain('Access: Shop (member), Payments (member)')
  })
})
