import { createPrismaClient } from '@flakemetry/db'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import DataPage from '@/app/projects/[projectId]/settings/data/page'

const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('@/lib/session', () => ({
  requireUser: async () => ({ id: signedIn.id, name: null, email: null, image: null }),
}))

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const REQUESTED = 'Deletion requested.'
const DELETE_PROJECT = 'Delete this project'
const DELETE_WORKSPACE = 'Delete the whole workspace'

describe.skipIf(!hasDb)('a deletion on the Data page', () => {
  let orgId = ''
  let projectId = ''

  beforeEach(async () => {
    await prisma.dataRequest.deleteMany()
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
    const org = await prisma.org.create({
      data: {
        name: 'Acme',
        slug: 'acme',
        memberships: { create: { role: 'owner', user: { create: { name: 'Owner' } } } },
        projects: { create: { name: 'Web', slug: 'web' } },
      },
      select: {
        id: true,
        memberships: { select: { userId: true } },
        projects: { select: { id: true } },
      },
    })
    orgId = org.id
    projectId = org.projects[0]!.id
    signedIn.id = org.memberships[0]!.userId
  })

  afterAll(() => prisma.$disconnect())

  const queue = (scope: { projectId: string | null }, status: 'pending' | 'failed' = 'pending') =>
    prisma.dataRequest.create({
      data: {
        orgId,
        ...scope,
        kind: 'erasure',
        status,
        subject: 'something',
        actor: 'owner',
        artifactPrefix: '',
      },
    })

  const pageAt = async (address: { requested?: string } = {}): Promise<string> =>
    renderToStaticMarkup(
      await DataPage({
        params: Promise.resolve({ projectId }),
        searchParams: Promise.resolve(address),
      }),
    )

  it('is not announced when nobody asked for one', async () => {
    const page = await pageAt({ requested: 'project' })

    expect(page).not.toContain(REQUESTED)
    expect(page).toContain(DELETE_PROJECT)
  })

  it('is announced and not offered again while it waits', async () => {
    await queue({ projectId })

    const page = await pageAt({ requested: 'project' })

    expect(page).toContain(REQUESTED)
    expect(page).toContain('A deletion is already queued for this project.')
    expect(page).not.toContain(DELETE_PROJECT)
    expect(page).toContain(DELETE_WORKSPACE)
  })

  it('of the whole workspace leaves nothing else to delete', async () => {
    await queue({ projectId: null })

    const page = await pageAt()

    expect(page).toContain('A deletion is already queued for this workspace.')
    expect(page).not.toContain(DELETE_PROJECT)
    expect(page).not.toContain(DELETE_WORKSPACE)
    expect(page).not.toContain('Only the workspace owner')
  })

  it('is offered again after it failed', async () => {
    await queue({ projectId }, 'failed')

    expect(await pageAt({ requested: 'project' })).not.toContain(REQUESTED)
    expect(await pageAt()).toContain(DELETE_PROJECT)
  })
})
