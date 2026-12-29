import { createPrismaClient } from '@flakemetry/db'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import TestDetailPage from '@/app/projects/[projectId]/tests/[testId]/page'

const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('@/lib/auth', () => ({
  auth: async () => (signedIn.id ? { user: { id: signedIn.id } } : null),
}))

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

describe.skipIf(!hasDb)('the owners on a test page of a public project', () => {
  let projectId = ''
  let testId = ''
  let memberId = ''

  beforeEach(async () => {
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
    const { id: orgId } = await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })
    await prisma.team.create({
      data: { orgId, name: 'Night shift', slug: 'night-shift', handle: '@acme/qa' },
    })
    projectId = (
      await prisma.project.create({
        data: { orgId, name: 'Shop', slug: 'shop', public: true, codeowners: '* @acme/qa' },
      })
    ).id
    testId = (
      await prisma.testIdentity.create({
        data: {
          orgId,
          projectId,
          fingerprint: 'fp',
          filePath: 'e2e/pay.spec.ts',
          suite: 'checkout',
          title: 'pays by card',
        },
      })
    ).id
    memberId = (
      await prisma.user.create({
        data: { name: 'member', memberships: { create: { orgId, role: 'member' } } },
      })
    ).id
  })

  afterAll(() => prisma.$disconnect())

  const pageFor = async (userId: string): Promise<string> => {
    signedIn.id = userId
    return renderToStaticMarkup(
      await TestDetailPage({
        params: Promise.resolve({ projectId, testId }),
        searchParams: Promise.resolve({}),
      }),
    )
  }

  it('name the team to a member', async () => {
    const page = await pageFor(memberId)

    expect(page).toContain('@acme/qa')
    expect(page).toContain('Night shift')
  })

  it('show a visitor the handle and not the team', async () => {
    const page = await pageFor('')

    expect(page).toContain('pays by card')
    expect(page).toContain('@acme/qa')
    expect(page).not.toContain('Night shift')
  })
})
