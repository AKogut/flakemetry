import { createPrismaClient } from '@flakemetry/db'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import HomePage from '@/app/page'
import ProjectsPage from '@/app/projects/page'
import UsagePage from '@/app/usage/page'

const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('@/lib/session', () => ({
  requireUser: async () => ({ id: signedIn.id, name: null, email: null, image: null }),
}))

vi.mock('@/components/top-bar', () => ({ TopBar: () => null }))

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

type Role = 'owner' | 'admin' | 'member' | 'viewer'

const NOTHING_TO_MANAGE = 'There is no project here. Add one'
const NOTHING_TO_OPEN = 'There is no project here that you can open.'

describe.skipIf(!hasDb)('a workspace without a project somebody can open', () => {
  let orgId = ''

  beforeEach(async () => {
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
    orgId = (await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })).id
  })

  afterAll(() => prisma.$disconnect())

  const signInAs = async (role: Role | null): Promise<void> => {
    const { id } = await prisma.user.create({
      data: { name: 'Someone', ...(role ? { memberships: { create: { orgId, role } } } : {}) },
    })
    signedIn.id = id
  }

  const addProject = (name: string, restricted = false) =>
    prisma.project.create({ data: { orgId, name, slug: name.toLowerCase(), restricted } })

  const show = async (page: () => Promise<ReactNode>): Promise<string> =>
    renderToStaticMarkup(await page())

  const expectRedirect = (page: () => Promise<unknown>, address: string) =>
    expect(page()).rejects.toMatchObject({
      digest: expect.stringContaining(`;${address};`),
    })

  it.each(['owner', 'admin'] as const)('lets an %s add one', async (role) => {
    await signInAs(role)

    await expectRedirect(HomePage, '/projects')
    const page = await show(ProjectsPage)

    expect(page).toContain('Acme')
    expect(page).toContain(NOTHING_TO_MANAGE)
    expect(page).toContain('Add project')
    expect(page).toContain(`value="${orgId}"`)
  })

  it.each(['member', 'viewer'] as const)('tells a %s whom to ask', async (role) => {
    await addProject('Payments', true)
    await signInAs(role)

    await expectRedirect(HomePage, '/projects')
    const page = await show(ProjectsPage)

    expect(page).toContain('Acme')
    expect(page).toContain(NOTHING_TO_OPEN)
    expect(page).not.toContain('Add project')
    expect(page).not.toContain('Payments')
  })

  it('is not what somebody without a workspace has', async () => {
    await signInAs(null)

    await expectRedirect(HomePage, '/onboarding')
    await expectRedirect(ProjectsPage, '/onboarding')
  })

  it('says nothing about missing projects once there is one to open', async () => {
    const { id } = await addProject('Web')
    await signInAs('member')

    await expectRedirect(HomePage, `/projects/${id}/runs`)
    const page = await show(ProjectsPage)

    expect(page).toContain('Web')
    expect(page).not.toContain(NOTHING_TO_OPEN)
  })

  it('does not make its owner read that they administer no workspace', async () => {
    await signInAs('owner')
    expect(await show(UsagePage)).toContain('The workspaces you administer have no project')

    await signInAs('member')
    expect(await show(UsagePage)).toContain('You are not an owner or admin of any workspace')
  })
})
